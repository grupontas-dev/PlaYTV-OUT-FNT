/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import type { PlayoutDatabase } from "../../src/serverDb.js";
import type {
  CacheAreaStats,
  CacheGuardianStatus,
  PretranscodeJob,
} from "../../src/types.js";
import {
  buildAudioFilterChain,
  resolveDimensions,
  type AudioNormMode,
} from "./hardware.js";

export interface VpsOptimizerDeps {
  app: express.Express;
  db: PlayoutDatabase;
  dataDir: string;
  cacheDir: string;
  subsCacheDir: string;
  hlsDir: string;
  uploadsDir: string;
  port: number;
  getCurrentGeneration: () => number;
  getProtectedPaths: () => Set<string>;
  getActiveDownloadIds: () => Set<string>;
}

interface GuardianState {
  lastCleanAt: number | null;
  lastReason: string | null;
  lastDeletedCount: number;
  lastFreedMB: number;
}

function safeDirStats(dirPath: string, label: string): CacheAreaStats {
  let fileCount = 0;
  let sizeBytes = 0;
  try {
    if (fs.existsSync(dirPath)) {
      const entries = fs.readdirSync(dirPath);
      for (const name of entries) {
        try {
          const full = path.join(dirPath, name);
          const st = fs.statSync(full);
          if (st.isFile()) {
            fileCount += 1;
            sizeBytes += st.size;
          }
        } catch {
          // ignore transient file removal
        }
      }
    }
  } catch {
    // ignore missing dir
  }
  return {
    label,
    fileCount,
    sizeBytes,
    sizeMB: Math.round((sizeBytes / 1024 / 1024) * 10) / 10,
  };
}

function parseDurationToSeconds(raw: string): number {
  const m = raw.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseTimeToSeconds(raw: string): number {
  const m = raw.match(/time=\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export class VpsOptimizerService {
  private deps: VpsOptimizerDeps;
  private pretranscodeDir: string;
  private queueFile: string;
  private jobs: PretranscodeJob[] = [];
  private activeProc: ReturnType<typeof spawn> | null = null;
  private activeJobId: string | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private state: GuardianState = {
    lastCleanAt: null,
    lastReason: null,
    lastDeletedCount: 0,
    lastFreedMB: 0,
  };

  constructor(deps: VpsOptimizerDeps) {
    this.deps = deps;
    this.pretranscodeDir = path.join(deps.dataDir, "pretranscoded");
    this.queueFile = path.join(deps.dataDir, "pretranscode_queue.json");
  }

  public init() {
    try {
      if (!fs.existsSync(this.pretranscodeDir)) {
        fs.mkdirSync(this.pretranscodeDir, { recursive: true });
      }
    } catch {}
    this.loadQueue();
    this.registerRoutes();
    this.startWatchdog();
    // Kick off any queued jobs from previous session
    this.processNextJob();
  }

  public shutdown() {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.activeProc) {
      try {
        this.activeProc.kill("SIGTERM");
      } catch {}
      this.activeProc = null;
    }
  }

  public getPretranscodedPath(contentId: string | undefined, sourcePath: string): string | null {
    const normalizedSrc = path.resolve(sourcePath);
    const match = this.jobs.find(
      (j) =>
        j.status === "done" &&
        j.outputPath &&
        fs.existsSync(j.outputPath) &&
        ((contentId && j.contentId === contentId) || path.resolve(j.sourcePath) === normalizedSrc)
    );
    return match?.outputPath || null;
  }

  private loadQueue() {
    try {
      if (!fs.existsSync(this.queueFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.queueFile, "utf8"));
      if (Array.isArray(raw)) {
        this.jobs = raw.map((j: PretranscodeJob) =>
          j.status === "running" ? { ...j, status: "queued", progress: 0, speed: undefined } : j
        );
      }
    } catch {
      this.jobs = [];
    }
  }

  private saveQueue() {
    try {
      const dir = path.dirname(this.queueFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.queueFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.jobs.slice(-120), null, 2), "utf8");
      fs.renameSync(tmp, this.queueFile);
    } catch {}
  }

  private isAllowedSourcePath(candidate: string): boolean {
    if (!candidate) return false;
    const resolved = path.resolve(candidate);
    if (!fs.existsSync(resolved)) return false;
    try {
      const st = fs.statSync(resolved);
      if (!st.isFile()) return false;
    } catch {
      return false;
    }
    const ext = path.extname(resolved).toLowerCase();
    const videoExts = new Set([".mp4", ".mkv", ".avi", ".mov", ".webm", ".ts", ".m4v", ".mpg", ".mpeg", ".flv"]);
    if (!videoExts.has(ext)) return false;
    // Allow files inside dataDir, uploadsDir, or configured media roots without null bytes
    if (candidate.includes("\0")) return false;
    return true;
  }

  private resolveContentSourcePath(rawUrl: string): string | null {
    if (!rawUrl) return null;
    const trimmed = rawUrl.trim();
    if (trimmed.includes("/api/media/stream-local?path=")) {
      try {
        const parsed = new URL(trimmed, `http://127.0.0.1:${this.deps.port}`);
        const p = parsed.searchParams.get("path") || "";
        return this.isAllowedSourcePath(p) ? path.resolve(p) : null;
      } catch {
        return null;
      }
    }
    if (trimmed.startsWith("/uploads/")) {
      const candidate = path.join(this.deps.dataDir, trimmed.replace(/^\//, ""));
      return this.isAllowedSourcePath(candidate) ? path.resolve(candidate) : null;
    }
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/uploads\//i.test(trimmed)) {
      const rel = trimmed.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, "");
      const candidate = path.join(this.deps.dataDir, rel.replace(/^\//, ""));
      return this.isAllowedSourcePath(candidate) ? path.resolve(candidate) : null;
    }
    if (!/^https?:\/\//i.test(trimmed) && this.isAllowedSourcePath(trimmed)) {
      return path.resolve(trimmed);
    }
    return null;
  }

  public getGuardianStatus(): CacheGuardianStatus {
    const cfg = this.deps.db.getConfig();
    const videoCache = safeDirStats(this.deps.cacheDir, "Cache de Vídeo");
    const subsCache = safeDirStats(this.deps.subsCacheDir, "Cache de Legendas");
    const pretranscoded = safeDirStats(this.pretranscodeDir, "Pré-Transcodificados");
    const hlsLive = safeDirStats(this.deps.hlsDir, "Buffer HLS ao Vivo");
    const totalCacheMB =
      Math.round((videoCache.sizeMB + subsCache.sizeMB + pretranscoded.sizeMB + hlsLive.sizeMB) * 10) / 10;

    return {
      autoCleanEnabled: cfg.vpsAutoCleanEnabled !== false,
      lastCleanAt: this.state.lastCleanAt,
      lastReason: this.state.lastReason,
      lastDeletedCount: this.state.lastDeletedCount,
      lastFreedMB: this.state.lastFreedMB,
      totalCacheMB,
      areas: {
        videoCache,
        subsCache,
        pretranscoded,
        hlsLive,
      },
      limits: {
        vpsMaxCacheMB: Number(cfg.vpsMaxCacheMB) || 3072,
        vpsMaxSubsCacheMB: Number(cfg.vpsMaxSubsCacheMB) || 256,
        vpsMaxPretranscodeMB: Number(cfg.vpsMaxPretranscodeMB) || 4096,
        vpsMaxCacheAgeHours: Number(cfg.vpsMaxCacheAgeHours) || 48,
        vpsMinFreeRamMB: Number(cfg.vpsMinFreeRamMB) || 384,
      },
    };
  }

  public runCleanup(options: {
    reason: string;
    scope?: "auto" | "all" | "video" | "subs" | "hls" | "pretranscoded";
    forceAllUnprotected?: boolean;
  }): { deletedCount: number; freedMB: number; details: string[] } {
    const cfg = this.deps.db.getConfig();
    const scope = options.scope || "auto";
    const force = Boolean(options.forceAllUnprotected);
    const maxAgeMs = Math.max(1, Number(cfg.vpsMaxCacheAgeHours) || 48) * 3600 * 1000;
    const maxVideoBytes = Math.max(64, Number(cfg.vpsMaxCacheMB) || 3072) * 1024 * 1024;
    const maxSubsBytes = Math.max(16, Number(cfg.vpsMaxSubsCacheMB) || 256) * 1024 * 1024;
    const maxPreBytes = Math.max(128, Number(cfg.vpsMaxPretranscodeMB) || 4096) * 1024 * 1024;
    const now = Date.now();

    const protectedPaths = this.deps.getProtectedPaths();
    const activeDownloads = this.deps.getActiveDownloadIds();
    const currentGen = this.deps.getCurrentGeneration();

    let deletedCount = 0;
    let freedBytes = 0;
    const details: string[] = [];

    const isProtectedFile = (fullPath: string): boolean => {
      const resolved = path.resolve(fullPath);
      if (protectedPaths.has(resolved)) return true;
      const base = path.basename(fullPath).split(".")[0];
      if (activeDownloads.has(base)) return true;
      return false;
    };

    const removeFile = (fullPath: string, size: number) => {
      try {
        fs.unlinkSync(fullPath);
        deletedCount += 1;
        freedBytes += size;
        return true;
      } catch {
        return false;
      }
    };

    const cleanDirByPolicy = (
      dirPath: string,
      label: string,
      maxBytes: number,
      allowSkipAge = false
    ) => {
      if (!fs.existsSync(dirPath)) return;
      let files: Array<{ full: string; name: string; size: number; mtimeMs: number }> = [];
      try {
        for (const name of fs.readdirSync(dirPath)) {
          const full = path.join(dirPath, name);
          try {
            const st = fs.statSync(full);
            if (st.isFile()) {
              files.push({ full, name, size: st.size, mtimeMs: st.mtimeMs });
            }
          } catch {}
        }
      } catch {
        return;
      }

      // 1. Delete stale .tmp / .part files first
      files = files.filter((f) => {
        if ((f.name.endsWith(".tmp") || f.name.endsWith(".part")) && (force || now - f.mtimeMs > 10 * 60 * 1000)) {
          if (!isProtectedFile(f.full) && removeFile(f.full, f.size)) {
            return false;
          }
        }
        return true;
      });

      // 2. If force, delete all unprotected; otherwise expire old files then trim LRU to maxBytes
      if (force) {
        for (const f of files) {
          if (!isProtectedFile(f.full)) {
            removeFile(f.full, f.size);
          }
        }
        details.push(`${label}: limpeza manual concluída`);
        return;
      }

      if (!allowSkipAge) {
        files = files.filter((f) => {
          if (now - f.mtimeMs > maxAgeMs && !isProtectedFile(f.full)) {
            if (removeFile(f.full, f.size)) return false;
          }
          return true;
        });
      }

      let totalSize = files.reduce((acc, f) => acc + f.size, 0);
      if (totalSize > maxBytes) {
        files.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const f of files) {
          if (totalSize <= maxBytes) break;
          if (!isProtectedFile(f.full) && removeFile(f.full, f.size)) {
            totalSize -= f.size;
          }
        }
        details.push(`${label}: ajustado para dentro do limite`);
      }
    };

    // HLS stale generations (never touch active generation!)
    if (scope === "auto" || scope === "all" || scope === "hls") {
      if (fs.existsSync(this.deps.hlsDir)) {
        const keepSeg = `seg_${currentGen}_`;
        const keepAbr = `abr_${currentGen}_`;
        const keepPlaylist = `stream_gen_${currentGen}.m3u8`;
        try {
          for (const name of fs.readdirSync(this.deps.hlsDir)) {
            const full = path.join(this.deps.hlsDir, name);
            if (name.startsWith(keepSeg) || name.startsWith(keepAbr) || name === keepPlaylist) continue;
            if (name.endsWith(".ts") || name.endsWith(".m3u8") || name.endsWith(".tmp")) {
              try {
                const st = fs.statSync(full);
                if (st.isFile() && now - st.mtimeMs > (force ? 0 : 15000)) {
                  removeFile(full, st.size);
                }
              } catch {}
            }
          }
        } catch {}
      }
    }

    if (scope === "auto" || scope === "all" || scope === "subs") {
      cleanDirByPolicy(this.deps.subsCacheDir, "Legendas", maxSubsBytes);
    }
    if (scope === "auto" || scope === "all" || scope === "video") {
      cleanDirByPolicy(this.deps.cacheDir, "Cache de Vídeo", maxVideoBytes);
    }
    if (scope === "all" || scope === "pretranscoded" || (scope === "auto" && !force)) {
      cleanDirByPolicy(this.pretranscodeDir, "Pré-Transcodificados", maxPreBytes, true);
      // Sync orphaned done jobs whose files were deleted
      let changed = false;
      for (const job of this.jobs) {
        if (job.status === "done" && job.outputPath && !fs.existsSync(job.outputPath)) {
          job.status = "cancelled";
          job.outputPath = undefined;
          changed = true;
        }
      }
      if (changed) this.saveQueue();
    }

    if (typeof (global as any).gc === "function") {
      try {
        (global as any).gc();
      } catch {}
    }

    const freedMB = Math.round((freedBytes / 1024 / 1024) * 10) / 10;
    this.state = {
      lastCleanAt: now,
      lastReason: options.reason,
      lastDeletedCount: deletedCount,
      lastFreedMB: freedMB,
    };

    return { deletedCount, freedMB, details };
  }

  private startWatchdog() {
    this.watchdogTimer = setInterval(() => {
      const cfg = this.deps.db.getConfig();
      if (cfg.vpsAutoCleanEnabled === false) return;

      const freeRamMB = Math.round(os.freemem() / 1024 / 1024);
      const minFreeRamMB = Math.max(128, Number(cfg.vpsMinFreeRamMB) || 384);
      const status = this.getGuardianStatus();

      const overVideo = status.areas.videoCache.sizeMB > status.limits.vpsMaxCacheMB;
      const overSubs = status.areas.subsCache.sizeMB > status.limits.vpsMaxSubsCacheMB;
      const overPre = status.areas.pretranscoded.sizeMB > status.limits.vpsMaxPretranscodeMB;
      const lowRam = freeRamMB < minFreeRamMB;

      if (overVideo || overSubs || overPre || lowRam) {
        const reason = lowRam
          ? `RAM livre baixa (${freeRamMB} MB < ${minFreeRamMB} MB)`
          : "Cota automática de cache atingida";
        const result = this.runCleanup({ reason, scope: "auto" });
        if (result.deletedCount > 0) {
          console.log(`[VPS Guardian] ${reason}: ${result.deletedCount} arquivo(s) removido(s), ${result.freedMB} MB liberados.`);
        }
      } else {
        // Periodic gentle sweep for old temp/expired files
        this.runCleanup({ reason: "Varredura preventiva automática", scope: "auto" });
      }
    }, 5 * 60 * 1000);
    this.watchdogTimer.unref?.();
  }

  public enqueueContentIds(
    contentIds: string[],
    options?: { preset?: "480p" | "720p" | "1080p"; audioNormMode?: AudioNormMode }
  ): { queued: PretranscodeJob[]; skipped: Array<{ id: string; reason: string }> } {
    const cfg = this.deps.db.getConfig();
    const contents = this.deps.db.getContents();
    const preset: "480p" | "720p" | "1080p" =
      options?.preset === "480p" || options?.preset === "1080p"
        ? options.preset
        : (cfg.pretranscodeTargetPreset as "480p" | "720p" | "1080p") || "720p";
    const audioNormMode: AudioNormMode =
      options?.audioNormMode || (cfg.audioNormMode as AudioNormMode) || "loudnorm_tv";

    const queued: PretranscodeJob[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];

    for (const contentId of contentIds) {
      const content = contents.find((c) => c.id === contentId);
      if (!content) {
        skipped.push({ id: contentId, reason: "Conteúdo não encontrado na biblioteca" });
        continue;
      }
      const existingActive = this.jobs.find(
        (j) =>
          j.contentId === contentId &&
          (j.status === "queued" || j.status === "running" || (j.status === "done" && j.preset === preset && j.outputPath && fs.existsSync(j.outputPath)))
      );
      if (existingActive) {
        skipped.push({ id: contentId, reason: "Já está na fila ou otimizado neste perfil" });
        continue;
      }
      const sourcePath = this.resolveContentSourcePath(content.url);
      if (!sourcePath) {
        skipped.push({ id: contentId, reason: "Apenas arquivos locais acessíveis podem ser pré-transcodificados" });
        continue;
      }

      let originalBytes = 0;
      try {
        originalBytes = fs.statSync(sourcePath).size;
      } catch {}

      const job: PretranscodeJob = {
        id: `pt_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        contentId: content.id,
        title: content.title,
        sourcePath,
        preset,
        audioNormMode,
        status: "queued",
        progress: 0,
        originalBytes,
        createdAt: Date.now(),
      };
      this.jobs.push(job);
      queued.push(job);
    }

    if (queued.length > 0) {
      this.saveQueue();
      this.processNextJob();
    }
    return { queued, skipped };
  }

  private processNextJob() {
    if (this.activeProc || this.activeJobId) return;
    const next = this.jobs.find((j) => j.status === "queued");
    if (!next) return;

    if (!fs.existsSync(next.sourcePath)) {
      next.status = "error";
      next.error = "Arquivo de origem não encontrado no disco.";
      next.finishedAt = Date.now();
      this.saveQueue();
      this.processNextJob();
      return;
    }

    if (!fs.existsSync(this.pretranscodeDir)) {
      fs.mkdirSync(this.pretranscodeDir, { recursive: true });
    }

    const cfg = this.deps.db.getConfig();
    const threads = Math.max(1, Math.min(4, Number(cfg.pretranscodeThreads) || 1));
    const dims = resolveDimensions(next.preset);
    const bitrateKbps = next.preset === "1080p" ? 4500 : next.preset === "720p" ? 2600 : 1200;
    const safeId = next.contentId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    const outFile = path.join(this.pretranscodeDir, `${safeId}_${next.preset}.mp4`);
    const tmpFile = `${outFile}.tmp.mp4`;
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}

    const vf = `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease,pad=${dims.width}:${dims.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
    const af = buildAudioFilterChain(next.audioNormMode, true);

    const ffmpegArgs = [
      "-hide_banner",
      "-y",
      "-threads", String(threads),
      "-i", next.sourcePath,
      "-map", "0:v:0",
      "-map", "0:a:m:language:por?",
      "-map", "0:a:0?",
      "-vf", vf,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "22",
      "-maxrate", `${Math.round(bitrateKbps * 1.15)}k`,
      "-bufsize", `${bitrateKbps * 2}k`,
      "-g", "60",
      "-keyint_min", "60",
      "-sc_threshold", "0",
      "-vsync", "cfr",
      "-af", af,
      "-c:a", "aac",
      "-b:a", next.preset === "480p" ? "96k" : "128k",
      "-ar", "44100",
      "-ac", "2",
      "-movflags", "+faststart",
      tmpFile,
    ];

    next.status = "running";
    next.startedAt = Date.now();
    next.progress = 1;
    next.error = undefined;
    this.activeJobId = next.id;
    this.saveQueue();

    let durationSec = 0;
    let lastSaveAt = 0;
    const cmd = process.platform === "linux" ? "nice" : "ffmpeg";
    const finalArgs = process.platform === "linux" ? ["-n", "10", "ffmpeg", ...ffmpegArgs] : ffmpegArgs;

    try {
      const proc = spawn(cmd, finalArgs, { stdio: ["ignore", "ignore", "pipe"] });
      this.activeProc = proc;

      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        if (durationSec <= 0) {
          const parsedDur = parseDurationToSeconds(text);
          if (parsedDur > 0) durationSec = parsedDur;
        }
        const curSec = parseTimeToSeconds(text);
        const fpsMatch = text.match(/fps=\s*([\d.]+)/);
        const spMatch = text.match(/speed=\s*([\d.]+x)/i);
        if (fpsMatch) next.fps = fpsMatch[1];
        if (spMatch) next.speed = spMatch[1];

        if (durationSec > 0 && curSec > 0) {
          next.progress = Math.max(1, Math.min(99, Math.round((curSec / durationSec) * 100)));
          if (spMatch) {
            const speedNum = parseFloat(spMatch[1]);
            if (Number.isFinite(speedNum) && speedNum > 0.05) {
              next.etaSeconds = Math.max(0, Math.round((durationSec - curSec) / speedNum));
            }
          }
        }

        const now = Date.now();
        if (now - lastSaveAt > 4000) {
          lastSaveAt = now;
          this.saveQueue();
        }
      });

      proc.on("error", (err) => {
        if (this.activeJobId !== next.id) return;
        this.activeProc = null;
        this.activeJobId = null;
        next.status = "error";
        next.error = err.message;
        next.finishedAt = Date.now();
        this.saveQueue();
        this.processNextJob();
      });

      proc.on("close", (code) => {
        if (this.activeJobId !== next.id) return;
        this.activeProc = null;
        this.activeJobId = null;

        if (next.status === "cancelled") {
          try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
          next.finishedAt = Date.now();
          this.saveQueue();
          this.processNextJob();
          return;
        }

        if (code === 0 && fs.existsSync(tmpFile)) {
          try {
            if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
            fs.renameSync(tmpFile, outFile);
            next.outputPath = outFile;
            next.outputBytes = fs.statSync(outFile).size;
            next.progress = 100;
            next.etaSeconds = 0;
            next.status = "done";
          } catch (err: any) {
            next.status = "error";
            next.error = err?.message || "Falha ao finalizar arquivo pré-transcodificado";
          }
        } else {
          try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
          next.status = "error";
          next.error = `FFmpeg finalizou com código ${code}`;
        }
        next.finishedAt = Date.now();
        this.saveQueue();
        this.processNextJob();
      });
    } catch (err: any) {
      this.activeProc = null;
      this.activeJobId = null;
      next.status = "error";
      next.error = err?.message || "Erro ao iniciar pré-transcodificação";
      next.finishedAt = Date.now();
      this.saveQueue();
    }
  }

  private registerRoutes() {
    const app = this.deps.app;

    app.get("/api/vps/health", (_req, res) => {
      const mem = process.memoryUsage();
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedMem = totalMem - freeMem;
      const cpuLoads = os.loadavg();
      const cpuCores = Math.max(1, os.cpus().length);
      const cpuPercent = Math.min(100, Math.round((cpuLoads[0] / cpuCores) * 100));

      res.json({
        cpuPercent: Number.isNaN(cpuPercent) ? 0 : cpuPercent,
        cpuLoad1m: Number(cpuLoads[0].toFixed(2)),
        cpuCores,
        totalMemMB: Math.round(totalMem / 1024 / 1024),
        usedMemMB: Math.round(usedMem / 1024 / 1024),
        freeMemMB: Math.round(freeMem / 1024 / 1024),
        usedMemPercent: Math.round((usedMem / totalMem) * 100),
        heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        rssMB: Math.round(mem.rss / 1024 / 1024),
        guardian: this.getGuardianStatus(),
      });
    });

    app.post("/api/vps/clean", (req, res) => {
      const scopeRaw = req.body?.scope;
      const scope =
        scopeRaw === "video" ||
        scopeRaw === "subs" ||
        scopeRaw === "hls" ||
        scopeRaw === "pretranscoded" ||
        scopeRaw === "all"
          ? scopeRaw
          : "all";
      const force = req.body?.force !== false;
      const result = this.runCleanup({
        reason: `Limpeza manual (${scope})`,
        scope,
        forceAllUnprotected: force,
      });
      res.json({
        success: true,
        ...result,
        guardian: this.getGuardianStatus(),
        message: `Limpeza concluída: ${result.deletedCount} arquivo(s) removido(s) (${result.freedMB} MB liberados).`,
      });
    });

    app.get("/api/pretranscode/jobs", (_req, res) => {
      res.json({
        jobs: [...this.jobs].sort((a, b) => b.createdAt - a.createdAt),
        activeJobId: this.activeJobId,
      });
    });

    app.post("/api/pretranscode/enqueue", (req, res) => {
      const contentIds = Array.isArray(req.body?.contentIds)
        ? req.body.contentIds.filter((id: unknown) => typeof id === "string" && id.trim())
        : [];
      if (contentIds.length === 0) {
        res.status(400).json({ error: "Envie ao menos um contentId para otimizar." });
        return;
      }
      const preset = req.body?.preset;
      const audioNormMode = req.body?.audioNormMode;
      const result = this.enqueueContentIds(contentIds, { preset, audioNormMode });
      res.json({
        success: true,
        queuedCount: result.queued.length,
        queued: result.queued,
        skipped: result.skipped,
      });
    });

    app.post("/api/pretranscode/jobs/:id/cancel", (req, res) => {
      const job = this.jobs.find((j) => j.id === req.params.id);
      if (!job) {
        res.status(404).json({ error: "Tarefa não encontrada." });
        return;
      }
      if (job.status === "queued") {
        job.status = "cancelled";
        job.finishedAt = Date.now();
        this.saveQueue();
      } else if (job.status === "running" && this.activeJobId === job.id) {
        job.status = "cancelled";
        if (this.activeProc) {
          try { this.activeProc.kill("SIGTERM"); } catch {}
        }
        this.saveQueue();
      }
      res.json({ success: true, job });
    });

    app.delete("/api/pretranscode/jobs/:id", (req, res) => {
      const idx = this.jobs.findIndex((j) => j.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: "Tarefa não encontrada." });
        return;
      }
      const job = this.jobs[idx];
      if (job.status === "running" && this.activeJobId === job.id) {
        job.status = "cancelled";
        try { this.activeProc?.kill("SIGTERM"); } catch {}
      }
      if (job.outputPath && fs.existsSync(job.outputPath)) {
        const resolvedOut = path.resolve(job.outputPath);
        if (resolvedOut.startsWith(path.resolve(this.pretranscodeDir))) {
          try { fs.unlinkSync(resolvedOut); } catch {}
        }
      }
      this.jobs.splice(idx, 1);
      this.saveQueue();
      res.json({ success: true });
    });

    app.post("/api/pretranscode/clear-completed", (_req, res) => {
      const before = this.jobs.length;
      this.jobs = this.jobs.filter((j) => j.status === "queued" || j.status === "running" || j.status === "done");
      this.saveQueue();
      res.json({ success: true, removed: before - this.jobs.length });
    });
  }
}
