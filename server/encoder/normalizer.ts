/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import { spawn, type ChildProcess } from "child_process";

export type NormalizeState = "queued" | "running" | "done" | "error";

export interface NormalizedEntry {
  contentId: string;
  title: string;
  sourcePath: string;
  outputPath: string;
  status: NormalizeState;
  progress: number; // 0..100
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  error?: string | null;
  updatedAt: number;
}

export interface NormalizerStatus {
  running: boolean;
  currentId: string | null;
  queueLength: number;
  entries: NormalizedEntry[];
}

/**
 * Sequential low-priority background normalizer (-threads 1) for VTX.
 * Converts uploaded/local media once to H.264 yuv420p CFR + AAC 48kHz stereo faststart
 * so live playout decodes effortlessly and stays comfortably above 1.0x real-time.
 */
export class VtxMediaNormalizer {
  private readonly outputDir: string;
  private readonly indexPath: string;
  private entries = new Map<string, NormalizedEntry>();
  private queue: Array<{ contentId: string; title: string; sourcePath: string; targetHeight: number; targetFps: number }> = [];
  private currentProc: ChildProcess | null = null;
  private currentId: string | null = null;
  private processing = false;

  constructor(dataDir: string) {
    this.outputDir = path.join(dataDir, "normalized");
    this.indexPath = path.join(this.outputDir, "index.json");
    try {
      fs.mkdirSync(this.outputDir, { recursive: true });
    } catch {}
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.indexPath, "utf8"));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && item.contentId) {
            if (item.status === "running" || item.status === "queued") {
              item.status = "error";
              item.error = "Interrompido ao reiniciar o servidor";
            }
            if (item.status === "done" && item.outputPath && !fs.existsSync(item.outputPath)) {
              continue;
            }
            this.entries.set(item.contentId, item);
          }
        }
      }
    } catch {}
  }

  private saveIndex(): void {
    try {
      fs.mkdirSync(this.outputDir, { recursive: true });
      fs.writeFileSync(this.indexPath, JSON.stringify(Array.from(this.entries.values()), null, 2));
    } catch {}
  }

  public getNormalizedPath(contentId: string): string | null {
    const entry = this.entries.get(contentId);
    if (!entry || entry.status !== "done") return null;
    if (!fs.existsSync(entry.outputPath)) {
      this.entries.delete(contentId);
      this.saveIndex();
      return null;
    }
    return entry.outputPath;
  }

  public getStatus(): NormalizerStatus {
    return {
      running: this.processing,
      currentId: this.currentId,
      queueLength: this.queue.length,
      entries: Array.from(this.entries.values()).sort((a, b) => b.updatedAt - a.updatedAt),
    };
  }

  public enqueue(opts: {
    contentId: string;
    title: string;
    sourcePath: string;
    targetHeight?: number;
    targetFps?: number;
  }): NormalizedEntry {
    const safeHeight = opts.targetHeight && opts.targetHeight >= 360 ? Math.min(1080, opts.targetHeight) : 720;
    const safeFps = opts.targetFps && opts.targetFps >= 24 ? Math.min(60, opts.targetFps) : 30;
    const safeName = opts.contentId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const outputPath = path.join(this.outputDir, `${safeName}.mp4`);

    const entry: NormalizedEntry = {
      contentId: opts.contentId,
      title: opts.title,
      sourcePath: opts.sourcePath,
      outputPath,
      status: "queued",
      progress: 0,
      durationSec: 0,
      width: Math.round((safeHeight * 16) / 9),
      height: safeHeight,
      fps: safeFps,
      error: null,
      updatedAt: Date.now(),
    };
    this.entries.set(opts.contentId, entry);
    this.saveIndex();

    if (!this.queue.some((q) => q.contentId === opts.contentId) && this.currentId !== opts.contentId) {
      this.queue.push({
        contentId: opts.contentId,
        title: opts.title,
        sourcePath: opts.sourcePath,
        targetHeight: safeHeight,
        targetFps: safeFps,
      });
    }
    void this.pumpQueue();
    return entry;
  }

  public cancel(contentId: string): boolean {
    const qIdx = this.queue.findIndex((q) => q.contentId === contentId);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
      this.entries.delete(contentId);
      this.saveIndex();
      return true;
    }
    if (this.currentId === contentId && this.currentProc) {
      try {
        this.currentProc.kill("SIGTERM");
      } catch {}
      const entry = this.entries.get(contentId);
      if (entry) {
        entry.status = "error";
        entry.error = "Cancelado pelo operador";
        entry.updatedAt = Date.now();
      }
      this.saveIndex();
      return true;
    }
    return false;
  }

  private async probeDuration(sourcePath: string): Promise<number> {
    return new Promise((resolve) => {
      try {
        const p = spawn(
          "ffprobe",
          ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", sourcePath],
          { stdio: ["ignore", "pipe", "ignore"] }
        );
        let out = "";
        p.stdout?.on("data", (d: Buffer) => {
          out += d.toString("utf8");
        });
        p.on("close", () => {
          const val = parseFloat(out.trim());
          resolve(Number.isFinite(val) && val > 0 ? val : 0);
        });
        p.on("error", () => resolve(0));
      } catch {
        resolve(0);
      }
    });
  }

  private async pumpQueue(): Promise<void> {
    if (this.processing) return;
    const job = this.queue.shift();
    if (!job) return;

    this.processing = true;
    this.currentId = job.contentId;
    const entry = this.entries.get(job.contentId);
    if (!entry) {
      this.processing = false;
      this.currentId = null;
      void this.pumpQueue();
      return;
    }

    entry.status = "running";
    entry.progress = 1;
    entry.error = null;
    entry.updatedAt = Date.now();
    this.saveIndex();

    const duration = await this.probeDuration(job.sourcePath);
    entry.durationSec = duration;

    const targetW = Math.round((job.targetHeight * 16) / 9 / 2) * 2;
    const targetH = Math.round(job.targetHeight / 2) * 2;
    const gop = job.targetFps * 2;
    const tmpPath = `${entry.outputPath}.tmp.mp4`;

    const args = [
      "-hide_banner",
      "-y",
      "-loglevel",
      "warning",
      "-stats",
      "-nostdin",
      "-threads",
      "1",
      "-i",
      job.sourcePath,
      "-vf",
      `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
      "-r",
      String(job.targetFps),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "22",
      "-g",
      String(gop),
      "-keyint_min",
      String(gop),
      "-sc_threshold",
      "0",
      "-threads",
      "1",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      tmpPath,
    ];

    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        this.currentProc = proc;
        let lastErr = "";

        proc.stderr?.on("data", (buf: Buffer) => {
          const text = buf.toString("utf8");
          const m = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (m && duration > 0) {
            const cur = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
            const pct = Math.max(1, Math.min(99, Math.round((cur / duration) * 100)));
            if (pct !== entry.progress) {
              entry.progress = pct;
              entry.updatedAt = Date.now();
            }
          }
          const line = text.trim().split(/\r?\n/).pop() || "";
          if (line && !/^frame=/.test(line)) lastErr = line.slice(0, 180);
        });

        proc.on("error", (err) => reject(err));
        proc.on("close", (code) => {
          this.currentProc = null;
          if (code === 0 && fs.existsSync(tmpPath)) {
            resolve();
          } else {
            reject(new Error(lastErr || `FFmpeg encerrou com código ${code}`));
          }
        });
      });

      try {
        fs.renameSync(tmpPath, entry.outputPath);
      } catch {
        fs.copyFileSync(tmpPath, entry.outputPath);
        fs.unlinkSync(tmpPath);
      }

      entry.status = "done";
      entry.progress = 100;
      entry.width = targetW;
      entry.height = targetH;
      entry.fps = job.targetFps;
      entry.updatedAt = Date.now();
      this.saveIndex();
    } catch (err: any) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      entry.status = "error";
      entry.error = err?.message || "Falha ao normalizar vídeo";
      entry.updatedAt = Date.now();
      this.saveIndex();
    } finally {
      this.currentProc = null;
      this.currentId = null;
      this.processing = false;
      void this.pumpQueue();
    }
  }
}
