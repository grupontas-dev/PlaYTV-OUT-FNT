/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import os from "os";
import { spawnSync } from "child_process";
import type { EncoderHardwareId } from "../../src/types.js";
import type { EncoderSpeedPreset } from "./hardware.js";

export type GstreamerPluginRole = "core" | "encoder" | "muxer" | "output" | "ingest" | "overlay";

export interface GstreamerPluginStatus {
  name: string;
  label: string;
  role: GstreamerPluginRole;
  required: boolean;
  available: boolean;
}

export interface GstreamerRuntimeStatus {
  available: boolean;
  version: string;
  recommendedEncoder: string;
  missingRequired: string[];
  plugins: GstreamerPluginStatus[];
  checkedAt: number;
  note: string;
}

export interface McrWorkerInfo {
  mode: "all" | "control" | "worker";
  workerId: string;
  tokenConfigured: boolean;
  mediamtxUrl: string;
  obsTransport: "rtmp_mediamtx" | "srt";
}

const INSPECTED_PLUGINS: Array<{
  name: string;
  label: string;
  role: GstreamerPluginRole;
  required: boolean;
}> = [
  { name: "fdsrc", label: "Entrada de pipes (fdsrc)", role: "core", required: true },
  { name: "fdsink", label: "Saída de pipes (fdsink)", role: "core", required: true },
  { name: "rawvideoparse", label: "Parser vídeo cru I420", role: "core", required: true },
  { name: "audioparse", label: "Parser áudio cru PCM", role: "core", required: true },
  { name: "videoconvert", label: "Conversor de vídeo", role: "core", required: true },
  { name: "audioconvert", label: "Conversor de áudio", role: "core", required: true },
  { name: "audioresample", label: "Reamostragem áudio", role: "core", required: true },
  { name: "x264enc", label: "Encoder H.264 CPU (x264enc)", role: "encoder", required: true },
  { name: "nvh264enc", label: "Encoder NVIDIA NVENC", role: "encoder", required: false },
  { name: "vaapih264enc", label: "Encoder VAAPI (Intel/AMD)", role: "encoder", required: false },
  { name: "qsvh264enc", label: "Encoder Intel QSV", role: "encoder", required: false },
  { name: "avenc_aac", label: "Encoder AAC (libav)", role: "encoder", required: true },
  { name: "voaacenc", label: "Encoder AAC alternativo", role: "encoder", required: false },
  { name: "mpegtsmux", label: "Muxer MPEG-TS", role: "muxer", required: true },
  { name: "tsdemux", label: "Demuxer MPEG-TS", role: "muxer", required: true },
  { name: "h264parse", label: "Parser H.264", role: "muxer", required: true },
  { name: "aacparse", label: "Parser AAC", role: "muxer", required: true },
  { name: "flvmux", label: "Muxer FLV (RTMP)", role: "muxer", required: false },
  { name: "pngdec", label: "Decodificador PNG (overlay)", role: "overlay", required: false },
  { name: "compositor", label: "Compositor alfa (overlay)", role: "overlay", required: false },
  { name: "hlssink2", label: "Saída HLS rolante (hlssink2)", role: "output", required: true },
  { name: "srtsink", label: "Saída SRT (srtsink)", role: "output", required: false },
  { name: "udpsink", label: "Saída UDP Multicast", role: "output", required: false },
  { name: "rtmpsink", label: "Saída RTMP Push", role: "output", required: false },
  { name: "rtmpsrc", label: "Entrada RTMP MediaMTX", role: "ingest", required: false },
  { name: "srtserversrc", label: "Entrada SRT direta", role: "ingest", required: false },
];

let cachedRuntime: GstreamerRuntimeStatus | null = null;

export function getMcrWorkerInfo(): McrWorkerInfo {
  const rawMode = String(process.env.VTX_MODE || "all").toLowerCase();
  const mode: "all" | "control" | "worker" =
    rawMode === "control" || rawMode === "worker" ? rawMode : "all";
  const workerId = String(process.env.VTX_WORKER_ID || os.hostname() || "vtx-edge-01").slice(0, 64);
  const obsRaw = String(process.env.VTX_OBS_MODE || "rtmp_mediamtx").toLowerCase();
  const obsTransport: "rtmp_mediamtx" | "srt" = obsRaw === "srt" ? "srt" : "rtmp_mediamtx";
  const mediamtxUrl = String(process.env.MEDIAMTX_RTMP_URL || "rtmp://127.0.0.1:1935/live").replace(/\/+$/, "");

  return {
    mode,
    workerId,
    tokenConfigured: Boolean(process.env.VTX_WORKER_TOKEN && process.env.VTX_WORKER_TOKEN.trim().length > 0),
    mediamtxUrl,
    obsTransport,
  };
}

export function maskStreamUri(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "udp:") {
      return `udp://${parsed.host}`;
    }
    if (parsed.protocol === "srt:") {
      const mode = parsed.searchParams.get("mode");
      return `srt://${parsed.host}${mode ? `?mode=${mode}` : ""}`;
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      const key = parts[parts.length - 1];
      const masked = key.length > 6 ? `${key.slice(0, 3)}••••${key.slice(-3)}` : "••••";
      parts[parts.length - 1] = masked;
      return `${parsed.protocol}//${parsed.host}/${parts.join("/")}`;
    }
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "••••";
  }
}

export function isValidSrtUri(raw: string): boolean {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length > 512) return false;
  if (!/^srt:\/\/[^\s"'`;|&$<>]+$/i.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "srt:" && Boolean(u.port);
  } catch {
    return false;
  }
}

export function isValidUdpMulticastHost(host: string): boolean {
  if (!host || typeof host !== "string") return false;
  const clean = host.trim();
  const match = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map((n) => Number(n));
  if (octets.some((n) => n < 0 || n > 255)) return false;
  // Allow multicast 224.0.0.0/4 or unicast LAN targets
  return octets[0] >= 1;
}

function inspectPlugin(name: string): boolean {
  try {
    const res = spawnSync("gst-inspect-1.0", [name], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 2500,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function detectGstreamerRuntime(forceRefresh = false): GstreamerRuntimeStatus {
  if (!forceRefresh && cachedRuntime) return cachedRuntime;

  let available = false;
  let version = "";
  try {
    const res = spawnSync("gst-launch-1.0", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
    });
    if (res.status === 0 && res.stdout) {
      available = true;
      const match = res.stdout.match(/GStreamer\s+([\d.]+)/i);
      version = match?.[1] || res.stdout.split(/\r?\n/)[0]?.trim() || "installed";
    }
  } catch {
    available = false;
  }

  const plugins: GstreamerPluginStatus[] = INSPECTED_PLUGINS.map((meta) => ({
    ...meta,
    available: available ? inspectPlugin(meta.name) : false,
  }));

  const pluginMap = new Map(plugins.map((p) => [p.name, p.available]));
  const hasAnyAac = Boolean(pluginMap.get("avenc_aac") || pluginMap.get("voaacenc"));

  const missingRequired = plugins
    .filter((p) => {
      if (!p.required) return false;
      if (p.name === "avenc_aac" && hasAnyAac) return false;
      return !p.available;
    })
    .map((p) => p.name);

  let recommendedEncoder = "x264enc";
  if (pluginMap.get("nvh264enc")) recommendedEncoder = "nvh264enc";
  else if (pluginMap.get("vaapih264enc")) recommendedEncoder = "vaapih264enc";
  else if (pluginMap.get("qsvh264enc")) recommendedEncoder = "qsvh264enc";

  const note = !available
    ? "GStreamer não encontrado neste ambiente. Tarefas leves (FFmpeg), Agenda 24/7, TMDb e EPG seguem ativos; suba no container Docker para gerar e enviar o feed ao vivo."
    : missingRequired.length > 0
      ? `Plugins obrigatórios ausentes: ${missingRequired.join(", ")}`
      : `GStreamer ${version} pronto (${recommendedEncoder}).`;

  cachedRuntime = {
    available,
    version,
    recommendedEncoder,
    missingRequired,
    plugins,
    checkedAt: Date.now(),
    note,
  };
  return cachedRuntime;
}

export function resolveGstreamerVideoEncoder(
  hardware: EncoderHardwareId,
  runtime = detectGstreamerRuntime(false)
): string {
  const has = (name: string) => Boolean(runtime.plugins.find((p) => p.name === name)?.available);
  if (hardware === "nvenc" && has("nvh264enc")) return "nvh264enc";
  if (hardware === "vaapi" && has("vaapih264enc")) return "vaapih264enc";
  if (hardware === "qsv" && has("qsvh264enc")) return "qsvh264enc";
  if (hardware === "auto") {
    if (has("nvh264enc")) return "nvh264enc";
    if (has("vaapih264enc")) return "vaapih264enc";
    if (has("qsvh264enc")) return "qsvh264enc";
  }
  return "x264enc";
}

function resolveGstreamerAudioEncoder(runtime = detectGstreamerRuntime(false)): string {
  const has = (name: string) => Boolean(runtime.plugins.find((p) => p.name === name)?.available);
  if (has("avenc_aac")) return "avenc_aac";
  if (has("voaacenc")) return "voaacenc";
  return "avenc_aac";
}

export interface GstreamerMasterPipelineOptions {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  audioKbps: number;
  keyintSeconds: number;
  hardware: EncoderHardwareId;
  speedPreset: EncoderSpeedPreset;
  cpuThreads?: number;
  useOverlayPipe: boolean;
  overlayWidth: number;
  overlayHeight: number;
  overlayFps: number;
  outputMode: "multi_ts" | "hls_only";
  hlsPlaylistPath?: string;
  hlsSegmentPattern?: string;
  hlsSegmentSeconds?: number;
  hlsListSize?: number;
}

/**
 * Pure argument-array builder for the GStreamer 1.0 Master Broadcast Encoder.
 * - Video in: fd=0 (raw I420)
 * - Audio in: fd=3 (raw S16LE 48kHz stereo)
 * - Optional Overlay in: fd=4 (PNG alpha sequence from Chromium compositor)
 * - Output: fd=1 (MPEG-TS continuous stream -> VtxMpegtsHub) OR direct hlssink2 rolling window
 */
export function buildGstreamerMasterPipelineArgs(
  opts: GstreamerMasterPipelineOptions
): { args: string[]; encoderElement: string } {
  const runtime = detectGstreamerRuntime(false);
  const encoderElement = resolveGstreamerVideoEncoder(opts.hardware, runtime);
  const audioEncoder = resolveGstreamerAudioEncoder(runtime);

  const safeW = Math.max(320, Math.round(opts.width));
  const safeH = Math.max(240, Math.round(opts.height));
  const safeFps = Math.max(1, Math.min(60, Math.round(opts.fps)));
  const safeBitrate = Math.max(500, Math.min(25000, Math.round(opts.bitrateKbps)));
  const safeAudioBps = Math.max(64000, Math.min(320000, Math.round((opts.audioKbps || 192) * 1000)));
  const keyintFrames = Math.max(safeFps, Math.round(safeFps * Math.max(1, Math.min(10, opts.keyintSeconds || 2))));
  const hostCores = Math.max(1, os.cpus().length || 2);
  const threads =
    opts.cpuThreads && opts.cpuThreads > 0
      ? Math.min(16, Math.round(opts.cpuThreads))
      : hostCores >= 4
        ? Math.max(2, Math.min(6, hostCores - 2))
        : Math.max(1, hostCores - 1);

  const x264Preset =
    opts.speedPreset === "ultrafast"
      ? "ultrafast"
      : opts.speedPreset === "veryfast"
        ? "veryfast"
        : opts.speedPreset === "fast"
          ? "fast"
          : "medium";

  const args: string[] = ["-q", "-e"];

  // Base video input from Node.js clock (fd=0)
  args.push(
    "fdsrc", "fd=0", "do-timestamp=true", "!",
    "rawvideoparse", "format=i420", `width=${safeW}`, `height=${safeH}`, `framerate=${safeFps}/1`, "!",
    "queue", "max-size-buffers=8", "leaky=downstream", "!"
  );

  if (opts.useOverlayPipe) {
    const ovW = Math.max(16, Math.round(opts.overlayWidth || safeW));
    const ovH = Math.max(16, Math.round(opts.overlayHeight || safeH));
    const frameLatencyNs = Math.round(1_000_000_000 / Math.max(1, safeFps));
    const needsScale = ovW !== safeW || ovH !== safeH;

    // Feed raw I420 straight into compositor sink_0 (avoids extra full-frame videoconvert)
    args.push("comp.sink_0");

    // Overlay alpha PNG pipe from Chromium compositor (fd=4) — lockstep low-latency queue
    args.push(
      "fdsrc", "fd=4", "do-timestamp=true", "!",
      "pngparse", "!",
      "pngdec", "!",
      ...(needsScale
        ? ["videoscale", "method=bilinear", "!", `video/x-raw,width=${safeW},height=${safeH}`, "!"]
        : []),
      "queue", "max-size-buffers=2", "leaky=downstream", "!",
      "comp.sink_1",
      "compositor",
      "name=comp",
      "background=black",
      "ignore-inactive-pads=true",
      `latency=${frameLatencyNs}`,
      "sink_0::zorder=0",
      "sink_1::zorder=1",
      "!",
      "videoconvert", "!",
      "video/x-raw,format=I420", "!"
    );
  } else {
    args.push("video/x-raw,format=I420", "!");
  }

  // Video H.264 encoder stage
  if (encoderElement === "nvh264enc") {
    args.push(
      "nvh264enc",
      `bitrate=${safeBitrate}`,
      `gop-size=${keyintFrames}`,
      "zerolatency=true",
      "rc-mode=cbr",
      "!"
    );
  } else if (encoderElement === "vaapih264enc") {
    args.push(
      "vaapih264enc",
      `bitrate=${safeBitrate}`,
      `keyframe-period=${keyintFrames}`,
      "rate-control=cbr",
      "!"
    );
  } else if (encoderElement === "qsvh264enc") {
    args.push(
      "qsvh264enc",
      `bitrate=${safeBitrate}`,
      `gop-size=${keyintFrames}`,
      "rate-control=cbr",
      "!"
    );
  } else {
    args.push(
      "x264enc",
      `speed-preset=${x264Preset}`,
      "tune=zerolatency",
      `bitrate=${safeBitrate}`,
      `key-int-max=${keyintFrames}`,
      "bframes=0",
      "sliced-threads=true",
      `threads=${threads}`,
      "byte-stream=true",
      "!"
    );
  }

  args.push("h264parse", "config-interval=1", "!");

  // Destination muxer
  if (opts.outputMode === "hls_only" && opts.hlsPlaylistPath && opts.hlsSegmentPattern) {
    const segSec = Math.max(2, Math.min(10, Math.round(opts.hlsSegmentSeconds || 4)));
    const listSize = Math.max(3, Math.min(20, Math.round(opts.hlsListSize || 10)));
    args.push(
      "queue", "!", "mux.video",
      "hlssink2",
      "name=mux",
      `target-duration=${segSec}`,
      `playlist-length=${listSize}`,
      `max-files=${listSize + 2}`,
      `playlist-location=${opts.hlsPlaylistPath}`,
      `location=${opts.hlsSegmentPattern}`
    );
  } else {
    args.push(
      "queue", "!", "mux.",
      "mpegtsmux", "name=mux", "alignment=7", "!",
      "fdsink", "fd=1", "sync=false"
    );
  }

  // Audio input from Node.js clock (fd=3)
  args.push(
    "fdsrc", "fd=3", "do-timestamp=true", "!",
    "audioparse", "format=pcm", "raw-format=s16le", "rate=48000", "channels=2", "!",
    "queue", "max-size-buffers=24", "leaky=downstream", "!",
    "audioconvert", "!",
    "audioresample", "!",
    audioEncoder, `bitrate=${safeAudioBps}`, "!",
    "aacparse", "!",
    opts.outputMode === "hls_only" ? "mux.audio" : "mux."
  );

  return { args, encoderElement };
}

export function buildGstreamerHlsRemuxArgs(opts: {
  playlistPath: string;
  segmentPattern: string;
  segmentSeconds: number;
  listSize: number;
}): string[] {
  const segSec = Math.max(2, Math.min(10, Math.round(opts.segmentSeconds || 4)));
  const listSize = Math.max(3, Math.min(20, Math.round(opts.listSize || 10)));
  return [
    "-q", "-e",
    "fdsrc", "fd=0", "!",
    "queue", "max-size-buffers=64", "leaky=downstream", "!",
    "tsdemux", "name=d",
    "d.", "!", "queue", "!", "h264parse", "config-interval=1", "!", "mux.video",
    "d.", "!", "queue", "!", "aacparse", "!", "mux.audio",
    "hlssink2",
    "name=mux",
    `target-duration=${segSec}`,
    `playlist-length=${listSize}`,
    `max-files=${listSize + 2}`,
    `playlist-location=${opts.playlistPath}`,
    `location=${opts.segmentPattern}`,
  ];
}

export function buildGstreamerRtmpOutputArgs(targetUrl: string): string[] {
  return [
    "-q", "-e",
    "fdsrc", "fd=0", "!",
    "queue", "max-size-buffers=64", "leaky=downstream", "!",
    "tsdemux", "name=d",
    "d.", "!", "queue", "!", "h264parse", "!", "flvmux.video",
    "d.", "!", "queue", "!", "aacparse", "!", "flvmux.audio",
    "flvmux", "name=flvmux", "streamable=true", "!",
    "rtmpsink", `location=${targetUrl.trim()}`, "sync=false",
  ];
}

export function buildGstreamerSrtOutputArgs(opts: {
  uri: string;
  mode: "caller" | "listener";
  latencyMs: number;
}): string[] {
  const latency = Math.max(20, Math.min(5000, Math.round(opts.latencyMs || 120)));
  const cleanUri = opts.uri.trim();
  const hasMode = /[?&]mode=/i.test(cleanUri);
  const sep = cleanUri.includes("?") ? "&" : "?";
  const fullUri = hasMode ? cleanUri : `${cleanUri}${sep}mode=${opts.mode}`;
  return [
    "-q", "-e",
    "fdsrc", "fd=0", "!",
    "queue", "max-size-buffers=64", "leaky=downstream", "!",
    "srtsink",
    `uri=${fullUri}`,
    `latency=${latency}`,
    "sync=false",
    "wait-for-connection=false",
  ];
}

export function buildGstreamerUdpMulticastArgs(opts: {
  host: string;
  port: number;
  ttl: number;
}): string[] {
  const port = Math.max(1024, Math.min(65535, Math.round(opts.port || 5000)));
  const ttl = Math.max(1, Math.min(64, Math.round(opts.ttl || 4)));
  return [
    "-q", "-e",
    "fdsrc", "fd=0", "!",
    "queue", "max-size-buffers=64", "leaky=downstream", "!",
    "udpsink",
    `host=${opts.host.trim()}`,
    `port=${port}`,
    `ttl-mc=${ttl}`,
    "auto-multicast=true",
    "sync=false",
    "async=false",
  ];
}

/**
 * OBS Live Ingest via MediaMTX (rtmpsrc) or optional SRT listener (srtserversrc).
 * Decodes directly to raw I420 video (fd=1) + S16LE 48kHz stereo PCM (fd=3)
 * feeding VTX MasterSignalGenerator (zero double-encode, overlays preserved).
 */
export function buildGstreamerObsIngestArgs(opts: {
  transport: "rtmp_mediamtx" | "srt";
  sourceUrl: string;
  width: number;
  height: number;
  fps: number;
}): string[] {
  const safeW = Math.max(320, Math.round(opts.width));
  const safeH = Math.max(240, Math.round(opts.height));
  const safeFps = Math.max(1, Math.min(60, Math.round(opts.fps)));

  const srcChain =
    opts.transport === "srt"
      ? ["srtserversrc", `uri=${opts.sourceUrl.trim()}`]
      : ["rtmpsrc", `location=${opts.sourceUrl.trim()}`, "live=true"];

  return [
    "-q", "-e",
    ...srcChain, "!",
    "decodebin", "name=dec",
    "dec.", "!",
    "queue", "max-size-buffers=8", "leaky=downstream", "!",
    "videoconvert", "!",
    "videoscale", "method=bilinear", "!",
    "videorate", "!",
    `video/x-raw,format=I420,width=${safeW},height=${safeH},framerate=${safeFps}/1`, "!",
    "fdsink", "fd=1", "sync=false",
    "dec.", "!",
    "queue", "max-size-buffers=24", "leaky=downstream", "!",
    "audioconvert", "!",
    "audioresample", "!",
    "audio/x-raw,format=S16LE,rate=48000,channels=2", "!",
    "fdsink", "fd=3", "sync=false",
  ];
}
