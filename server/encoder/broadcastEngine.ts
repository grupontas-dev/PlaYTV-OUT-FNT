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
import { LiquidsoapController, type LiquidsoapConfig } from "./liquidsoapController.js";
import { PythonPlayoutController } from "./pythonPlayoutController.js";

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
  private liquidsoapController: LiquidsoapController;
  private pythonController: PythonPlayoutController;
  private audienceTracker: AudienceTracker;

  private requestedEngine: "auto" | "liquidsoap" | "python" | "node" = "auto";
  private activeEngine: "liquidsoap" | "python" | "node" = "node";
  private liquidsoapControlPort = 1234;
  private liquidsoapHarborPort = 8085;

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

  private readonly HLS_DVR_SECONDS = 120;
  private readonly MIN_HLS_DELAY_SECONDS = 0;
  private readonly DEFAULT_HLS_DELAY_SECONDS = 0;

  private playlistCache: {
    mtimeMs: number;
    builtAt: number;
    delaySec: number;
    generation: number;
    markerCount: number;
    parsed: {
      headerLines: string[];
      playableEntries: Array<{ meta: string[]; file: string; duration: number; programDateMs: number | null }>;
    };
    annotated: string;
  } | null = null;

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
    bitrateKbps: 4200,
    targetFps: 30 as 24 | 30 | 60,
    audioKbps: 192 as 128 | 192 | 256,
    keyintSeconds: 2 as 1 | 2 | 3 | 4,
    hardware: "auto" as EncoderHardwareId,
    activeCodec: "libx264",
    speedPreset: "ultrafast" as EncoderSpeedPreset,
    renderBufferSeconds: 2,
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
    this.audienceTracker = new AudienceTracker(path.join(deps.dataDir, "audience_stats.json"));
    this.liquidsoapController = new LiquidsoapController(deps.dataDir, {
      onLog: (msg) => this.pushEngineLog(`[Liquidsoap] ${msg}`),
      onClosed: (code) => {
        if (!this.broadcastState.active || this.activeEngine !== "liquidsoap" || this.activeSource === "obs_live") {
          return;
        }
        this.pushEngineLog(`[Liquidsoap] Reiniciando controlador (code=${code})...`);
        this.masterRestartTimer = setTimeout(() => {
          if (this.broadcastState.active && this.activeEngine === "liquidsoap") {
            this.startMasterPipeline(false);
            this.syncMediaLayer(false);
          }
        }, 800);
        this.masterRestartTimer.unref?.();
      },
    });
    this.pythonController = new PythonPlayoutController({
      onLog: (msg) => this.pushEngineLog(`[Python] ${msg}`),
      onEof: (sourceKey, code) => {
        if (this.activeSource !== "playout" || !this.broadcastState.active || this.activeEngine !== "python") return;
        if (code === 0) {
          const advanced = this.deps.onProducerEarlyEof?.(sourceKey);
          if (advanced) return;
        }
        if (code !== 0 && code !== null) {
          this.broadcastState.lastError = `Falha na mídia no motor Python (exit ${code}).`;
        }
      },
      onMasterClosed: (code, stderr) => {
        if (!this.broadcastState.active || this.activeEngine !== "python" || this.activeSource === "obs_live") {
          return;
        }
        if (stderr) this.broadcastState.lastError = stderr.slice(0, 220);
        this.masterRestartTimer = setTimeout(() => {
          if (this.broadcastState.active && this.activeEngine === "python") {
            this.startMasterPipeline(false);
            this.syncMediaLayer(false);
          }
        }, code === 0 ? 80 : 600);
        this.masterRestartTimer.unref?.();
      },
    });
    this.loadConfigIntoState();
    this.activeEngine = this.resolveActiveEngineMode();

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

  private resolveActiveEngineMode(): "liquidsoap" | "python" | "node" {
    const req = this.requestedEngine;
    if (req === "liquidsoap") {
      if (this.liquidsoapController.isAvailable()) return "liquidsoap";
      if (this.pythonController.isAvailable()) return "python";
      return "node";
    }
    if (req === "python") {
      return this.pythonController.isAvailable() ? "python" : "node";
    }
    if (req === "node") return "node";
    // "auto": Liquidsoap -> Python nativo + FFmpeg -> Node legado
    if (this.liquidsoapController.isAvailable()) return "liquidsoap";
    if (this.pythonController.isAvailable()) return "python";
    return "node";
  }

  private buildLiquidsoapConfig(): LiquidsoapConfig {
    const slatePath = this.resolveOfflineSlateImagePath()?.path || null;
    const cfg = this.deps.db.getConfig();
    return {
      width: this.broadcastState.width,
      height: this.broadcastState.height,
      fps: this.broadcastState.targetFps,
      bitrateKbps: this.broadcastState.bitrateKbps,
      audioKbps: this.broadcastState.audioKbps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      hlsDir: this.hlsDir,
      hlsPlaylistName: path.basename(this.getCurrentHlsPlaylistPath(this.generation)),
      hlsListSize: this.getHlsListSize(),
      overlayPath: this.overlayCompositor.getOverlayFilePath(),
      slateImagePath: slatePath,
      controlPort: this.liquidsoapControlPort,
      harborPort: this.liquidsoapHarborPort,
      speedPreset: this.broadcastState.speedPreset,
      normalizeAudio: cfg.liquidsoapNormalizeAudio !== false,
      targetLufs: Math.max(-30, Math.min(-6, Number(cfg.liquidsoapTargetLufs ?? -16))),
      segmentDuration: Math.max(1, Math.min(6, Number(cfg.liquidsoapSegmentDuration ?? 2))),
      segments: Math.max(20, Math.min(180, Math.round(Number(cfg.liquidsoapSegments ?? this.getHlsListSize())))),
      useOverlay: cfg.liquidsoapUseOverlay !== false,
      useCustomScript: Boolean(cfg.liquidsoapUseCustomScript),
    };
  }

  private isMasterOutputRunning(): boolean {
    if (this.activeSource === "obs_live") return this.signalGenerator.isMasterRunning();
    if (this.activeEngine === "liquidsoap") return this.liquidsoapController.isRunning();
    if (this.activeEngine === "python") return this.pythonController.isActiveOrStarting();
    return this.signalGenerator.isMasterRunning();
  }

  private getEngineStatusPayload() {
    const liq = this.liquidsoapController.getStatus();
    const py = this.pythonController.getStatus();
    const cfg = this.deps.db.getConfig();
    return {
      requested: this.requestedEngine,
      active: this.activeEngine,
      effectiveLabel:
        this.activeEngine === "liquidsoap"
          ? "Liquidsoap"
          : this.activeEngine === "python"
            ? "Python + FFmpeg"
            : "Legado Node.js",
      liquidsoapAvailable: liq.available,
      liquidsoapVersion: liq.version,
      liquidsoapRunning: liq.running,
      liquidsoapControlPort: this.liquidsoapControlPort,
      liquidsoapHarborPort: this.liquidsoapHarborPort,
      liquidsoapNormalizeAudio: cfg.liquidsoapNormalizeAudio !== false,
      liquidsoapTargetLufs: Math.max(-30, Math.min(-6, Number(cfg.liquidsoapTargetLufs ?? -16))),
      liquidsoapSegmentDuration: Math.max(1, Math.min(6, Number(cfg.liquidsoapSegmentDuration ?? 2))),
      liquidsoapSegments: Math.max(20, Math.min(180, Math.round(Number(cfg.liquidsoapSegments ?? this.getHlsListSize())))),
      liquidsoapUseOverlay: cfg.liquidsoapUseOverlay !== false,
      liquidsoapUseCustomScript: Boolean(cfg.liquidsoapUseCustomScript) && liq.isCustomScript,
      liquidsoapScriptPath: liq.isCustomScript ? liq.customScriptPath : liq.scriptPath,
      liquidsoapTelnetConnected: liq.telnetConnected,
      liquidsoapInstallHint: liq.installHint,
      liquidsoapLastError: liq.lastError,
      pythonAvailable: py.available,
      pythonVersion: py.pythonVersion,
      pythonRunning: py.running,
      pythonMasterRunning: py.masterRunning,
      feederMode: py.feederMode,
      feederRestarts: py.feederRestarts,
      overlayUpdates: py.overlayUpdates,
      bytesPushed: py.bytesPushed,
      overlayFilePath: this.overlayCompositor.getOverlayFilePath(),
      overlayVersion: this.overlayCompositor.getOverlayVersion(),
    };
  }

  private getCurrentHlsPlaylistPath(gen = this.generation): string {
    return path.join(this.hlsDir, `stream_gen_${gen}.m3u8`);
  }

  private loadConfigIntoState() {
    const cfg = this.deps.db.getConfig();
    const cfgPatch: Partial<PlayoutConfig> = {};

    if (cfg.webTvAutoBroadcast === undefined) cfgPatch.webTvAutoBroadcast = true;
    if (!cfg.ffplayoutLiteInitialized) {
      cfgPatch.ffplayoutLiteInitialized = true;
      cfgPatch.webTvPreset = "720p";
      cfgPatch.webTvWidth = 1280;
      cfgPatch.webTvHeight = 720;
      cfgPatch.webTvBitrateKbps = 4200;
      cfgPatch.webTvFps = 30;
      cfgPatch.webTvKeyintSeconds = 2;
      cfgPatch.renderBufferSeconds = 2;
      cfgPatch.hlsDelaySeconds = this.DEFAULT_HLS_DELAY_SECONDS;
    }
    if (!cfg.hlsNoDelayInitialized) {
      cfgPatch.hlsNoDelayInitialized = true;
      cfgPatch.hlsDelaySeconds = 0;
    }
    if (!cfg.webTvPreset) cfgPatch.webTvPreset = "720p";
    if (!cfg.webTvBitrateKbps) cfgPatch.webTvBitrateKbps = 4200;
    if (!cfg.webTvFps) cfgPatch.webTvFps = 30;
    if (!cfg.webTvAudioKbps) cfgPatch.webTvAudioKbps = 192;
    if (!cfg.webTvKeyintSeconds) cfgPatch.webTvKeyintSeconds = 2;
    if (!cfg.encoderHardware) cfgPatch.encoderHardware = "auto";
    if (!cfg.encoderPreset) cfgPatch.encoderPreset = "ultrafast";
    if (
      cfg.hlsDelaySeconds === undefined ||
      cfg.hlsDelaySeconds === null ||
      !Number.isFinite(Number(cfg.hlsDelaySeconds)) ||
      Number(cfg.hlsDelaySeconds) < this.MIN_HLS_DELAY_SECONDS
    ) {
      cfgPatch.hlsDelaySeconds = this.DEFAULT_HLS_DELAY_SECONDS;
    }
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
    this.broadcastState.bitrateKbps = Math.max(1000, Math.min(25000, Number(updated.webTvBitrateKbps) || 4200));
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
    const rawBufSec = Number(updated.renderBufferSeconds);
    this.broadcastState.renderBufferSeconds = Number.isFinite(rawBufSec)
      ? Math.max(0, Math.min(10, Math.round(rawBufSec)))
      : 2;
    this.rtmpState.preset = (updated.rtmpPushPreset || "1080p") as "480p" | "720p" | "1080p";

    this.obsIngestState.enabled = updated.rtmpIngestEnabled !== false;
    this.obsIngestState.port = Math.max(1024, Math.min(65535, Math.round(Number(updated.rtmpIngestPort) || 1935)));
    this.obsIngestState.streamKey = (updated.rtmpIngestKey || crypto.randomBytes(12).toString("hex")).trim();
    this.obsIngestState.autoTakeover = updated.rtmpAutoTakeover !== false;

    const reqEngine = updated.playoutEngine;
    this.requestedEngine =
      reqEngine === "liquidsoap" || reqEngine === "python" || reqEngine === "node" || reqEngine === "auto"
        ? reqEngine
        : "auto";
    this.liquidsoapControlPort = Math.max(1024, Math.min(65535, Math.round(Number(updated.liquidsoapControlPort) || 1234)));
    this.liquidsoapHarborPort = Math.max(1024, Math.min(65535, Math.round(Number(updated.liquidsoapHarborPort) || 8085)));
  }

  public init() {
    this.ensureDirectories(true);
    this.registerRoutes();
    this.startWatchdogs();

    const hw = detectEncoderHardware(false);
    if (hw.ffmpegAvailable) {
      const slatePath = this.resolveOfflineSlateImagePath()?.path || null;
      this.signalGenerator.configure(
        this.broadcastState.width,
        this.broadcastState.height,
        this.broadcastState.targetFps,
        slatePath
      );

      if (this.broadcastState.active) {
        this.broadcastState.startedAt = Date.now();
        this.startMasterPipeline(false);
        this.syncMediaLayer(false);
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
      const isCpuFullHd60 =
        this.broadcastState.activeCodec === "libx264" &&
        this.broadcastState.width >= 1920 &&
        this.broadcastState.targetFps >= 50;
      const targetCompositorFps = isCpuFullHd60
        ? 10
        : Math.max(2, Math.min(30, this.broadcastState.targetFps));
      void this.overlayCompositor
        .start(this.deps.port, this.broadcastState.width, this.broadcastState.height, targetCompositorFps)
        .then((ok) => {
          if (ok && this.broadcastState.active) {
            const st = this.overlayCompositor.getStatus();
            this.pushEngineLog(
              `[Overlay] Compositor HTML/CDP ativo (${st.width}x${st.height} @ ${st.targetFps}fps → canal ${this.broadcastState.width}x${this.broadcastState.height} @ ${this.broadcastState.targetFps}fps).`
            );
            // Attach overlay pipe once on boot so the persistent master encoder composites live forever
            this.startMasterPipeline(false);
          }
        });
    }, 2500);
  }

  private pushEngineLog(line: string) {
    const clean = (line || "").trim();
    if (!clean) return;
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    this.recentLogs.push(`[${ts}] ${clean.slice(0, 320)}`);
    if (this.recentLogs.length > 80) this.recentLogs.shift();
  }

  public isBroadcastActive(): boolean {
    return this.broadcastState.active && this.isMasterOutputRunning();
  }

  public getBroadcastPid(): number | null {
    if (this.activeEngine === "liquidsoap") return this.liquidsoapController.getStatus().pid;
    if (this.activeEngine === "python") return this.pythonController.getStatus().masterPid;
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
    this.liquidsoapController.stop();
    this.pythonController.stop();
    this.signalGenerator.clearStandbyMedia();
    this.signalGenerator.clearActiveMedia();
    this.signalGenerator.stopMasterEncoder(false);
    this.pushEngineLog("Gerador de sinal mestre parado pelo operador.");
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
    this.liquidsoapController.stop();
    this.pythonController.stop();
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
    return Math.max(this.MIN_HLS_DELAY_SECONDS, Math.min(45, Math.round(Number(raw))));
  }

  public getHlsListSize(): number {
    const segTime = Math.max(2, Math.min(4, this.broadcastState.keyintSeconds));
    const totalWindowSec = this.HLS_DVR_SECONDS + this.getHlsDelaySeconds() + 20;
    return Math.max(45, Math.ceil(totalWindowSec / segTime));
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

    let stat: fs.Stats;
    try {
      stat = fs.statSync(playlistPath);
    } catch {
      return null;
    }

    const delaySeconds = this.getHlsDelaySeconds();
    const now = Date.now();
    if (
      this.playlistCache &&
      this.playlistCache.generation === this.generation &&
      this.playlistCache.delaySec === delaySeconds &&
      this.playlistCache.mtimeMs === stat.mtimeMs &&
      now - this.playlistCache.builtAt < 250
    ) {
      return this.playlistCache.parsed;
    }

    const raw = fs.readFileSync(playlistPath, "utf8");
    if (!raw.includes(".ts")) return null;

    const lines = raw.split(/\r?\n/);
    const headerLines: string[] = [];
    const segmentEntries: Array<{ meta: string[]; file: string; duration: number; programDateMs: number | null }> = [];
    let pendingMeta: string[] = [];
    const fallbackSegDur = Math.max(2, Math.min(4, this.broadcastState.keyintSeconds));
    let pendingDuration = fallbackSegDur;
    let pendingDateMs: number | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith("#EXTINF:")) {
        const match = line.match(/^#EXTINF:([\d.]+)/);
        pendingDuration = match ? Math.max(0.2, parseFloat(match[1])) : fallbackSegDur;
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
        pendingDuration = fallbackSegDur;
        pendingDateMs = null;
      } else if (segmentEntries.length === 0) {
        headerLines.push(line);
      } else if (line !== "#EXT-X-ENDLIST" && !line.startsWith("#EXT-X-DISCONTINUITY")) {
        pendingMeta.push(line);
      }
    }

    if (segmentEntries.length === 0) return null;

    // Keep 1 newest segment out only to avoid partial disk write races while leaving >=15s buffer segments ahead of player start
    const playableEntries =
      segmentEntries.length > 3 ? segmentEntries.slice(0, segmentEntries.length - 1) : segmentEntries;

    return { headerLines, playableEntries };
  }

  private buildAnnotatedHlsPlaylist(): string | null {
    const playlistPath = this.getCurrentHlsPlaylistPath(this.generation);
    if (!fs.existsSync(playlistPath)) return null;

    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(playlistPath).mtimeMs;
    } catch {
      return null;
    }

    const delaySeconds = this.getHlsDelaySeconds();
    const now = Date.now();
    if (
      this.playlistCache &&
      this.playlistCache.generation === this.generation &&
      this.playlistCache.delaySec === delaySeconds &&
      this.playlistCache.markerCount === this.dvrMarkers.length &&
      this.playlistCache.mtimeMs === mtimeMs &&
      now - this.playlistCache.builtAt < 250
    ) {
      return this.playlistCache.annotated;
    }

    const parsed = this.getPlayableHlsSegments();
    if (!parsed) return null;
    const { headerLines, playableEntries } = parsed;

    const totalAvailableSeconds = playableEntries.reduce((acc, s) => acc + s.duration, 0);
    const effectiveStartOffset =
      totalAvailableSeconds > delaySeconds + 2
        ? delaySeconds
        : Math.max(4, Math.floor(Math.max(4, totalAvailableSeconds - 2)));

    const out: string[] = [];
    const insertedMarkerIds = new Set<string>();
    let hasStartTag = headerLines.some((l) => l.startsWith("#EXT-X-START:"));
    let activeBreakOpen = false;
    const segMsWindow = Math.max(2000, this.broadcastState.keyintSeconds * 1000);

    for (const h of headerLines) {
      if (h.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE")) continue;
      if (delaySeconds <= 0 && h.startsWith("#EXT-X-START:")) continue;
      out.push(h);
      if (h === "#EXTM3U" && delaySeconds > 0 && !hasStartTag) {
        out.push(`#EXT-X-START:TIME-OFFSET=-${effectiveStartOffset},PRECISE=YES`);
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

    const annotated = out.join("\n") + "\n";
    this.playlistCache = {
      mtimeMs,
      builtAt: now,
      delaySec: delaySeconds,
      generation: this.generation,
      markerCount: this.dvrMarkers.length,
      parsed,
      annotated,
    };
    return annotated;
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
      "scale=w='trunc(iw*sar/2)*2':h=ih",
      "setsar=1",
      `scale=w='if(gt(a,${ultraWideThreshold}),-2,if(gt(a,${targetRatio}),${width},-2))':h='if(gt(a,${ultraWideThreshold}),${height},if(gt(a,${targetRatio}),-2,${height}))'`,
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
      return {
        input: localPath,
        isLocal: true,
        seekSeconds: Math.max(0, Math.floor(seekSeconds)),
        title: activeItem.title || "Sem título",
        sourceKey: `local:${activeItem.id || "item"}:${localPath}`,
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
    const hw = detectEncoderHardware(false);
    if (!hw.ffmpegAvailable || !this.broadcastState.active) return;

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
    });
    this.broadcastState.activeCodec = encoderSpec.codec;

    const compDims = this.overlayCompositor.getCaptureDimensions();
    const useOverlayPipe = this.overlayCompositor.isActive();
    const overlayFilePath = this.overlayCompositor.getOverlayFilePath();

    // Always keep fplayout.liq synced on disk for inspection/download
    this.liquidsoapController.generateScript(this.buildLiquidsoapConfig());

    // When OBS Studio takes over, temporarily route through MasterSignalGenerator so live frames flow cleanly.
    if (this.activeSource !== "obs_live") {
      this.activeEngine = this.resolveActiveEngineMode();

      if (this.activeEngine === "liquidsoap") {
        this.pythonController.stop();
        this.signalGenerator.clearStandbyMedia();
        this.signalGenerator.clearActiveMedia();
        this.signalGenerator.stopMasterEncoder(true);

        const startedLiq = this.liquidsoapController.start(this.buildLiquidsoapConfig());
        if (startedLiq) {
          this.broadcastState.currentSourceKey = "";
          if (!this.broadcastState.startedAt) this.broadcastState.startedAt = Date.now();
          this.broadcastState.lastError = null;
          this.pushEngineLog(
            `[Liquidsoap #${gen}] ${this.broadcastState.width}x${this.broadcastState.height} @ ${this.broadcastState.targetFps}fps · Telnet :${this.liquidsoapControlPort} · Overlay RAM: ${overlayFilePath}`
          );
          return;
        }
        this.pushEngineLog("[Liquidsoap] Falha ao iniciar — alternando automaticamente para Python + FFmpeg.");
        this.activeEngine = this.pythonController.isAvailable() ? "python" : "node";
      }

      if (this.activeEngine === "python") {
        this.liquidsoapController.stop();
        this.signalGenerator.clearStandbyMedia();
        this.signalGenerator.clearActiveMedia();
        this.signalGenerator.stopMasterEncoder(true);

        const pyStarted = this.pythonController.configureAndStart({
          width: this.broadcastState.width,
          height: this.broadcastState.height,
          fps: this.broadcastState.targetFps,
          bitrateKbps: this.broadcastState.bitrateKbps,
          audioKbps: this.broadcastState.audioKbps,
          keyintSeconds: this.broadcastState.keyintSeconds,
          hlsListSize: this.getHlsListSize(),
          hlsPlaylistPath: this.hlsPlaylistPath,
          hlsSegmentPattern: segPattern,
          encoderPreInputArgs: encoderSpec.preInputArgs,
          encoderArgs: encoderSpec.encodeArgs,
          encoderPostFilterSuffix: encoderSpec.postFilterSuffix,
          codecName: encoderSpec.codec,
          useOverlayPipe,
          overlayPath: overlayFilePath,
          overlayWidth: compDims.width,
          overlayHeight: compDims.height,
          slateImagePath: slatePath,
          cacheDir: path.join(this.deps.dataDir, "python_cache"),
        });
        if (pyStarted) {
          this.broadcastState.currentSourceKey = "";
          if (!this.broadcastState.startedAt) this.broadcastState.startedAt = Date.now();
          this.broadcastState.lastError = null;
          this.pushEngineLog(
            `[Python + FFmpeg #${gen}] ${this.broadcastState.width}x${this.broadcastState.height} @ ${this.broadcastState.targetFps}fps · ${encoderSpec.codec} (${this.broadcastState.bitrateKbps}kbps) · Overlay RAM: ${
              useOverlayPipe ? "HTML/CDP ativo" : "aguardando compositor"
            }`
          );
          return;
        }
        this.pushEngineLog("[Python] Falha ao iniciar daemon — alternando para motor legado Node.js.");
        this.activeEngine = "node";
      }
    }

    // Legacy Node.js MasterSignalGenerator (fallback or OBS Studio live takeover)
    this.liquidsoapController.stop();
    this.pythonController.stop();

    const startedAt = Date.now();
    const started = this.signalGenerator.startMasterEncoder({
      width: this.broadcastState.width,
      height: this.broadcastState.height,
      fps: this.broadcastState.targetFps,
      keyintSeconds: this.broadcastState.keyintSeconds,
      hlsPlaylistPath: this.hlsPlaylistPath,
      hlsSegmentPattern: segPattern,
      hlsListSize: this.getHlsListSize(),
      encoderPreInputArgs: encoderSpec.preInputArgs,
      encoderPostFilterSuffix: encoderSpec.postFilterSuffix,
      encoderArgs: encoderSpec.encodeArgs,
      codecName: encoderSpec.codec,
      audioKbps: this.broadcastState.audioKbps,
      useOverlayPipe,
      overlayWidth: compDims.width,
      overlayHeight: compDims.height,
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
          if (this.broadcastState.active && !this.isMasterOutputRunning()) {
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
      const pyStatus = this.pythonController.getStatus();
      const needsClear =
        this.broadcastState.currentSourceKey !== source.sourceKey ||
        Boolean(this.signalGenerator.getActiveMedia()) ||
        (this.activeEngine === "python" && pyStatus.activeSourceKey !== "");
      if (needsClear) {
        if (this.activeEngine === "liquidsoap") {
          void this.liquidsoapController.setOffline();
        } else if (this.activeEngine === "python") {
          this.pythonController.setOffline();
        } else {
          this.signalGenerator.clearActiveMedia();
        }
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

    if (this.activeEngine === "liquidsoap") {
      if (!forceSeekRestart && sameSource && this.liquidsoapController.isRunning()) return;
      this.broadcastState.currentSourceKey = source.sourceKey;
      this.broadcastState.currentSeekSeconds = targetSeek;
      this.broadcastState.currentTitle = source.title;
      if (!sameSource && !source.isEmergency && source.sourceKey !== "offline") {
        const npNow = this.deps.db.getNowPlaying();
        this.recordDvrMarker(
          npNow.isBreakActive ? "break" : "program",
          source.title,
          npNow.isBreakActive ? npNow.currentBreakAsset?.duration : npNow.currentContent?.duration
        );
      }
      void this.liquidsoapController.pushMedia(source.input, source.title);
      return;
    }

    if (this.activeEngine === "python") {
      if (!forceSeekRestart && sameSource && this.pythonController.getStatus().masterRunning) return;
      if (forceSeekRestart && sameSource && seekDelta < 1) return;
      const isNewSource = !sameSource;
      this.broadcastState.currentSourceKey = source.sourceKey;
      this.broadcastState.currentSeekSeconds = targetSeek;
      this.broadcastState.currentTitle = source.title;

      if (isNewSource && !source.isEmergency && source.sourceKey !== "offline") {
        const npNow = this.deps.db.getNowPlaying();
        this.recordDvrMarker(
          npNow.isBreakActive ? "break" : "program",
          source.title,
          npNow.isBreakActive ? npNow.currentBreakAsset?.duration : npNow.currentContent?.duration
        );
      }

      const subSetup = this.resolveSubtitleForSource({ ...source, seekSeconds: targetSeek });
      this.activeSubtitleMeta = {
        burnLabel: subSetup.burnSubtitle?.label || null,
        ccLabel: subSetup.ccLabel,
        hasCc: subSetup.ccCues.length > 0,
      };
      this.pushTimelineSegment(source.sourceKey, targetSeek, subSetup.ccCues, subSetup.ccLabel);
      const audioInfo = this.probeAudioStreamSelection(source.input, source.isLocal);
      const { textFilter } = this.buildDecoderSubtitleFilter(subSetup.burnSubtitle);

      this.pythonController.playMedia({
        sourceKey: source.sourceKey,
        title: source.title,
        input: source.input,
        isLocal: source.isLocal,
        seekSeconds: targetSeek,
        audioPreferredIndex: audioInfo.preferredIndex,
        hasAudio: audioInfo.hasAudio,
        audioUnknown: audioInfo.unknown,
        burnSubtitleFilter: textFilter,
        aspectChainParts: this.buildAspectRatioFilterChain(
          this.broadcastState.width,
          this.broadcastState.height
        ),
      });
      this.pushEngineLog(`[Python Feeder] No ar: ${source.title}${targetSeek > 0 ? ` (${targetSeek}s)` : ""}`);
      return;
    }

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
      if (this.activeEngine === "python") {
        const audioInfo = this.probeAudioStreamSelection(upcoming.input, upcoming.isLocal);
        this.pythonController.preloadNext({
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
        });
      } else if (this.activeEngine === "node") {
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
    }

    const stats = this.signalGenerator.getStats();
    this.preloadStatus = {
      nextSourceKey: upcoming.sourceKey,
      nextTitle: upcoming.title,
      warmed: this.warmedSourceKeys.has(upcoming.sourceKey),
      standbyReady: this.activeEngine === "python" ? this.warmedSourceKeys.has(upcoming.sourceKey) : stats.standbyReady,
      remainingSeconds: remainingSeconds !== null ? Math.round(remainingSeconds) : null,
    };
  }

  private killRtmpProcess() {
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
   * External RTMP Push Relay reads directly from the live HLS output so starting/stopping
   * YouTube/Twitch relay NEVER touches or slows the Master Signal Encoder.
   */
  private startExternalRtmpRelay() {
    this.killRtmpProcess();
    const hw = detectEncoderHardware(false);
    if (!this.rtmpState.active || !this.rtmpState.targetUrl || !hw.ffmpegAvailable) return;

    this.rtmpState.lastError = null;
    this.rtmpState.currentTitle = this.broadcastState.currentTitle;
    const sourceHls = `http://127.0.0.1:${this.deps.port}/live/hls/video.m3u8`;

    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-stats",
      "-re",
      "-live_start_index",
      "-2",
      "-i",
      sourceHls,
      "-c",
      "copy",
      "-flvflags",
      "no_duration_filesize",
      "-f",
      "flv",
      this.rtmpState.targetUrl,
    ];

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
      this.rtmpState.process = proc;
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
            if (this.rtmpState.active && !this.rtmpState.process) this.startExternalRtmpRelay();
          }, 3000);
        }
      });
    } catch (err: any) {
      this.rtmpState.lastError = err.message || "Falha ao iniciar retransmissão RTMP";
      this.rtmpState.active = false;
      this.rtmpState.startedAt = null;
    }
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
    const hw = detectEncoderHardware(false);
    if (!this.obsIngestState.enabled || !hw.ffmpegAvailable) return;

    const port = this.obsIngestState.port;
    const key = this.obsIngestState.streamKey;
    if (!key) {
      this.obsIngestState.lastError = "Chave de transmissão RTMP vazia. Gere uma nova chave.";
      return;
    }

    const w = this.broadcastState.width;
    const h = this.broadcastState.height;
    const fps = this.broadcastState.targetFps;
    const listenUrl = `rtmp://0.0.0.0:${port}/live/${key}`;
    const frameBytes = Math.floor((w * h * 3) / 2);

    const obsQueue = new RawFrameQueue({
      frameBytes,
      maxFrames: 12,
      maxAudioBytes: 768 * 1024,
    });
    this.obsIngestState.queue = obsQueue;

    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-nostdin",
      "-rtmp_listen",
      "1",
      "-rtmp_live",
      "live",
      "-fflags",
      "+genpts+discardcorrupt",
      "-i",
      listenUrl,
      // Video raw -> pipe:1
      "-map",
      "0:v:0",
      "-vf",
      `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x0D0F12,setsar=1,fps=${fps},format=yuv420p`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "yuv420p",
      "pipe:1",
      // Audio raw -> pipe:3 (optional so video-only OBS streams never crash)
      "-map",
      "0:a:0?",
      "-af",
      "aresample=async=1000:first_pts=0",
      "-f",
      "s16le",
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      String(CHANNELS),
      "pipe:3",
    ];

    this.obsIngestState.lastError = null;
    this.obsIngestState.listening = true;
    this.obsIngestState.connected = false;
    this.obsIngestState.connectedAt = null;
    this.obsIngestState.bitrateKbps = 0;
    this.obsIngestState.bytesSinceTick = 0;
    this.obsIngestState.lastDataAt = 0;

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe", "pipe"] });
      this.obsIngestState.proc = proc;
      this.pushEngineLog(`[OBS RTMP] Escutando na porta ${port} (/live/••••) — decodificação direta para barramento ${w}x${h} @ ${fps}fps.`);

      const markConnected = (bytesLen: number) => {
        const now = Date.now();
        this.obsIngestState.lastDataAt = now;
        this.obsIngestState.bytesSinceTick += bytesLen;
        if (!this.obsIngestState.connected) {
          this.obsIngestState.connected = true;
          this.obsIngestState.connectedAt = now;
          this.obsIngestState.lastError = null;
          this.pushEngineLog(`[OBS RTMP] Transmissão do OBS conectada na porta ${port}.`);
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
        this.liquidsoapController.stop();
        this.pythonController.stop();
        this.signalGenerator.clearActiveMedia();
        this.signalGenerator.setObsQueue(this.obsIngestState.queue, true);
        if (!this.signalGenerator.isMasterRunning()) {
          this.startMasterPipeline(false);
        }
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
      this.startMasterPipeline(false);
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
    hlsDelaySeconds?: number;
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
    const nextHlsDelaySeconds =
      input.hlsDelaySeconds !== undefined && Number.isFinite(Number(input.hlsDelaySeconds))
        ? Math.max(this.MIN_HLS_DELAY_SECONDS, Math.min(45, Math.round(Number(input.hlsDelaySeconds))))
        : this.getHlsDelaySeconds();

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
    this.broadcastState.active = input.active !== undefined ? Boolean(input.active) : true;
    this.broadcastState.startedAt = Date.now();
    this.broadcastState.fps = "0";
    this.broadcastState.bitrate = "0kbits/s";
    this.broadcastState.speed = "0x";
    this.broadcastState.lastError = null;
    this.broadcastState.currentSourceKey = "";
    this.useSafeSoftwareFallback = false;
    this.playlistCache = null;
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
      hlsDelaySeconds: nextHlsDelaySeconds,
      ffplayoutLiteInitialized: true,
    });

    this.liquidsoapController.stop();
    this.pythonController.stop();
    this.signalGenerator.clearStandbyMedia();
    this.signalGenerator.clearActiveMedia();
    this.signalGenerator.stopMasterEncoder(true);
    this.streamEpochMs = Date.now();
    this.hlsPlaylistPath = this.getCurrentHlsPlaylistPath(this.generation);
    this.clearHlsDirectory(this.generation);

    const resolutionChanged = prevWidth !== dims.width || prevHeight !== dims.height;
    const fpsChanged = prevFps !== nextFps;

    if (this.broadcastState.active) {
      if ((resolutionChanged || fpsChanged) && this.overlayCompositor.isAvailable()) {
        const isCpuFullHd60 =
          this.broadcastState.activeCodec === "libx264" && dims.width >= 1920 && nextFps >= 50;
        const compFps = isCpuFullHd60 ? 10 : Math.max(2, Math.min(30, nextFps));
        // Resize compositor FIRST and start the master encoder right after so FFmpeg
        // opens image2pipe with exact final dimensions and zero mixed-resolution frames.
        const targetGen = this.generation;
        void this.overlayCompositor.start(this.deps.port, dims.width, dims.height, compFps).then(() => {
          if (this.broadcastState.active && this.generation === targetGen) {
            this.startMasterPipeline(false);
            this.syncMediaLayer(false);
          }
        });
      } else {
        this.startMasterPipeline(false);
        this.syncMediaLayer(false);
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
      hlsDelaySeconds: this.getHlsDelaySeconds(),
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

        if (!this.isMasterOutputRunning() && !this.masterRestartTimer) {
          this.startMasterPipeline(false);
        }

        if (this.activeEngine === "python") {
          const pySt = this.pythonController.getStatus();
          if (pySt.fps && pySt.fps !== "0") this.broadcastState.fps = pySt.fps;
          if (pySt.bitrate && pySt.bitrate !== "0kbits/s") this.broadcastState.bitrate = pySt.bitrate;
          if (pySt.speed && pySt.speed !== "0x") this.broadcastState.speed = pySt.speed;
          if (pySt.lastError) this.broadcastState.lastError = pySt.lastError;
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
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (req.path.endsWith(".m3u8")) {
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          res.setHeader("Pragma", "no-cache");
          res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
        } else if (req.path.endsWith(".vtt")) {
          res.setHeader("Cache-Control", "public, max-age=3600, immutable");
          res.setHeader("Content-Type", "text/vtt; charset=utf-8");
        } else if (req.path.endsWith(".ts")) {
          res.setHeader("Cache-Control", "public, max-age=3600, immutable");
          res.setHeader("Accept-Ranges", "bytes");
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
      express.static(this.hlsDir, { etag: true, lastModified: true })
    );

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
        renderBufferSeconds: body.renderBufferSeconds,
        hlsDelaySeconds: body.hlsDelaySeconds,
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
      const hw = detectEncoderHardware(false);
      if (!hw.ffmpegAvailable) {
        res.status(503).json({ error: "FFmpeg não está disponível neste servidor." });
        return;
      }
      res.json({ success: true, ...this.fastRestartEncoder({ active: true }) });
    });

    app.get("/api/live/engine/status", (_req, res) => {
      this.liquidsoapController.detectLiquidsoap();
      this.pythonController.detectPython();
      res.json({
        success: true,
        engine: this.getEngineStatusPayload(),
        logs: this.getRecentLogs().slice(-25),
      });
    });

    app.post("/api/live/engine/select", (req, res) => {
      const body = req.body || {};
      const requested = String(body.engine || "auto");
      if (!["auto", "liquidsoap", "python", "node"].includes(requested)) {
        res.status(400).json({ error: "Motor inválido. Use auto, liquidsoap, python ou node." });
        return;
      }
      this.requestedEngine = requested as "auto" | "liquidsoap" | "python" | "node";
      if (body.liquidsoapControlPort !== undefined) {
        const portNum = Math.round(Number(body.liquidsoapControlPort));
        if (Number.isFinite(portNum) && portNum >= 1024 && portNum <= 65535) {
          this.liquidsoapControlPort = portNum;
        }
      }
      if (body.liquidsoapHarborPort !== undefined) {
        const hPort = Math.round(Number(body.liquidsoapHarborPort));
        if (Number.isFinite(hPort) && hPort >= 1024 && hPort <= 65535) {
          this.liquidsoapHarborPort = hPort;
        }
      }
      this.deps.db.updateConfig({
        playoutEngine: this.requestedEngine,
        liquidsoapControlPort: this.liquidsoapControlPort,
        liquidsoapHarborPort: this.liquidsoapHarborPort,
      });
      this.liquidsoapController.detectLiquidsoap();
      this.pythonController.detectPython();
      this.activeEngine = this.resolveActiveEngineMode();
      const restartInfo = this.fastRestartEncoder({ active: this.broadcastState.active });
      res.json({
        success: true,
        engine: this.getEngineStatusPayload(),
        ...restartInfo,
      });
    });

    app.post("/api/live/liquidsoap/config", (req, res) => {
      const body = req.body || {};
      const patch: Partial<PlayoutConfig> = {};

      if (body.controlPort !== undefined) {
        const p = Math.round(Number(body.controlPort));
        if (!Number.isFinite(p) || p < 1024 || p > 65535) {
          res.status(400).json({ error: "Porta Telnet inválida (1024–65535)." });
          return;
        }
        this.liquidsoapControlPort = p;
        patch.liquidsoapControlPort = p;
      }
      if (body.harborPort !== undefined) {
        const p = Math.round(Number(body.harborPort));
        if (!Number.isFinite(p) || p < 1024 || p > 65535) {
          res.status(400).json({ error: "Porta Harbor inválida (1024–65535)." });
          return;
        }
        this.liquidsoapHarborPort = p;
        patch.liquidsoapHarborPort = p;
      }
      if (body.normalizeAudio !== undefined) {
        patch.liquidsoapNormalizeAudio = Boolean(body.normalizeAudio);
      }
      if (body.targetLufs !== undefined) {
        const lufs = Number(body.targetLufs);
        if (Number.isFinite(lufs)) {
          patch.liquidsoapTargetLufs = Math.max(-30, Math.min(-6, lufs));
        }
      }
      if (body.segmentDuration !== undefined) {
        const sd = Number(body.segmentDuration);
        if (Number.isFinite(sd)) {
          patch.liquidsoapSegmentDuration = Math.max(1, Math.min(6, sd));
        }
      }
      if (body.segments !== undefined) {
        const seg = Math.round(Number(body.segments));
        if (Number.isFinite(seg)) {
          patch.liquidsoapSegments = Math.max(20, Math.min(180, seg));
        }
      }
      if (body.useOverlay !== undefined) {
        patch.liquidsoapUseOverlay = Boolean(body.useOverlay);
      }

      if (Object.keys(patch).length > 0) {
        this.deps.db.updateConfig(patch);
      }
      const liqCfg = this.buildLiquidsoapConfig();
      this.liquidsoapController.generateScript(liqCfg);

      if (body.reload === true && this.activeEngine === "liquidsoap") {
        const restartInfo = this.fastRestartEncoder({ active: this.broadcastState.active });
        res.json({ success: true, engine: this.getEngineStatusPayload(), ...restartInfo });
        return;
      }
      res.json({ success: true, engine: this.getEngineStatusPayload() });
    });

    app.get("/api/live/liquidsoap/script", (_req, res) => {
      const liqCfg = this.buildLiquidsoapConfig();
      const isCustom = Boolean(liqCfg.useCustomScript) && this.liquidsoapController.isUsingCustomScript();
      const script = this.liquidsoapController.getScript(liqCfg, true);
      const liqStatus = this.liquidsoapController.getStatus();
      res.json({
        success: true,
        path: isCustom ? liqStatus.customScriptPath : liqStatus.scriptPath,
        isCustom,
        available: this.liquidsoapController.isAvailable(),
        script,
      });
    });

    app.put("/api/live/liquidsoap/script", (req, res) => {
      const body = req.body || {};
      const content = typeof body.script === "string" ? body.script : "";
      const saved = this.liquidsoapController.saveCustomScript(content);
      if (!saved.ok) {
        res.status(400).json({ error: saved.error || "Falha ao salvar script .liq." });
        return;
      }
      this.deps.db.updateConfig({ liquidsoapUseCustomScript: true });
      if (body.reload === true && this.activeEngine === "liquidsoap") {
        const restartInfo = this.fastRestartEncoder({ active: true });
        res.json({
          success: true,
          path: saved.path,
          isCustom: true,
          engine: this.getEngineStatusPayload(),
          ...restartInfo,
        });
        return;
      }
      res.json({
        success: true,
        path: saved.path,
        isCustom: true,
        engine: this.getEngineStatusPayload(),
      });
    });

    app.post("/api/live/liquidsoap/script/reset", (_req, res) => {
      this.deps.db.updateConfig({ liquidsoapUseCustomScript: false });
      const script = this.liquidsoapController.resetToAutoScript(this.buildLiquidsoapConfig());
      res.json({
        success: true,
        isCustom: false,
        path: this.liquidsoapController.getScriptPath(),
        script,
        engine: this.getEngineStatusPayload(),
      });
    });

    app.get("/api/live/liquidsoap/script/download", (_req, res) => {
      const liqCfg = this.buildLiquidsoapConfig();
      const script = this.liquidsoapController.getScript(liqCfg, true);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="fplayout.liq"');
      res.send(script);
    });

    app.post("/api/live/liquidsoap/reload", (_req, res) => {
      this.liquidsoapController.detectLiquidsoap();
      this.pythonController.detectPython();
      this.activeEngine = this.resolveActiveEngineMode();
      const restartInfo = this.fastRestartEncoder({ active: true });
      res.json({
        success: true,
        engine: this.getEngineStatusPayload(),
        ...restartInfo,
      });
    });

    app.get("/api/live/engine/logs", (_req, res) => {
      const combined = [
        ...this.recentLogs.slice(-30),
        ...this.liquidsoapController.getLogs().slice(-20),
        ...this.pythonController.getLogs().slice(-20),
      ].slice(-60);
      res.json({ success: true, logs: combined });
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
      const sigStats = this.signalGenerator.getStats();

      const pyStatus = this.pythonController.getStatus();
      const layerLabel =
        this.activeSource === "obs_live" || sigStats.activeLayer === "obs_live"
          ? "OBS Studio ao vivo"
          : this.activeEngine === "python"
            ? pyStatus.feederMode === "slate"
              ? "Fora do Ar"
              : activeItem?.title || pyStatus.activeTitle || this.broadcastState.currentTitle
            : this.activeEngine === "liquidsoap"
              ? this.broadcastState.currentTitle || activeItem?.title || "Fora do Ar"
              : sigStats.activeLayer === "media"
                ? activeItem?.title || this.broadcastState.currentTitle
                : "Fora do Ar";

      res.json({
        ffmpegAvailable: hw.ffmpegAvailable,
        ffmpegVersion: hw.ffmpegVersion,
        generation: this.generation,
        lastRestartDurationMs: this.lastRestartDurationMs,
        lastRestartAt: this.lastRestartAt,
        encoder: this.getEncoderSnapshot(),
        hardwareOptions: hw.hardwareOptions,
        signalGenerator: sigStats,
        engine: this.getEngineStatusPayload(),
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
        urls: {
          hlsUrl: `${origin}/live/hls/stream.m3u8`,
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
      const { message } = req.body || {};
      this.activeLiveAlertText = typeof message === "string" ? message.trim().slice(0, 220) : "";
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
