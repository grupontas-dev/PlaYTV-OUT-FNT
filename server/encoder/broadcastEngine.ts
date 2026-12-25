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
  AudienceSourceKind,
  EncoderConfigSnapshot,
  EncoderHardwareId,
  NowPlayingState,
  PlayoutConfig,
} from "../../src/types.js";
import { HtmlOverlayCompositor } from "../../src/htmlOverlayCompositor.js";
import {
  buildVideoEncoderSpec,
  detectEncoderHardware,
  makeEvenDimension,
  markHardwareCodecFailed,
  resolveDimensions,
  type EncoderSpeedPreset,
  type ResolutionPresetId,
} from "./hardware.js";
import { AudienceTracker, type AudienceContext } from "./audienceTracker.js";
import {
  MasterSignalGenerator,
  RawFrameQueue,
  resolveSafeSlatePath,
  type ActiveSignalLayer,
} from "./signalGenerator.js";
import { VtxMpegtsHub } from "./mpegtsHub.js";
import { VtxMediaNormalizer } from "./normalizer.js";
import {
  buildGstreamerObsIngestArgs,
  detectGstreamerRuntime,
  getMcrWorkerInfo,
  isValidSrtUri,
  isValidUdpMulticastHost,
  maskStreamUri,
  resolveGstreamerVideoEncoder,
} from "./gstreamer.js";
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
}

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const OBS_SILENCE_TIMEOUT_MS = 5000;

export class BroadcastEngine {
  private deps: BroadcastEngineDeps;
  private hlsDir: string;
  private hlsPlaylistPath: string;
  private subsCacheDir: string;

  private overlayCompositor = new HtmlOverlayCompositor();
  private signalGenerator = new MasterSignalGenerator();
  private mpegtsHub = new VtxMpegtsHub(8);
  private normalizer!: VtxMediaNormalizer;
  private audienceTracker: AudienceTracker;

  private lastCleanupAt = Date.now();
  private manualTriggeredOverlayIds = new Map<string, number>();
  private webmDecoderCache = new Map<string, "libvpx-vp9" | "libvpx" | null>();
  private audioStreamCache = new Map<
    string,
    { hasAudio: boolean; preferredIndex: number; durationSeconds: number | null; unknown?: boolean }
  >();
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
  private recentLogs: string[] = [];

  private readonly HLS_DVR_SECONDS = 60;
  private readonly DEFAULT_HLS_DELAY_SECONDS = 4;

  private generation = 1;
  private lastRestartDurationMs = 0;
  private lastRestartAt: number | null = null;
  private streamEpochMs = Date.now();
  private masterRestartTimer: NodeJS.Timeout | null = null;
  private useSafeSoftwareFallback = false;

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
  private warmedSourceKeys = new Set<string>();

  private broadcastState = {
    active: true,
    preset: "720p" as ResolutionPresetId,
    width: 1280,
    height: 720,
    bitrateKbps: 4500,
    targetFps: 30 as 24 | 30 | 60,
    audioKbps: 192 as 128 | 192 | 256,
    keyintSeconds: 2 as 1 | 2 | 3 | 4,
    hardware: "auto" as EncoderHardwareId,
    activeCodec: "libx264",
    speedPreset: "ultrafast" as EncoderSpeedPreset,
    renderBufferSeconds: 2,
    cpuThreads: 0,
    outputMode: "multi_ts" as "multi_ts" | "hls_only",
    hlsSegmentSeconds: 4 as 2 | 4 | 6 | 10,
    hlsListSize: 10,
    ringBufferMb: 8,
    overlayCompositorEnabled: true,
    overlayCaptureFps: 6,
    overlayCaptureWidth: 0,
    startedAt: null as number | null,
    currentSourceKey: "",
    currentSeekSeconds: 0,
    currentTitle: "Fora do Ar",
    fps: "0",
    bitrate: "0kbits/s",
    speed: "0x",
    lastError: null as string | null,
  };

  private rtmpState = {
    active: false,
    targetUrl: "",
    preset: "1080p" as "480p" | "720p" | "1080p",
    startedAt: null as number | null,
    currentTitle: "",
    fps: "0",
    bitrate: "0kbits/s",
    speed: "0x",
    lastError: null as string | null,
    process: null as ReturnType<typeof spawn> | null,
  };

  private srtState = {
    active: false,
    mode: "caller" as "caller" | "listener",
    uri: "",
    latencyMs: 120,
    lastError: null as string | null,
  };

  private udpState = {
    active: false,
    host: "239.0.0.1",
    port: 5000,
    ttl: 4,
    lastError: null as string | null,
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
    queue: null as RawFrameQueue | null,
  };

  private intervals: NodeJS.Timeout[] = [];

  constructor(deps: BroadcastEngineDeps) {
    this.deps = deps;
    this.hlsDir = path.join(deps.dataDir, "hls");
    this.hlsPlaylistPath = path.join(this.hlsDir, "stream_gen_1.m3u8");
    this.subsCacheDir = path.join(deps.dataDir, "subs_cache");
    this.normalizer = new VtxMediaNormalizer(deps.dataDir);
    this.audienceTracker = new AudienceTracker(path.join(deps.dataDir, "audience_stats.json"));
    this.loadConfigIntoState();

    this.signalGenerator.setOverlayProvider(
      () => this.overlayCompositor.getLatestFrame(),
      () => Math.max(2, this.overlayCompositor.getTargetFps()),
      () => {
        const layer = this.getDesiredMediaLayerInfo();
        const hasManual = this.manualTriggeredOverlayIds.size > 0;
        const hasAlert = Boolean(this.activeLiveAlertText);
        return layer.kind === "offline" && !hasManual && !hasAlert;
      }
    );
  }

  private getCurrentHlsPlaylistPath(gen = this.generation): string {
    return path.join(this.hlsDir, `stream_gen_${gen}.m3u8`);
  }

  private loadConfigIntoState() {
    const cfg = this.deps.db.getConfig();
    const cfgPatch: Partial<PlayoutConfig> = {};

    // One-time migration to VTX stable 720p30 multi-protocol defaults so legacy 1080p60 configs don't saturate CPU on boot;
    // subsequent live edits via Ajustes persist normally with vtxEngineInitialized = true.
    if (!cfg.vtxEngineInitialized) {
      cfgPatch.vtxEngineInitialized = true;
      cfgPatch.webTvPreset = "720p";
      cfgPatch.webTvWidth = 1280;
      cfgPatch.webTvHeight = 720;
      cfgPatch.webTvBitrateKbps = 4500;
      cfgPatch.webTvFps = 30;
      cfgPatch.hlsSegmentSeconds = 4;
      cfgPatch.outputMode = "multi_ts";
      if (!cfg.stationName || cfg.stationName === "FPlayout TV") {
        cfgPatch.stationName = "VTX";
      }
      if (!cfg.autoWatermarkText || cfg.autoWatermarkText === "FPLAYOUT") {
        cfgPatch.autoWatermarkText = "VTX";
      }
    }
    if (cfg.webTvAutoBroadcast === undefined) cfgPatch.webTvAutoBroadcast = true;
    // VTX defaults to ultra-stable 720p30 multi-protocol MPEG-TS hub (>2x real-time on 4 vCPU, zero PotPlayer buffer)
    if (!cfg.webTvPreset) cfgPatch.webTvPreset = "720p";
    if (!cfg.webTvBitrateKbps) cfgPatch.webTvBitrateKbps = 4500;
    if (!cfg.webTvFps) cfgPatch.webTvFps = 30;
    if (!cfg.webTvAudioKbps) cfgPatch.webTvAudioKbps = 192;
    if (!cfg.webTvKeyintSeconds) cfgPatch.webTvKeyintSeconds = 2;
    if (!cfg.encoderHardware) cfgPatch.encoderHardware = "auto";
    if (!cfg.encoderPreset) cfgPatch.encoderPreset = "ultrafast";
    if (!cfg.outputMode) cfgPatch.outputMode = "multi_ts";
    if (!cfg.hlsSegmentSeconds) cfgPatch.hlsSegmentSeconds = 4;
    if (!cfg.hlsListSize) cfgPatch.hlsListSize = 10;
    if (!cfg.ringBufferMb) cfgPatch.ringBufferMb = 8;
    if (cfg.overlayCompositorEnabled === undefined) cfgPatch.overlayCompositorEnabled = true;
    if (!cfg.overlayCaptureFps) cfgPatch.overlayCaptureFps = 5;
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
    this.broadcastState.bitrateKbps = Math.max(1000, Math.min(25000, Number(updated.webTvBitrateKbps) || 4500));
    this.broadcastState.targetFps =
      updated.webTvFps === 24 || updated.webTvFps === 30 || updated.webTvFps === 60
        ? updated.webTvFps
        : 30;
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
    this.broadcastState.cpuThreads = Math.max(0, Math.min(16, Math.round(Number(updated.encoderCpuThreads) || 0)));
    this.broadcastState.outputMode = updated.outputMode === "hls_only" ? "hls_only" : "multi_ts";
    this.broadcastState.hlsSegmentSeconds =
      updated.hlsSegmentSeconds === 2 ||
      updated.hlsSegmentSeconds === 4 ||
      updated.hlsSegmentSeconds === 6 ||
      updated.hlsSegmentSeconds === 10
        ? updated.hlsSegmentSeconds
        : 4;
    this.broadcastState.hlsListSize = Math.max(3, Math.min(20, Math.round(Number(updated.hlsListSize) || 10)));
    this.broadcastState.ringBufferMb = Math.max(2, Math.min(64, Math.round(Number(updated.ringBufferMb) || 8)));
    this.broadcastState.overlayCompositorEnabled = updated.overlayCompositorEnabled !== false;
    this.broadcastState.overlayCaptureFps = Math.max(1, Math.min(30, Math.round(Number(updated.overlayCaptureFps) || 6)));
    this.broadcastState.overlayCaptureWidth = Math.max(0, Math.min(1920, Math.round(Number(updated.overlayCaptureWidth) || 0)));
    this.mpegtsHub.setRingBufferMb(this.broadcastState.ringBufferMb);
    const rawBufSec = Number(updated.renderBufferSeconds);
    this.broadcastState.renderBufferSeconds = Number.isFinite(rawBufSec)
      ? Math.max(0, Math.min(10, Math.round(rawBufSec)))
      : 2;
    this.rtmpState.preset = (updated.rtmpPushPreset || "720p") as "480p" | "720p" | "1080p";

    this.srtState.active = Boolean(updated.srtOutputEnabled && updated.srtOutputUri);
    this.srtState.mode = updated.srtOutputMode === "listener" ? "listener" : "caller";
    this.srtState.uri = String(updated.srtOutputUri || "");
    this.srtState.latencyMs = Math.max(20, Math.min(5000, Math.round(Number(updated.srtLatencyMs) || 120)));

    this.udpState.active = Boolean(updated.udpOutputEnabled && updated.udpMulticastHost);
    this.udpState.host = String(updated.udpMulticastHost || "239.0.0.1");
    this.udpState.port = Math.max(1024, Math.min(65535, Math.round(Number(updated.udpMulticastPort) || 5000)));
    this.udpState.ttl = Math.max(1, Math.min(64, Math.round(Number(updated.udpMulticastTtl) || 4)));

    this.obsIngestState.enabled = updated.rtmpIngestEnabled !== false;
    this.obsIngestState.port = Math.max(1024, Math.min(65535, Math.round(Number(updated.rtmpIngestPort) || 1935)));
    this.obsIngestState.streamKey = (updated.rtmpIngestKey || crypto.randomBytes(12).toString("hex")).trim();
    this.obsIngestState.autoTakeover = updated.rtmpAutoTakeover !== false;
  }

  public init(deferSpawn = true) {
    this.ensureDirectories(true);
    this.registerRoutes();
    this.startWatchdogs();

    if (!deferSpawn) {
      this.startBroadcastServices();
    }

    process.on("exit", () => this.shutdown());
  }

  public startBroadcastServices() {
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.broadcastState.lastError = gst.note;
      this.pushEngineLog(`[Worker GStreamer] ${gst.note}`);
      return;
    }
    const slatePath = this.resolveOfflineSlateImagePath()?.path || null;
    this.signalGenerator.configure(
      this.broadcastState.width,
      this.broadcastState.height,
      this.broadcastState.targetFps,
      slatePath
    );

    if (this.broadcastState.active && !this.signalGenerator.isMasterRunning()) {
      this.broadcastState.startedAt = Date.now();
      this.startMasterPipeline(false);
      this.syncMediaLayer(false);
    }
    if (this.srtState.active && this.srtState.uri) {
      this.mpegtsHub.startSrtOutput({
        uri: this.srtState.uri,
        mode: this.srtState.mode,
        latencyMs: this.srtState.latencyMs,
      });
    }
    if (this.udpState.active && this.udpState.host) {
      this.mpegtsHub.startUdpOutput({
        host: this.udpState.host,
        port: this.udpState.port,
        ttl: this.udpState.ttl,
      });
    }
    if (this.obsIngestState.enabled && !this.obsIngestState.proc) {
      this.startObsIngestListener();
    }
  }

  public startCompositorDelayed() {
    const gst = detectGstreamerRuntime(false);
    if (!gst.available || !this.overlayCompositor.isAvailable()) return;
    if (!this.broadcastState.overlayCompositorEnabled) return;
    setTimeout(() => {
      if (!this.broadcastState.overlayCompositorEnabled) return;
      const targetCompositorFps = Math.max(1, Math.min(30, this.broadcastState.overlayCaptureFps || 6));
      this.overlayCompositor.setLiveCaptureLimits({
        maxWidth: this.broadcastState.overlayCaptureWidth > 0 ? this.broadcastState.overlayCaptureWidth : null,
        targetFps: targetCompositorFps,
      });
      void this.overlayCompositor
        .start(this.deps.port, this.broadcastState.width, this.broadcastState.height, targetCompositorFps)
        .then((ok) => {
          if (ok && this.broadcastState.active && this.broadcastState.overlayCompositorEnabled) {
            const st = this.overlayCompositor.getStatus();
            this.pushEngineLog(
              `[VTX Overlay] Compositor HTML/CDP ativo (${st.width}x${st.height} @ ${st.targetFps}fps → canal ${this.broadcastState.width}x${this.broadcastState.height} @ ${this.broadcastState.targetFps}fps).`
            );
            this.startMasterPipeline(false);
          }
        });
    }, 2200);
  }

  private pushEngineLog(line: string) {
    const clean = (line || "").trim();
    if (!clean) return;
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    this.recentLogs.push(`[${ts}] ${clean.slice(0, 320)}`);
    if (this.recentLogs.length > 80) this.recentLogs.shift();
  }

  public isBroadcastActive(): boolean {
    return this.broadcastState.active && this.signalGenerator.isMasterRunning();
  }

  public getBroadcastPid(): number | null {
    return this.signalGenerator.getStats().masterPid;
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
    if (this.masterRestartTimer) {
      clearTimeout(this.masterRestartTimer);
      this.masterRestartTimer = null;
    }
    this.deps.db.updateConfig({ webTvAutoBroadcast: false });
    this.signalGenerator.clearStandbyMedia();
    this.signalGenerator.clearActiveMedia();
    this.signalGenerator.stopMasterEncoder(false);
    this.mpegtsHub.stopHlsRemux();
    this.mpegtsHub.markActive(false);
    this.pushEngineLog("Gerador de sinal mestre VTX parado pelo operador.");
  }

  public resolveOfflineSlateImagePath(): { path: string; isCustom: boolean; filename: string } | null {
    const found = resolveSafeSlatePath(this.deps.dataDir);
    if (!found) return null;
    const isCustom = found.startsWith(this.deps.dataDir);
    return {
      path: found,
      isCustom,
      filename: isCustom ? `data/${path.basename(found)}` : `public/assets/${path.basename(found)}`,
    };
  }

  public shutdown() {
    for (const timer of this.intervals) clearInterval(timer);
    this.intervals = [];
    if (this.masterRestartTimer) {
      clearTimeout(this.masterRestartTimer);
      this.masterRestartTimer = null;
    }
    this.audienceTracker.flush();
    void this.overlayCompositor.stop();
    this.killObsIngestProcess();
    this.killRtmpProcess();
    this.mpegtsHub.destroy();
    this.signalGenerator.dispose();
  }

  public isUsingChromiumOverlay(): boolean {
    return this.overlayCompositor.isActive();
  }

  public triggerManualOverlay(id: string, durationSeconds: number) {
    this.manualTriggeredOverlayIds.set(id, Date.now() + durationSeconds * 1000);
    this.overlayCompositor.setIdleMode(false);
    if (this.isUsingChromiumOverlay()) {
      this.pushEngineLog(`[Overlay] Chamada (${id}) disparada ao vivo sem interromper o sinal.`);
    }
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
      this.pushEngineLog("[Overlay] Atualização aplicada ao vivo no compositor HTML/CDP.");
    }
  }

  public notifyPlayoutTransition() {
    if (!this.broadcastState.active || this.activeSource === "obs_live") return;
    this.syncMediaLayer(false);
  }

  /**
   * Immediately repositions ONLY the decoupled Media Layer decoder to the requested timestamp.
   * Master clock, overlay compositor, and HLS output stay 100% live with zero discontinuity.
   */
  public notifyPlayoutSeek(targetSeconds?: number) {
    if (!this.broadcastState.active || this.activeSource === "obs_live") return;
    this.syncMediaLayer(true, targetSeconds);
  }

  public getSyncFlags() {
    return {
      rtmpActive: this.rtmpState.active,
      webTvActive: this.broadcastState.active,
      generation: this.generation,
      programMode: this.programMode,
      activeSource: this.activeSource,
      activeLayer: this.signalGenerator.getStats().activeLayer,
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
    return Math.max(0, Math.min(20, Math.round(Number(raw))));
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
      if (!fs.existsSync(this.subsCacheDir)) fs.mkdirSync(this.subsCacheDir, { recursive: true });
      if (clearHlsOnBoot) this.clearHlsDirectory();
    } catch {}
  }

  private clearHlsDirectory(preserveGeneration?: number) {
    try {
      if (!fs.existsSync(this.hlsDir)) fs.mkdirSync(this.hlsDir, { recursive: true });
      const keepPrefix = preserveGeneration ? `seg_${preserveGeneration}_` : null;
      const keepPlaylist = preserveGeneration ? `stream_gen_${preserveGeneration}.m3u8` : null;
      for (const file of fs.readdirSync(this.hlsDir)) {
        if (file.endsWith(".ts") || file.endsWith(".m3u8") || file.endsWith(".tmp")) {
          if (keepPrefix && (file.startsWith(keepPrefix) || file === keepPlaylist)) continue;
          try {
            fs.unlinkSync(path.join(this.hlsDir, file));
          } catch {}
        }
      }
    } catch {}
  }

  private pruneStaleArtifacts() {
    this.clearHlsDirectory(this.generation);
    try {
      if (!fs.existsSync(this.subsCacheDir)) return;
      const entries = fs
        .readdirSync(this.subsCacheDir)
        .map((name) => {
          const full = path.join(this.subsCacheDir, name);
          try {
            const st = fs.statSync(full);
            return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
          } catch {
            return null;
          }
        })
        .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let i = 32; i < entries.length; i++) {
        try {
          fs.unlinkSync(entries[i].full);
        } catch {}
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
    return filePath.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  }

  private getPlayableHlsSegments(): {
    headerLines: string[];
    playableEntries: Array<{ meta: string[]; file: string; duration: number; programDateMs: number | null }>;
  } | null {
    const playlistPath = this.getCurrentHlsPlaylistPath(this.generation);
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
      } else if (line !== "#EXT-X-ENDLIST" && !line.startsWith("#EXT-X-DISCONTINUITY")) {
        pendingMeta.push(line);
      }
    }

    if (segmentEntries.length === 0) return null;

    const delaySeconds = this.getHlsDelaySeconds();
    let playableEntries = segmentEntries;
    if (delaySeconds > 0 && segmentEntries.length > 2) {
      let heldDuration = 0;
      let cutoff = segmentEntries.length;
      while (cutoff > 1 && heldDuration < delaySeconds) {
        cutoff -= 1;
        heldDuration += segmentEntries[cutoff].duration;
      }
      playableEntries = segmentEntries.slice(0, cutoff);
    }

    return { headerLines, playableEntries };
  }

  private buildAnnotatedHlsPlaylist(): string | null {
    const parsed = this.getPlayableHlsSegments();
    if (!parsed) return null;
    const { headerLines, playableEntries } = parsed;

    const out: string[] = [];
    const insertedMarkerIds = new Set<string>();
    let hasStartTag = headerLines.some((l) => l.startsWith("#EXT-X-START:"));
    let activeBreakOpen = false;
    const segMsWindow = Math.max(2000, this.broadcastState.keyintSeconds * 1000);

    for (const h of headerLines) {
      if (h.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE")) continue;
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
    const mediaPlaylist = this.buildAnnotatedHlsPlaylist();
    if (!mediaPlaylist) return null;

    const cfg = this.deps.db.getConfig();
    const recentHasCc =
      this.activeSubtitleMeta.hasCc ||
      this.timelineHistory.slice(-3).some((seg) => seg.cues && seg.cues.length > 0);

    if (cfg.subtitlesCcInM3u8 === false || !recentHasCc) {
      return mediaPlaylist;
    }

    const bandwidthBps = Math.max(
      400000,
      Math.round((this.broadcastState.bitrateKbps + this.broadcastState.audioKbps) * 1000 * 1.15)
    );
    const resolution = `${this.broadcastState.width}x${this.broadcastState.height}`;
    const q = querySuffix || "";
    const ccName = (this.activeSubtitleMeta.ccLabel || "Closed Captions (CC)").replace(/"/g, "'").slice(0, 60);

    return [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-INDEPENDENT-SEGMENTS",
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="cc",NAME="${ccName}",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,LANGUAGE="pt",URI="/live/hls/cc.m3u8${q}"`,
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
        h.startsWith("#EXT-X-MEDIA-SEQUENCE:")
      ) {
        out.push(h);
      }
    }
    if (!out.some((l) => l.startsWith("#EXTM3U"))) out.unshift("#EXTM3U");

    const q = querySuffix || "";
    for (const entry of playableEntries) {
      for (const mLine of entry.meta) {
        if (mLine.startsWith("#EXT-X-PROGRAM-DATE-TIME:") || mLine.startsWith("#EXTINF:")) {
          out.push(mLine);
        }
      }
      out.push(`cc_seg_${entry.file.replace(/\.ts$/i, ".vtt")}${q}`);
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

  private getDesiredMediaLayerInfo(): { kind: ActiveSignalLayer; title: string } {
    if (!this.broadcastState.active) return { kind: "offline", title: "Sinal parado" };
    if (this.activeSource === "obs_live" && this.obsIngestState.connected) {
      return { kind: "obs_live", title: "OBS Studio ao vivo" };
    }
    const np = this.deps.db.getNowPlaying();
    if (np.emergencyActive) return { kind: "offline", title: "Fora do Ar" };
    const activeItem = np.isBreakActive ? np.currentBreakAsset : np.currentContent;
    if (!activeItem?.url) return { kind: "offline", title: "Fora do Ar" };
    return { kind: "media", title: activeItem.title || "Programação" };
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
    const title = np.currentContent?.title || this.broadcastState.currentTitle || "Fora do Ar";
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
      return (u.protocol === "rtmp:" || u.protocol === "rtmps:") && Boolean(u.hostname);
    } catch {
      return false;
    }
  }

  private buildAspectRatioFilterChain(width: number, height: number): string[] {
    const targetRatio = (width / Math.max(1, height)).toFixed(4);
    const ultraWideThreshold = Math.max(1.9, (width / Math.max(1, height)) * 1.07).toFixed(4);
    return [
      "scale=w='trunc(iw*sar/2)*2':h=ih:flags=fast_bilinear",
      "setsar=1",
      `scale=w='if(gt(a,${ultraWideThreshold}),-2,if(gt(a,${targetRatio}),${width},-2))':h='if(gt(a,${ultraWideThreshold}),${height},if(gt(a,${targetRatio}),-2,${height}))':flags=fast_bilinear`,
      `crop=w='min(iw,${width})':h='min(ih,${height})':x='(iw-min(iw,${width}))/2':y='(ih-min(ih,${height}))/2'`,
      `pad=${width}:${height}:(${width}-iw)/2:(${height}-ih)/2:color=0x0D0F12`,
      "setsar=1",
    ];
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
        title: "Fora do Ar",
        sourceKey: "offline",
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
      // Automatically prefer pre-normalized VTX MP4 when available for effortless real-time decoding
      const normalized = activeItem.id ? this.normalizer.getNormalizedPath(activeItem.id) : null;
      const effectivePath = normalized || localPath;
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
      title: "Fora do Ar",
      sourceKey: "offline",
      isEmergency: false,
    };
  }

  private getActiveMediaInputForFfmpeg() {
    const injected = this.deps.injectCachedUrls(this.deps.db.getNowPlaying());
    if (injected.emergencyActive) {
      return {
        input: null,
        isLocal: false,
        seekSeconds: 0,
        title: "Fora do Ar",
        sourceKey: "emergency",
        isEmergency: true,
      };
    }
    const activeItem = injected.isBreakActive ? injected.currentBreakAsset : injected.currentContent;
    const seekSeconds = injected.isBreakActive ? injected.breakElapsedSeconds || 0 : injected.elapsedSeconds || 0;
    return this.resolveMediaItemForFfmpeg(activeItem, seekSeconds);
  }

  private getUpcomingMediaInputForFfmpeg() {
    const injected = this.deps.injectCachedUrls(this.deps.db.getNowPlaying());
    if (injected.emergencyActive) return { source: null, remainingSeconds: null };

    if (injected.isBreakActive && injected.currentBreakAsset) {
      const dur = Number(injected.currentBreakAsset.duration || 0);
      const elapsed = Number(injected.breakElapsedSeconds || 0);
      const remaining = dur > 0 ? Math.max(0, dur - elapsed) : null;
      if (Array.isArray(injected.breakQueue) && injected.breakQueue.length > 0) {
        return { source: this.resolveMediaItemForFfmpeg(injected.breakQueue[0], 0), remainingSeconds: remaining };
      }
      if (injected.currentContent && !String(injected.currentContent.id || "").startsWith("c-break-")) {
        return {
          source: this.resolveMediaItemForFfmpeg(injected.currentContent, Number(injected.elapsedSeconds || 0)),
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

  private resolveSubtitleForSource(source: {
    input: string | null;
    isLocal: boolean;
    seekSeconds: number;
    subtitleUrl?: string;
    subtitleCcUrl?: string;
    subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
  }): { burnSubtitle: PreparedBurnSubtitle | null; ccCues: SubtitleCue[]; ccLabel: string | null } {
    if (!source.input) return { burnSubtitle: null, ccCues: [], ccLabel: null };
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
    const ccCues = targets.ccTrack ? extractWebVttCues(source.input, source.isLocal, targets.ccTrack) : [];
    return {
      burnSubtitle,
      ccCues,
      ccLabel: targets.ccTrack ? targets.ccTrack.label : null,
    };
  }

  private pushTimelineSegment(sourceKey: string, seekSeconds: number, cues: SubtitleCue[], ccLabel: string | null) {
    const nowMs = Date.now();
    const last = this.timelineHistory[this.timelineHistory.length - 1];
    if (last && last.endMs === null) last.endMs = nowMs;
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

  private pickPreferredAudioStreamInfo(rawJson: string): {
    hasAudio: boolean;
    preferredIndex: number;
    durationSeconds: number | null;
  } {
    try {
      const parsed = JSON.parse(rawJson || "{}");
      const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
      const durNum = Number(parsed?.format?.duration);
      const durationSeconds = Number.isFinite(durNum) && durNum > 0 ? durNum : null;
      if (streams.length === 0) {
        return { hasAudio: false, preferredIndex: 0, durationSeconds };
      }
      const isPortuguese = (s: any): boolean => {
        const lang = String(s?.tags?.language || "").trim().toLowerCase();
        const title = String(s?.tags?.title || "").trim().toLowerCase();
        if (["por", "pt", "pob", "pt-br", "pt_br", "ptb"].includes(lang)) return true;
        return /\b(portugu[eê]s|dublado|brasil|brazil|pt[-_\s]?br)\b/.test(title);
      };
      const ptIdx = streams.findIndex((s) => isPortuguese(s));
      if (ptIdx >= 0) return { hasAudio: true, preferredIndex: ptIdx, durationSeconds };
      const defaultIdx = streams.findIndex((s) => s?.disposition?.default === 1);
      return { hasAudio: true, preferredIndex: defaultIdx >= 0 ? defaultIdx : 0, durationSeconds };
    } catch {
      return { hasAudio: true, preferredIndex: 0, durationSeconds: null };
    }
  }

  private setAudioStreamCache(
    inputPath: string,
    info: { hasAudio: boolean; preferredIndex: number; durationSeconds: number | null; unknown?: boolean }
  ) {
    if (this.audioStreamCache.size >= 120) {
      const firstKey = this.audioStreamCache.keys().next().value;
      if (firstKey) this.audioStreamCache.delete(firstKey);
    }
    this.audioStreamCache.set(inputPath, info);
  }

  private probeAudioStreamSelection(
    inputPath: string,
    isLocal: boolean
  ): { hasAudio: boolean; preferredIndex: number; durationSeconds: number | null; unknown?: boolean } {
    const cached = this.audioStreamCache.get(inputPath);
    if (cached) return cached;

    try {
      const res = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "a",
          "-show_entries",
          "stream=index:stream_tags=language,title:stream_disposition=default:format=duration",
          "-of",
          "json",
          inputPath,
        ],
        { encoding: "utf8", timeout: isLocal ? 2500 : 4000 }
      );
      if (res.status === 0 && res.stdout && res.stdout.trim()) {
        const info = this.pickPreferredAudioStreamInfo(res.stdout);
        this.setAudioStreamCache(inputPath, info);
        return info;
      }
    } catch {}

    const fallback = { hasAudio: true, preferredIndex: 0, durationSeconds: null, unknown: true };
    if (isLocal) this.setAudioStreamCache(inputPath, fallback);
    return fallback;
  }

  private warmAudioStreamCache(inputPath: string, isLocal: boolean) {
    if (!inputPath || this.audioStreamCache.has(inputPath)) return;
    try {
      const proc = spawn(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "a",
          "-show_entries",
          "stream=index:stream_tags=language,title:stream_disposition=default:format=duration",
          "-of",
          "json",
          inputPath,
        ],
        { stdio: ["ignore", "pipe", "ignore"] }
      );
      let out = "";
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
      }, isLocal ? 3000 : 5000);
      timer.unref?.();
      proc.stdout?.on("data", (chunk: Buffer) => {
        if (out.length < 65536) out += chunk.toString("utf8");
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 && out.trim()) {
          this.setAudioStreamCache(inputPath, this.pickPreferredAudioStreamInfo(out));
        }
      });
      proc.on("error", () => clearTimeout(timer));
    } catch {}
  }

  private pruneExpiredManualTriggers(nowMs = Date.now()) {
    for (const [id, expiresAt] of this.manualTriggeredOverlayIds.entries()) {
      if (nowMs >= expiresAt) this.manualTriggeredOverlayIds.delete(id);
    }
  }

  private isOverlayTriggeredNow(o: any, np: NowPlayingState, nowMs = Date.now()): boolean {
    if (!o || !o.active) return false;
    if ((this.manualTriggeredOverlayIds.get(o.id) || 0) > nowMs) return true;
    const isBreak = Boolean(np.isBreakActive);
    if (o.programOnly && (!np.isPlaying || isBreak || np.emergencyActive || !np.currentContent)) {
      return false;
    }
    const trigger = o.lottieTrigger || (o.overlayType === "lottie" ? "break_start" : "always");
    const breakElapsed = Number(np.breakElapsedSeconds || 0);
    const breakDur = Number(np.currentBreakAsset?.duration || 0);
    const calloutDur = Math.max(2, Math.min(60, Number(o.lottieDurationSeconds || 6)));
    if (trigger === "manual") return false;
    if (trigger === "break_all") return isBreak;
    if (trigger === "break_start") return isBreak && breakElapsed <= calloutDur;
    if (trigger === "break_end") {
      return isBreak && breakDur > 0 && breakElapsed >= Math.max(0, breakDur - calloutDur);
    }
    return true;
  }

  /**
   * Starts or restarts the SINGLE persistent Master Encoder & HLS Generator.
   * Never restarts on movie change, EOF, seek, or OBS connect/disconnect!
   */
  private startMasterPipeline(clearExisting = false) {
    if (this.masterRestartTimer) {
      clearTimeout(this.masterRestartTimer);
      this.masterRestartTimer = null;
    }
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.broadcastState.lastError = gst.note;
      return;
    }
    if (!this.broadcastState.active) return;

    if (clearExisting) {
      this.clearHlsDirectory(this.generation);
      this.streamEpochMs = Date.now();
    }

    const gen = this.generation;
    this.hlsPlaylistPath = this.getCurrentHlsPlaylistPath(gen);
    const segPattern = path.join(this.hlsDir, `seg_${gen}_%05d.ts`);
    const slatePath = this.resolveOfflineSlateImagePath()?.path || null;
    this.signalGenerator.configure(
      this.broadcastState.width,
      this.broadcastState.height,
      this.broadcastState.targetFps,
      slatePath
    );

    const encoderSpec = buildVideoEncoderSpec({
      hardware: this.broadcastState.hardware,
      speedPreset: this.broadcastState.speedPreset,
      bitrateKbps: this.broadcastState.bitrateKbps,
      isSlate: false,
      fps: this.broadcastState.targetFps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      safeSoftwareFallback: this.useSafeSoftwareFallback,
      cpuThreads: this.broadcastState.cpuThreads,
    });
    const activeGstEncoder = resolveGstreamerVideoEncoder(this.broadcastState.hardware, gst);
    this.broadcastState.activeCodec = activeGstEncoder;

    if (this.broadcastState.overlayCompositorEnabled) {
      this.overlayCompositor.setLiveCaptureLimits({
        maxWidth: this.broadcastState.overlayCaptureWidth > 0 ? this.broadcastState.overlayCaptureWidth : null,
        targetFps: this.broadcastState.overlayCaptureFps,
      });
    }
    const compDims = this.overlayCompositor.getCaptureDimensions();
    const useOverlayPipe = this.broadcastState.overlayCompositorEnabled && this.overlayCompositor.isActive();

    const useMultiTs = this.broadcastState.outputMode !== "hls_only";
    if (useMultiTs) {
      this.mpegtsHub.resetStream();
      this.mpegtsHub.setRingBufferMb(this.broadcastState.ringBufferMb);
      this.mpegtsHub.startHlsRemux({
        playlistPath: this.hlsPlaylistPath,
        segmentPattern: segPattern,
        segmentSeconds: this.broadcastState.hlsSegmentSeconds,
        listSize: this.broadcastState.hlsListSize,
      });
    } else {
      this.mpegtsHub.stopHlsRemux();
    }

    const startedAt = Date.now();
    const started = this.signalGenerator.startMasterEncoder({
      width: this.broadcastState.width,
      height: this.broadcastState.height,
      fps: this.broadcastState.targetFps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      hlsPlaylistPath: this.hlsPlaylistPath,
      hlsSegmentPattern: segPattern,
      hlsListSize: this.broadcastState.hlsListSize,
      hlsSegmentSeconds: this.broadcastState.hlsSegmentSeconds,
      outputMode: this.broadcastState.outputMode,
      onMpegtsData: useMultiTs ? (chunk) => this.mpegtsHub.push(chunk) : undefined,
      encoderPreInputArgs: encoderSpec.preInputArgs,
      encoderPostFilterSuffix: encoderSpec.postFilterSuffix,
      encoderArgs: encoderSpec.encodeArgs,
      codecName: activeGstEncoder,
      bitrateKbps: this.broadcastState.bitrateKbps,
      hardware: this.broadcastState.hardware,
      speedPreset: this.broadcastState.speedPreset,
      cpuThreads: this.broadcastState.cpuThreads,
      audioKbps: this.broadcastState.audioKbps,
      useOverlayPipe,
      overlayWidth: compDims.width,
      overlayHeight: compDims.height,
      overlayFps: this.broadcastState.overlayCaptureFps,
      onStats: (st) => {
        if (st.fps) this.broadcastState.fps = st.fps;
        if (st.bitrate) this.broadcastState.bitrate = st.bitrate;
        if (st.speed) this.broadcastState.speed = st.speed;
      },
      onError: (msg) => {
        this.broadcastState.lastError = msg;
        this.pushEngineLog(`[Gerador Mestre] ${msg}`);
      },
      onClose: (code, stderrTail) => {
        if (!this.broadcastState.active) return;
        const ranMs = Date.now() - startedAt;
        if (code !== 0 && code !== null && encoderSpec.codec !== "libx264") {
          markHardwareCodecFailed(encoderSpec.codec, stderrTail);
          if (this.broadcastState.hardware !== "auto" && this.broadcastState.hardware !== "cpu") {
            this.broadcastState.hardware = "auto";
            this.deps.db.updateConfig({ encoderHardware: "auto" });
          }
          this.pushEngineLog(`[Gerador Mestre] Fallback automático de ${encoderSpec.codec} para CPU libx264.`);
        } else if (
          code !== 0 &&
          code !== null &&
          encoderSpec.codec === "libx264" &&
          ranMs < 5000 &&
          !this.useSafeSoftwareFallback
        ) {
          this.useSafeSoftwareFallback = true;
        }
        this.masterRestartTimer = setTimeout(() => {
          if (this.broadcastState.active && !this.signalGenerator.isMasterRunning()) {
            this.startMasterPipeline(false);
          }
        }, code === 0 ? 50 : 600);
        this.masterRestartTimer.unref?.();
      },
    });

    if (started) {
      if (!this.broadcastState.startedAt) this.broadcastState.startedAt = Date.now();
      this.broadcastState.lastError = null;
      this.pushEngineLog(
        `[Sinal Mestre #${gen}] ${this.broadcastState.width}x${this.broadcastState.height} @ ${this.broadcastState.targetFps}fps · ${encoderSpec.codec} (${this.broadcastState.bitrateKbps}kbps) · Overlay: ${
          useOverlayPipe ? "HTML/CDP ao vivo" : "aguardando compositor"
        }`
      );
    }
  }

  private buildDecoderSubtitleFilter(burnSubtitle: PreparedBurnSubtitle | null): {
    textFilter: string;
    bitmapSubIndex: number | null;
  } {
    if (!burnSubtitle) return { textFilter: "", bitmapSubIndex: null };
    if (burnSubtitle.kind === "bitmap" && burnSubtitle.subIndex !== undefined) {
      return { textFilter: "", bitmapSubIndex: burnSubtitle.subIndex };
    }
    if (burnSubtitle.kind === "text" && burnSubtitle.filePath && fs.existsSync(burnSubtitle.filePath)) {
      const cfg = this.deps.db.getConfig();
      const subsFontSize = Math.max(12, Math.min(48, Number(cfg.subtitlesFontSize) || 22));
      const escaped = this.escapeFfmpegFilterPath(burnSubtitle.filePath);
      const textFilter = burnSubtitle.isAss
        ? `ass='${escaped}'`
        : `subtitles='${escaped}':force_style='FontSize=${subsFontSize},OutlineColour=&H80000000,BorderStyle=1,Outline=2,Shadow=1'`;
      return { textFilter, bitmapSubIndex: null };
    }
    return { textFilter: "", bitmapSubIndex: null };
  }

  /**
   * Synchronizes the decoupled Media Layer decoder WITHOUT touching the master encoder or HLS muxer.
   * When no file is active or on error/EOF, master clock hard-cuts instantaneously to Fora do Ar.
   */
  private syncMediaLayer(forceSeekRestart = false, seekOverrideSeconds?: number) {
    if (!this.broadcastState.active || this.activeSource === "obs_live") {
      return;
    }

    const source = this.getActiveMediaInputForFfmpeg();
    const targetSeek =
      seekOverrideSeconds !== undefined ? Math.max(0, Math.floor(seekOverrideSeconds)) : source.seekSeconds;

    // Empty / Emergency / Unavailable file -> hard cut immediately to Base Layer (Fora do Ar)
    if (!source.input) {
      if (this.broadcastState.currentSourceKey !== source.sourceKey || this.signalGenerator.getActiveMedia()) {
        this.signalGenerator.clearActiveMedia();
        this.broadcastState.currentSourceKey = source.sourceKey;
        this.broadcastState.currentSeekSeconds = 0;
        this.broadcastState.currentTitle = "Fora do Ar";
        this.activeSubtitleMeta = { burnLabel: null, ccLabel: null, hasCc: false };
      }
      return;
    }

    const curHandle = this.signalGenerator.getActiveMedia();
    const sameSource = source.sourceKey === this.broadcastState.currentSourceKey;
    const seekDelta = Math.abs(targetSeek - this.broadcastState.currentSeekSeconds);

    if (!forceSeekRestart && sameSource && curHandle && !curHandle.eof) {
      return;
    }
    if (forceSeekRestart && sameSource && curHandle && !curHandle.eof && seekDelta < 1) {
      return;
    }

    const isNewSource = !sameSource;
    this.broadcastState.currentSourceKey = source.sourceKey;
    this.broadcastState.currentSeekSeconds = targetSeek;
    this.broadcastState.currentTitle = source.title;

    if (isNewSource && !source.isEmergency && source.sourceKey !== "offline") {
      const npNow = this.deps.db.getNowPlaying();
      const markerKind: DvrMarker["kind"] = npNow.isBreakActive ? "break" : "program";
      const markerDur = npNow.isBreakActive ? npNow.currentBreakAsset?.duration : npNow.currentContent?.duration;
      this.recordDvrMarker(markerKind, source.title, markerDur);
    }

    // Try promoting pre-warmed standby decoder on natural transition (0ms swap!)
    if (!forceSeekRestart && this.signalGenerator.promoteStandbyIfMatches(source.sourceKey, targetSeek)) {
      this.pushEngineLog(`[Camada de Mídia] Troca instantânea (pré-aquecido): ${source.title}`);
      return;
    }

    const subSetup = this.resolveSubtitleForSource({ ...source, seekSeconds: targetSeek });
    this.activeSubtitleMeta = {
      burnLabel: subSetup.burnSubtitle?.label || null,
      ccLabel: subSetup.ccLabel,
      hasCc: subSetup.ccCues.length > 0,
    };
    this.pushTimelineSegment(source.sourceKey, targetSeek, subSetup.ccCues, subSetup.ccLabel);

    const audioInfo = this.probeAudioStreamSelection(source.input, source.isLocal);
    const { textFilter, bitmapSubIndex } = this.buildDecoderSubtitleFilter(subSetup.burnSubtitle);

    const handle = this.signalGenerator.spawnMediaDecoder(
      {
        sourceKey: source.sourceKey,
        title: source.title,
        input: source.input,
        isLocal: source.isLocal,
        seekSeconds: targetSeek,
        audioPreferredIndex: audioInfo.preferredIndex,
        hasAudio: audioInfo.hasAudio,
        audioUnknown: audioInfo.unknown,
        burnSubtitleFilter: textFilter,
        bitmapSubIndex,
        aspectChainParts: this.buildAspectRatioFilterChain(
          this.broadcastState.width,
          this.broadcastState.height
        ),
        width: this.broadcastState.width,
        height: this.broadcastState.height,
        fps: this.broadcastState.targetFps,
      },
      "active",
      {
        onReady: () => {
          if (forceSeekRestart) {
            this.pushEngineLog(`[Seek] Reposicionado instantaneamente em ${targetSeek}s: ${source.title}`);
          } else {
            this.pushEngineLog(`[Camada de Mídia] No ar: ${source.title}${targetSeek > 0 ? ` (${targetSeek}s)` : ""}`);
          }
        },
        onEof: (closedHandle, code) => {
          if (this.activeSource !== "playout" || !this.broadcastState.active) return;
          const ranMs = Date.now() - closedHandle.spawnedAt;
          if (closedHandle.error) {
            this.pushEngineLog(`[Camada de Mídia] Falha/EOF em "${closedHandle.title}" — corte seco para Fora do Ar.`);
          }
          if (code === 0 && ranMs > 1200) {
            const advanced = this.deps.onProducerEarlyEof?.(closedHandle.sourceKey);
            if (advanced) return;
          }
          // Keep currentSourceKey intact on sudden error so we don't spin-loop restarting a dead URL;
          // the master clock already hard-cut instantaneously to Fora do Ar.
          if (code !== 0 && ranMs < 1500) {
            this.broadcastState.lastError = closedHandle.error || `Falha ao abrir mídia (exit ${code})`;
          }
        },
      }
    );

    if (!handle) {
      this.signalGenerator.clearActiveMedia();
      this.broadcastState.lastError = "Falha ao iniciar decodificador de mídia.";
    }
  }

  private prepareStandbyMediaIfNeeded() {
    if (!this.broadcastState.active || this.activeSource === "obs_live") return;
    const { source: upcoming, remainingSeconds } = this.getUpcomingMediaInputForFfmpeg();
    if (!upcoming || !upcoming.input) {
      this.signalGenerator.clearStandbyMedia();
      this.preloadStatus = {
        nextSourceKey: "",
        nextTitle: "",
        warmed: false,
        standbyReady: false,
        remainingSeconds,
      };
      return;
    }

    if (remainingSeconds !== null && remainingSeconds <= 25 && !this.warmedSourceKeys.has(upcoming.sourceKey)) {
      this.warmedSourceKeys.add(upcoming.sourceKey);
      this.warmAudioStreamCache(upcoming.input, upcoming.isLocal);
    }

    if (remainingSeconds !== null && remainingSeconds <= 10) {
      const existing = this.signalGenerator.getStandbyMedia();
      if (!existing || existing.sourceKey !== upcoming.sourceKey || existing.eof) {
        const audioInfo = this.probeAudioStreamSelection(upcoming.input, upcoming.isLocal);
        this.signalGenerator.spawnMediaDecoder(
          {
            sourceKey: upcoming.sourceKey,
            title: upcoming.title,
            input: upcoming.input,
            isLocal: upcoming.isLocal,
            seekSeconds: upcoming.seekSeconds,
            audioPreferredIndex: audioInfo.preferredIndex,
            hasAudio: audioInfo.hasAudio,
            audioUnknown: audioInfo.unknown,
            aspectChainParts: this.buildAspectRatioFilterChain(
              this.broadcastState.width,
              this.broadcastState.height
            ),
            width: this.broadcastState.width,
            height: this.broadcastState.height,
            fps: this.broadcastState.targetFps,
          },
          "standby"
        );
      }
    }

    const stats = this.signalGenerator.getStats();
    this.preloadStatus = {
      nextSourceKey: upcoming.sourceKey,
      nextTitle: upcoming.title,
      warmed: this.warmedSourceKeys.has(upcoming.sourceKey),
      standbyReady: stats.standbyReady,
      remainingSeconds: remainingSeconds !== null ? Math.round(remainingSeconds) : null,
    };
  }

  private killRtmpProcess() {
    this.mpegtsHub.stopRtmpRelay();
    if (this.rtmpState.process) {
      const p = this.rtmpState.process;
      this.rtmpState.process = null;
      try {
        p.removeAllListeners("close");
        p.kill("SIGTERM");
      } catch {}
    }
  }

  /**
   * External RTMP Push Relay reads zero-copy straight from the in-memory VTX MPEG-TS Hub
   * (when in multi_ts mode) or falls back to local HLS output. Zero double encoding!
   */
  private startExternalRtmpRelay() {
    this.killRtmpProcess();
    const gst = detectGstreamerRuntime(false);
    if (!this.rtmpState.active || !this.rtmpState.targetUrl) return;
    if (!gst.available) {
      this.rtmpState.lastError = "GStreamer (gst-launch-1.0) ausente — disponível no container Docker.";
      return;
    }

    this.rtmpState.lastError = null;
    this.rtmpState.currentTitle = this.broadcastState.currentTitle;
    if (this.broadcastState.outputMode !== "hls_only") {
      this.mpegtsHub.startRtmpRelay(this.rtmpState.targetUrl);
      return;
    }
    this.rtmpState.lastError = "Ative o modo Multi-protocolo (TS) para enviar RTMP via GStreamer.";
  }

  private killObsIngestProcess() {
    if (this.obsIngestState.restartTimer) {
      clearTimeout(this.obsIngestState.restartTimer);
      this.obsIngestState.restartTimer = null;
    }
    this.signalGenerator.setObsQueue(null, false);
    if (this.obsIngestState.queue) {
      this.obsIngestState.queue.dispose();
      this.obsIngestState.queue = null;
    }
    if (this.obsIngestState.proc) {
      const proc = this.obsIngestState.proc;
      this.obsIngestState.proc = null;
      try {
        proc.removeAllListeners("close");
        proc.removeAllListeners("error");
        proc.stdout?.removeAllListeners("data");
        (proc.stdio?.[3] as any)?.removeAllListeners?.("data");
        proc.kill("SIGKILL");
      } catch {}
    }
    this.obsIngestState.listening = false;
    this.obsIngestState.connected = false;
    this.obsIngestState.connectedAt = null;
    this.obsIngestState.bitrateKbps = 0;
    this.obsIngestState.bytesSinceTick = 0;
  }

  /**
   * Rebuilt OBS Studio RTMP Ingest Listener (v5.0.0):
   * - Uses `-rtmp_listen 1 -rtmp_live live` for reliable OBS publish handshake
   * - Decodes DIRECTLY to raw yuv420p (pipe:1) + 48kHz stereo PCM (pipe:3)
   *   feeding the Master Signal Generator (zero duplicate H.264 encode, overlays preserved, zero HLS discontinuity!)
   * - Active silence watchdog catches half-open drops and reopens listening cleanly.
   */
  private startObsIngestListener() {
    this.killObsIngestProcess();
    const gst = detectGstreamerRuntime(false);
    if (!this.obsIngestState.enabled) return;
    if (!gst.available) {
      this.obsIngestState.lastError = "GStreamer (gst-launch-1.0) ausente — ingestão OBS ativa no container Docker com MediaMTX.";
      return;
    }

    const workerInfo = getMcrWorkerInfo();
    const port = this.obsIngestState.port;
    const key = this.obsIngestState.streamKey;
    if (!key) {
      this.obsIngestState.lastError = "Chave de transmissão RTMP vazia. Gere uma nova chave.";
      return;
    }

    const w = this.broadcastState.width;
    const h = this.broadcastState.height;
    const fps = this.broadcastState.targetFps;
    const frameBytes = Math.floor((w * h * 3) / 2);

    const obsQueue = new RawFrameQueue({
      frameBytes,
      maxFrames: 12,
      maxAudioBytes: 768 * 1024,
    });
    this.obsIngestState.queue = obsQueue;

    const sourceUrl =
      workerInfo.obsTransport === "srt"
        ? `srt://0.0.0.0:${port}?mode=listener`
        : `${workerInfo.mediamtxUrl}/${key}`;

    const args = buildGstreamerObsIngestArgs({
      transport: workerInfo.obsTransport,
      sourceUrl,
      width: w,
      height: h,
      fps,
    });

    this.obsIngestState.lastError = null;
    this.obsIngestState.listening = true;
    this.obsIngestState.connected = false;
    this.obsIngestState.connectedAt = null;
    this.obsIngestState.bitrateKbps = 0;
    this.obsIngestState.bytesSinceTick = 0;
    this.obsIngestState.lastDataAt = 0;

    try {
      const proc = spawn("gst-launch-1.0", args, { stdio: ["ignore", "pipe", "pipe", "pipe"] });
      this.obsIngestState.proc = proc;
      this.pushEngineLog(
        workerInfo.obsTransport === "srt"
          ? `[OBS SRT] Escutando via GStreamer na porta ${port} (${w}x${h} @ ${fps}fps).`
          : `[OBS MediaMTX] Conectado ao broker via GStreamer rtmpsrc (${w}x${h} @ ${fps}fps).`
      );

      const markConnected = (bytesLen: number) => {
        const now = Date.now();
        this.obsIngestState.lastDataAt = now;
        this.obsIngestState.bytesSinceTick += bytesLen;
        if (!this.obsIngestState.connected) {
          this.obsIngestState.connected = true;
          this.obsIngestState.connectedAt = now;
          this.obsIngestState.lastError = null;
          this.pushEngineLog(`[OBS] Transmissão ao vivo conectada via GStreamer.`);
          this.reconcileProgramSource();
        }
      };

      proc.stdout?.on("data", (chunk: Buffer) => {
        if (this.obsIngestState.proc !== proc) return;
        markConnected(chunk.length);
        obsQueue.pushVideoData(chunk);
      });

      const audioStream = proc.stdio[3] as NodeJS.ReadableStream | undefined;
      audioStream?.on("data", (chunk: Buffer) => {
        if (this.obsIngestState.proc !== proc) return;
        this.obsIngestState.lastDataAt = Date.now();
        this.obsIngestState.bytesSinceTick += chunk.length;
        obsQueue.pushAudioData(chunk);
      });

      let lastErrLines: string[] = [];
      proc.stderr?.on("data", (chunk: Buffer) => {
        if (this.obsIngestState.proc !== proc) return;
        const rawText = this.sanitizeSecretText(chunk.toString("utf8")).trim();
        if (!rawText) return;
        const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (const l of lines) {
          if (/EOF timestamp not reliable|Last message repeated/i.test(l)) continue;
          lastErrLines.push(l);
          if (lastErrLines.length > 6) lastErrLines.shift();
        }
        // Only record meaningful errors while not in a clean post-disconnect EOF
        const meaningful = lines.find((l) =>
          /address already in use|bind failed|cannot open|failed|invalid|unauthorized|key|refused|handshake|codec|unsupported/i.test(l)
        );
        if (meaningful && !(this.obsIngestState.connected && /input\/output error/i.test(meaningful))) {
          const clean = /address already in use|bind failed/i.test(meaningful)
            ? `Porta ${port} já está em uso por outro processo.`
            : meaningful.slice(0, 220);
          this.obsIngestState.lastError = clean;
          this.pushEngineLog(`[OBS RTMP] ${clean}`);
        }
      });

      proc.on("error", (err) => {
        if (this.obsIngestState.proc !== proc) return;
        this.obsIngestState.lastError = this.sanitizeSecretText(err.message);
        this.obsIngestState.listening = false;
        this.obsIngestState.connected = false;
        this.obsIngestState.connectedAt = null;
        this.obsIngestState.proc = null;
        this.signalGenerator.setObsQueue(null, false);
        this.reconcileProgramSource();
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
        this.obsIngestState.lastDataAt = 0;
        this.signalGenerator.setObsQueue(null, false);
        obsQueue.dispose();
        if (this.obsIngestState.queue === obsQueue) this.obsIngestState.queue = null;

        if (wasConnected) {
          this.obsIngestState.lastError = null;
          this.pushEngineLog("[OBS RTMP] OBS desconectado. Retornando ao canal automaticamente.");
        }
        this.reconcileProgramSource();

        if (this.obsIngestState.enabled) {
          const portBusy = Boolean(this.obsIngestState.lastError && /em uso|already in use/i.test(this.obsIngestState.lastError));
          const delayMs = portBusy ? 4000 : 750;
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

  private reconcileProgramSource() {
    const prevSource = this.activeSource;
    const desired = this.resolveDesiredProgramSource();
    this.activeSource = desired;

    if (!this.broadcastState.active) return;

    if (desired === "obs_live") {
      if (prevSource !== "obs_live") {
        this.signalGenerator.clearActiveMedia();
        this.signalGenerator.setObsQueue(this.obsIngestState.queue, true);
        this.broadcastState.currentSourceKey = "obs_live";
        this.broadcastState.currentTitle = "OBS Studio ao vivo";
        this.activeSubtitleMeta = { burnLabel: null, ccLabel: null, hasCc: false };
        this.pushTimelineSegment("obs_live", 0, [], null);
        this.recordDvrMarker("obs_live", "OBS Studio ao vivo");
        this.pushEngineLog("[No ar] OBS Studio ao vivo assumiu a Camada de Mídia (overlays mantidos).");
      }
      return;
    }

    if (prevSource !== "playout") {
      this.signalGenerator.setObsQueue(null, false);
      this.broadcastState.currentSourceKey = "";
      this.pushEngineLog("[No ar] Retornando da entrada OBS para o playout/Fora do Ar.");
      this.syncMediaLayer(false);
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
    renderBufferSeconds?: number;
    cpuThreads?: number;
    outputMode?: "multi_ts" | "hls_only";
    hlsSegmentSeconds?: 2 | 4 | 6 | 10;
    hlsListSize?: number;
    ringBufferMb?: number;
    overlayCompositorEnabled?: boolean;
    overlayCaptureFps?: number;
    overlayCaptureWidth?: number;
    active?: boolean;
  }): { restartedInMs: number; generation: number; encoder: EncoderConfigSnapshot } {
    const t0 = Date.now();
    const prevWidth = this.broadcastState.width;
    const prevHeight = this.broadcastState.height;
    const prevFps = this.broadcastState.targetFps;

    const nextPreset: ResolutionPresetId =
      input.preset && ["360p", "480p", "720p", "1080p", "custom"].includes(input.preset)
        ? input.preset
        : this.broadcastState.preset;
    const dims =
      nextPreset === "custom"
        ? {
            width: makeEvenDimension(Number(input.width || this.broadcastState.width), this.broadcastState.width, 320, 3840),
            height: makeEvenDimension(Number(input.height || this.broadcastState.height), this.broadcastState.height, 240, 2160),
          }
        : resolveDimensions(nextPreset);

    const nextBitrate =
      input.bitrateKbps !== undefined && Number.isFinite(Number(input.bitrateKbps))
        ? Math.max(1000, Math.min(25000, Math.round(Number(input.bitrateKbps))))
        : this.broadcastState.bitrateKbps;
    const nextFps: 24 | 30 | 60 =
      input.fps === 24 || input.fps === 30 || input.fps === 60 ? input.fps : this.broadcastState.targetFps;
    const nextAudio: 128 | 192 | 256 =
      input.audioKbps === 128 || input.audioKbps === 192 || input.audioKbps === 256
        ? input.audioKbps
        : this.broadcastState.audioKbps;
    const nextKeyint: 1 | 2 | 3 | 4 =
      input.keyintSeconds === 1 ||
      input.keyintSeconds === 2 ||
      input.keyintSeconds === 3 ||
      input.keyintSeconds === 4
        ? input.keyintSeconds
        : this.broadcastState.keyintSeconds;
    const validHwSet: EncoderHardwareId[] = ["auto", "cpu", "nvenc", "qsv", "amf", "vaapi", "videotoolbox"];
    const nextHw: EncoderHardwareId =
      input.hardware && validHwSet.includes(input.hardware) ? input.hardware : this.broadcastState.hardware;
    const validSpeedSet: EncoderSpeedPreset[] = ["ultrafast", "veryfast", "fast", "medium"];
    const nextSpeed: EncoderSpeedPreset =
      input.speedPreset && validSpeedSet.includes(input.speedPreset) ? input.speedPreset : this.broadcastState.speedPreset;
    const nextRenderBufferSeconds =
      input.renderBufferSeconds !== undefined && Number.isFinite(Number(input.renderBufferSeconds))
        ? Math.max(0, Math.min(10, Math.round(Number(input.renderBufferSeconds))))
        : this.broadcastState.renderBufferSeconds;
    const nextCpuThreads =
      input.cpuThreads !== undefined && Number.isFinite(Number(input.cpuThreads))
        ? Math.max(0, Math.min(16, Math.round(Number(input.cpuThreads))))
        : this.broadcastState.cpuThreads;
    const nextOutputMode: "multi_ts" | "hls_only" =
      input.outputMode === "hls_only" || input.outputMode === "multi_ts"
        ? input.outputMode
        : this.broadcastState.outputMode;
    const nextHlsSeg: 2 | 4 | 6 | 10 =
      input.hlsSegmentSeconds === 2 ||
      input.hlsSegmentSeconds === 4 ||
      input.hlsSegmentSeconds === 6 ||
      input.hlsSegmentSeconds === 10
        ? input.hlsSegmentSeconds
        : this.broadcastState.hlsSegmentSeconds;
    const nextHlsList =
      input.hlsListSize !== undefined && Number.isFinite(Number(input.hlsListSize))
        ? Math.max(3, Math.min(12, Math.round(Number(input.hlsListSize))))
        : this.broadcastState.hlsListSize;
    const nextRingMb =
      input.ringBufferMb !== undefined && Number.isFinite(Number(input.ringBufferMb))
        ? Math.max(2, Math.min(64, Math.round(Number(input.ringBufferMb))))
        : this.broadcastState.ringBufferMb;
    const nextOvEnabled =
      input.overlayCompositorEnabled !== undefined
        ? Boolean(input.overlayCompositorEnabled)
        : this.broadcastState.overlayCompositorEnabled;
    const nextOvFps =
      input.overlayCaptureFps !== undefined && Number.isFinite(Number(input.overlayCaptureFps))
        ? Math.max(1, Math.min(30, Math.round(Number(input.overlayCaptureFps))))
        : this.broadcastState.overlayCaptureFps;
    const nextOvWidth =
      input.overlayCaptureWidth !== undefined && Number.isFinite(Number(input.overlayCaptureWidth))
        ? Math.max(0, Math.min(1920, Math.round(Number(input.overlayCaptureWidth))))
        : this.broadcastState.overlayCaptureWidth;

    this.broadcastState.preset = nextPreset;
    this.broadcastState.width = dims.width;
    this.broadcastState.height = dims.height;
    this.broadcastState.bitrateKbps = nextBitrate;
    this.broadcastState.targetFps = nextFps;
    this.broadcastState.audioKbps = nextAudio;
    this.broadcastState.keyintSeconds = nextKeyint;
    this.broadcastState.hardware = nextHw;
    this.broadcastState.speedPreset = nextSpeed;
    this.broadcastState.renderBufferSeconds = nextRenderBufferSeconds;
    this.broadcastState.cpuThreads = nextCpuThreads;
    this.broadcastState.outputMode = nextOutputMode;
    this.broadcastState.hlsSegmentSeconds = nextHlsSeg;
    this.broadcastState.hlsListSize = nextHlsList;
    this.broadcastState.ringBufferMb = nextRingMb;
    this.broadcastState.overlayCompositorEnabled = nextOvEnabled;
    this.broadcastState.overlayCaptureFps = nextOvFps;
    this.broadcastState.overlayCaptureWidth = nextOvWidth;
    this.broadcastState.active = input.active !== undefined ? Boolean(input.active) : true;
    this.broadcastState.startedAt = Date.now();
    this.broadcastState.fps = "0";
    this.broadcastState.bitrate = "0kbits/s";
    this.broadcastState.speed = "0x";
    this.broadcastState.lastError = null;
    this.broadcastState.currentSourceKey = "";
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
      renderBufferSeconds: nextRenderBufferSeconds,
      encoderCpuThreads: nextCpuThreads,
      outputMode: nextOutputMode,
      hlsSegmentSeconds: nextHlsSeg,
      hlsListSize: nextHlsList,
      ringBufferMb: nextRingMb,
      overlayCompositorEnabled: nextOvEnabled,
      overlayCaptureFps: nextOvFps,
      overlayCaptureWidth: nextOvWidth,
    });

    this.mpegtsHub.setRingBufferMb(nextRingMb);
    this.signalGenerator.clearStandbyMedia();
    this.signalGenerator.clearActiveMedia();
    this.signalGenerator.stopMasterEncoder(true);
    this.streamEpochMs = Date.now();
    this.hlsPlaylistPath = this.getCurrentHlsPlaylistPath(this.generation);
    this.clearHlsDirectory(this.generation);

    const resolutionChanged = prevWidth !== dims.width || prevHeight !== dims.height;
    const fpsChanged = prevFps !== nextFps;

    if (this.broadcastState.active) {
      this.startMasterPipeline(false);
      this.syncMediaLayer(false);
      if (!nextOvEnabled && this.overlayCompositor.isActive()) {
        void this.overlayCompositor.stop();
      } else if (nextOvEnabled && (!this.overlayCompositor.isActive() || resolutionChanged || fpsChanged) && this.overlayCompositor.isAvailable()) {
        this.overlayCompositor.setLiveCaptureLimits({
          maxWidth: nextOvWidth > 0 ? nextOvWidth : null,
          targetFps: nextOvFps,
        });
        void this.overlayCompositor.start(this.deps.port, dims.width, dims.height, nextOvFps).then((ok) => {
          if (ok && this.broadcastState.active && this.broadcastState.overlayCompositorEnabled) {
            this.startMasterPipeline(false);
          }
        });
      } else if (nextOvEnabled && this.overlayCompositor.isActive()) {
        this.overlayCompositor.setLiveCaptureLimits({
          maxWidth: nextOvWidth > 0 ? nextOvWidth : null,
          targetFps: nextOvFps,
        });
      }
      if ((resolutionChanged || fpsChanged) && this.obsIngestState.enabled && !this.obsIngestState.connected) {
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
      renderBufferSeconds: this.broadcastState.renderBufferSeconds,
      cpuThreads: this.broadcastState.cpuThreads,
      outputMode: this.broadcastState.outputMode,
      hlsSegmentSeconds: this.broadcastState.hlsSegmentSeconds,
      hlsListSize: this.broadcastState.hlsListSize,
      ringBufferMb: this.broadcastState.ringBufferMb,
      overlayCompositorEnabled: this.broadcastState.overlayCompositorEnabled,
      overlayCaptureFps: this.broadcastState.overlayCaptureFps,
      overlayCaptureWidth: this.broadcastState.overlayCaptureWidth,
    };
  }

  private startWatchdogs() {
    // 1. OBS RTMP bitrate + half-open drop silence watchdog + periodic disk hygiene
    this.intervals.push(
      setInterval(() => {
        const now = Date.now();
        const bytes = this.obsIngestState.bytesSinceTick;
        this.obsIngestState.bytesSinceTick = 0;

        if (this.obsIngestState.connected) {
          this.obsIngestState.bitrateKbps = Math.round((bytes * 8) / 1000 / 2);
          if (this.obsIngestState.lastDataAt > 0 && now - this.obsIngestState.lastDataAt > OBS_SILENCE_TIMEOUT_MS) {
            this.pushEngineLog("[OBS RTMP] Timeout de dados (5s sem sinal). Reiniciando escuta.");
            this.killObsIngestProcess();
            this.reconcileProgramSource();
            if (this.obsIngestState.enabled) {
              this.startObsIngestListener();
            }
          }
        } else {
          this.obsIngestState.bitrateKbps = 0;
        }

        this.audienceTracker.sample(this.getAudienceContext());
        if (now - this.lastCleanupAt >= 5 * 60 * 1000) {
          this.lastCleanupAt = now;
          this.pruneStaleArtifacts();
        }
      }, 2000)
    );

    // 2. Fast media layer reconciler (never restarts the master HLS generator)
    this.intervals.push(
      setInterval(() => {
        if (!this.broadcastState.active) return;

        const desired = this.resolveDesiredProgramSource();
        if (desired !== this.activeSource) {
          this.reconcileProgramSource();
        }

        if (!this.signalGenerator.isMasterRunning() && !this.masterRestartTimer && detectGstreamerRuntime(false).available) {
          this.startMasterPipeline(false);
        }

        const layerInfo = this.getDesiredMediaLayerInfo();
        const hasManual = this.manualTriggeredOverlayIds.size > 0;
        const hasAlert = Boolean(this.activeLiveAlertText);
        this.overlayCompositor.setIdleMode(layerInfo.kind === "offline" && !hasManual && !hasAlert);

        if (this.activeSource === "playout") {
          this.syncMediaLayer(false);
          this.prepareStandbyMediaIfNeeded();
        }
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
      this.audienceTracker.recordHlsHit(req, "manifest", Buffer.byteLength(playlist, "utf8"), this.getAudienceContext());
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
      this.audienceTracker.recordHlsHit(req, "manifest", Buffer.byteLength(playlist, "utf8"), this.getAudienceContext());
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

    // Direct zero-disk-I/O MPEG-TS live stream for PotPlayer / VLC / IPTV
    app.get("/live/stream.ts", (req, res) => {
      this.mpegtsHub.handleHttpClient(req, res);
    });
    app.get("/api/live/hub/stats", (_req, res) => {
      res.json(this.mpegtsHub.getStats());
    });

    // Background low-priority media normalizer endpoints
    app.get("/api/normalize/status", (_req, res) => {
      res.json(this.normalizer.getStatus());
    });
    app.post("/api/normalize/enqueue", (req, res) => {
      const { contentId, targetHeight, targetFps } = req.body || {};
      const item = this.deps.db.getContents().find((c) => c.id === contentId);
      if (!item) {
        res.status(404).json({ error: "Conteúdo não encontrado." });
        return;
      }
      const resolved = this.resolveMediaItemForFfmpeg(item, 0);
      if (!resolved.input || !resolved.isLocal) {
        res.status(400).json({ error: "Apenas arquivos locais podem ser normalizados automaticamente." });
        return;
      }
      const entry = this.normalizer.enqueue({
        contentId: item.id,
        title: item.title,
        sourcePath: resolved.input,
        targetHeight: Number(targetHeight) || this.broadcastState.height || 720,
        targetFps: Number(targetFps) || this.broadcastState.targetFps || 30,
      });
      res.json({ success: true, entry });
    });
    app.post("/api/normalize/cancel", (req, res) => {
      const { contentId } = req.body || {};
      const ok = Boolean(contentId && this.normalizer.cancel(String(contentId)));
      res.json({ success: ok });
    });

    app.get("/live/hls/stream.m3u8", serveMasterM3u8);
    app.get("/api/live/stream.m3u8", serveMasterM3u8);
    app.get("/live/hls/video.m3u8", serveVideoM3u8);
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
        const resolved = this.resolveMediaItemForFfmpeg(itemOverride || { url: targetUrl, title: "Inspect" }, 0);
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
                try {
                  const full = path.join(this.hlsDir, path.basename(req.path));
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

    app.get("/api/live/engine/diagnostics", (req, res) => {
      const force = req.query.refresh === "true";
      const gst = detectGstreamerRuntime(force);
      const ff = detectEncoderHardware(force);
      const worker = getMcrWorkerInfo();
      res.json({
        gstreamer: gst,
        ffmpeg: {
          available: ff.ffmpegAvailable,
          version: ff.ffmpegVersion,
          options: ff.hardwareOptions,
        },
        worker,
        hub: this.mpegtsHub.getStats(),
      });
    });

    // Control Plane <-> Edge Playout Worker internal RPC endpoints (optional Bearer token)
    const verifyWorkerAuth = (req: express.Request, res: express.Response): boolean => {
      const expected = process.env.VTX_WORKER_TOKEN?.trim();
      if (!expected) return true;
      const auth = String(req.headers.authorization || "");
      const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : String(req.headers["x-vtx-worker-token"] || "");
      if (provided !== expected) {
        res.status(401).json({ error: "Token do worker inválido." });
        return false;
      }
      return true;
    };

    app.get("/api/worker/health", (req, res) => {
      if (!verifyWorkerAuth(req, res)) return;
      const gst = detectGstreamerRuntime(false);
      const ff = detectEncoderHardware(false);
      res.json({
        ok: true,
        worker: getMcrWorkerInfo(),
        gstreamerAvailable: gst.available,
        gstreamerVersion: gst.version,
        missingPlugins: gst.missingRequired,
        ffmpegAvailable: ff.ffmpegAvailable,
        broadcastActive: this.broadcastState.active,
        masterRunning: this.signalGenerator.isMasterRunning(),
      });
    });

    app.post("/api/worker/command", (req, res) => {
      if (!verifyWorkerAuth(req, res)) return;
      const { action } = req.body || {};
      if (action === "restart_master") {
        const gst = detectGstreamerRuntime(false);
        if (!gst.available) {
          res.status(503).json({ error: gst.note });
          return;
        }
        res.json({ success: true, ...this.fastRestartEncoder({ active: true }) });
        return;
      }
      if (action === "stop_master") {
        this.stopBroadcastNow();
        res.json({ success: true });
        return;
      }
      if (action === "refresh_runtime") {
        res.json({
          success: true,
          gstreamer: detectGstreamerRuntime(true),
          ffmpegAvailable: detectEncoderHardware(true).ffmpegAvailable,
        });
        return;
      }
      res.status(400).json({ error: "Ação de worker desconhecida." });
    });

    app.get("/api/live/encoder/hardware", (req, res) => {
      const force = req.query.refresh === "true";
      const summary = detectEncoderHardware(force);
      const gst = detectGstreamerRuntime(force);
      res.json({
        gstreamerAvailable: gst.available,
        gstreamerVersion: gst.version,
        gstreamer: gst,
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
      const gst = detectGstreamerRuntime(false);
      const body = req.body || {};
      // Allow persisting config even when GStreamer isn't installed in preview,
      // returning explicit notice instead of failing silently.
      if (!gst.available) {
        const patch: Partial<PlayoutConfig> = {};
        if (body.preset) patch.webTvPreset = body.preset;
        if (body.width) patch.webTvWidth = Number(body.width);
        if (body.height) patch.webTvHeight = Number(body.height);
        if (body.bitrateKbps) patch.webTvBitrateKbps = Number(body.bitrateKbps);
        if (body.fps) patch.webTvFps = body.fps;
        if (body.audioKbps) patch.webTvAudioKbps = body.audioKbps;
        if (body.keyintSeconds) patch.webTvKeyintSeconds = body.keyintSeconds;
        if (body.hardware) patch.encoderHardware = body.hardware;
        if (body.speedPreset) patch.encoderPreset = body.speedPreset;
        if (body.cpuThreads !== undefined) patch.encoderCpuThreads = Number(body.cpuThreads);
        if (body.outputMode) patch.outputMode = body.outputMode;
        if (body.hlsSegmentSeconds) patch.hlsSegmentSeconds = body.hlsSegmentSeconds;
        if (body.hlsListSize) patch.hlsListSize = Math.max(3, Math.min(20, Number(body.hlsListSize)));
        if (body.ringBufferMb) patch.ringBufferMb = Number(body.ringBufferMb);
        if (body.overlayCompositorEnabled !== undefined) patch.overlayCompositorEnabled = Boolean(body.overlayCompositorEnabled);
        if (body.overlayCaptureFps) patch.overlayCaptureFps = Number(body.overlayCaptureFps);
        if (body.overlayCaptureWidth !== undefined) patch.overlayCaptureWidth = Number(body.overlayCaptureWidth);
        this.deps.db.updateConfig(patch);
        this.loadConfigIntoState();
        res.json({
          success: true,
          deferredToDocker: true,
          message: "Configurações salvas. Serão aplicadas no feed ao vivo assim que o GStreamer iniciar no Docker.",
          encoder: this.getEncoderSnapshot(),
          generation: this.generation,
        });
        return;
      }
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
        renderBufferSeconds: body.renderBufferSeconds,
        cpuThreads: body.cpuThreads,
        outputMode: body.outputMode,
        hlsSegmentSeconds: body.hlsSegmentSeconds,
        hlsListSize: body.hlsListSize,
        ringBufferMb: body.ringBufferMb,
        overlayCompositorEnabled: body.overlayCompositorEnabled,
        overlayCaptureFps: body.overlayCaptureFps,
        overlayCaptureWidth: body.overlayCaptureWidth,
        active: body.active !== undefined ? Boolean(body.active) : true,
      });
      res.json({ success: true, ...result });
    });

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
        this.signalGenerator.refreshSlate(target);
        this.pushEngineLog(`Imagem Fora do Ar atualizada em memória (${path.basename(target)}).`);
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
      this.signalGenerator.refreshSlate(this.resolveOfflineSlateImagePath()?.path || null);
      this.pushEngineLog("Imagem Fora do Ar restaurada para o padrão em memória.");
      res.json({
        success: true,
        isCustom: false,
        filename: "public/assets/off_air.jpg",
        imageUrl: `/api/live/offline-slate/image?t=${now}`,
        updatedAt: now,
      });
    });

    app.post("/api/live/encoder/restart", (_req, res) => {
      const gst = detectGstreamerRuntime(false);
      if (!gst.available) {
        res.status(503).json({ error: gst.note });
        return;
      }
      res.json({ success: true, ...this.fastRestartEncoder({ active: true }) });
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
      const gst = detectGstreamerRuntime(false);
      const worker = getMcrWorkerInfo();
      const sigStats = this.signalGenerator.getStats();

      const layerLabel =
        sigStats.activeLayer === "obs_live"
          ? "OBS Studio ao vivo"
          : sigStats.activeLayer === "media"
            ? activeItem?.title || this.broadcastState.currentTitle
            : "Fora do Ar";

      res.json({
        gstreamerAvailable: gst.available,
        gstreamerVersion: gst.version,
        gstreamer: gst,
        worker,
        ffmpegAvailable: hw.ffmpegAvailable,
        ffmpegVersion: hw.ffmpegVersion,
        generation: this.generation,
        lastRestartDurationMs: this.lastRestartDurationMs,
        lastRestartAt: this.lastRestartAt,
        encoder: this.getEncoderSnapshot(),
        hardwareOptions: hw.hardwareOptions,
        signalGenerator: sigStats,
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
          currentTitle: layerLabel,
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
          currentTitle: this.rtmpState.currentTitle || layerLabel,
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
        overlaysBurnedIn: this.overlayCompositor.isActive(),
        compositor: this.overlayCompositor.getStatus(),
        preload: this.preloadStatus,
        bitrateKbps: this.broadcastState.bitrateKbps,
        fpsTarget: this.broadcastState.targetFps,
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
        hub: this.mpegtsHub.getStats(),
        srt: {
          active: this.srtState.active,
          running: this.mpegtsHub.isSrtRunning(),
          mode: this.srtState.mode,
          uri: this.srtState.uri,
          uriMasked: maskStreamUri(this.srtState.uri),
          latencyMs: this.srtState.latencyMs,
          lastError: this.mpegtsHub.getStats().srtLastError || this.srtState.lastError,
        },
        udp: {
          active: this.udpState.active,
          running: this.mpegtsHub.isUdpRunning(),
          host: this.udpState.host,
          port: this.udpState.port,
          ttl: this.udpState.ttl,
          lastError: this.mpegtsHub.getStats().udpLastError || this.udpState.lastError,
        },
        normalizer: {
          running: this.normalizer.getStatus().running,
          queueLength: this.normalizer.getStatus().queueLength,
        },
        urls: {
          hlsUrl: `${origin}/live/hls/stream.m3u8`,
          mpegtsUrl: `${origin}/live/stream.ts`,
          epgUrl: `${origin}/epg.xml`,
          epgJsonUrl: `${origin}/api/epg.json`,
          livePage: `${origin}/live`,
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
      res.json(this.audienceTracker.getSnapshot(minutes, this.getAudienceContext()));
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
      this.reconcileProgramSource();
      res.json({ success: true, programMode: this.programMode, activeSource: this.activeSource });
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
        Boolean(body.forceRestart) ||
        nextEnabled !== this.obsIngestState.enabled ||
        nextPort !== this.obsIngestState.port;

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
          this.reconcileProgramSource();
        }
      } else {
        this.reconcileProgramSource();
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
      const gst = detectGstreamerRuntime(false);
      if (!gst.available) {
        res.status(503).json({ error: gst.note });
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

    app.post("/api/live/srt/start", (req, res) => {
      const { uri, mode, latencyMs } = req.body || {};
      const cleanUri = String(uri || this.srtState.uri || "").trim();
      const safeMode: "caller" | "listener" = mode === "listener" ? "listener" : "caller";
      const safeLatency = Math.max(20, Math.min(5000, Math.round(Number(latencyMs) || 120)));
      if (!isValidSrtUri(cleanUri)) {
        res.status(400).json({ error: "URI SRT inválida. Use srt://host:porta" });
        return;
      }
      this.srtState.uri = cleanUri;
      this.srtState.mode = safeMode;
      this.srtState.latencyMs = safeLatency;
      this.srtState.active = true;
      this.srtState.lastError = null;
      this.deps.db.updateConfig({
        srtOutputEnabled: true,
        srtOutputMode: safeMode,
        srtOutputUri: cleanUri,
        srtLatencyMs: safeLatency,
      });
      const gst = detectGstreamerRuntime(false);
      if (!gst.available) {
        this.srtState.lastError = "Salvo. Ativo automaticamente quando o GStreamer iniciar no Docker.";
        res.json({ success: true, deferredToDocker: true, message: this.srtState.lastError });
        return;
      }
      this.mpegtsHub.startSrtOutput({ uri: cleanUri, mode: safeMode, latencyMs: safeLatency });
      res.json({ success: true, uriMasked: maskStreamUri(cleanUri), mode: safeMode, latencyMs: safeLatency });
    });

    app.post("/api/live/srt/stop", (_req, res) => {
      this.srtState.active = false;
      this.srtState.lastError = null;
      this.deps.db.updateConfig({ srtOutputEnabled: false });
      this.mpegtsHub.stopSrtOutput();
      res.json({ success: true });
    });

    app.post("/api/live/udp/start", (req, res) => {
      const { host, port, ttl } = req.body || {};
      const cleanHost = String(host || this.udpState.host || "").trim();
      const safePort = Math.max(1024, Math.min(65535, Math.round(Number(port) || 5000)));
      const safeTtl = Math.max(1, Math.min(64, Math.round(Number(ttl) || 4)));
      if (!isValidUdpMulticastHost(cleanHost)) {
        res.status(400).json({ error: "Endereço IP multicast/UDP inválido (ex.: 239.0.0.1)." });
        return;
      }
      this.udpState.host = cleanHost;
      this.udpState.port = safePort;
      this.udpState.ttl = safeTtl;
      this.udpState.active = true;
      this.udpState.lastError = null;
      this.deps.db.updateConfig({
        udpOutputEnabled: true,
        udpMulticastHost: cleanHost,
        udpMulticastPort: safePort,
        udpMulticastTtl: safeTtl,
      });
      const gst = detectGstreamerRuntime(false);
      if (!gst.available) {
        this.udpState.lastError = "Salvo. Ativo automaticamente quando o GStreamer iniciar no Docker.";
        res.json({ success: true, deferredToDocker: true, message: this.udpState.lastError });
        return;
      }
      this.mpegtsHub.startUdpOutput({ host: cleanHost, port: safePort, ttl: safeTtl });
      res.json({ success: true, host: cleanHost, port: safePort, ttl: safeTtl });
    });

    app.post("/api/live/udp/stop", (_req, res) => {
      this.udpState.active = false;
      this.udpState.lastError = null;
      this.deps.db.updateConfig({ udpOutputEnabled: false });
      this.mpegtsHub.stopUdpOutput();
      res.json({ success: true });
    });

    app.post("/api/live/rtmp/start", (req, res) => {
      const gst = detectGstreamerRuntime(false);
      if (!gst.available) {
        res.status(503).json({ error: gst.note });
        return;
      }
      const { rtmpUrl, url, preset } = req.body || {};
      const candidateUrl =
        (typeof rtmpUrl === "string" && rtmpUrl.trim()) ||
        (typeof url === "string" && url.trim()) ||
        this.deps.db.getConfig().rtmpPushUrl ||
        "";
      if (!this.isValidRtmpDestination(candidateUrl)) {
        res.status(400).json({ error: "URL RTMP inválida. Use rtmp://servidor/app/chave ou rtmps://..." });
        return;
      }

      const validPreset: "480p" | "720p" | "1080p" =
        preset === "480p" || preset === "1080p" ? preset : "1080p";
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
        this.startMasterPipeline(false);
        this.syncMediaLayer(false);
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
      const { message, text } = req.body || {};
      const raw = typeof message === "string" ? message : typeof text === "string" ? text : "";
      this.activeLiveAlertText = raw.trim().slice(0, 220);
      this.overlayCompositor.setIdleMode(false);
      res.json({ success: true, liveAlertText: this.activeLiveAlertText });
    });

    app.delete("/api/live/alert", (_req, res) => {
      this.activeLiveAlertText = "";
      res.json({ success: true, liveAlertText: "" });
    });
  }

  public getAudienceSnapshot(minutes = 60) {
    const safeMinutes = Math.max(5, Math.min(180, Math.round(Number(minutes) || 60)));
    return this.audienceTracker.getSnapshot(safeMinutes, this.getAudienceContext());
  }
}
