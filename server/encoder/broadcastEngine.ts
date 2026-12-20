/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import { spawn, spawnSync } from "child_process";
import type { PlayoutDatabase } from "../../src/serverDb.js";
import type {
  EncoderConfigSnapshot,
  EncoderHardwareId,
  NowPlayingState,
  PlayoutConfig,
} from "../../src/types.js";
import { HtmlOverlayCompositor } from "../../src/htmlOverlayCompositor.js";
import {
  buildAudioFilterChain,
  buildVideoEncoderSpec,
  detectEncoderHardware,
  getAbrLadderSpecs,
  makeEvenDimension,
  markHardwareCodecFailed,
  resolveDimensions,
  type AudioNormMode,
  type EncoderSpeedPreset,
  type HlsAbrProfile,
  type ResolutionPresetId,
} from "./hardware.js";
import { AudienceTracker, type AudienceContext } from "./audienceTracker.js";
import type { AudienceSourceKind } from "../../src/types.js";
import {
  buildSegmentWebVtt,
  extractWebVttCues,
  inspectMediaSubtitles,
  inspectMediaSubtitlesAsync,
  pickSubtitleTargets,
  prepareBurnSubtitleFile,
  readFirstMpegTsPts90kHz,
  type PreparedBurnSubtitle,
  type SubtitleCue,
} from "./subtitles.js";

export type ProgramMode = "auto" | "playout" | "obs_live";
export type ActiveProgramSource = "playout" | "obs_live";

export interface DvrMarker {
  id: string;
  kind: "program" | "break" | "obs_live";
  title: string;
  timestamp: number;
  isoDate: string;
  durationSeconds?: number;
}

export interface BroadcastEngineDeps {
  app: express.Express;
  db: PlayoutDatabase;
  port: number;
  dataDir: string;
  uploadsDir: string;
  overlayMediaDir: string;
  injectCachedUrls: (state: any) => any;
  onProducerEarlyEof?: (sourceKey: string) => boolean;
  getPretranscodedPath?: (contentId: string | undefined, sourcePath: string) => string | null;
}

interface BurnInOverlaySpec {
  id: string;
  name: string;
  kind: "lottie" | "media" | "video";
  trigger: string;
  input: string;
  isLocal: boolean;
  ext: string;
  decoderHint: "libvpx-vp9" | "libvpx" | null;
  position: string;
  scale: number;
  opacity: number;
  loop: boolean;
  freezeOnLastFrame: boolean;
  zIndex: number;
}

export class BroadcastEngine {
  private deps: BroadcastEngineDeps;
  private hlsDir: string;
  private hlsPlaylistPath: string;
  private hlsTextDir: string;
  private fontBold: string | null = null;
  private fontRegular: string | null = null;

  private overlayCompositor = new HtmlOverlayCompositor();
  private overlayPipeTimer: { stop: () => void } | null = null;
  private manualTriggeredOverlayIds = new Map<string, number>();
  private webmDecoderCache = new Map<string, "libvpx-vp9" | "libvpx" | null>();
  private subsCacheDir: string;
  private timelineHistory: Array<{
    startMs: number;
    endMs: number | null;
    sourceKey: string;
    seekSeconds: number;
    cues: SubtitleCue[];
    ccLabel: string;
  }> = [];
  private activeSubtitleMeta: { burnLabel: string | null; ccLabel: string | null; hasCc: boolean } = {
    burnLabel: null,
    ccLabel: null,
    hasCc: false,
  };
  private dvrMarkers: DvrMarker[] = [];
  private activeLiveAlertText = "";
  private lastOverlayTextSyncAt = 0;
  private recentLogs: string[] = [];

  private audienceTracker: AudienceTracker;
  private readonly HLS_DVR_SECONDS = 60; // compact rolling buffer to save disk space
  private readonly DEFAULT_HLS_DELAY_SECONDS = 5; // default render-to-live safety delay

  private generation = 1;
  private lastRestartDurationMs = 0;
  private lastRestartAt: number | null = null;
  private streamEpochMs = Date.now();
  private warmedSourceKeys = new Set<string>();
  private preloadStatus: {
    nextSourceKey: string;
    nextTitle: string;
    warmed: boolean;
    standbyReady: boolean;
    remainingSeconds: number | null;
  } = {
    nextSourceKey: "",
    nextTitle: "",
    warmed: false,
    standbyReady: false,
    remainingSeconds: null,
  };
  private standbyProducer: {
    sourceKey: string;
    overlaySignature: string;
    useChromiumPipe: boolean;
    activeCodec: string;
    seekSeconds: number;
    title: string;
    proc: ReturnType<typeof spawn>;
    chunks: Buffer[];
    queuedBytes: number;
    ready: boolean;
    pipeTimer: { stop: () => void } | null;
    stderrHistory: string[];
    tsState: { tsRemainder: Buffer };
    spawnedAt: number;
  } | null = null;

  private broadcastState = {
    active: true,
    preset: "720p" as ResolutionPresetId,
    width: 1280,
    height: 720,
    bitrateKbps: 8000,
    targetFps: 60 as 24 | 30 | 60,
    audioKbps: 192 as 128 | 192 | 256,
    keyintSeconds: 2 as 1 | 2 | 3 | 4,
    hardware: "auto" as EncoderHardwareId,
    activeCodec: "libx264",
    speedPreset: "ultrafast" as EncoderSpeedPreset,
    audioNormMode: "dynaudnorm" as AudioNormMode,
    hlsAbrEnabled: false,
    hlsAbrProfile: "720_480" as HlsAbrProfile,
    abrFallbackActive: false,
    abrSlowTicks: 0,
    startedAt: null as number | null,
    currentSourceKey: "",
    currentOverlaySignature: "",
    usingChromiumOverlay: false,
    currentTitle: "Aguardando programação",
    fps: "0",
    bitrate: "0kbits/s",
    speed: "0x",
    lastError: null as string | null,
    playoutProc: null as ReturnType<typeof spawn> | null,
    hlsMuxerProc: null as ReturnType<typeof spawn> | null,
    restartTimer: null as ReturnType<typeof setTimeout> | null,
  };
  private useSafeSoftwareFallback = false;

  private rtmpState = {
    active: false,
    targetUrl: "",
    preset: "720p" as "480p" | "720p" | "1080p",
    startedAt: null as number | null,
    currentTitle: "",
    fps: "0",
    bitrate: "0kbits/s",
    speed: "0x",
    lastError: null as string | null,
    process: null as ReturnType<typeof spawn> | null,
  };

  private programMode: ProgramMode = "auto";
  private activeSource: ActiveProgramSource = "playout";

  private obsIngestState = {
    enabled: true,
    port: 1935,
    streamKey: "",
    autoTakeover: true,
    listening: false,
    connected: false,
    connectedAt: null as number | null,
    bitrateKbps: 0,
    bytesSinceTick: 0,
    lastDataAt: 0,
    lastError: null as string | null,
    proc: null as ReturnType<typeof spawn> | null,
    restartTimer: null as ReturnType<typeof setTimeout> | null,
    tsState: { tsRemainder: Buffer.alloc(0) },
  };

  private intervals: NodeJS.Timeout[] = [];

  constructor(deps: BroadcastEngineDeps) {
    this.deps = deps;
    this.hlsDir = path.join(deps.dataDir, "hls");
    this.hlsPlaylistPath = path.join(this.hlsDir, "stream_gen_1.m3u8");
    this.hlsTextDir = path.join(deps.dataDir, "hls_text");
    this.subsCacheDir = path.join(deps.dataDir, "subs_cache");
    this.audienceTracker = new AudienceTracker(path.join(deps.dataDir, "audience_stats.json"));
    this.initFonts();
    this.loadConfigIntoState();
  }

  private getCurrentHlsPlaylistPath(gen = this.generation): string {
    return path.join(this.hlsDir, `stream_gen_${gen}.m3u8`);
  }

  private initFonts() {
    const fontBoldCandidates = [
      "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
      "C:/Windows/Fonts/arialbd.ttf",
      "C:/Windows/Fonts/segoeuib.ttf",
    ];
    const fontRegCandidates = [
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
      "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
      "C:/Windows/Fonts/arial.ttf",
      "C:/Windows/Fonts/segoeui.ttf",
    ];
    this.fontBold = fontBoldCandidates.find((p) => fs.existsSync(p)) || null;
    this.fontRegular = fontRegCandidates.find((p) => fs.existsSync(p)) || this.fontBold;
  }

  private loadConfigIntoState() {
    const cfg = this.deps.db.getConfig();
    const cfgPatch: Partial<PlayoutConfig> = {};

    if (cfg.webTvAutoBroadcast === undefined) cfgPatch.webTvAutoBroadcast = true;
    if (!cfg.webTvPreset) cfgPatch.webTvPreset = "720p";
    if (!cfg.webTvBitrateKbps) cfgPatch.webTvBitrateKbps = 8000;
    if (!cfg.webTvFps) cfgPatch.webTvFps = 60;
    if (!cfg.webTvAudioKbps) cfgPatch.webTvAudioKbps = 192;
    if (!cfg.webTvKeyintSeconds) cfgPatch.webTvKeyintSeconds = 2;
    if (!cfg.encoderHardware) cfgPatch.encoderHardware = "auto";
    if (!cfg.encoderPreset) cfgPatch.encoderPreset = "ultrafast";
    if (cfg.rtmpIngestEnabled === undefined) cfgPatch.rtmpIngestEnabled = true;
    if (!cfg.rtmpIngestPort || cfg.rtmpIngestPort < 1024 || cfg.rtmpIngestPort > 65535) {
      cfgPatch.rtmpIngestPort = 1935;
    }
    if (!cfg.rtmpIngestKey || typeof cfg.rtmpIngestKey !== "string" || !cfg.rtmpIngestKey.trim()) {
      cfgPatch.rtmpIngestKey = crypto.randomBytes(12).toString("hex");
    }
    if (cfg.rtmpAutoTakeover === undefined) cfgPatch.rtmpAutoTakeover = true;

    if (Object.keys(cfgPatch).length > 0) {
      this.deps.db.updateConfig(cfgPatch);
    }

    const updated = this.deps.db.getConfig();
    const preset: ResolutionPresetId =
      updated.webTvPreset === "360p" ||
      updated.webTvPreset === "480p" ||
      updated.webTvPreset === "720p" ||
      updated.webTvPreset === "1080p" ||
      updated.webTvPreset === "custom"
        ? updated.webTvPreset
        : "720p";
    const dims = resolveDimensions(preset, updated.webTvWidth, updated.webTvHeight);

    if (updated.autoBroadcastOnBoot === undefined) {
      this.deps.db.updateConfig({ autoBroadcastOnBoot: true, webTvAutoBroadcast: true });
    }
    this.broadcastState.active = updated.autoBroadcastOnBoot !== false;
    this.broadcastState.preset = preset;
    this.broadcastState.width = dims.width;
    this.broadcastState.height = dims.height;
    this.broadcastState.bitrateKbps = Math.max(1000, Math.min(25000, Number(updated.webTvBitrateKbps) || 8000));
    this.broadcastState.targetFps =
      updated.webTvFps === 24 || updated.webTvFps === 30 || updated.webTvFps === 60
        ? updated.webTvFps
        : 60;
    this.broadcastState.audioKbps =
      updated.webTvAudioKbps === 128 || updated.webTvAudioKbps === 192 || updated.webTvAudioKbps === 256
        ? updated.webTvAudioKbps
        : 192;
    this.broadcastState.keyintSeconds =
      updated.webTvKeyintSeconds === 1 ||
      updated.webTvKeyintSeconds === 2 ||
      updated.webTvKeyintSeconds === 3 ||
      updated.webTvKeyintSeconds === 4
        ? updated.webTvKeyintSeconds
        : 2;
    this.broadcastState.hardware = updated.encoderHardware || "auto";
    this.broadcastState.speedPreset = updated.encoderPreset || "ultrafast";
    this.broadcastState.audioNormMode =
      updated.audioNormMode === "off" ||
      updated.audioNormMode === "dynaudnorm" ||
      updated.audioNormMode === "loudnorm_tv" ||
      updated.audioNormMode === "loudnorm_loud"
        ? updated.audioNormMode
        : "dynaudnorm";
    this.broadcastState.hlsAbrEnabled = Boolean(updated.hlsAbrEnabled);
    this.broadcastState.hlsAbrProfile =
      updated.hlsAbrProfile === "1080_720_480" ? "1080_720_480" : "720_480";
    this.broadcastState.abrFallbackActive = false;
    this.broadcastState.abrSlowTicks = 0;
    this.rtmpState.preset = (updated.rtmpPushPreset || "720p") as "480p" | "720p" | "1080p";

    this.obsIngestState.enabled = updated.rtmpIngestEnabled !== false;
    this.obsIngestState.port = Math.max(1024, Math.min(65535, Math.round(Number(updated.rtmpIngestPort) || 1935)));
    this.obsIngestState.streamKey = (updated.rtmpIngestKey || crypto.randomBytes(12).toString("hex")).trim();
    this.obsIngestState.autoTakeover = updated.rtmpAutoTakeover !== false;
  }

  public getHlsDir(): string {
    return this.hlsDir;
  }

  public getCurrentGeneration(): number {
    return this.generation;
  }

  public getSubsCacheDir(): string {
    return this.subsCacheDir;
  }

  public init() {
    this.ensureDirectories(true);
    this.registerRoutes();
    this.startWatchdogs();

    const hw = detectEncoderHardware(false);
    if (hw.ffmpegAvailable) {
      if (this.broadcastState.active) {
        this.broadcastState.startedAt = Date.now();
        this.startHlsMuxer(false);
        this.spawnPlayoutProducer();
      }
      if (this.obsIngestState.enabled) {
        this.startObsIngestListener();
      }
    }

    process.on("exit", () => this.shutdown());
  }

  public startCompositorDelayed() {
    const hw = detectEncoderHardware(false);
    if (!hw.ffmpegAvailable || !this.overlayCompositor.isAvailable()) return;
    setTimeout(() => {
      const targetCompositorFps = Math.max(2, Math.min(60, this.broadcastState.targetFps));
      void this.overlayCompositor
        .start(this.deps.port, this.broadcastState.width, this.broadcastState.height, targetCompositorFps)
        .then((ok) => {
          if (ok && this.broadcastState.active) {
            this.pushEngineLog(`Compositor HTML/CDP ativo (${this.broadcastState.width}x${this.broadcastState.height} @ ${this.overlayCompositor.getTargetFps()}fps -> FFmpeg ${this.broadcastState.targetFps}fps).`);
            this.spawnPlayoutProducer();
          }
        });
    }, 500);
  }

  private pushEngineLog(line: string) {
    const clean = (line || "").trim();
    if (!clean) return;
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    this.recentLogs.push(`[${ts}] ${clean.slice(0, 320)}`);
    if (this.recentLogs.length > 80) this.recentLogs.shift();
  }

  public isBroadcastActive(): boolean {
    return (
      this.broadcastState.active &&
      (Boolean(this.broadcastState.playoutProc) || (this.activeSource === "obs_live" && this.obsIngestState.connected))
    );
  }

  public getBroadcastPid(): number | null {
    if (this.activeSource === "obs_live" && this.obsIngestState.proc?.pid) {
      return this.obsIngestState.proc.pid;
    }
    return this.broadcastState.playoutProc?.pid || null;
  }

  public getRecentLogs(): string[] {
    return [...this.recentLogs];
  }

  public startBroadcastNow() {
    this.fastRestartEncoder({ active: true });
  }

  public stopBroadcastNow() {
    this.broadcastState.active = false;
    this.broadcastState.startedAt = null;
    this.broadcastState.fps = "0";
    this.broadcastState.bitrate = "0kbits/s";
    this.broadcastState.speed = "0x";
    this.deps.db.updateConfig({ webTvAutoBroadcast: false });
    this.killStandbyProducer();
    this.killPlayoutProducer();
    this.killHlsMuxer();
    this.pushEngineLog("Transmissão FFmpeg parada pelo operador.");
  }

  public resolveOfflineSlateImagePath(): { path: string; isCustom: boolean; filename: string } | null {
    const exts = [".png", ".jpg", ".jpeg", ".webp"];
    for (const ext of exts) {
      const customPath = path.join(this.deps.dataDir, `off_air${ext}`);
      if (fs.existsSync(customPath)) {
        return { path: customPath, isCustom: true, filename: `data/off_air${ext}` };
      }
    }
    const publicAssetsDir = path.join(process.cwd(), "public", "assets");
    for (const ext of exts) {
      const defaultPath = path.join(publicAssetsDir, `off_air${ext}`);
      if (fs.existsSync(defaultPath)) {
        return { path: defaultPath, isCustom: false, filename: `public/assets/off_air${ext}` };
      }
    }
    return null;
  }

  public shutdown() {
    for (const timer of this.intervals) clearInterval(timer);
    this.intervals = [];
    this.audienceTracker.flush();
    void this.overlayCompositor.stop();
    this.killObsIngestProcess();
    this.killStandbyProducer();
    this.killPlayoutProducer();
    this.killHlsMuxer();
    this.killRtmpProcess();
  }

  public isUsingChromiumOverlay(): boolean {
    if (!this.overlayCompositor.isActive()) return false;
    const status = this.overlayCompositor.getStatus();
    return status.width === this.broadcastState.width && status.height === this.broadcastState.height;
  }

  public triggerManualOverlay(id: string, durationSeconds: number) {
    this.manualTriggeredOverlayIds.set(id, Date.now() + durationSeconds * 1000);
    if (!this.broadcastState.active) return;
    if (this.isUsingChromiumOverlay()) {
      this.pushEngineLog(`[Overlay] Lottie/chamada (${id}) disparado ao vivo sem reiniciar o vídeo.`);
      return;
    }
    this.spawnPlayoutProducer();
  }

  public deleteManualTrigger(id: string) {
    this.manualTriggeredOverlayIds.delete(id);
  }

  public isOverlayTriggered(o: any, np: NowPlayingState, nowMs = Date.now()): boolean {
    return this.isOverlayTriggeredNow(o, np, nowMs);
  }

  public invalidateWebmDecoderCache(filePath: string) {
    this.webmDecoderCache.delete(filePath);
  }

  public refreshProducerNow() {
    if (!this.broadcastState.active) return;
    if (this.isUsingChromiumOverlay()) {
      this.pushEngineLog("[Overlay] Compositor HTML/CDP 60fps ativo — atualização aplicada ao vivo sem reiniciar o vídeo.");
      return;
    }
    this.spawnPlayoutProducer();
  }

  public notifyPlayoutTransition() {
    if (!this.broadcastState.active || this.activeSource === "obs_live") return;
    const source = this.getActiveMediaInputForFfmpeg();
    if (source.sourceKey !== this.broadcastState.currentSourceKey || !this.broadcastState.playoutProc) {
      this.spawnPlayoutProducer();
    }
  }

  public getSyncFlags() {
    return {
      rtmpActive: this.rtmpState.active,
      webTvActive: this.broadcastState.active,
      generation: this.generation,
      programMode: this.programMode,
      activeSource: this.activeSource,
      obsIngestConnected: this.obsIngestState.connected,
    };
  }

  public getManualTriggeredOverlayIds(): string[] {
    this.pruneExpiredManualTriggers();
    return Array.from(this.manualTriggeredOverlayIds.keys());
  }

  public getManualTriggeredExpiry(id: string): number {
    return this.manualTriggeredOverlayIds.get(id) || 0;
  }

  public getLiveAlertText(): string {
    return this.activeLiveAlertText;
  }

  public getHlsDelaySeconds(): number {
    const raw = this.deps.db.getConfig().hlsDelaySeconds;
    if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) {
      return this.DEFAULT_HLS_DELAY_SECONDS;
    }
    return Math.max(0, Math.min(30, Math.round(Number(raw))));
  }

  public getHlsListSize(): number {
    const segTime = Math.max(1, this.broadcastState.keyintSeconds);
    const delaySegs = Math.ceil(this.getHlsDelaySeconds() / segTime);
    return Math.max(15, Math.round(this.HLS_DVR_SECONDS / segTime) + delaySegs + 2);
  }

  public async captureChromiumPngFromUrl(targetUrl: string, width = 1280, height = 720): Promise<Buffer | null> {
    return this.overlayCompositor.captureOneShotUrl(targetUrl, width, height);
  }

  private ensureDirectories(clearHlsOnBoot = false) {
    try {
      if (!fs.existsSync(this.hlsDir)) fs.mkdirSync(this.hlsDir, { recursive: true });
      if (!fs.existsSync(this.hlsTextDir)) fs.mkdirSync(this.hlsTextDir, { recursive: true });
      if (!fs.existsSync(this.subsCacheDir)) fs.mkdirSync(this.subsCacheDir, { recursive: true });
      if (clearHlsOnBoot) this.clearHlsDirectory();
    } catch {
      // ignore
    }
  }

  private clearHlsDirectory(preserveGeneration?: number) {
    try {
      if (!fs.existsSync(this.hlsDir)) fs.mkdirSync(this.hlsDir, { recursive: true });
      const keepPrefix = preserveGeneration ? `seg_${preserveGeneration}_` : null;
      const keepAbrPrefix = preserveGeneration ? `abr_${preserveGeneration}_` : null;
      const keepPlaylist = preserveGeneration ? `stream_gen_${preserveGeneration}.m3u8` : null;
      for (const file of fs.readdirSync(this.hlsDir)) {
        if (file.endsWith(".ts") || file.endsWith(".m3u8") || file.endsWith(".tmp")) {
          if (
            keepPrefix &&
            (file.startsWith(keepPrefix) ||
              (keepAbrPrefix && file.startsWith(keepAbrPrefix)) ||
              file === keepPlaylist)
          ) {
            continue;
          }
          try {
            fs.unlinkSync(path.join(this.hlsDir, file));
          } catch {}
        }
      }
    } catch {}
  }

  private recordDvrMarker(kind: DvrMarker["kind"], title: string, durationSeconds?: number) {
    const now = Date.now();
    const last = this.dvrMarkers[this.dvrMarkers.length - 1];
    if (last && last.kind === kind && last.title === title && now - last.timestamp < 5000) {
      return;
    }
    this.dvrMarkers.push({
      id: `mk_${now}_${crypto.randomBytes(3).toString("hex")}`,
      kind,
      title: (
        title ||
        (kind === "break" ? "Intervalo" : kind === "obs_live" ? "OBS Studio ao vivo" : "Programação")
      ).slice(0, 80),
      timestamp: now,
      isoDate: new Date(now).toISOString(),
      durationSeconds,
    });
    const cutoff = now - (this.HLS_DVR_SECONDS + 120) * 1000;
    while (this.dvrMarkers.length > 0 && (this.dvrMarkers[0].timestamp < cutoff || this.dvrMarkers.length > 40)) {
      this.dvrMarkers.shift();
    }
  }

  private escapeFfmpegFilterPath(filePath: string): string {
    return filePath
      .replace(/\\/g, "/")
      .replace(/:/g, "\\:")
      .replace(/'/g, "\\'");
  }

  private writeOverlayTextFile(filename: string, content: string) {
    try {
      const target = path.join(this.hlsTextDir, filename);
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, content, "utf8");
      fs.renameSync(tmp, target);
    } catch {
      // ignore transient lock
    }
  }

  private syncOverlayTextFiles(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - this.lastOverlayTextSyncAt < 900) return;
    this.lastOverlayTextSyncAt = nowMs;

    const cfg = this.deps.db.getConfig();
    const np = this.deps.db.getNowPlaying();
    const isBreak = Boolean(np.isBreakActive);
    const activeItem = isBreak ? np.currentBreakAsset : np.currentContent;
    const nextItem = np.nextContent;
    const timeStr = new Date(nowMs).toLocaleTimeString("pt-BR", { hour12: false });

    const stationText = (cfg.stationName || "FPlayout").trim();
    const clockText = timeStr;
    const nowText = np.emergencyActive
      ? "FORA DO AR"
      : activeItem?.title
        ? `${isBreak ? "INTERVALO" : "NO AR"}: ${activeItem.title.slice(0, 64)}`
        : "AGUARDANDO PROGRAMAÇÃO";
    const nextText = !np.emergencyActive && nextItem?.title
      ? `A SEGUIR: ${nextItem.title.slice(0, 64)}`
      : "";
    const alertText = this.activeLiveAlertText ? `AVISO: ${this.activeLiveAlertText}` : "";
    const slateTitleText = np.emergencyActive
      ? "SINAL TEMPORARIAMENTE FORA DO AR"
      : stationText.toUpperCase();
    const slateSubText = np.emergencyActive
      ? (cfg.emergencyText || "AGUARDE O RETORNO DA PROGRAMAÇÃO")
      : "Adicione vídeos na fila para iniciar a transmissão";

    this.writeOverlayTextFile("station.txt", stationText);
    this.writeOverlayTextFile("clock.txt", clockText);
    this.writeOverlayTextFile("now.txt", nowText);
    this.writeOverlayTextFile("next.txt", nextText);
    this.writeOverlayTextFile("alert.txt", alertText);
    this.writeOverlayTextFile("slate_title.txt", slateTitleText);
    this.writeOverlayTextFile("slate_sub.txt", slateSubText);
  }

  private getAbrVariantPlaylistPath(variantIdx: number, gen = this.generation): string {
    return path.join(this.hlsDir, `abr_${gen}_v${variantIdx}.m3u8`);
  }

  private isAbrCurrentlyActive(): boolean {
    return this.broadcastState.hlsAbrEnabled && !this.broadcastState.abrFallbackActive;
  }

  private getPlayableHlsSegments(playlistPathOverride?: string): {
    headerLines: string[];
    playableEntries: Array<{ meta: string[]; file: string; duration: number; programDateMs: number | null }>;
  } | null {
    const playlistPath =
      playlistPathOverride ||
      (this.isAbrCurrentlyActive()
        ? this.getAbrVariantPlaylistPath(0, this.generation)
        : this.getCurrentHlsPlaylistPath(this.generation));
    if (!fs.existsSync(playlistPath)) return null;
    const raw = fs.readFileSync(playlistPath, "utf8");
    if (!raw.includes(".ts")) return null;

    const lines = raw.split(/\r?\n/);
    const headerLines: string[] = [];
    const segmentEntries: Array<{ meta: string[]; file: string; duration: number; programDateMs: number | null }> = [];
    let pendingMeta: string[] = [];
    let pendingDuration = Math.max(1, this.broadcastState.keyintSeconds);
    let pendingDateMs: number | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith("#EXTINF:")) {
        const match = line.match(/^#EXTINF:([\d.]+)/);
        pendingDuration = match ? Math.max(0.2, parseFloat(match[1])) : Math.max(1, this.broadcastState.keyintSeconds);
        pendingMeta.push(line);
      } else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
        const iso = line.slice("#EXT-X-PROGRAM-DATE-TIME:".length).trim();
        const parsed = Date.parse(iso);
        if (!Number.isNaN(parsed)) pendingDateMs = parsed;
        pendingMeta.push(line);
      } else if (line.endsWith(".ts")) {
        const segExists = fs.existsSync(path.join(this.hlsDir, line));
        if (segExists) {
          segmentEntries.push({
            meta: pendingMeta,
            file: line,
            duration: pendingDuration,
            programDateMs: pendingDateMs,
          });
        }
        pendingMeta = [];
        pendingDuration = Math.max(1, this.broadcastState.keyintSeconds);
        pendingDateMs = null;
      } else if (segmentEntries.length === 0) {
        headerLines.push(line);
      } else if (line !== "#EXT-X-ENDLIST") {
        pendingMeta.push(line);
      }
    }

    if (segmentEntries.length === 0) return null;

    // Hold back newest segment(s) totaling at least hlsDelaySeconds (default 5s)
    // so every exposed segment is fully flushed and players never stall on the live edge.
    const delaySeconds = this.getHlsDelaySeconds();
    let playableEntries = segmentEntries;
    if (delaySeconds > 0) {
      let heldDuration = 0;
      let cutoff = segmentEntries.length;
      while (cutoff > 0 && heldDuration < delaySeconds) {
        cutoff -= 1;
        heldDuration += segmentEntries[cutoff].duration;
      }
      if (cutoff <= 0) {
        return null;
      }
      playableEntries = segmentEntries.slice(0, cutoff);
    }

    return { headerLines, playableEntries };
  }

  private buildAnnotatedHlsPlaylist(playlistPathOverride?: string): string | null {
    const parsed = this.getPlayableHlsSegments(playlistPathOverride);
    if (!parsed) return null;
    const { headerLines, playableEntries } = parsed;

    const out: string[] = [];
    const insertedMarkerIds = new Set<string>();
    let hasStartTag = headerLines.some((l) => l.startsWith("#EXT-X-START:"));
    let activeBreakOpen = false;
    const segMsWindow = Math.max(2000, this.broadcastState.keyintSeconds * 1000);

    for (const h of headerLines) {
      out.push(h);
      if (h === "#EXTM3U" && !hasStartTag) {
        out.push(`#EXT-X-START:TIME-OFFSET=-${Math.max(4, this.broadcastState.keyintSeconds * 2)},PRECISE=NO`);
        hasStartTag = true;
      }
    }

    for (const entry of playableEntries) {
      for (const mLine of entry.meta) {
        out.push(mLine);
        if (mLine.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
          const segIso = mLine.slice("#EXT-X-PROGRAM-DATE-TIME:".length).trim();
          const segMs = Date.parse(segIso);
          if (!Number.isNaN(segMs)) {
            for (const marker of this.dvrMarkers) {
              if (insertedMarkerIds.has(marker.id)) continue;
              if (marker.timestamp <= segMs + segMsWindow && marker.timestamp >= segMs - segMsWindow * 1.5) {
                insertedMarkerIds.add(marker.id);
                const safeTitle = marker.title.replace(/"/g, "'");
                out.push(
                  `#EXT-X-DATERANGE:ID="${marker.id}",START-DATE="${segIso}",CLASS="fplayout-marker",X-FPLAYOUT-KIND="${marker.kind}",X-FPLAYOUT-TITLE="${safeTitle}"`
                );
                if (marker.kind === "break") {
                  activeBreakOpen = true;
                  out.push(`#EXT-X-CUE-OUT:DURATION=${marker.durationSeconds || 60}`);
                } else if (activeBreakOpen) {
                  activeBreakOpen = false;
                  out.push("#EXT-X-CUE-IN");
                }
              }
            }
          }
        }
      }
      out.push(entry.file);
    }

    return out.join("\n") + "\n";
  }

  private buildHlsMasterPlaylist(querySuffix: string): string | null {
    const cfg = this.deps.db.getConfig();
    const q = querySuffix || "";
    const includeCc = cfg.subtitlesCcInM3u8 !== false;

    if (this.isAbrCurrentlyActive()) {
      const ladder = getAbrLadderSpecs(this.broadcastState.hlsAbrProfile);
      const readyVariants = ladder.filter((v) =>
        Boolean(this.getPlayableHlsSegments(this.getAbrVariantPlaylistPath(v.index, this.generation)))
      );
      if (readyVariants.length > 0) {
        const lines: string[] = [
          "#EXTM3U",
          "#EXT-X-VERSION:3",
          "#EXT-X-INDEPENDENT-SEGMENTS",
        ];
        if (includeCc) {
          lines.push(
            `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="cc",NAME="Closed Captions (CC)",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,LANGUAGE="pt",URI="/live/hls/cc.m3u8${q}"`
          );
        }
        const ccAttr = includeCc ? `,SUBTITLES="cc"` : "";
        for (const v of readyVariants) {
          const bw = Math.round((v.bitrateKbps + v.audioKbps) * 1000 * 1.15);
          lines.push(
            `#EXT-X-STREAM-INF:BANDWIDTH=${bw},RESOLUTION=${v.width}x${v.height},FRAME-RATE=${this.broadcastState.targetFps}.000,NAME="${v.id}"${ccAttr}`
          );
          lines.push(`/live/hls/abr_v${v.index}.m3u8${q}`);
        }
        lines.push("");
        return lines.join("\n");
      }
      return null;
    }

    const mediaPlaylist = this.buildAnnotatedHlsPlaylist();
    if (!mediaPlaylist) return null;

    if (!includeCc) {
      return mediaPlaylist;
    }

    const bandwidthBps = Math.max(
      400000,
      Math.round((this.broadcastState.bitrateKbps + this.broadcastState.audioKbps) * 1000 * 1.15)
    );
    const resolution = `${this.broadcastState.width}x${this.broadcastState.height}`;

    return [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-INDEPENDENT-SEGMENTS",
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="cc",NAME="Closed Captions (CC)",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,LANGUAGE="pt",URI="/live/hls/cc.m3u8${q}"`,
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidthBps},RESOLUTION=${resolution},FRAME-RATE=${this.broadcastState.targetFps}.000,SUBTITLES="cc"`,
      `/live/hls/video.m3u8${q}`,
      "",
    ].join("\n");
  }

  private buildCcSubtitlePlaylist(querySuffix: string): string | null {
    const parsed = this.getPlayableHlsSegments();
    if (!parsed) return null;
    const { headerLines, playableEntries } = parsed;

    const out: string[] = [];
    for (const h of headerLines) {
      if (
        h.startsWith("#EXTM3U") ||
        h.startsWith("#EXT-X-VERSION:") ||
        h.startsWith("#EXT-X-TARGETDURATION:") ||
        h.startsWith("#EXT-X-MEDIA-SEQUENCE:") ||
        h.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")
      ) {
        out.push(h);
      }
    }
    if (!out.some((l) => l.startsWith("#EXTM3U"))) out.unshift("#EXTM3U");

    const q = querySuffix || "";
    for (const entry of playableEntries) {
      for (const mLine of entry.meta) {
        if (
          mLine.startsWith("#EXT-X-DISCONTINUITY") ||
          mLine.startsWith("#EXT-X-PROGRAM-DATE-TIME:") ||
          mLine.startsWith("#EXTINF:")
        ) {
          out.push(mLine);
        }
      }
      const vttName = `cc_seg_${entry.file.replace(/\.ts$/i, ".vtt")}${q}`;
      out.push(vttName);
    }

    return out.join("\n") + "\n";
  }

  private buildCcSegmentPayload(segNameRaw: string): string {
    const safeBase = path.basename(segNameRaw).replace(/\.vtt$/i, ".ts");
    const tsPath = path.join(this.hlsDir, safeBase);
    const pts90kHz = fs.existsSync(tsPath) ? readFirstMpegTsPts90kHz(tsPath) : 0;

    const parsed = this.getPlayableHlsSegments();
    const matchedSeg = parsed?.playableEntries.find((e) => e.file === safeBase);
    const segDuration = matchedSeg?.duration || Math.max(1, this.broadcastState.keyintSeconds);

    let segWallMs = matchedSeg?.programDateMs || null;
    if (!segWallMs && fs.existsSync(tsPath)) {
      try {
        segWallMs = fs.statSync(tsPath).mtimeMs - segDuration * 1000;
      } catch {}
    }

    const refMs = segWallMs ? segWallMs + segDuration * 500 : Date.now();
    let timelineEntry = this.timelineHistory[this.timelineHistory.length - 1] || null;
    for (let i = this.timelineHistory.length - 1; i >= 0; i--) {
      const candidate = this.timelineHistory[i];
      if (refMs >= candidate.startMs && (candidate.endMs === null || refMs <= candidate.endMs + 2500)) {
        timelineEntry = candidate;
        break;
      }
    }

    if (!timelineEntry || timelineEntry.cues.length === 0) {
      return buildSegmentWebVtt([], 0, segDuration, pts90kHz);
    }

    const wallStartForMedia = segWallMs ?? timelineEntry.startMs;
    const segStartMediaSec =
      timelineEntry.seekSeconds + Math.max(0, (wallStartForMedia - timelineEntry.startMs) / 1000);
    return buildSegmentWebVtt(timelineEntry.cues, segStartMediaSec, segDuration, pts90kHz);
  }

  private maskRtmpUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2) {
        const key = parts[parts.length - 1];
        const masked = key.length > 6 ? `${key.slice(0, 3)}••••${key.slice(-3)}` : "••••";
        parts[parts.length - 1] = masked;
        return `${parsed.protocol}//${parsed.host}/${parts.join("/")}`;
      }
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    } catch {
      return rawUrl ? "rtmp://••••" : "";
    }
  }

  private sanitizeSecretText(text: string): string {
    if (!text) return "";
    let out = text;
    if (this.obsIngestState.streamKey && this.obsIngestState.streamKey.length >= 4) {
      out = out.split(this.obsIngestState.streamKey).join("••••");
    }
    return out;
  }

  private resolveDesiredProgramSource(): ActiveProgramSource {
    if (this.programMode === "playout") return "playout";
    if (this.programMode === "obs_live") {
      return this.obsIngestState.connected ? "obs_live" : "playout";
    }
    if (this.obsIngestState.autoTakeover && this.obsIngestState.connected) {
      return "obs_live";
    }
    return "playout";
  }

  private getAudienceContext(): AudienceContext {
    if (!this.broadcastState.active) {
      return { programTitle: "Transmissão parada", source: "offline" };
    }
    if (this.activeSource === "obs_live" && this.obsIngestState.connected) {
      return { programTitle: "OBS Studio ao vivo", source: "obs_live" };
    }
    const np = this.deps.db.getNowPlaying();
    if (np.emergencyActive) {
      return { programTitle: "Fora do ar", source: "offline" };
    }
    if (np.isBreakActive) {
      return {
        programTitle: np.currentBreakAsset?.title || "Intervalo comercial",
        source: "break",
      };
    }
    const title = np.currentContent?.title || this.broadcastState.currentTitle || "Aguardando programação";
    const source: AudienceSourceKind = np.currentContent ? "playout" : "offline";
    return { programTitle: title, source };
  }

  private isValidRtmpDestination(urlStr: string): boolean {
    if (!urlStr || typeof urlStr !== "string") return false;
    const trimmed = urlStr.trim();
    if (trimmed.length > 512) return false;
    if (!/^rtmps?:\/\/[^\s"'`;|&$<>]+$/i.test(trimmed)) return false;
    try {
      const u = new URL(trimmed);
      return (u.protocol === "rtmp:" || u.protocol === "rtmps:") && !!u.hostname;
    } catch {
      return false;
    }
  }

  private resolveMediaItemForFfmpeg(
    activeItem: {
      id?: string;
      title?: string;
      url?: string;
      subtitleUrl?: string;
      subtitleCcUrl?: string;
      subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
    } | null | undefined,
    seekSeconds: number
  ): {
    input: string | null;
    isLocal: boolean;
    seekSeconds: number;
    title: string;
    sourceKey: string;
    isEmergency: boolean;
    subtitleUrl?: string;
    subtitleCcUrl?: string;
    subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
  } {
    if (!activeItem || !activeItem.url) {
      return {
        input: null,
        isLocal: false,
        seekSeconds: 0,
        title: "Aguardando programação",
        sourceKey: "idle",
        isEmergency: false,
      };
    }

    const rawUrl = activeItem.url.trim();
    let localPath: string | null = null;

    if (rawUrl.includes("/api/media/stream-local?path=")) {
      try {
        const parsed = new URL(rawUrl, `http://127.0.0.1:${this.deps.port}`);
        const p = parsed.searchParams.get("path");
        if (p && fs.existsSync(p)) localPath = p;
      } catch {}
    } else if (rawUrl.startsWith("/uploads/")) {
      const candidate = path.join(this.deps.dataDir, rawUrl.replace(/^\//, ""));
      if (fs.existsSync(candidate)) localPath = candidate;
    } else if (
      rawUrl.startsWith(`http://localhost:${this.deps.port}/uploads/`) ||
      rawUrl.startsWith(`http://127.0.0.1:${this.deps.port}/uploads/`)
    ) {
      const rel = rawUrl.replace(/^http:\/\/(localhost|127\.0\.0\.1):\d+/, "");
      const candidate = path.join(this.deps.dataDir, rel.replace(/^\//, ""));
      if (fs.existsSync(candidate)) localPath = candidate;
    } else if (!/^https?:\/\//i.test(rawUrl) && fs.existsSync(rawUrl)) {
      localPath = rawUrl;
    }

    if (localPath) {
      const pretranscoded = this.deps.getPretranscodedPath?.(activeItem.id, localPath);
      const effectivePath = pretranscoded && fs.existsSync(pretranscoded) ? pretranscoded : localPath;
      return {
        input: effectivePath,
        isLocal: true,
        seekSeconds: Math.max(0, Math.floor(seekSeconds)),
        title: activeItem.title || "Sem título",
        sourceKey: `local:${activeItem.id || "item"}:${effectivePath}`,
        isEmergency: false,
        subtitleUrl: activeItem.subtitleUrl,
        subtitleCcUrl: activeItem.subtitleCcUrl,
        subtitleMode: activeItem.subtitleMode,
      };
    }

    if (/^https?:\/\//i.test(rawUrl)) {
      const resolvedUrl = rawUrl
        .replace(/^http:\/\/localhost:3000/i, `http://127.0.0.1:${this.deps.port}`)
        .replace(/^http:\/\/127\.0\.0\.1:3000/i, `http://127.0.0.1:${this.deps.port}`);
      return {
        input: resolvedUrl,
        isLocal: false,
        seekSeconds: Math.max(0, Math.floor(seekSeconds)),
        title: activeItem.title || "Sem título",
        sourceKey: `url:${activeItem.id || "item"}:${resolvedUrl}`,
        isEmergency: false,
        subtitleUrl: activeItem.subtitleUrl,
        subtitleCcUrl: activeItem.subtitleCcUrl,
        subtitleMode: activeItem.subtitleMode,
      };
    }

    return {
      input: null,
      isLocal: false,
      seekSeconds: 0,
      title: activeItem.title || "Aguardando programação",
      sourceKey: "idle",
      isEmergency: false,
    };
  }

  private resolveSubtitleForSource(source: {
    input: string | null;
    isLocal: boolean;
    seekSeconds: number;
    subtitleUrl?: string;
    subtitleCcUrl?: string;
    subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
  }): {
    burnSubtitle: PreparedBurnSubtitle | null;
    ccCues: SubtitleCue[];
    ccLabel: string | null;
  } {
    if (!source.input) {
      return { burnSubtitle: null, ccCues: [], ccLabel: null };
    }
    const cfg = this.deps.db.getConfig();
    const report = inspectMediaSubtitles(source.input, source.isLocal);
    const targets = pickSubtitleTargets(report, {
      mode: source.subtitleMode || "auto",
      burnForced: cfg.subtitlesBurnForced !== false,
      burnAllDialogue: Boolean(cfg.subtitlesBurnAllDialogue),
      ccInM3u8: cfg.subtitlesCcInM3u8 !== false,
      preferredLang: cfg.subtitlesPreferredLang || "por,pt,pob,pt-br",
      externalBurnUrl: source.subtitleUrl,
      externalCcUrl: source.subtitleCcUrl,
    });

    const burnSubtitle = targets.burnTrack
      ? prepareBurnSubtitleFile(
          this.subsCacheDir,
          source.input,
          source.isLocal,
          targets.burnTrack,
          source.seekSeconds,
          cfg.subtitlesFontSize || 22
        )
      : null;

    const ccCues = targets.ccTrack
      ? extractWebVttCues(source.input, source.isLocal, targets.ccTrack)
      : [];

    return {
      burnSubtitle,
      ccCues,
      ccLabel: targets.ccTrack ? targets.ccTrack.label : null,
    };
  }

  private pushTimelineSegment(
    sourceKey: string,
    seekSeconds: number,
    cues: SubtitleCue[],
    ccLabel: string | null
  ) {
    const nowMs = Date.now();
    const last = this.timelineHistory[this.timelineHistory.length - 1];
    if (last && last.endMs === null) {
      last.endMs = nowMs;
    }
    this.timelineHistory.push({
      startMs: nowMs,
      endMs: null,
      sourceKey,
      seekSeconds,
      cues,
      ccLabel: ccLabel || "",
    });
    const cutoff = nowMs - (this.HLS_DVR_SECONDS + 180) * 1000;
    while (this.timelineHistory.length > 1 && (this.timelineHistory[0].endMs ?? nowMs) < cutoff) {
      this.timelineHistory.shift();
    }
  }

  private getActiveMediaInputForFfmpeg(): {
    input: string | null;
    isLocal: boolean;
    seekSeconds: number;
    title: string;
    sourceKey: string;
    isEmergency: boolean;
    subtitleUrl?: string;
    subtitleCcUrl?: string;
    subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
  } {
    const injected = this.deps.injectCachedUrls(this.deps.db.getNowPlaying());
    if (injected.emergencyActive) {
      return {
        input: null,
        isLocal: false,
        seekSeconds: 0,
        title: "Sinal de espera",
        sourceKey: "emergency",
        isEmergency: true,
      };
    }

    const activeItem = injected.isBreakActive ? injected.currentBreakAsset : injected.currentContent;
    const seekSeconds = injected.isBreakActive ? injected.breakElapsedSeconds || 0 : injected.elapsedSeconds || 0;
    return this.resolveMediaItemForFfmpeg(activeItem, seekSeconds);
  }

  private getUpcomingMediaInputForFfmpeg(): {
    source: {
      input: string | null;
      isLocal: boolean;
      seekSeconds: number;
      title: string;
      sourceKey: string;
      isEmergency: boolean;
    } | null;
    remainingSeconds: number | null;
  } {
    const injected = this.deps.injectCachedUrls(this.deps.db.getNowPlaying());
    if (injected.emergencyActive) {
      return { source: null, remainingSeconds: null };
    }

    if (injected.isBreakActive && injected.currentBreakAsset) {
      const dur = Number(injected.currentBreakAsset.duration || 0);
      const elapsed = Number(injected.breakElapsedSeconds || 0);
      const remaining = dur > 0 ? Math.max(0, dur - elapsed) : null;

      if (Array.isArray(injected.breakQueue) && injected.breakQueue.length > 0) {
        return {
          source: this.resolveMediaItemForFfmpeg(injected.breakQueue[0], 0),
          remainingSeconds: remaining,
        };
      }
      if (injected.currentContent && !String(injected.currentContent.id || "").startsWith("c-break-")) {
        return {
          source: this.resolveMediaItemForFfmpeg(injected.currentContent, Number(injected.elapsedSeconds || 0)),
          remainingSeconds: remaining,
        };
      }
      if (injected.nextContent) {
        const schedules = this.deps.db.getSchedules();
        const curIdx = injected.currentScheduleItemId
          ? schedules.findIndex((s) => s.id === injected.currentScheduleItemId)
          : -1;
        const nextSched = curIdx >= 0 && schedules.length > 0 ? schedules[(curIdx + 1) % schedules.length] : null;
        return {
          source: this.resolveMediaItemForFfmpeg(injected.nextContent, nextSched?.segmentStart || 0),
          remainingSeconds: remaining,
        };
      }
      return { source: null, remainingSeconds: remaining };
    }

    if (injected.currentContent) {
      const endSec =
        injected.currentSegmentEnd !== undefined
          ? Number(injected.currentSegmentEnd)
          : Number(injected.currentContent.duration || 0);
      const elapsed = Number(injected.elapsedSeconds || 0);
      const remaining = endSec > 0 ? Math.max(0, endSec - elapsed) : null;

      if (injected.nextContent) {
        const schedules = this.deps.db.getSchedules();
        const curIdx = injected.currentScheduleItemId
          ? schedules.findIndex((s) => s.id === injected.currentScheduleItemId)
          : -1;
        const nextSched = curIdx >= 0 && schedules.length > 0 ? schedules[(curIdx + 1) % schedules.length] : null;
        return {
          source: this.resolveMediaItemForFfmpeg(injected.nextContent, nextSched?.segmentStart || 0),
          remainingSeconds: remaining,
        };
      }
      return { source: null, remainingSeconds: remaining };
    }

    return { source: null, remainingSeconds: null };
  }

  private buildLiveOverlayFilters(height: number, isSlate: boolean, skipAlert = false): string[] {
    if (!this.fontBold) return [];
    this.syncOverlayTextFiles(true);

    const fontBold = this.escapeFfmpegFilterPath(this.fontBold);
    const fontReg = this.escapeFfmpegFilterPath(this.fontRegular || this.fontBold);
    const s = Math.max(0.6, height / 720);
    const filters: string[] = [];

    const stationPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "station.txt"));
    const clockPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "clock.txt"));
    const nowPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "now.txt"));
    const nextPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "next.txt"));
    const alertPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "alert.txt"));
    const slateTitlePath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "slate_title.txt"));
    const slateSubPath = this.escapeFfmpegFilterPath(path.join(this.hlsTextDir, "slate_sub.txt"));

    filters.push(
      `drawtext=fontfile='${fontBold}':textfile='${stationPath}':reload=1:expansion=none:fontcolor=white@0.95:fontsize=${Math.round(18 * s)}:x=w-tw-${Math.round(28 * s)}:y=${Math.round(22 * s)}:box=1:boxcolor=0x0d0f12@0.72:boxborderw=${Math.round(8 * s)}`
    );
    filters.push(
      `drawtext=fontfile='${fontReg}':textfile='${clockPath}':reload=1:expansion=none:fontcolor=0xe2e8f0@0.92:fontsize=${Math.round(14 * s)}:x=w-tw-${Math.round(28 * s)}:y=${Math.round(52 * s)}:box=1:boxcolor=0x0d0f12@0.65:boxborderw=${Math.round(5 * s)}`
    );

    if (isSlate) {
      filters.push(
        `drawtext=fontfile='${fontBold}':textfile='${slateTitlePath}':reload=1:expansion=none:fontcolor=white@0.95:fontsize=${Math.round(30 * s)}:x=(w-tw)/2:y=(h/2)-${Math.round(26 * s)}`
      );
      filters.push(
        `drawtext=fontfile='${fontReg}':textfile='${slateSubPath}':reload=1:expansion=none:fontcolor=0x94a3b8@0.92:fontsize=${Math.round(16 * s)}:x=(w-tw)/2:y=(h/2)+${Math.round(18 * s)}`
      );
    } else {
      filters.push(
        `drawtext=fontfile='${fontBold}':textfile='${nowPath}':reload=1:expansion=none:fontcolor=white@0.98:fontsize=${Math.round(18 * s)}:x=${Math.round(28 * s)}:y=h-${Math.round(88 * s)}:box=1:boxcolor=0x0d0f12@0.78:boxborderw=${Math.round(8 * s)}`
      );
      filters.push(
        `drawtext=fontfile='${fontReg}':textfile='${nextPath}':reload=1:expansion=none:fontcolor=0xcbd5e1@0.92:fontsize=${Math.round(14 * s)}:x=${Math.round(28 * s)}:y=h-${Math.round(56 * s)}:box=1:boxcolor=0x0d0f12@0.68:boxborderw=${Math.round(6 * s)}`
      );
    }

    if (!skipAlert) {
      filters.push(
        `drawtext=fontfile='${fontBold}':textfile='${alertPath}':reload=1:expansion=none:fontcolor=0xfef3c7@0.98:fontsize=${Math.round(16 * s)}:x=(w-tw)/2:y=h-${Math.round(30 * s)}:box=1:boxcolor=0x78350f@0.88:boxborderw=${Math.round(7 * s)}`
      );
    }

    return filters;
  }

  private resolveOverlayLocalPath(rawUrl?: string): { input: string; isLocal: boolean; ext: string } | null {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    let trimmed = rawUrl.trim();
    if (!trimmed || trimmed.includes("\0")) return null;

    const ALLOWED_MEDIA_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".webm", ".mp4", ".mov"]);

    if (trimmed.includes("/api/media/stream-local?path=")) {
      try {
        const parsed = new URL(trimmed, `http://127.0.0.1:${this.deps.port}`);
        const localParam = parsed.searchParams.get("path") || "";
        if (localParam && !localParam.includes("\0")) {
          const ext = path.extname(localParam).toLowerCase();
          if (ALLOWED_MEDIA_EXTS.has(ext) && fs.existsSync(localParam) && fs.statSync(localParam).isFile()) {
            return { input: localParam, isLocal: true, ext };
          }
        }
      } catch {}
      return null;
    }

    if (/^file:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        trimmed = decodeURIComponent(u.pathname);
        if (/^\/[a-zA-Z]:/.test(trimmed)) trimmed = trimmed.slice(1);
      } catch {
        trimmed = trimmed.replace(/^file:\/\/+/i, "");
      }
    }

    const cleanRelative = trimmed.replace(/^http:\/\/(localhost|127\.0\.0\.1):\d+/i, "");
    if (cleanRelative.startsWith("/overlay-media/")) {
      const relFile = cleanRelative.slice("/overlay-media/".length);
      const candidate = path.resolve(this.deps.overlayMediaDir, relFile);
      const allowedRoot = path.resolve(this.deps.overlayMediaDir) + path.sep;
      if (candidate.startsWith(allowedRoot) && fs.existsSync(candidate)) {
        return {
          input: candidate,
          isLocal: true,
          ext: path.extname(candidate).toLowerCase(),
        };
      }
      return null;
    }

    if (cleanRelative.startsWith("/uploads/")) {
      const relFile = cleanRelative.slice("/uploads/".length);
      const candidate = path.resolve(this.deps.uploadsDir, relFile);
      const allowedRoot = path.resolve(this.deps.uploadsDir) + path.sep;
      if (candidate.startsWith(allowedRoot) && fs.existsSync(candidate)) {
        return {
          input: candidate,
          isLocal: true,
          ext: path.extname(candidate).toLowerCase(),
        };
      }
      return null;
    }

    if (/^https?:\/\//i.test(trimmed) && !/[\s"'`;|&$<>]/.test(trimmed)) {
      let ext = "";
      try {
        ext = path.extname(new URL(trimmed).pathname).toLowerCase();
      } catch {}
      return { input: trimmed, isLocal: false, ext };
    }

    // Direct local filesystem path (e.g., C:\Overlays\logo.mov or /home/user/overlay.mov)
    const ext = path.extname(trimmed).toLowerCase();
    if (ALLOWED_MEDIA_EXTS.has(ext)) {
      const baseName = path.basename(trimmed);
      const candidates = [
        trimmed,
        path.resolve(trimmed),
        path.join(this.deps.overlayMediaDir, baseName),
        path.join(this.deps.uploadsDir, baseName),
        path.join(this.deps.dataDir, baseName),
      ];
      for (const candidate of candidates) {
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { input: candidate, isLocal: true, ext };
          }
        } catch {}
      }
    }

    return null;
  }

  private getWebmDecoderHint(inputPath: string, isLocal: boolean): "libvpx-vp9" | "libvpx" | null {
    if (!isLocal || !inputPath.toLowerCase().endsWith(".webm")) return null;
    if (this.webmDecoderCache.has(inputPath)) {
      return this.webmDecoderCache.get(inputPath) ?? null;
    }
    let decoder: "libvpx-vp9" | "libvpx" | null = "libvpx-vp9";
    try {
      const res = spawnSync(
        "ffprobe",
        ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "default=nw=1:nk=1", inputPath],
        { encoding: "utf8", timeout: 2500 }
      );
      const codec = (res.stdout || "").trim().toLowerCase();
      if (codec === "vp8") decoder = "libvpx";
      else if (codec === "vp9") decoder = "libvpx-vp9";
      else decoder = null;
    } catch {
      decoder = "libvpx-vp9";
    }
    this.webmDecoderCache.set(inputPath, decoder);
    return decoder;
  }

  private pruneExpiredManualTriggers(nowMs = Date.now()) {
    for (const [id, expiresAt] of this.manualTriggeredOverlayIds.entries()) {
      if (nowMs >= expiresAt) {
        this.manualTriggeredOverlayIds.delete(id);
      }
    }
  }

  private isOverlayTriggeredNow(o: any, np: NowPlayingState, nowMs = Date.now()): boolean {
    if (!o || !o.active) return false;
    if ((this.manualTriggeredOverlayIds.get(o.id) || 0) > nowMs) return true;

    const isBreak = Boolean(np.isBreakActive);
    if (o.programOnly) {
      if (!np.isPlaying || isBreak || np.emergencyActive || !np.currentContent) {
        return false;
      }
    }

    const trigger = o.lottieTrigger || (o.overlayType === "lottie" ? "break_start" : "always");
    const breakElapsed = Number(np.breakElapsedSeconds || 0);
    const breakDur = Number(np.currentBreakAsset?.duration || 0);
    const calloutDur = Math.max(2, Math.min(60, Number(o.lottieDurationSeconds || 6)));

    if (trigger === "manual") return false;
    if (trigger === "break_all") return isBreak;
    if (trigger === "break_start") return isBreak && breakElapsed <= calloutDur;
    if (trigger === "break_end") {
      if (!isBreak || breakDur <= 0) return false;
      return breakElapsed >= Math.max(0, breakDur - calloutDur);
    }
    return true;
  }

  private getActiveFfmpegBurnOverlays(npInput?: NowPlayingState): { overlays: BurnInOverlaySpec[]; signature: string } {
    const nowMs = Date.now();
    this.pruneExpiredManualTriggers(nowMs);
    const np = npInput || this.deps.db.getNowPlaying();
    if (np.emergencyActive) {
      return { overlays: [], signature: "" };
    }

    const breakAssetOverlayIds: string[] = [];
    if (np.isBreakActive && np.currentBreakAsset) {
      const liveAsset = this.deps.db.getAssets().find((a) => a.id === np.currentBreakAsset?.id);
      const ids = (liveAsset || np.currentBreakAsset).overlayIds;
      if (Array.isArray(ids)) {
        for (const id of ids) {
          if (typeof id === "string" && id.trim()) breakAssetOverlayIds.push(id.trim());
        }
      }
    }

    const isMediaPath = (p?: string) =>
      Boolean(p && /\.(mov|webm|mp4|png|webp|gif|jpe?g)(\?.*)?$/i.test(p.trim()));

    const candidates = this.deps.db
      .getCustomOverlays()
      .filter((o) => {
        if (!o.active || o.burnInFfmpeg === false) return false;
        const isManual = (this.manualTriggeredOverlayIds.get(o.id) || 0) > nowMs;
        if (!np.isPlaying && !isManual) return false;
        const isLottie = o.overlayType === "lottie";
        const isFileMedia = o.overlayType === "file" && isMediaPath(o.htmlFilePath);
        const isMedia =
          o.overlayType === "media" ||
          Boolean(o.mediaUrl) ||
          Boolean(o.isVideo && o.videoUrl) ||
          isFileMedia;
        if (!isLottie && !isMedia) return false;
        if (isLottie && !o.bakedVideoPath) return false;
        const candidateUrl = o.bakedVideoPath || o.mediaUrl || o.videoUrl || (isFileMedia ? o.htmlFilePath : "");
        if (!candidateUrl) return false;
        if (o.programOnly && !isManual && (!np.isPlaying || np.isBreakActive || np.emergencyActive || !np.currentContent)) {
          return false;
        }
        if (np.isBreakActive && breakAssetOverlayIds.includes(o.id)) return true;
        return this.isOverlayTriggeredNow(o, np, nowMs);
      })
      .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

    const resolved: BurnInOverlaySpec[] = [];
    for (const o of candidates) {
      if (resolved.length >= 3) break;
      const isFileMedia = o.overlayType === "file" && isMediaPath(o.htmlFilePath);
      const rawUrl = o.bakedVideoPath || o.mediaUrl || o.videoUrl || (isFileMedia ? o.htmlFilePath : "");
      const loc = this.resolveOverlayLocalPath(rawUrl);
      if (!loc || loc.ext === ".json") continue;
      const isStaticImage = [".png", ".jpg", ".jpeg", ".webp"].includes(loc.ext);
      const isGif = loc.ext === ".gif";
      const isLottie = o.overlayType === "lottie" || Boolean(o.bakedVideoPath);
      const trigger = o.lottieTrigger || (isLottie ? "break_start" : "always");
      const freezeOnLastFrame = Boolean(o.freezeOnLastFrame);

      resolved.push({
        id: o.id,
        name: o.name,
        kind: isLottie ? "lottie" : isStaticImage || isGif ? "media" : "video",
        trigger,
        input: loc.input,
        isLocal: loc.isLocal,
        ext: loc.ext,
        decoderHint: this.getWebmDecoderHint(loc.input, loc.isLocal),
        position: o.position || "fullscreen",
        scale: Math.max(0.2, Math.min(1.5, Number(o.scale) || 1)),
        opacity: Math.max(0.1, Math.min(1, Number(o.opacity) || 1)),
        loop: freezeOnLastFrame ? false : o.lottieLoop !== false,
        freezeOnLastFrame,
        zIndex: Number(o.zIndex) || 10,
      });
    }

    const signature = resolved
      .map((r) => `${r.id}:${r.input}:${r.position}:${r.scale}:${r.opacity}:${r.loop ? 1 : 0}:${r.freezeOnLastFrame ? 1 : 0}`)
      .join("|");

    return { overlays: resolved, signature };
  }

  private getFfmpegOverlayCoords(position: string, width: number, height: number): { x: string; y: string } {
    const padX = Math.round(width * 0.03);
    const padY = Math.round(height * 0.04);
    switch (position) {
      case "top-left":
        return { x: `${padX}`, y: `${padY}` };
      case "top-right":
        return { x: `W-w-${padX}`, y: `${padY}` };
      case "bottom-left":
        return { x: `${padX}`, y: `H-h-${padY}` };
      case "bottom-right":
        return { x: `W-w-${padX}`, y: `H-h-${padY}` };
      case "center":
      case "fullscreen":
      default:
        return { x: "(W-w)/2", y: "(H-h)/2" };
    }
  }

  /**
   * Aspect Ratio rules:
   * - Normalize non-square SAR first so `a` (iw/ih) equals DAR.
   * - Ultrawide / 21:9 (a > ultraWideThreshold): zoom to fullscreen height (`scale=-2:height`) and center-crop horizontally to width x height.
   * - 4:3 and <= 16:9: preserve original proportions with clean pad/pillarbox.
   */
  private buildAspectRatioFilterChain(width: number, height: number): string[] {
    const targetRatio = (width / Math.max(1, height)).toFixed(4);
    const ultraWideThreshold = Math.max(1.9, (width / Math.max(1, height)) * 1.07).toFixed(4);
    return [
      "scale=w='trunc(iw*sar/2)*2':h=ih",
      "setsar=1",
      `scale=w='if(gt(a,${ultraWideThreshold}),-2,if(gt(a,${targetRatio}),${width},-2))':h='if(gt(a,${ultraWideThreshold}),${height},if(gt(a,${targetRatio}),-2,${height}))'`,
      `crop=w='min(iw,${width})':h='min(ih,${height})':x='(iw-min(iw,${width}))/2':y='(ih-min(ih,${height}))/2'`,
      `pad=${width}:${height}:(${width}-iw)/2:(${height}-ih)/2`,
      "setsar=1",
    ];
  }

  private getStreamOffsetSeconds(extraSeconds = 0): number {
    return Number(Math.max(0, (Date.now() - this.streamEpochMs) / 1000 + extraSeconds).toFixed(3));
  }

  private buildPlayoutProducerArgs(
    source: { input: string | null; isLocal: boolean; seekSeconds: number },
    burnOverlays: BurnInOverlaySpec[],
    useChromiumPipe: boolean,
    outputTsOffsetSec = 0,
    burnSubtitle: PreparedBurnSubtitle | null = null
  ): { args: string[]; activeCodec: string } {
    const width = this.broadcastState.width;
    const height = this.broadcastState.height;
    const targetFps = this.broadcastState.targetFps;
    const bitrateKbps = this.broadcastState.bitrateKbps;
    const isSlate = !source.input;
    const effectiveFps = isSlate ? Math.min(targetFps, 30) : targetFps;
    const aspectChainParts = this.buildAspectRatioFilterChain(width, height);
    const aspectChain = aspectChainParts.join(",");

    const cfg = this.deps.db.getConfig();
    const subsFontSize = Math.max(12, Math.min(48, Number(cfg.subtitlesFontSize) || 22));
    let textSubFilter = "";
    const bitmapSubIdx =
      source.input && burnSubtitle?.kind === "bitmap" && burnSubtitle.subIndex !== undefined
        ? burnSubtitle.subIndex
        : null;
    if (source.input && burnSubtitle?.kind === "text" && burnSubtitle.filePath && fs.existsSync(burnSubtitle.filePath)) {
      const escapedSub = this.escapeFfmpegFilterPath(burnSubtitle.filePath);
      textSubFilter = burnSubtitle.isAss
        ? `ass='${escapedSub}'`
        : `subtitles='${escapedSub}':force_style='FontSize=${subsFontSize},OutlineColour=&H80000000,BorderStyle=1,Outline=2,Shadow=1'`;
    }

    const encoderSpec = buildVideoEncoderSpec({
      hardware: this.broadcastState.hardware,
      speedPreset: this.broadcastState.speedPreset,
      bitrateKbps,
      isSlate,
      fps: effectiveFps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      safeSoftwareFallback: this.useSafeSoftwareFallback,
      cpuThreads: isSlate ? 2 : 0,
    });

    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-stats",
      "-nostdin",
      ...encoderSpec.preInputArgs,
    ];

    const offlineSlate = isSlate ? this.resolveOfflineSlateImagePath() : null;
    const usingSlateImage = isSlate && Boolean(offlineSlate?.path);

    const drawtextFilters =
      !useChromiumPipe && !usingSlateImage
        ? this.buildLiveOverlayFilters(height, isSlate, useChromiumPipe)
        : !useChromiumPipe
          ? this.buildLiveOverlayFilters(height, false, false)
          : [];

    if (source.input) {
      args.push("-re", "-thread_queue_size", "1024", "-fflags", "+genpts+discardcorrupt");
      if (source.seekSeconds > 0) {
        args.push("-ss", String(source.seekSeconds));
      }
      if (!source.isLocal && /^https?:\/\//i.test(source.input)) {
        args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
      }
      args.push("-i", source.input);
    } else if (usingSlateImage && offlineSlate) {
      args.push(
        "-re",
        "-loop",
        "1",
        "-framerate",
        "2",
        "-i",
        offlineSlate.path,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=44100"
      );
      if (!useChromiumPipe && burnOverlays.length === 0) {
        args.push("-shortest");
      }
    } else {
      args.push(
        "-re",
        "-f",
        "lavfi",
        "-i",
        `color=c=#0d0f12:s=${width}x${height}:r=${targetFps}`,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=44100"
      );
      if (!useChromiumPipe && burnOverlays.length === 0) {
        args.push("-shortest");
      }
    }

    if (useChromiumPipe) {
      const ovInputIdx = source.input ? 1 : 2;
      const pipeFps = this.overlayCompositor.getTargetFps();
      args.push(
        "-thread_queue_size",
        "1024",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-framerate",
        String(pipeFps),
        "-i",
        "pipe:0"
      );

      const filterParts: string[] = [];
      const useYuvOverlay = encoderSpec.postFilterSuffix.includes("yuv420p");
      if (source.input) {
        if (bitmapSubIdx !== null) {
          filterParts.push(`[0:v]${aspectChain}[vnorm]`);
          filterParts.push(
            `[vnorm][0:s:${bitmapSubIdx}]overlay=(W-w)/2:H-h:shortest=0${useYuvOverlay ? ",format=yuv420p" : ""}[base0]`
          );
        } else {
          filterParts.push(
            `[0:v]${aspectChain}${textSubFilter ? `,${textSubFilter}` : ""}${useYuvOverlay ? ",format=yuv420p" : ""}[base0]`
          );
        }
      } else if (usingSlateImage) {
        filterParts.push(`[0:v]${aspectChain},fps=${effectiveFps}${useYuvOverlay ? ",format=yuv420p" : ""}[base0]`);
      } else if (drawtextFilters.length > 0) {
        filterParts.push(`[0:v]setsar=1,${drawtextFilters.join(",")}[base0]`);
      } else {
        filterParts.push(`[0:v]setsar=1[base0]`);
      }

      // Use fast_bilinear and align frame cadence to effectiveFps for smooth 60fps overlay compositing
      filterParts.push(
        `[${ovInputIdx}:v]scale=${width}:${height}:flags=fast_bilinear,fps=${effectiveFps},format=rgba[ovscaled]`
      );
      filterParts.push(
        `[base0][ovscaled]overlay=0:0:eof_action=repeat:shortest=0:format=${useYuvOverlay ? "yuv420" : "auto"}${encoderSpec.postFilterSuffix}[vout]`
      );

      args.push("-filter_complex", filterParts.join(";"));
      args.push("-map", "[vout]");
      if (source.input) {
        args.push("-map", "0:a:m:language:por?", "-map", "0:a:0?");
      } else {
        args.push("-map", "1:a:0");
      }
    } else {
      const overlayStartInputIdx = source.input ? 1 : 2;
      for (const ov of burnOverlays) {
        const isStaticImage = [".png", ".jpg", ".jpeg", ".webp"].includes(ov.ext);
        const isGif = ov.ext === ".gif";
        if (isStaticImage) args.push("-loop", "1");
        else if (isGif) args.push("-ignore_loop", ov.loop ? "0" : "1");
        else if (ov.loop) args.push("-stream_loop", "-1");
        if (!ov.isLocal && /^https?:\/\//i.test(ov.input)) {
          args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "3");
        }
        if (ov.decoderHint) args.push("-c:v", ov.decoderHint);
        args.push("-i", ov.input);
      }

      if (burnOverlays.length > 0) {
        const filterParts: string[] = [];
        if (source.input) {
          if (bitmapSubIdx !== null) {
            filterParts.push(`[0:v]${aspectChain}[vnorm]`);
            filterParts.push(`[vnorm][0:s:${bitmapSubIdx}]overlay=(W-w)/2:H-h:shortest=0[base0]`);
          } else {
            filterParts.push(`[0:v]${aspectChain}${textSubFilter ? `,${textSubFilter}` : ""}[base0]`);
          }
        } else {
          filterParts.push(`[0:v]setsar=1[base0]`);
        }

        let currentLabel = "base0";
        burnOverlays.forEach((ov, idx) => {
          const inputIdx = overlayStartInputIdx + idx;
          const ovLabel = `ov${idx}`;
          const nextLabel = `base${idx + 1}`;
          const targetW =
            ov.position === "fullscreen"
              ? Math.max(64, Math.round(width * ov.scale))
              : Math.max(48, Math.round(width * 0.42 * ov.scale));
          const targetH = ov.position === "fullscreen" ? Math.max(64, Math.round(height * ov.scale)) : -1;

          const isStaticOv = [".png", ".jpg", ".jpeg", ".webp"].includes(ov.ext);
          const ovTransforms = [
            ...(isStaticOv ? [] : [`fps=${effectiveFps}`, "setpts=PTS-STARTPTS"]),
            `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
            "format=rgba",
          ];
          if (ov.opacity < 0.99) {
            ovTransforms.push(`colorchannelmixer=aa=${ov.opacity.toFixed(2)}`);
          }
          filterParts.push(`[${inputIdx}:v]${ovTransforms.join(",")}[${ovLabel}]`);

          const { x, y } = this.getFfmpegOverlayCoords(ov.position, width, height);
          const eofAction = ov.freezeOnLastFrame ? "repeat" : "pass";
          filterParts.push(
            `[${currentLabel}][${ovLabel}]overlay=${x}:${y}:eof_action=${eofAction}:shortest=0:format=auto[${nextLabel}]`
          );
          currentLabel = nextLabel;
        });

        const drawPrefix = drawtextFilters.length > 0 ? `${drawtextFilters.join(",")}` : "null";
        filterParts.push(`[${currentLabel}]${drawPrefix}${encoderSpec.postFilterSuffix}[vout]`);
        args.push("-filter_complex", filterParts.join(";"));
        args.push("-map", "[vout]");
        if (source.input) {
          args.push("-map", "0:a:m:language:por?", "-map", "0:a:0?");
        } else {
          args.push("-map", "1:a:0");
        }
      } else {
        if (source.input && bitmapSubIdx !== null) {
          const postDraw = drawtextFilters.length > 0 ? `,${drawtextFilters.join(",")}` : "";
          const fc = `[0:v]${aspectChain}[vnorm];[vnorm][0:s:${bitmapSubIdx}]overlay=(W-w)/2:H-h:shortest=0${postDraw}${encoderSpec.postFilterSuffix}[vout]`;
          args.push("-filter_complex", fc, "-map", "[vout]", "-map", "0:a:m:language:por?", "-map", "0:a:0?");
        } else if (source.input) {
          args.push("-map", "0:v:0", "-map", "0:a:m:language:por?", "-map", "0:a:0?");
          const vfChain = [
            ...aspectChainParts,
            textSubFilter,
            ...drawtextFilters,
            encoderSpec.postFilterSuffix.replace(/^,/, ""),
          ].filter(Boolean).join(",");
          args.push("-vf", vfChain);
        } else if (usingSlateImage) {
          const vfParts = [
            ...aspectChainParts,
            `fps=${effectiveFps}`,
            ...drawtextFilters,
            encoderSpec.postFilterSuffix.replace(/^,/, ""),
          ].filter(Boolean);
          if (vfParts.length > 0) args.push("-vf", vfParts.join(","));
        } else {
          const vfParts = [...drawtextFilters, encoderSpec.postFilterSuffix.replace(/^,/, "")].filter(Boolean);
          if (vfParts.length > 0) args.push("-vf", vfParts.join(","));
        }
      }
    }

    const audioKbps = isSlate ? "128k" : `${this.broadcastState.audioKbps}k`;

    const audioFilter = buildAudioFilterChain(this.broadcastState.audioNormMode, true);

    args.push(
      "-vsync",
      "cfr",
      ...encoderSpec.encodeArgs,
      ...(source.input ? ["-af", audioFilter] : []),
      "-c:a",
      "aac",
      "-b:a",
      audioKbps,
      "-ar",
      "44100",
      "-ac",
      "2",
      "-muxdelay",
      "0",
      "-muxpreload",
      "0",
      ...(outputTsOffsetSec > 0 ? ["-output_ts_offset", String(outputTsOffsetSec)] : []),
      "-flush_packets",
      "1",
      "-mpegts_flags",
      "+resend_headers",
      "-f",
      "mpegts",
      "pipe:1"
    );

    return { args, activeCodec: encoderSpec.codec };
  }

  private killProcessSafely(proc: ReturnType<typeof spawn> | null, hardKillAfterMs = 200) {
    if (!proc) return;
    try {
      proc.removeAllListeners("close");
      proc.stdout?.removeAllListeners("data");
      if (proc.stdin && !proc.stdin.destroyed) {
        try {
          proc.stdin.end();
        } catch {}
      }
      proc.kill("SIGTERM");
      if (hardKillAfterMs > 0) {
        const timer = setTimeout(() => {
          try {
            if (!proc.killed) proc.kill("SIGKILL");
          } catch {}
        }, hardKillAfterMs);
        timer.unref?.();
      }
    } catch {}
  }

  private killStandbyProducer() {
    const standby = this.standbyProducer;
    if (!standby) return;
    this.standbyProducer = null;
    if (standby.pipeTimer) {
      standby.pipeTimer.stop();
      standby.pipeTimer = null;
    }
    this.killProcessSafely(standby.proc, 120);
  }

  private killPlayoutProducer(immediate = false) {
    if (this.overlayPipeTimer) {
      this.overlayPipeTimer.stop();
      this.overlayPipeTimer = null;
    }
    if (this.broadcastState.restartTimer) {
      clearTimeout(this.broadcastState.restartTimer);
      this.broadcastState.restartTimer = null;
    }
    if (this.broadcastState.playoutProc) {
      const proc = this.broadcastState.playoutProc;
      this.broadcastState.playoutProc = null;
      if (immediate) {
        try {
          proc.removeAllListeners("close");
          proc.stdout?.removeAllListeners("data");
          proc.kill("SIGKILL");
        } catch {}
      } else {
        this.killProcessSafely(proc, 120);
      }
    }
  }

  private killHlsMuxer(immediate = false) {
    if (this.broadcastState.hlsMuxerProc) {
      const proc = this.broadcastState.hlsMuxerProc;
      this.broadcastState.hlsMuxerProc = null;
      if (immediate) {
        try {
          proc.removeAllListeners("close");
          proc.stdout?.removeAllListeners("data");
          proc.kill("SIGKILL");
        } catch {}
      } else {
        this.killProcessSafely(proc, 120);
      }
    }
  }

  private killRtmpProcess() {
    if (this.rtmpState.process) {
      this.killProcessSafely(this.rtmpState.process, 200);
      this.rtmpState.process = null;
    }
  }

  private killObsIngestProcess() {
    if (this.obsIngestState.restartTimer) {
      clearTimeout(this.obsIngestState.restartTimer);
      this.obsIngestState.restartTimer = null;
    }
    if (this.obsIngestState.proc) {
      const proc = this.obsIngestState.proc;
      this.obsIngestState.proc = null;
      this.obsIngestState.listening = false;
      this.obsIngestState.connected = false;
      this.obsIngestState.connectedAt = null;
      this.obsIngestState.bitrateKbps = 0;
      this.obsIngestState.bytesSinceTick = 0;
      try {
        proc.removeAllListeners("close");
        proc.stdout?.removeAllListeners("data");
      } catch {}
      this.killProcessSafely(proc, 180);
    } else {
      this.obsIngestState.listening = false;
      this.obsIngestState.connected = false;
      this.obsIngestState.connectedAt = null;
      this.obsIngestState.bitrateKbps = 0;
      this.obsIngestState.bytesSinceTick = 0;
    }
  }

  private startObsIngestListener() {
    this.killObsIngestProcess();
    const hw = detectEncoderHardware(false);
    if (!this.obsIngestState.enabled || !hw.ffmpegAvailable) return;

    const port = this.obsIngestState.port;
    const key = this.obsIngestState.streamKey;
    if (!key) return;

    const listenUrl = `rtmp://0.0.0.0:${port}/live/${key}`;
    const spec = buildVideoEncoderSpec({
      hardware: this.broadcastState.hardware,
      speedPreset: this.broadcastState.speedPreset,
      bitrateKbps: this.broadcastState.bitrateKbps,
      isSlate: false,
      fps: this.broadcastState.targetFps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      safeSoftwareFallback: this.useSafeSoftwareFallback,
    });
    const w = this.broadcastState.width;
    const h = this.broadcastState.height;
    const fps = this.broadcastState.targetFps;
    const audioKbps = this.broadcastState.audioKbps;

    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      ...spec.preInputArgs,
      "-listen",
      "1",
      "-fflags",
      "+genpts+discardcorrupt+nobuffer",
      "-i",
      listenUrl,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}${spec.postFilterSuffix}`,
      ...spec.encodeArgs,
      "-c:a",
      "aac",
      "-b:a",
      `${audioKbps}k`,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-af",
      buildAudioFilterChain(this.broadcastState.audioNormMode, true),
      "-f",
      "mpegts",
      "-mpegts_flags",
      "resend_headers+initial_discontinuity",
      "pipe:1",
    ];

    this.obsIngestState.lastError = null;
    this.obsIngestState.listening = true;
    this.obsIngestState.connected = false;
    this.obsIngestState.connectedAt = null;
    this.obsIngestState.bitrateKbps = 0;
    this.obsIngestState.bytesSinceTick = 0;
    this.obsIngestState.tsState = { tsRemainder: Buffer.alloc(0) };

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
      this.obsIngestState.proc = proc;
      this.pushEngineLog(`[OBS RTMP] Escutando entrada ao vivo na porta ${port} (/live/••••)`);

      proc.stdout?.on("data", (chunk: Buffer) => {
        if (this.obsIngestState.proc !== proc) return;
        const now = Date.now();
        this.obsIngestState.lastDataAt = now;
        this.obsIngestState.bytesSinceTick += chunk.length;

        if (!this.obsIngestState.connected) {
          this.obsIngestState.connected = true;
          this.obsIngestState.connectedAt = now;
          this.obsIngestState.lastError = null;
          this.pushEngineLog(`[OBS RTMP] Transmissão do OBS conectada na porta ${port}.`);
          this.reconcileProgramSource(false, false);
        }

        if (this.broadcastState.active && this.activeSource === "obs_live") {
          this.writeAlignedMpegTs(chunk, this.obsIngestState.tsState);
        }
      });

      proc.stderr?.on("data", (chunk: Buffer) => {
        if (this.obsIngestState.proc !== proc) return;
        const rawText = this.sanitizeSecretText(chunk.toString("utf8")).trim();
        if (!rawText) return;
        if (/address already in use|bind failed|error|failed|cannot|invalid/i.test(rawText)) {
          const line = (rawText.split(/\r?\n/).pop() || rawText).slice(0, 220);
          this.obsIngestState.lastError = line;
          this.pushEngineLog(`[OBS RTMP] ${line}`);
        }
      });

      proc.on("error", (err) => {
        if (this.obsIngestState.proc !== proc) return;
        this.obsIngestState.lastError = this.sanitizeSecretText(err.message);
        this.obsIngestState.listening = false;
        this.obsIngestState.connected = false;
        this.obsIngestState.connectedAt = null;
        this.obsIngestState.proc = null;
        this.reconcileProgramSource(false, false);
      });

      proc.on("close", () => {
        if (this.obsIngestState.proc !== proc) return;
        const wasConnected = this.obsIngestState.connected;
        this.obsIngestState.proc = null;
        this.obsIngestState.listening = false;
        this.obsIngestState.connected = false;
        this.obsIngestState.connectedAt = null;
        this.obsIngestState.bitrateKbps = 0;
        this.obsIngestState.bytesSinceTick = 0;

        if (wasConnected) {
          this.pushEngineLog("[OBS RTMP] OBS desconectado. Retornando ao Playout automaticamente.");
        }
        this.reconcileProgramSource(false, false);

        if (this.obsIngestState.enabled) {
          const delayMs = this.obsIngestState.lastError && /already in use/i.test(this.obsIngestState.lastError)
            ? 5000
            : 900;
          this.obsIngestState.restartTimer = setTimeout(() => {
            if (this.obsIngestState.enabled && !this.obsIngestState.proc) {
              this.startObsIngestListener();
            }
          }, delayMs);
          this.obsIngestState.restartTimer.unref?.();
        }
      });
    } catch (err: any) {
      this.obsIngestState.listening = false;
      this.obsIngestState.lastError = this.sanitizeSecretText(err?.message || "Falha ao iniciar servidor RTMP");
    }
  }

  private writeAlignedMpegTs(chunk: Buffer, state: { tsRemainder: Buffer }) {
    if (!chunk || chunk.length === 0) return;
    const combined = state.tsRemainder.length > 0 ? Buffer.concat([state.tsRemainder, chunk]) : chunk;
    const alignedLen = Math.floor(combined.length / 188) * 188;
    if (alignedLen > 0) {
      this.publishProgramChunk(combined.subarray(0, alignedLen));
    }
    state.tsRemainder = alignedLen < combined.length ? Buffer.from(combined.subarray(alignedLen)) : Buffer.alloc(0);
  }

  private attachChromiumPipe(
    proc: ReturnType<typeof spawn>,
    maxBufferedBytes = 16 * 1024 * 1024
  ): { stop: () => void } | null {
    if (!proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) return null;
    proc.stdin.on("error", () => {});
    const pipeFps = Math.max(2, this.overlayCompositor.getTargetFps());
    const frameIntervalMs = 1000 / pipeFps;
    let nextTickAt = performance.now() + frameIntervalMs;
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;

    const pushOne = () => {
      if (stopped || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) return false;
      if (proc.stdin.writableLength > maxBufferedBytes) return false;
      try {
        proc.stdin.write(this.overlayCompositor.getLatestFrame());
        return true;
      } catch {
        return false;
      }
    };

    const scheduleNext = () => {
      if (stopped) return;
      const now = performance.now();
      const delay = Math.max(1, Math.round(nextTickAt - now));
      timer = setTimeout(() => {
        if (stopped) return;
        const tickNow = performance.now();
        if (!proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
          stopped = true;
          return;
        }
        if (pushOne()) {
          nextTickAt += frameIntervalMs;
          // Avoid bursting stale frames after an event-loop stall
          if (nextTickAt < tickNow - frameIntervalMs) {
            nextTickAt = tickNow + frameIntervalMs;
          }
        } else {
          // Backpressured: yield briefly and keep steady cadence
          nextTickAt = tickNow + frameIntervalMs;
        }
        scheduleNext();
      }, delay);
      timer.unref?.();
    };

    pushOne();
    scheduleNext();

    return {
      stop: () => {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
    };
  }

  private publishProgramChunk(chunk: Buffer) {
    const muxer = this.broadcastState.hlsMuxerProc;
    if (muxer?.stdin && !muxer.stdin.destroyed && muxer.stdin.writable) {
      try {
        muxer.stdin.write(chunk);
      } catch {}
    }

    const rtmpProc = this.rtmpState.process;
    if (this.rtmpState.active && rtmpProc?.stdin && !rtmpProc.stdin.destroyed && rtmpProc.stdin.writable) {
      try {
        rtmpProc.stdin.write(chunk);
      } catch {}
    }
  }

  private startHlsMuxer(clearExisting = false) {
    this.killHlsMuxer(clearExisting);
    const hw = detectEncoderHardware(false);
    if (!hw.ffmpegAvailable || !this.broadcastState.active) return;
    if (clearExisting) {
      this.clearHlsDirectory(this.generation);
      this.streamEpochMs = Date.now();
    }

    const gen = this.generation;
    this.hlsPlaylistPath = this.getCurrentHlsPlaylistPath(gen);
    const segTime = Math.max(1, Math.min(4, this.broadcastState.keyintSeconds));
    const listSize = this.getHlsListSize();

    let args: string[];
    const abrActive = this.isAbrCurrentlyActive();

    if (abrActive) {
      const ladder = getAbrLadderSpecs(this.broadcastState.hlsAbrProfile);
      const fps = this.broadcastState.targetFps;
      const gop = Math.max(fps, Math.round(fps * segTime));
      const splitLabels = ladder.map((v) => `[s${v.index}]`).join("");
      const scaleFilters = ladder
        .map((v) => `[s${v.index}]scale=${v.width}:${v.height}:flags=fast_bilinear,format=yuv420p[v${v.index}]`)
        .join(";");
      const filterComplex = `[0:v]split=${ladder.length}${splitLabels};${scaleFilters}`;

      args = [
        "-hide_banner",
        "-loglevel",
        "warning",
        "-stats",
        "-thread_queue_size",
        "512",
        "-fflags",
        "+genpts+discardcorrupt+nobuffer",
        "-probesize",
        "131072",
        "-analyzeduration",
        "500000",
        "-f",
        "mpegts",
        "-i",
        "pipe:0",
        "-filter_complex",
        filterComplex,
      ];

      const varStreamEntries: string[] = [];
      for (const v of ladder) {
        args.push(
          "-map", `[v${v.index}]`,
          "-map", "0:a:0?",
          `-c:v:${v.index}`, "libx264",
          `-preset:v:${v.index}`, "ultrafast",
          `-bf:v:${v.index}`, "0",
          `-b:v:${v.index}`, `${v.bitrateKbps}k`,
          `-maxrate:v:${v.index}`, `${Math.round(v.bitrateKbps * 1.15)}k`,
          `-bufsize:v:${v.index}`, `${Math.round(v.bitrateKbps * 2)}k`,
          `-g:v:${v.index}`, String(gop),
          `-keyint_min:v:${v.index}`, String(gop),
          `-sc_threshold:v:${v.index}`, "0",
          `-r:v:${v.index}`, String(fps),
          `-c:a:${v.index}`, "aac",
          `-b:a:${v.index}`, `${v.audioKbps}k`,
          `-ar:a:${v.index}`, "44100",
          `-ac:a:${v.index}`, "2"
        );
        varStreamEntries.push(`v:${v.index},a:${v.index}`);
      }

      args.push(
        "-f", "hls",
        "-hls_time", String(segTime),
        "-hls_list_size", String(listSize),
        "-hls_delete_threshold", "2",
        "-hls_flags", "delete_segments+independent_segments+program_date_time+discont_start+omit_endlist",
        "-var_stream_map", varStreamEntries.join(" "),
        "-hls_segment_filename", path.join(this.hlsDir, `abr_${gen}_v%v_%05d.ts`),
        path.join(this.hlsDir, `abr_${gen}_v%v.m3u8`)
      );
      this.pushEngineLog(`[ABR HLS] Multi-qualidade ativo (${ladder.map((v) => v.id).join(" / ")}).`);
    } else {
      const segPattern = path.join(this.hlsDir, `seg_${gen}_%05d.ts`);
      args = [
        "-hide_banner",
        "-loglevel",
        "warning",
        "-thread_queue_size",
        "512",
        "-fflags",
        "+genpts+discardcorrupt+nobuffer",
        "-probesize",
        "131072",
        "-analyzeduration",
        "500000",
        "-f",
        "mpegts",
        "-i",
        "pipe:0",
        "-c",
        "copy",
        "-f",
        "hls",
        "-hls_time",
        String(segTime),
        "-hls_list_size",
        String(listSize),
        "-hls_delete_threshold",
        "2",
        "-hls_flags",
        "delete_segments+independent_segments+program_date_time+discont_start+omit_endlist",
        "-hls_segment_filename",
        segPattern,
        this.hlsPlaylistPath,
      ];
    }

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.broadcastState.hlsMuxerProc = proc;
      proc.stdin?.on("error", () => {});
      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8").trim();
        if (abrActive) {
          const spMatch = text.match(/speed=\s*([\d.]+)x/i);
          if (spMatch) {
            const speedVal = parseFloat(spMatch[1]);
            if (Number.isFinite(speedVal) && speedVal > 0 && speedVal < 0.92) {
              this.broadcastState.abrSlowTicks += 1;
              if (this.broadcastState.abrSlowTicks >= 6 && !this.broadcastState.abrFallbackActive) {
                this.broadcastState.abrFallbackActive = true;
                this.broadcastState.abrSlowTicks = 0;
                this.pushEngineLog("[ABR HLS] CPU sobrecarregada (<0.92x sustentado). Recuando para qualidade única.");
                setTimeout(() => {
                  if (this.broadcastState.active) this.startHlsMuxer(false);
                }, 250);
              }
            } else if (speedVal >= 0.98) {
              this.broadcastState.abrSlowTicks = Math.max(0, this.broadcastState.abrSlowTicks - 1);
            }
          }
        }
        if (/error|invalid|cannot/i.test(text)) {
          this.broadcastState.lastError = text.split(/\r?\n/).pop()?.slice(0, 160) || text.slice(0, 160);
        }
      });
      proc.on("close", () => {
        if (this.broadcastState.hlsMuxerProc === proc) {
          this.broadcastState.hlsMuxerProc = null;
        }
      });
      proc.on("error", (err) => {
        this.broadcastState.lastError = err.message;
        if (this.broadcastState.hlsMuxerProc === proc) this.broadcastState.hlsMuxerProc = null;
      });
    } catch (err: any) {
      this.broadcastState.lastError = err.message || "Falha ao iniciar muxer HLS";
    }
  }

  private startExternalRtmpRelay() {
    this.killRtmpProcess();
    const hw = detectEncoderHardware(false);
    if (!this.rtmpState.active || !this.rtmpState.targetUrl || !hw.ffmpegAvailable) return;

    this.rtmpState.lastError = null;
    this.rtmpState.currentTitle = this.broadcastState.currentTitle;

    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-stats",
      "-fflags",
      "+genpts+discardcorrupt",
      "-f",
      "mpegts",
      "-i",
      "pipe:0",
      "-c",
      "copy",
      "-flvflags",
      "no_duration_filesize",
      "-f",
      "flv",
      this.rtmpState.targetUrl,
    ];

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.rtmpState.process = proc;
      proc.stdin?.on("error", () => {});

      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        const fpsMatch = text.match(/fps=\s*([\d.]+)/);
        const brMatch = text.match(/bitrate=\s*([^\s]+)/);
        const spMatch = text.match(/speed=\s*([^\s]+)/);
        if (fpsMatch) this.rtmpState.fps = fpsMatch[1];
        if (brMatch) this.rtmpState.bitrate = brMatch[1];
        if (spMatch) this.rtmpState.speed = spMatch[1];
        if (/error|failed|refused|invalid|cannot/i.test(text)) {
          this.rtmpState.lastError = (text.trim().split(/\r?\n/).pop() || text.trim()).slice(0, 180);
        }
      });

      proc.on("error", (err) => {
        this.rtmpState.lastError = err.message;
        this.rtmpState.active = false;
        this.rtmpState.startedAt = null;
        if (this.rtmpState.process === proc) this.rtmpState.process = null;
      });

      proc.on("close", (code) => {
        if (this.rtmpState.process === proc) this.rtmpState.process = null;
        if (this.rtmpState.active && code !== 0 && code !== null) {
          setTimeout(() => {
            if (this.rtmpState.active && !this.rtmpState.process) {
              this.startExternalRtmpRelay();
            }
          }, 3000);
        }
      });
    } catch (err: any) {
      this.rtmpState.lastError = err.message || "Falha ao iniciar retransmissão RTMP";
      this.rtmpState.active = false;
      this.rtmpState.startedAt = null;
    }
  }

  private warmSourceInBackground(source: { input: string | null; isLocal: boolean; sourceKey: string }) {
    if (!source.input || source.sourceKey === "idle" || source.sourceKey === "emergency") return;
    if (this.warmedSourceKeys.has(source.sourceKey)) return;
    this.warmedSourceKeys.add(source.sourceKey);
    if (this.warmedSourceKeys.size > 40) {
      const first = this.warmedSourceKeys.values().next().value;
      if (first) this.warmedSourceKeys.delete(first);
    }

    // Warm embedded/sidecar subtitle detection ahead of playback transition
    void inspectMediaSubtitlesAsync(source.input, source.isLocal);

    if (source.isLocal) {
      try {
        const rs = fs.createReadStream(source.input, {
          start: 0,
          end: 4 * 1024 * 1024 - 1,
          highWaterMark: 256 * 1024,
        });
        rs.on("data", () => {});
        rs.on("error", () => {});
      } catch {}
    } else if (/^https?:\/\//i.test(source.input) && !/127\.0\.0\.1|localhost/.test(source.input)) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 4000);
      timer.unref?.();
      fetch(source.input, {
        headers: { Range: "bytes=0-2097151" },
        signal: ac.signal,
      })
        .then(async (r) => {
          const reader = r.body?.getReader();
          if (!reader) return;
          let readBytes = 0;
          while (readBytes < 2 * 1024 * 1024) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            readBytes += value.byteLength;
          }
          await reader.cancel().catch(() => {});
        })
        .catch(() => {})
        .finally(() => clearTimeout(timer));
    }
  }

  private prepareStandbyProducerIfNeeded() {
    if (!this.broadcastState.active) {
      this.preloadStatus = {
        nextSourceKey: "",
        nextTitle: "",
        warmed: false,
        standbyReady: false,
        remainingSeconds: null,
      };
      return;
    }

    const { source: upcoming, remainingSeconds } = this.getUpcomingMediaInputForFfmpeg();
    if (!upcoming || !upcoming.input || upcoming.sourceKey === "idle" || upcoming.sourceKey === this.broadcastState.currentSourceKey) {
      this.preloadStatus = {
        nextSourceKey: "",
        nextTitle: "",
        warmed: false,
        standbyReady: Boolean(this.standbyProducer?.ready),
        remainingSeconds,
      };
      return;
    }

    if (remainingSeconds !== null && remainingSeconds <= 30) {
      this.warmSourceInBackground(upcoming);
    }

    const compositorDims = this.overlayCompositor.getStatus();
    const dimsMatch =
      compositorDims.width === this.broadcastState.width &&
      compositorDims.height === this.broadcastState.height;
    const useChromiumPipe = this.overlayCompositor.isActive() && dimsMatch;
    const { overlays: burnOverlays, signature: overlaySig } = this.getActiveFfmpegBurnOverlays();
    const expectedSig = useChromiumPipe ? "chromium" : overlaySig;

    if (remainingSeconds !== null && remainingSeconds <= 5 && remainingSeconds > 0) {
      const existing = this.standbyProducer;
      const matches =
        existing &&
        existing.sourceKey === upcoming.sourceKey &&
        existing.overlaySignature === expectedSig &&
        existing.useChromiumPipe === useChromiumPipe;

      if (!matches) {
        this.killStandbyProducer();
        const hw = detectEncoderHardware(false);
        if (hw.ffmpegAvailable) {
          const offsetSec = this.getStreamOffsetSeconds(Math.max(0.5, remainingSeconds));
          const subSetup = this.resolveSubtitleForSource(upcoming);
          const { args, activeCodec } = this.buildPlayoutProducerArgs(
            upcoming,
            burnOverlays,
            useChromiumPipe,
            offsetSec,
            subSetup.burnSubtitle
          );
          try {
            const proc = spawn("ffmpeg", args, {
              stdio: [useChromiumPipe ? "pipe" : "ignore", "pipe", "pipe"],
            });
            const standby = {
              sourceKey: upcoming.sourceKey,
              overlaySignature: expectedSig,
              useChromiumPipe,
              activeCodec,
              seekSeconds: upcoming.seekSeconds,
              title: upcoming.title,
              proc,
              chunks: [] as Buffer[],
              queuedBytes: 0,
              ready: false,
              pipeTimer: null as { stop: () => void } | null,
              stderrHistory: [] as string[],
              tsState: { tsRemainder: Buffer.alloc(0) },
              spawnedAt: Date.now(),
            };
            this.standbyProducer = standby;
            if (useChromiumPipe) {
              standby.pipeTimer = this.attachChromiumPipe(proc, 512 * 1024);
            }
            proc.stdout?.on("data", (chunk: Buffer) => {
              if (this.standbyProducer !== standby) return;
              standby.chunks.push(chunk);
              standby.queuedBytes += chunk.length;
              if (standby.queuedBytes >= 192 * 1024 && !standby.ready) {
                standby.ready = true;
                proc.stdout?.pause();
              }
            });
            proc.stderr?.on("data", (chunk: Buffer) => {
              const text = chunk.toString("utf8");
              for (const rawLine of text.split(/\r?\n/)) {
                const line = rawLine.trim();
                if (!line || /^frame=\s*\d+/.test(line)) continue;
                standby.stderrHistory.push(line);
                if (standby.stderrHistory.length > 10) standby.stderrHistory.shift();
              }
            });
            proc.on("close", () => {
              if (this.standbyProducer === standby) {
                if (standby.pipeTimer) standby.pipeTimer.stop();
                this.standbyProducer = null;
              }
            });
            proc.on("error", () => {
              if (this.standbyProducer === standby) {
                if (standby.pipeTimer) standby.pipeTimer.stop();
                this.standbyProducer = null;
              }
            });
            console.log(`[Preload Standby] Pré-carregando próximo arquivo em segundo plano: "${upcoming.title}" (resta ${Math.round(remainingSeconds)}s)`);
          } catch {}
        }
      }
    }

    this.preloadStatus = {
      nextSourceKey: upcoming.sourceKey,
      nextTitle: upcoming.title,
      warmed: this.warmedSourceKeys.has(upcoming.sourceKey),
      standbyReady: Boolean(
        this.standbyProducer &&
          this.standbyProducer.sourceKey === upcoming.sourceKey &&
          this.standbyProducer.ready
      ),
      remainingSeconds: remainingSeconds !== null ? Math.round(remainingSeconds) : null,
    };
  }

  private bindActiveProducerListeners(
    proc: ReturnType<typeof spawn>,
    source: { input: string | null; isLocal: boolean; seekSeconds: number; title: string; sourceKey: string; isEmergency: boolean },
    activeCodec: string,
    useChromiumPipe: boolean,
    tsState: { tsRemainder: Buffer },
    stderrHistory: string[],
    spawnedAt: number
  ) {
    proc.stdout?.removeAllListeners("data");
    proc.stderr?.removeAllListeners("data");
    proc.removeAllListeners("close");
    proc.removeAllListeners("error");

    proc.stdout?.on("data", (chunk: Buffer) => {
      if (this.broadcastState.playoutProc === proc) {
        this.writeAlignedMpegTs(chunk, tsState);
      }
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const fpsMatch = text.match(/fps=\s*([\d.]+)/);
      const brMatch = text.match(/bitrate=\s*([^\s]+)/);
      const spMatch = text.match(/speed=\s*([^\s]+)/);
      if (fpsMatch) this.broadcastState.fps = fpsMatch[1];
      if (brMatch) this.broadcastState.bitrate = brMatch[1];
      if (spMatch) this.broadcastState.speed = spMatch[1];

      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^frame=\s*\d+/.test(line)) continue;
        stderrHistory.push(line);
        if (stderrHistory.length > 12) stderrHistory.shift();
      }

      if (/error|failed|refused|invalid|cannot|unsupported|not found/i.test(text)) {
        const errLines = stderrHistory.filter((l) => !/^frame=\s*\d+/.test(l));
        const msg = (errLines.slice(-2).join(" | ") || text.trim()).slice(0, 260);
        this.broadcastState.lastError = msg;
        this.pushEngineLog(`[ERRO] ${msg}`);
      }
    });

    proc.on("error", (err) => {
      this.broadcastState.lastError = err.message;
      if (this.broadcastState.playoutProc === proc) this.broadcastState.playoutProc = null;
    });

    proc.on("close", (code) => {
      if (this.broadcastState.playoutProc === proc) {
        if (this.overlayPipeTimer) {
          this.overlayPipeTimer.stop();
          this.overlayPipeTimer = null;
        }
        this.broadcastState.playoutProc = null;
      }

      const ranMs = Date.now() - spawnedAt;
      const errorSummary = stderrHistory.slice(-3).join(" | ").slice(0, 260) || this.broadcastState.lastError || `exit ${code}`;
      if (code !== 0 && code !== null) {
        console.error(`[FFmpeg Encoder #${this.generation}] Processo encerrou (code=${code}, ${ranMs}ms, codec=${activeCodec}): ${errorSummary}`);
      } else if (code === 0) {
        this.useSafeSoftwareFallback = false;
        if (source.input && ranMs > 1500) {
          const advanced = this.deps.onProducerEarlyEof?.(source.sourceKey);
          if (advanced) return;
        }
      }

      let immediateFallback = false;
      if (code !== 0 && code !== null && activeCodec !== "libx264") {
        console.warn(
          `[FFmpeg Encoder] Codec ${activeCodec} falhou em tempo de execução; ativando fallback automático para CPU libx264.`
        );
        markHardwareCodecFailed(activeCodec, errorSummary);
        if (this.broadcastState.hardware !== "auto" && this.broadcastState.hardware !== "cpu") {
          this.broadcastState.hardware = "auto";
          this.deps.db.updateConfig({ encoderHardware: "auto" });
        }
        immediateFallback = true;
      } else if (
        code !== 0 &&
        code !== null &&
        activeCodec === "libx264" &&
        ranMs < 5000 &&
        !this.useSafeSoftwareFallback &&
        /error while opening encoder|error initializing output stream|incorrect parameters/i.test(errorSummary)
      ) {
        console.warn(
          `[FFmpeg Encoder] libx264 falhou ao abrir com parâmetros estritos; ativando perfil compatível.`
        );
        this.useSafeSoftwareFallback = true;
        immediateFallback = true;
      }

      if (this.broadcastState.active) {
        const hasStandbyMatch =
          this.standbyProducer &&
          this.standbyProducer.ready &&
          code === 0;
        const delay = hasStandbyMatch || immediateFallback ? 10 : code === 0 ? 50 : 1200;
        this.broadcastState.restartTimer = setTimeout(() => {
          if (this.broadcastState.active && !this.broadcastState.playoutProc) {
            this.spawnPlayoutProducer();
          }
        }, delay);
      }
    });
  }

  private spawnPlayoutProducer() {
    this.killPlayoutProducer();
    const hw = detectEncoderHardware(false);
    if (!this.broadcastState.active || !hw.ffmpegAvailable) return;

    const source = this.getActiveMediaInputForFfmpeg();
    const isNewSource = source.sourceKey !== this.broadcastState.currentSourceKey;
    this.broadcastState.currentSourceKey = source.sourceKey;
    this.broadcastState.currentTitle = source.title;
    this.broadcastState.lastError = null;
    if (!this.broadcastState.startedAt) this.broadcastState.startedAt = Date.now();

    if (isNewSource && !source.isEmergency && source.sourceKey !== "idle") {
      const npNow = this.deps.db.getNowPlaying();
      const markerKind: DvrMarker["kind"] = npNow.isBreakActive ? "break" : "program";
      const markerDur = npNow.isBreakActive ? npNow.currentBreakAsset?.duration : npNow.currentContent?.duration;
      this.recordDvrMarker(markerKind, source.title, markerDur);
    }
    this.syncOverlayTextFiles(true);

    const { overlays: burnOverlays, signature: overlaySig } = this.getActiveFfmpegBurnOverlays();
    const compositorDims = this.overlayCompositor.getStatus();
    const dimsMatch =
      compositorDims.width === this.broadcastState.width &&
      compositorDims.height === this.broadcastState.height;
    const useChromiumPipe = this.overlayCompositor.isActive() && dimsMatch;

    this.broadcastState.usingChromiumOverlay = useChromiumPipe;
    this.broadcastState.currentOverlaySignature = useChromiumPipe ? "chromium" : overlaySig;

    const subSetup = this.resolveSubtitleForSource(source);
    this.activeSubtitleMeta = {
      burnLabel: subSetup.burnSubtitle?.label || null,
      ccLabel: subSetup.ccLabel,
      hasCc: subSetup.ccCues.length > 0,
    };
    this.pushTimelineSegment(source.sourceKey, source.seekSeconds, subSetup.ccCues, subSetup.ccLabel);

    // Fast 0ms promotion if standby FFmpeg producer is already warmed & holding first GOP in RAM
    const standby = this.standbyProducer;
    if (
      standby &&
      standby.sourceKey === source.sourceKey &&
      standby.overlaySignature === this.broadcastState.currentOverlaySignature &&
      standby.useChromiumPipe === useChromiumPipe &&
      Math.abs(standby.seekSeconds - source.seekSeconds) <= 2 &&
      !standby.proc.killed &&
      standby.proc.exitCode === null
    ) {
      this.standbyProducer = null;
      if (standby.pipeTimer) {
        standby.pipeTimer.stop();
        standby.pipeTimer = null;
      }

      const proc = standby.proc;
      this.broadcastState.playoutProc = proc;
      this.broadcastState.activeCodec = standby.activeCodec;

      if (useChromiumPipe) {
        this.overlayPipeTimer = this.attachChromiumPipe(proc);
      }

      this.bindActiveProducerListeners(
        proc,
        source,
        standby.activeCodec,
        useChromiumPipe,
        standby.tsState,
        standby.stderrHistory,
        standby.spawnedAt
      );

      for (const bufferedChunk of standby.chunks) {
        this.writeAlignedMpegTs(bufferedChunk, standby.tsState);
      }
      standby.chunks.length = 0;
      proc.stdout?.resume();

      const promoLine = `[FFmpeg Encoder #${this.generation}] Transição instantânea (pré-carregado ${Math.round(standby.queuedBytes / 1024)}KB): ${source.title} · Overlay ${useChromiumPipe ? "HTML/CDP 60fps" : "FFmpeg"}`;
      console.log(promoLine);
      this.pushEngineLog(promoLine);
      return;
    }

    if (standby) {
      this.killStandbyProducer();
    }

    const offsetSec = this.getStreamOffsetSeconds(0);
    const { args, activeCodec } = this.buildPlayoutProducerArgs(
      source,
      burnOverlays,
      useChromiumPipe,
      offsetSec,
      subSetup.burnSubtitle
    );
    this.broadcastState.activeCodec = activeCodec;

    const subLogNote = subSetup.burnSubtitle
      ? ` · Legenda tela: ${subSetup.burnSubtitle.label}`
      : subSetup.ccLabel
        ? ` · CC .m3u8: ${subSetup.ccLabel}`
        : "";
    const startLine = `[FFmpeg Encoder #${this.generation}] ${this.broadcastState.width}x${this.broadcastState.height} ${this.broadcastState.targetFps}fps @ ${this.broadcastState.bitrateKbps}kbps · Codec: ${activeCodec} (${this.broadcastState.speedPreset}) · Fonte: ${source.title} · Overlays: ${
      useChromiumPipe ? "HTML/CDP 60fps" : burnOverlays.length > 0 ? `FFmpeg(${burnOverlays.length})` : "drawtext"
    }${subLogNote}`;
    console.log(startLine);
    this.pushEngineLog(startLine);

    const spawnedAt = Date.now();
    const stderrHistory: string[] = [];
    const tsState = { tsRemainder: Buffer.alloc(0) };

    try {
      const proc = spawn("ffmpeg", args, {
        stdio: [useChromiumPipe ? "pipe" : "ignore", "pipe", "pipe"],
      });
      this.broadcastState.playoutProc = proc;

      if (useChromiumPipe) {
        this.overlayPipeTimer = this.attachChromiumPipe(proc);
      }

      this.bindActiveProducerListeners(proc, source, activeCodec, useChromiumPipe, tsState, stderrHistory, spawnedAt);
    } catch (err: any) {
      this.broadcastState.lastError = err.message || "Falha ao iniciar encoder FFmpeg";
    }
  }

  private reconcileProgramSource(forceRestart = false, clearHls = false) {
    const prevSource = this.activeSource;
    const desired = this.resolveDesiredProgramSource();
    this.activeSource = desired;

    if (!this.broadcastState.active) {
      if (forceRestart) {
        this.killStandbyProducer();
        this.killPlayoutProducer();
        this.killHlsMuxer();
        this.killRtmpProcess();
      }
      return;
    }

    if (desired === "obs_live") {
      if (prevSource !== "obs_live" || forceRestart) {
        console.log("[Web TV] Alternando transmissão ao vivo para OBS Studio (RTMP).");
        this.pushEngineLog("[No ar] OBS Studio ao vivo assumiu a transmissão.");
        this.killStandbyProducer();
        this.killPlayoutProducer(true);
        this.broadcastState.currentSourceKey = "obs_live";
        this.broadcastState.currentTitle = "OBS Studio ao vivo";
        this.broadcastState.lastError = null;
        this.activeSubtitleMeta = { burnLabel: null, ccLabel: null, hasCc: false };
        this.pushTimelineSegment("obs_live", 0, [], null);
        this.recordDvrMarker("obs_live", "OBS Studio ao vivo");
        if (forceRestart || !this.broadcastState.hlsMuxerProc) {
          this.startHlsMuxer(clearHls);
        }
        if (this.rtmpState.active && (forceRestart || !this.rtmpState.process)) {
          this.startExternalRtmpRelay();
        }
      }
      return;
    }

    if (prevSource !== "playout" || forceRestart || !this.broadcastState.playoutProc) {
      console.log("[Web TV] Encoder FFmpeg assumindo transmissão autônoma.");
      this.syncOverlayTextFiles(true);
      if (forceRestart || !this.broadcastState.hlsMuxerProc) {
        this.startHlsMuxer(clearHls);
      }
      this.spawnPlayoutProducer();
      if (this.rtmpState.active && (forceRestart || !this.rtmpState.process)) {
        this.startExternalRtmpRelay();
      }
    }
  }

  public fastRestartEncoder(input: {
    preset?: ResolutionPresetId;
    width?: number;
    height?: number;
    bitrateKbps?: number;
    fps?: 24 | 30 | 60;
    audioKbps?: 128 | 192 | 256;
    keyintSeconds?: 1 | 2 | 3 | 4;
    hardware?: EncoderHardwareId;
    speedPreset?: EncoderSpeedPreset;
    audioNormMode?: AudioNormMode;
    hlsAbrEnabled?: boolean;
    hlsAbrProfile?: HlsAbrProfile;
    active?: boolean;
  }): { restartedInMs: number; generation: number; encoder: EncoderConfigSnapshot } {
    const t0 = Date.now();
    const prevWidth = this.broadcastState.width;
    const prevHeight = this.broadcastState.height;
    const prevFps = this.broadcastState.targetFps;

    const nextPreset: ResolutionPresetId =
      input.preset === "360p" ||
      input.preset === "480p" ||
      input.preset === "720p" ||
      input.preset === "1080p" ||
      input.preset === "custom"
        ? input.preset
        : this.broadcastState.preset;

    const dims =
      nextPreset === "custom"
        ? {
            width: makeEvenDimension(Number(input.width || this.broadcastState.width), 1280, 320, 3840),
            height: makeEvenDimension(Number(input.height || this.broadcastState.height), 720, 240, 2160),
          }
        : resolveDimensions(nextPreset);

    const nextBitrate = input.bitrateKbps
      ? Math.max(1000, Math.min(25000, Math.round(Number(input.bitrateKbps))))
      : this.broadcastState.bitrateKbps;

    const nextFps: 24 | 30 | 60 =
      Number(input.fps) === 24 ? 24 : Number(input.fps) === 30 ? 30 : Number(input.fps) === 60 ? 60 : this.broadcastState.targetFps;

    const nextAudio: 128 | 192 | 256 =
      Number(input.audioKbps) === 128
        ? 128
        : Number(input.audioKbps) === 256
          ? 256
          : Number(input.audioKbps) === 192
            ? 192
            : this.broadcastState.audioKbps;

    const nextKeyint: 1 | 2 | 3 | 4 =
      Number(input.keyintSeconds) === 1 ||
      Number(input.keyintSeconds) === 2 ||
      Number(input.keyintSeconds) === 3 ||
      Number(input.keyintSeconds) === 4
        ? (Number(input.keyintSeconds) as 1 | 2 | 3 | 4)
        : this.broadcastState.keyintSeconds;

    const validHwSet: EncoderHardwareId[] = ["auto", "cpu", "nvenc", "qsv", "amf", "vaapi", "videotoolbox"];
    const nextHw: EncoderHardwareId =
      input.hardware && validHwSet.includes(input.hardware) ? input.hardware : this.broadcastState.hardware;

    const validSpeedSet: EncoderSpeedPreset[] = ["ultrafast", "veryfast", "fast", "medium"];
    const nextSpeed: EncoderSpeedPreset =
      input.speedPreset && validSpeedSet.includes(input.speedPreset) ? input.speedPreset : this.broadcastState.speedPreset;

    const validAudioNormModes: AudioNormMode[] = ["off", "dynaudnorm", "loudnorm_tv", "loudnorm_loud"];
    const nextAudioNorm: AudioNormMode =
      input.audioNormMode && validAudioNormModes.includes(input.audioNormMode)
        ? input.audioNormMode
        : this.broadcastState.audioNormMode;

    const nextAbrEnabled =
      input.hlsAbrEnabled !== undefined ? Boolean(input.hlsAbrEnabled) : this.broadcastState.hlsAbrEnabled;
    const nextAbrProfile: HlsAbrProfile =
      input.hlsAbrProfile === "1080_720_480"
        ? "1080_720_480"
        : input.hlsAbrProfile === "720_480"
          ? "720_480"
          : this.broadcastState.hlsAbrProfile;

    this.broadcastState.preset = nextPreset;
    this.broadcastState.width = dims.width;
    this.broadcastState.height = dims.height;
    this.broadcastState.bitrateKbps = nextBitrate;
    this.broadcastState.targetFps = nextFps;
    this.broadcastState.audioKbps = nextAudio;
    this.broadcastState.keyintSeconds = nextKeyint;
    this.broadcastState.hardware = nextHw;
    this.broadcastState.speedPreset = nextSpeed;
    this.broadcastState.audioNormMode = nextAudioNorm;
    this.broadcastState.hlsAbrEnabled = nextAbrEnabled;
    this.broadcastState.hlsAbrProfile = nextAbrProfile;
    this.broadcastState.abrFallbackActive = false;
    this.broadcastState.abrSlowTicks = 0;
    this.broadcastState.active = input.active !== undefined ? Boolean(input.active) : true;
    this.broadcastState.startedAt = Date.now();
    this.broadcastState.fps = "0";
    this.broadcastState.bitrate = "0kbits/s";
    this.broadcastState.speed = "0x";
    this.broadcastState.lastError = null;
    this.useSafeSoftwareFallback = false;
    this.generation += 1;

    this.deps.db.updateConfig({
      webTvAutoBroadcast: this.broadcastState.active,
      webTvPreset: nextPreset,
      webTvWidth: dims.width,
      webTvHeight: dims.height,
      webTvBitrateKbps: nextBitrate,
      webTvFps: nextFps,
      webTvAudioKbps: nextAudio,
      webTvKeyintSeconds: nextKeyint,
      encoderHardware: nextHw,
      encoderPreset: nextSpeed,
      audioNormMode: nextAudioNorm,
      hlsAbrEnabled: nextAbrEnabled,
      hlsAbrProfile: nextAbrProfile,
    });

    // Kill standby, producer & HLS muxer immediately with SIGKILL and isolate the new generation playlist
    this.killStandbyProducer();
    this.killPlayoutProducer(true);
    this.killHlsMuxer(true);
    this.streamEpochMs = Date.now();
    this.hlsPlaylistPath = this.getCurrentHlsPlaylistPath(this.generation);
    this.clearHlsDirectory(this.generation);
    const cleanupGen = this.generation;
    const sweepTimer = setTimeout(() => {
      this.clearHlsDirectory(cleanupGen);
    }, 350);
    sweepTimer.unref?.();

    if (this.broadcastState.active) {
      this.reconcileProgramSource(true, false);

      const resolutionChanged = prevWidth !== dims.width || prevHeight !== dims.height;
      const fpsChanged = prevFps !== nextFps;
      if ((resolutionChanged || fpsChanged) && this.overlayCompositor.isAvailable()) {
        const nextCompositorFps = Math.max(2, Math.min(60, nextFps));
        void this.overlayCompositor.start(this.deps.port, dims.width, dims.height, nextCompositorFps).then((ok) => {
          if (ok && this.broadcastState.active && this.activeSource === "playout") {
            this.spawnPlayoutProducer();
          }
        });
      }
      if (resolutionChanged && this.obsIngestState.enabled && !this.obsIngestState.connected) {
        this.startObsIngestListener();
      }
    }

    const elapsedMs = Math.max(1, Date.now() - t0);
    this.lastRestartDurationMs = elapsedMs;
    this.lastRestartAt = Date.now();

    return {
      restartedInMs: elapsedMs,
      generation: this.generation,
      encoder: this.getEncoderSnapshot(),
    };
  }

  public getEncoderSnapshot(): EncoderConfigSnapshot {
    return {
      preset: this.broadcastState.preset,
      width: this.broadcastState.width,
      height: this.broadcastState.height,
      bitrateKbps: this.broadcastState.bitrateKbps,
      fps: this.broadcastState.targetFps,
      audioKbps: this.broadcastState.audioKbps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      hardware: this.broadcastState.hardware,
      activeCodec: this.broadcastState.activeCodec,
      speedPreset: this.broadcastState.speedPreset,
      audioNormMode: this.broadcastState.audioNormMode,
      hlsAbrEnabled: this.broadcastState.hlsAbrEnabled,
      hlsAbrProfile: this.broadcastState.hlsAbrProfile,
      abrFallbackActive: this.broadcastState.abrFallbackActive,
    };
  }

  private startWatchdogs() {
    this.intervals.push(
      setInterval(() => {
        this.syncOverlayTextFiles(false);
      }, 1000)
    );

    this.intervals.push(
      setInterval(() => {
        const bytes = this.obsIngestState.bytesSinceTick;
        this.obsIngestState.bytesSinceTick = 0;
        if (this.obsIngestState.connected) {
          this.obsIngestState.bitrateKbps = Math.round((bytes * 8) / 1000 / 2);
          if (this.activeSource === "obs_live") {
            this.broadcastState.bitrate = `${this.obsIngestState.bitrateKbps}kbits/s`;
            this.broadcastState.fps = String(this.broadcastState.targetFps);
            this.broadcastState.speed = "1.0x";
          }
        } else {
          this.obsIngestState.bitrateKbps = 0;
        }

        this.audienceTracker.sample(this.getAudienceContext());
      }, 2000)
    );

    this.intervals.push(
      setInterval(() => {
        if (!this.broadcastState.active) return;

        const desired = this.resolveDesiredProgramSource();
        if (desired !== this.activeSource) {
          this.reconcileProgramSource(false, false);
          return;
        }

        if (!this.broadcastState.hlsMuxerProc) {
          this.startHlsMuxer(false);
        }

        if (this.activeSource === "obs_live" && this.obsIngestState.connected) {
          return;
        }

        const source = this.getActiveMediaInputForFfmpeg();
        const hasManualTrigger = this.manualTriggeredOverlayIds.size > 0;
        const hasLiveAlert = Boolean(this.activeLiveAlertText);
        this.overlayCompositor.setIdleMode(!source.input && !hasManualTrigger && !hasLiveAlert);

        const compositorDims = this.overlayCompositor.getStatus();
        const dimsMatch =
          compositorDims.width === this.broadcastState.width &&
          compositorDims.height === this.broadcastState.height;
        const useChromium = this.overlayCompositor.isActive() && dimsMatch;
        const { signature: overlaySig } = this.getActiveFfmpegBurnOverlays();
        const expectedSig = useChromium ? "chromium" : overlaySig;

        if (
          source.sourceKey !== this.broadcastState.currentSourceKey ||
          expectedSig !== this.broadcastState.currentOverlaySignature ||
          useChromium !== this.broadcastState.usingChromiumOverlay ||
          !this.broadcastState.playoutProc
        ) {
          this.spawnPlayoutProducer();
        }
        this.prepareStandbyProducerIfNeeded();
      }, 400)
    );
  }

  private registerRoutes() {
    const app = this.deps.app;

    const serveMasterM3u8 = (req: express.Request, res: express.Response) => {
      const qIdx = req.originalUrl.indexOf("?");
      const querySuffix = qIdx >= 0 ? req.originalUrl.slice(qIdx) : "";
      const playlist = this.buildHlsMasterPlaylist(querySuffix);
      if (!playlist) {
        res.status(503).send("#EXTM3U\n#EXT-X-VERSION:3\n");
        return;
      }
      const byteLen = Buffer.byteLength(playlist, "utf8");
      this.audienceTracker.recordHlsHit(req, "manifest", byteLen, this.getAudienceContext());
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("X-Broadcast-Generation", String(this.generation));
      res.send(playlist);
    };

    const serveVideoM3u8 = (req: express.Request, res: express.Response) => {
      const playlist = this.buildAnnotatedHlsPlaylist();
      if (!playlist) {
        res.status(503).send("#EXTM3U\n#EXT-X-VERSION:3\n");
        return;
      }
      const byteLen = Buffer.byteLength(playlist, "utf8");
      this.audienceTracker.recordHlsHit(req, "manifest", byteLen, this.getAudienceContext());
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("X-Broadcast-Generation", String(this.generation));
      res.send(playlist);
    };

    const serveCcM3u8 = (req: express.Request, res: express.Response) => {
      const qIdx = req.originalUrl.indexOf("?");
      const querySuffix = qIdx >= 0 ? req.originalUrl.slice(qIdx) : "";
      const playlist = this.buildCcSubtitlePlaylist(querySuffix);
      if (!playlist) {
        res.status(503).send("#EXTM3U\n#EXT-X-VERSION:3\n");
        return;
      }
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(playlist);
    };

    app.get("/live/hls/stream.m3u8", serveMasterM3u8);
    app.get("/api/live/stream.m3u8", serveMasterM3u8);
    app.get("/live/hls/video.m3u8", serveVideoM3u8);
    app.get("/live/hls/abr_v:idx.m3u8", (req, res) => {
      const idx = Math.max(0, Math.min(4, Math.floor(Number(req.params.idx) || 0)));
      const playlist = this.buildAnnotatedHlsPlaylist(this.getAbrVariantPlaylistPath(idx, this.generation));
      if (!playlist) {
        res.status(503).send("#EXTM3U\n#EXT-X-VERSION:3\n");
        return;
      }
      const byteLen = Buffer.byteLength(playlist, "utf8");
      this.audienceTracker.recordHlsHit(req, "manifest", byteLen, this.getAudienceContext());
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("X-Broadcast-Generation", String(this.generation));
      res.send(playlist);
    });
    app.get("/live/hls/cc.m3u8", serveCcM3u8);
    app.get("/live/hls/cc_seg_:segName", (req, res) => {
      const vtt = this.buildCcSegmentPayload(req.params.segName || "");
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(vtt);
    });

    app.post("/api/live/subtitles/inspect", async (req, res) => {
      try {
        const { url, contentId } = req.body || {};
        let targetUrl = typeof url === "string" ? url.trim() : "";
        let itemOverride: any = null;
        if (!targetUrl && contentId) {
          itemOverride = this.deps.db.getContents().find((c) => c.id === contentId);
          targetUrl = itemOverride?.url || "";
        }
        const resolved = this.resolveMediaItemForFfmpeg(
          itemOverride || { url: targetUrl, title: "Inspect" },
          0
        );
        if (!resolved.input) {
          res.json({ success: true, tracks: [], recommendedBurnId: null, recommendedCcId: null });
          return;
        }
        const report = await inspectMediaSubtitlesAsync(resolved.input, resolved.isLocal);
        const cfg = this.deps.db.getConfig();
        const targets = pickSubtitleTargets(report, {
          mode: itemOverride?.subtitleMode || "auto",
          burnForced: cfg.subtitlesBurnForced !== false,
          burnAllDialogue: Boolean(cfg.subtitlesBurnAllDialogue),
          ccInM3u8: cfg.subtitlesCcInM3u8 !== false,
          preferredLang: cfg.subtitlesPreferredLang || "por,pt,pob,pt-br",
          externalBurnUrl: itemOverride?.subtitleUrl,
          externalCcUrl: itemOverride?.subtitleCcUrl,
        });
        res.json({
          success: true,
          tracks: report.tracks,
          recommendedBurnId: targets.burnTrack?.id || null,
          recommendedCcId: targets.ccTrack?.id || null,
        });
      } catch (err: any) {
        res.status(500).json({ error: err?.message || "Falha ao inspecionar legendas" });
      }
    });

    app.use(
      "/live/hls",
      (req, res, next) => {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (req.path.endsWith(".m3u8")) {
          res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
        } else if (req.path.endsWith(".vtt")) {
          res.setHeader("Content-Type", "text/vtt; charset=utf-8");
        } else if (req.path.endsWith(".ts")) {
          res.setHeader("Content-Type", "video/mp2t");
          res.on("finish", () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const contentLenHeader = res.getHeader("content-length");
              let bytes = contentLenHeader ? Number(contentLenHeader) : 0;
              if (!Number.isFinite(bytes) || bytes <= 0) {
                const safeRel = path.basename(req.path);
                try {
                  const full = path.join(this.hlsDir, safeRel);
                  if (fs.existsSync(full)) bytes = fs.statSync(full).size;
                } catch {}
              }
              this.audienceTracker.recordHlsHit(req, "segment", bytes, this.getAudienceContext());
            }
          });
        }
        next();
      },
      express.static(this.hlsDir)
    );

    // Hardware & GPU encoder endpoints
    app.get("/api/live/encoder/hardware", (req, res) => {
      const force = req.query.refresh === "true";
      const summary = detectEncoderHardware(force);
      res.json({
        ffmpegAvailable: summary.ffmpegAvailable,
        ffmpegVersion: summary.ffmpegVersion,
        options: summary.hardwareOptions,
        current: this.getEncoderSnapshot(),
        generation: this.generation,
        lastRestartDurationMs: this.lastRestartDurationMs,
        lastRestartAt: this.lastRestartAt,
      });
    });

    app.post("/api/live/encoder/config", (req, res) => {
      const hw = detectEncoderHardware(false);
      if (!hw.ffmpegAvailable) {
        res.status(503).json({ error: "FFmpeg não está disponível neste servidor." });
        return;
      }

      const body = req.body || {};
      const result = this.fastRestartEncoder({
        preset: body.preset,
        width: body.width,
        height: body.height,
        bitrateKbps: body.bitrateKbps,
        fps: body.fps,
        audioKbps: body.audioKbps,
        keyintSeconds: body.keyintSeconds,
        hardware: body.hardware,
        speedPreset: body.speedPreset,
        audioNormMode: body.audioNormMode,
        hlsAbrEnabled: body.hlsAbrEnabled,
        hlsAbrProfile: body.hlsAbrProfile,
        active: body.active !== undefined ? Boolean(body.active) : true,
      });

      res.json({
        success: true,
        ...result,
      });
    });

    // Replaceable "Fora do Ar" default slate image endpoints
    const slateUpload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ok = /^image\/(png|jpeg|jpg|webp)$/i.test(file.mimetype);
        if (!ok) cb(new Error("Envie uma imagem PNG, JPG ou WebP."));
        else cb(null, true);
      },
    });

    app.get("/api/live/offline-slate", (_req, res) => {
      const info = this.resolveOfflineSlateImagePath();
      const cfg = this.deps.db.getConfig();
      res.json({
        exists: Boolean(info),
        isCustom: Boolean(info?.isCustom),
        filename: info?.filename || "public/assets/off_air.jpg",
        imageUrl: `/api/live/offline-slate/image?t=${cfg.offlineSlateUpdatedAt || 0}`,
        updatedAt: cfg.offlineSlateUpdatedAt || null,
      });
    });

    app.get("/api/live/offline-slate/image", (_req, res) => {
      const info = this.resolveOfflineSlateImagePath();
      if (!info) {
        res.status(404).send("Imagem Fora do Ar não encontrada.");
        return;
      }
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.sendFile(info.path);
    });

    app.post("/api/live/offline-slate", slateUpload.single("image"), (req, res) => {
      try {
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: "Nenhum arquivo de imagem enviado." });
          return;
        }
        const mime = (file.mimetype || "").toLowerCase();
        const ext = mime.includes("png") ? ".png" : mime.includes("webp") ? ".webp" : ".jpg";
        for (const oldExt of [".png", ".jpg", ".jpeg", ".webp"]) {
          const oldFile = path.join(this.deps.dataDir, `off_air${oldExt}`);
          if (fs.existsSync(oldFile)) {
            try {
              fs.unlinkSync(oldFile);
            } catch {}
          }
        }
        const target = path.join(this.deps.dataDir, `off_air${ext}`);
        fs.writeFileSync(target, file.buffer);
        const now = Date.now();
        this.deps.db.updateConfig({ offlineSlateUpdatedAt: now });
        this.pushEngineLog(`Imagem Fora do Ar atualizada para data/off_air${ext}.`);
        if (this.broadcastState.active) {
          this.spawnPlayoutProducer();
        }
        res.json({
          success: true,
          isCustom: true,
          filename: `data/off_air${ext}`,
          imageUrl: `/api/live/offline-slate/image?t=${now}`,
          updatedAt: now,
        });
      } catch (err: any) {
        res.status(400).json({ error: err?.message || "Falha ao salvar imagem Fora do Ar." });
      }
    });

    app.delete("/api/live/offline-slate", (_req, res) => {
      for (const oldExt of [".png", ".jpg", ".jpeg", ".webp"]) {
        const oldFile = path.join(this.deps.dataDir, `off_air${oldExt}`);
        if (fs.existsSync(oldFile)) {
          try {
            fs.unlinkSync(oldFile);
          } catch {}
        }
      }
      const now = Date.now();
      this.deps.db.updateConfig({ offlineSlateUpdatedAt: now });
      this.pushEngineLog("Imagem Fora do Ar restaurada para o padrão.");
      if (this.broadcastState.active) {
        this.spawnPlayoutProducer();
      }
      res.json({
        success: true,
        isCustom: false,
        filename: "public/assets/off_air.jpg",
        imageUrl: `/api/live/offline-slate/image?t=${now}`,
        updatedAt: now,
      });
    });

    app.post("/api/live/encoder/restart", (_req, res) => {
      const hw = detectEncoderHardware(false);
      if (!hw.ffmpegAvailable) {
        res.status(503).json({ error: "FFmpeg não está disponível neste servidor." });
        return;
      }
      const result = this.fastRestartEncoder({ active: true });
      res.json({ success: true, ...result });
    });

    app.get("/api/live/status", (req, res) => {
      const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "http";
      const hostHeader = (req.headers["x-forwarded-host"] as string) || req.get("host") || `localhost:${this.deps.port}`;
      const origin = `${proto}://${hostHeader}`;
      const cfg = this.deps.db.getConfig();
      const np = this.deps.db.getNowPlaying();
      const activeItem = np.isBreakActive ? np.currentBreakAsset : np.currentContent;
      const hlsReady = Boolean(this.buildAnnotatedHlsPlaylist());
      const hw = detectEncoderHardware(false);

      res.json({
        ffmpegAvailable: hw.ffmpegAvailable,
        ffmpegVersion: hw.ffmpegVersion,
        generation: this.generation,
        lastRestartDurationMs: this.lastRestartDurationMs,
        lastRestartAt: this.lastRestartAt,
        encoder: this.getEncoderSnapshot(),
        hardwareOptions: hw.hardwareOptions,
        broadcast: {
          active: this.broadcastState.active,
          programMode: this.programMode,
          activeSource: this.activeSource,
          preset: this.broadcastState.preset,
          width: this.broadcastState.width,
          height: this.broadcastState.height,
          hlsReady,
          startedAt: this.broadcastState.startedAt,
          uptimeSeconds:
            this.broadcastState.active && this.broadcastState.startedAt
              ? Math.floor((Date.now() - this.broadcastState.startedAt) / 1000)
              : 0,
          currentTitle:
            this.activeSource === "obs_live" && this.obsIngestState.connected
              ? "OBS Studio ao vivo"
              : activeItem?.title || this.broadcastState.currentTitle || "Aguardando programação",
          fps: this.broadcastState.fps,
          bitrate: this.broadcastState.bitrate,
          speed: this.broadcastState.speed,
          activeCodec: this.broadcastState.activeCodec,
          lastError: this.broadcastState.lastError,
        },
        ingest: {
          enabled: this.obsIngestState.enabled,
          listening: this.obsIngestState.listening,
          port: this.obsIngestState.port,
          serverUrl: `rtmp://${(hostHeader || "localhost").split(":")[0]}:${this.obsIngestState.port}/live`,
          streamKey: this.obsIngestState.streamKey,
          autoTakeover: this.obsIngestState.autoTakeover,
          connected: this.obsIngestState.connected,
          connectedAt: this.obsIngestState.connectedAt,
          uptimeSeconds:
            this.obsIngestState.connected && this.obsIngestState.connectedAt
              ? Math.floor((Date.now() - this.obsIngestState.connectedAt) / 1000)
              : 0,
          bitrateKbps: this.obsIngestState.bitrateKbps,
          lastError: this.obsIngestState.lastError,
        },
        audience: this.audienceTracker.getLightweightSummary(),
        rtmp: {
          active: this.rtmpState.active,
          destinationMasked: this.maskRtmpUrl(this.rtmpState.targetUrl || cfg.rtmpPushUrl || ""),
          preset: this.rtmpState.preset,
          startedAt: this.rtmpState.startedAt,
          uptimeSeconds:
            this.rtmpState.active && this.rtmpState.startedAt
              ? Math.floor((Date.now() - this.rtmpState.startedAt) / 1000)
              : 0,
          currentTitle: this.rtmpState.currentTitle || this.broadcastState.currentTitle,
          fps: this.rtmpState.fps,
          bitrate: this.rtmpState.bitrate,
          speed: this.rtmpState.speed,
          lastError: this.rtmpState.lastError,
        },
        liveAlertText: this.activeLiveAlertText,
        hlsDelaySeconds: this.getHlsDelaySeconds(),
        isPlaying: np.isPlaying,
        emergencyActive: np.emergencyActive,
        isBreakActive: np.isBreakActive,
        nowPlayingTitle: activeItem?.title || null,
        overlaysBurnedIn: this.overlayCompositor.isActive() || Boolean(this.fontBold),
        compositor: this.overlayCompositor.getStatus(),
        preload: this.preloadStatus,
        bitrateKbps: this.broadcastState.bitrateKbps,
        fpsTarget: this.broadcastState.targetFps,
        burnedOverlays: this.getActiveFfmpegBurnOverlays(np).overlays.map((o) => ({
          id: o.id,
          name: o.name,
          kind: o.kind,
          trigger: o.trigger,
        })),
        calloutOverlays: this.deps.db
          .getCustomOverlays()
          .filter(
            (o) =>
              o.active &&
              (o.overlayType === "lottie" ||
                o.overlayType === "media" ||
                Boolean(o.bakedVideoPath) ||
                Boolean(o.mediaUrl))
          )
          .map((o) => ({
            id: o.id,
            name: o.name,
            kind: o.overlayType === "lottie" || o.bakedVideoPath ? "lottie" : "media",
            trigger: o.lottieTrigger || (o.overlayType === "lottie" ? "break_start" : "always"),
            baked: Boolean(o.bakedVideoPath || o.mediaUrl),
            durationSeconds: Number(o.lottieDurationSeconds || 6),
            triggered: (this.manualTriggeredOverlayIds.get(o.id) || 0) > Date.now(),
          })),
        dvrWindowSeconds: this.HLS_DVR_SECONDS,
        dvrMarkers: [...this.dvrMarkers].reverse(),
        subtitles: {
          burnLabel: this.activeSubtitleMeta.burnLabel,
          ccLabel: this.activeSubtitleMeta.ccLabel,
          hasCc: this.activeSubtitleMeta.hasCc,
          ccInM3u8: cfg.subtitlesCcInM3u8 !== false,
        },
        urls: {
          hlsUrl: `${origin}/live/hls/stream.m3u8`,
          livePage: `${origin}/live`,
          m3uUrl: `${origin}/api/playlist.m3u`,
          epgUrl: `${origin}/api/epg.xml`,
        },
      });
    });

    app.get("/api/live/dvr/markers", (_req, res) => {
      res.json({
        success: true,
        dvrWindowSeconds: this.HLS_DVR_SECONDS,
        markers: [...this.dvrMarkers].reverse(),
      });
    });

    app.get("/api/live/audience", (req, res) => {
      const minutes = Math.max(5, Math.min(180, Number(req.query.minutes) || 60));
      const snapshot = this.audienceTracker.getSnapshot(minutes, this.getAudienceContext());
      res.json(snapshot);
    });

    app.post("/api/live/audience/reset", (_req, res) => {
      this.audienceTracker.reset();
      res.json({ success: true });
    });

    app.post("/api/live/mode", (req, res) => {
      const modeRaw = req.body?.mode;
      if (modeRaw !== "auto" && modeRaw !== "playout" && modeRaw !== "obs_live") {
        res.status(400).json({ error: "Modo inválido. Use auto, playout ou obs_live." });
        return;
      }
      if (modeRaw === "obs_live" && !this.obsIngestState.connected) {
        res.status(409).json({ error: "O OBS Studio ainda não está transmitindo para a entrada RTMP." });
        return;
      }
      this.programMode = modeRaw;
      this.reconcileProgramSource(false, false);
      res.json({
        success: true,
        programMode: this.programMode,
        activeSource: this.activeSource,
      });
    });

    app.post("/api/live/ingest/config", (req, res) => {
      const body = req.body || {};
      const nextEnabled =
        body.enabled !== undefined ? Boolean(body.enabled) : this.obsIngestState.enabled;
      const nextAutoTakeover =
        body.autoTakeover !== undefined ? Boolean(body.autoTakeover) : this.obsIngestState.autoTakeover;
      let nextPort = this.obsIngestState.port;
      if (body.port !== undefined) {
        const parsedPort = Math.round(Number(body.port));
        if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
          res.status(400).json({ error: "Porta RTMP inválida (use entre 1024 e 65535)." });
          return;
        }
        nextPort = parsedPort;
      }

      const needsRestart =
        nextEnabled !== this.obsIngestState.enabled || nextPort !== this.obsIngestState.port;

      this.obsIngestState.enabled = nextEnabled;
      this.obsIngestState.port = nextPort;
      this.obsIngestState.autoTakeover = nextAutoTakeover;

      this.deps.db.updateConfig({
        rtmpIngestEnabled: nextEnabled,
        rtmpIngestPort: nextPort,
        rtmpAutoTakeover: nextAutoTakeover,
      });

      if (needsRestart) {
        if (nextEnabled) {
          this.startObsIngestListener();
        } else {
          this.killObsIngestProcess();
          if (this.programMode === "obs_live") this.programMode = "auto";
          this.reconcileProgramSource(false, false);
        }
      } else {
        this.reconcileProgramSource(false, false);
      }

      res.json({
        success: true,
        enabled: this.obsIngestState.enabled,
        port: this.obsIngestState.port,
        autoTakeover: this.obsIngestState.autoTakeover,
        listening: this.obsIngestState.listening,
        connected: this.obsIngestState.connected,
      });
    });

    app.post("/api/live/ingest/regenerate-key", (_req, res) => {
      const nextKey = crypto.randomBytes(12).toString("hex");
      this.obsIngestState.streamKey = nextKey;
      this.deps.db.updateConfig({ rtmpIngestKey: nextKey });
      if (this.obsIngestState.enabled) {
        this.startObsIngestListener();
      }
      this.pushEngineLog("[OBS RTMP] Chave de transmissão regenerada.");
      res.json({ success: true, streamKey: nextKey });
    });

    app.post("/api/live/broadcast/start", (req, res) => {
      const hw = detectEncoderHardware(false);
      if (!hw.ffmpegAvailable) {
        res.status(503).json({ error: "FFmpeg não está disponível neste servidor." });
        return;
      }
      const { preset, width, height, bitrateKbps, fps, audioKbps, keyintSeconds, hardware, speedPreset } =
        req.body || {};
      const result = this.fastRestartEncoder({
        preset,
        width,
        height,
        bitrateKbps,
        fps,
        audioKbps,
        keyintSeconds,
        hardware,
        speedPreset,
        active: true,
      });
      res.json({
        success: true,
        preset: result.encoder.preset,
        bitrateKbps: result.encoder.bitrateKbps,
        fps: result.encoder.fps,
        ...result,
      });
    });

    app.post("/api/live/broadcast/stop", (_req, res) => {
      this.stopBroadcastNow();
      res.json({ success: true });
    });

    app.post("/api/live/rtmp/start", (req, res) => {
      const hw = detectEncoderHardware(false);
      if (!hw.ffmpegAvailable) {
        res.status(503).json({ error: "FFmpeg não está disponível neste servidor." });
        return;
      }
      const { rtmpUrl, preset } = req.body || {};
      const candidateUrl = (typeof rtmpUrl === "string" && rtmpUrl.trim()) || this.deps.db.getConfig().rtmpPushUrl || "";
      if (!this.isValidRtmpDestination(candidateUrl)) {
        res.status(400).json({ error: "URL RTMP inválida. Use rtmp://servidor/app/chave ou rtmps://..." });
        return;
      }

      const validPreset: "480p" | "720p" | "1080p" =
        preset === "480p" || preset === "1080p" ? preset : "720p";
      this.rtmpState.targetUrl = candidateUrl.trim();
      this.rtmpState.preset = validPreset;
      this.rtmpState.active = true;
      this.rtmpState.startedAt = Date.now();
      this.rtmpState.fps = "0";
      this.rtmpState.bitrate = "0kbits/s";
      this.rtmpState.speed = "0x";
      this.rtmpState.lastError = null;
      this.deps.db.updateConfig({ rtmpPushUrl: this.rtmpState.targetUrl, rtmpPushPreset: validPreset });

      if (!this.broadcastState.active) {
        this.broadcastState.active = true;
        this.broadcastState.startedAt = Date.now();
        this.startHlsMuxer();
        this.spawnPlayoutProducer();
      }
      this.startExternalRtmpRelay();

      res.json({
        success: true,
        destinationMasked: this.maskRtmpUrl(this.rtmpState.targetUrl),
        preset: validPreset,
      });
    });

    app.post("/api/live/rtmp/stop", (_req, res) => {
      this.rtmpState.active = false;
      this.rtmpState.startedAt = null;
      this.rtmpState.fps = "0";
      this.rtmpState.bitrate = "0kbits/s";
      this.rtmpState.speed = "0x";
      this.rtmpState.lastError = null;
      this.killRtmpProcess();
      res.json({ success: true });
    });

    app.post("/api/live/alert", (req, res) => {
      const { message } = req.body || {};
      this.activeLiveAlertText = typeof message === "string" ? message.trim().slice(0, 220) : "";
      res.json({ success: true, liveAlertText: this.activeLiveAlertText });
    });

    app.delete("/api/live/alert", (_req, res) => {
      this.activeLiveAlertText = "";
      res.json({ success: true, liveAlertText: "" });
    });
  }
}
