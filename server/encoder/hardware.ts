/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import os from "os";
import { execSync, spawnSync } from "child_process";
import type { EncoderHardwareId, EncoderHardwareOption } from "../../src/types.js";

export type ResolutionPresetId = "360p" | "480p" | "720p" | "1080p" | "custom";
export type EncoderSpeedPreset = "ultrafast" | "veryfast" | "fast" | "medium";
export type AudioNormMode = "off" | "dynaudnorm" | "loudnorm_tv" | "loudnorm_loud";
export type HlsAbrProfile = "720_480" | "1080_720_480";

export interface AbrVariantSpec {
  index: number;
  id: string;
  label: string;
  width: number;
  height: number;
  bitrateKbps: number;
  audioKbps: number;
}

export function getAbrLadderSpecs(profile: HlsAbrProfile): AbrVariantSpec[] {
  if (profile === "1080_720_480") {
    return [
      { index: 0, id: "1080p", label: "1080p Full HD", width: 1920, height: 1080, bitrateKbps: 4800, audioKbps: 192 },
      { index: 1, id: "720p", label: "720p HD", width: 1280, height: 720, bitrateKbps: 2600, audioKbps: 128 },
      { index: 2, id: "480p", label: "480p SD", width: 854, height: 480, bitrateKbps: 1200, audioKbps: 96 },
    ];
  }
  return [
    { index: 0, id: "720p", label: "720p HD", width: 1280, height: 720, bitrateKbps: 2800, audioKbps: 128 },
    { index: 1, id: "480p", label: "480p SD", width: 854, height: 480, bitrateKbps: 1300, audioKbps: 96 },
  ];
}

export function buildAudioFilterChain(mode: AudioNormMode, includeAresample = true): string {
  const parts: string[] = [];
  if (mode === "dynaudnorm") {
    parts.push("dynaudnorm=f=150:g=15:p=0.92:m=10", "alimiter=limit=0.89:attack=5:release=50");
  } else if (mode === "loudnorm_tv") {
    parts.push("loudnorm=I=-16:TP=-1.5:LRA=11:linear=false");
  } else if (mode === "loudnorm_loud") {
    parts.push("loudnorm=I=-14:TP=-1.5:LRA=11:linear=false");
  }
  if (includeAresample) {
    parts.push("aresample=async=1000:first_pts=0");
  }
  return parts.join(",");
}

export const RESOLUTION_PRESETS: Record<
  Exclude<ResolutionPresetId, "custom">,
  { width: number; height: number; defaultBitrateKbps: number; label: string }
> = {
  "360p": { width: 640, height: 360, defaultBitrateKbps: 2500, label: "360p (640×360)" },
  "480p": { width: 854, height: 480, defaultBitrateKbps: 4000, label: "480p (854×480)" },
  "720p": { width: 1280, height: 720, defaultBitrateKbps: 8000, label: "720p HD (1280×720)" },
  "1080p": { width: 1920, height: 1080, defaultBitrateKbps: 10000, label: "1080p Full HD (1920×1080)" },
};

export interface FfmpegDetectionSummary {
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  compiledEncoders: Set<string>;
  hardwareOptions: EncoderHardwareOption[];
}

let cachedDetection: FfmpegDetectionSummary | null = null;
const failedHardwareCodecs = new Map<string, string>();
const selectedHardwareProfiles = new Map<Exclude<EncoderHardwareId, "auto">, string>();

export function clearFailedHardwareCodecs(): void {
  failedHardwareCodecs.clear();
}

export function markHardwareCodecFailed(codec: string, reason?: string): void {
  const cleanReason = (reason || "Falha ao abrir encoder em tempo de execução").slice(0, 180);
  failedHardwareCodecs.set(codec, cleanReason);

  if (cachedDetection) {
    cachedDetection.hardwareOptions = cachedDetection.hardwareOptions.map((opt) => {
      if (opt.id !== "auto" && opt.codec === codec) {
        return {
          ...opt,
          available: false,
          reason: `Fallback automático (${cleanReason})`,
        };
      }
      return opt;
    });
    const autoPick = pickAutoHardware(cachedDetection.hardwareOptions);
    cachedDetection.hardwareOptions = cachedDetection.hardwareOptions.map((opt) =>
      opt.id === "auto"
        ? {
            ...opt,
            codec: autoPick.codec,
            available: cachedDetection!.hardwareOptions.some((o) => o.id !== "auto" && o.available),
            reason: autoPick.reason,
          }
        : opt
    );
  }
}

function pickAutoHardware(options: EncoderHardwareOption[]): {
  id: Exclude<EncoderHardwareId, "auto">;
  codec: string;
  reason: string;
} {
  const preferredOrder: Exclude<EncoderHardwareId, "auto">[] = [
    "nvenc",
    "qsv",
    "amf",
    "videotoolbox",
    "vaapi",
    "cpu",
  ];
  const labelMap: Record<Exclude<EncoderHardwareId, "auto">, string> = {
    nvenc: "Usando NVIDIA NVENC automaticamente",
    qsv: "Usando Intel QSV automaticamente",
    amf: "Usando AMD AMF automaticamente",
    videotoolbox: "Usando Apple VideoToolbox automaticamente",
    vaapi: "Usando VAAPI automaticamente",
    cpu: "Usando CPU libx264",
  };
  for (const candidate of preferredOrder) {
    const found = options.find((o) => o.id === candidate);
    if (found?.available && !failedHardwareCodecs.has(found.codec)) {
      return { id: candidate, codec: found.codec, reason: labelMap[candidate] };
    }
  }
  return { id: "cpu", codec: "libx264", reason: "Usando CPU libx264" };
}

export function makeEvenDimension(val: number, fallback: number, min = 320, max = 3840): number {
  const num = Number.isFinite(val) ? Math.round(val) : fallback;
  const clamped = Math.max(min, Math.min(max, num));
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

export function resolveDimensions(
  preset: ResolutionPresetId,
  customWidth?: number,
  customHeight?: number
): { width: number; height: number } {
  if (preset === "custom") {
    return {
      width: makeEvenDimension(Number(customWidth || 1280), 1280, 320, 3840),
      height: makeEvenDimension(Number(customHeight || 720), 720, 240, 2160),
    };
  }
  const p = RESOLUTION_PRESETS[preset] || RESOLUTION_PRESETS["720p"];
  return { width: p.width, height: p.height };
}

export interface VideoEncodeArgsSpec {
  resolvedHardware: Exclude<EncoderHardwareId, "auto">;
  codec: string;
  preInputArgs: string[];
  postFilterSuffix: string; // e.g. ",format=yuv420p" or ",format=nv12,hwupload"
  encodeArgs: string[];
}

interface CodecProfileCandidate {
  profile: string;
  spec: VideoEncodeArgsSpec;
}

function sanitizeEncodeParams(params: {
  bitrateKbps: number;
  isSlate: boolean;
  fps: number;
  keyintSeconds: number;
}): { fps: number; targetKbps: number; gop: number; vBitrate: string; vMaxrate: string; vBufsize: string } {
  const fps = Math.max(1, Math.min(120, Math.round(Number.isFinite(params.fps) ? params.fps : 30)));
  const rawBitrate = Number.isFinite(params.bitrateKbps) ? Math.round(params.bitrateKbps) : 4000;
  const clampedBitrate = Math.max(500, Math.min(50000, rawBitrate));
  const targetKbps = params.isSlate ? Math.min(1800, clampedBitrate) : clampedBitrate;
  const keyint = Math.max(1, Math.min(10, Number.isFinite(params.keyintSeconds) ? params.keyintSeconds : 2));
  const gop = Math.max(fps, Math.round(fps * keyint));

  return {
    fps,
    targetKbps,
    gop,
    vBitrate: `${targetKbps}k`,
    vMaxrate: `${Math.round(targetKbps * 1.15)}k`,
    vBufsize: `${Math.round(targetKbps * 2.5)}k`,
  };
}

function getProfileCandidates(
  hw: Exclude<EncoderHardwareId, "auto">,
  speedPreset: EncoderSpeedPreset,
  safeParams: ReturnType<typeof sanitizeEncodeParams>,
  safeSoftwareFallback = false,
  cpuThreads = 0
): CodecProfileCandidate[] {
  const { fps, gop, vBitrate, vMaxrate, vBufsize } = safeParams;

  switch (hw) {
    case "nvenc": {
      const nvPreset =
        speedPreset === "ultrafast"
          ? "p1"
          : speedPreset === "veryfast"
            ? "p2"
            : speedPreset === "fast"
              ? "p3"
              : "p4";
      return [
        {
          profile: "modern",
          spec: {
            resolvedHardware: "nvenc",
            codec: "h264_nvenc",
            preInputArgs: [],
            postFilterSuffix: ",format=yuv420p",
            encodeArgs: [
              "-c:v", "h264_nvenc",
              "-preset", nvPreset,
              "-tune", "ll",
              "-rc", "cbr",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "yuv420p",
            ],
          },
        },
        {
          profile: "compat",
          spec: {
            resolvedHardware: "nvenc",
            codec: "h264_nvenc",
            preInputArgs: [],
            postFilterSuffix: ",format=yuv420p",
            encodeArgs: [
              "-c:v", "h264_nvenc",
              "-preset", "fast",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "yuv420p",
            ],
          },
        },
      ];
    }

    case "qsv": {
      const qsvPreset = speedPreset === "medium" ? "medium" : "veryfast";
      return [
        {
          profile: "modern",
          spec: {
            resolvedHardware: "qsv",
            codec: "h264_qsv",
            preInputArgs: [],
            postFilterSuffix: ",format=nv12",
            encodeArgs: [
              "-c:v", "h264_qsv",
              "-preset", qsvPreset,
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "nv12",
            ],
          },
        },
        {
          profile: "compat",
          spec: {
            resolvedHardware: "qsv",
            codec: "h264_qsv",
            preInputArgs: [],
            postFilterSuffix: ",format=nv12",
            encodeArgs: [
              "-c:v", "h264_qsv",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "nv12",
            ],
          },
        },
      ];
    }

    case "amf": {
      const amfQuality = speedPreset === "ultrafast" || speedPreset === "veryfast" ? "speed" : "balanced";
      return [
        {
          profile: "transcoding_nv12",
          spec: {
            resolvedHardware: "amf",
            codec: "h264_amf",
            preInputArgs: [],
            postFilterSuffix: ",format=nv12",
            encodeArgs: [
              "-c:v", "h264_amf",
              "-usage", "transcoding",
              "-quality", amfQuality,
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "nv12",
            ],
          },
        },
        {
          profile: "transcoding_yuv420p",
          spec: {
            resolvedHardware: "amf",
            codec: "h264_amf",
            preInputArgs: [],
            postFilterSuffix: ",format=yuv420p",
            encodeArgs: [
              "-c:v", "h264_amf",
              "-usage", "transcoding",
              "-quality", amfQuality,
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "yuv420p",
            ],
          },
        },
        {
          profile: "compat",
          spec: {
            resolvedHardware: "amf",
            codec: "h264_amf",
            preInputArgs: [],
            postFilterSuffix: ",format=nv12",
            encodeArgs: [
              "-c:v", "h264_amf",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "nv12",
            ],
          },
        },
      ];
    }

    case "vaapi":
      return [
        {
          profile: "standard",
          spec: {
            resolvedHardware: "vaapi",
            codec: "h264_vaapi",
            preInputArgs: ["-vaapi_device", "/dev/dri/renderD128"],
            postFilterSuffix: ",format=nv12,hwupload",
            encodeArgs: [
              "-c:v", "h264_vaapi",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
            ],
          },
        },
      ];

    case "videotoolbox":
      return [
        {
          profile: "standard",
          spec: {
            resolvedHardware: "videotoolbox",
            codec: "h264_videotoolbox",
            preInputArgs: [],
            postFilterSuffix: ",format=yuv420p",
            encodeArgs: [
              "-c:v", "h264_videotoolbox",
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-r", String(fps),
              "-g", String(gop),
              "-pix_fmt", "yuv420p",
            ],
          },
        },
      ];

    case "cpu":
    default:
      if (safeSoftwareFallback) {
        return [
          {
            profile: "safe",
            spec: {
              resolvedHardware: "cpu",
              codec: "libx264",
              preInputArgs: [],
              postFilterSuffix: ",format=yuv420p",
              encodeArgs: [
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-threads", String(cpuThreads),
                "-crf", "23",
                "-maxrate", vMaxrate,
                "-bufsize", vBufsize,
                "-r", String(fps),
                "-g", String(gop),
                "-pix_fmt", "yuv420p",
              ],
            },
          },
        ];
      }
      return [
        {
          profile: "standard",
          spec: {
            resolvedHardware: "cpu",
            codec: "libx264",
            preInputArgs: [],
            postFilterSuffix: ",format=yuv420p",
            encodeArgs: [
              "-c:v", "libx264",
              "-preset", speedPreset,
              "-bf", "0",
              "-rc-lookahead", "10",
              "-threads", String(cpuThreads),
              "-b:v", vBitrate,
              "-maxrate", vMaxrate,
              "-bufsize", vBufsize,
              "-x264-params", "force-cfr=1",
              "-r", String(fps),
              "-g", String(gop),
              "-keyint_min", String(gop),
              "-sc_threshold", "0",
              "-pix_fmt", "yuv420p",
            ],
          },
        },
      ];
  }
}

function summarizeProbeError(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "Dispositivo não disponível";
  return lines.slice(-2).join(" | ").slice(0, 180);
}

function testHardwareSpec(spec: VideoEncodeArgsSpec): { ok: boolean; reason?: string } {
  try {
    const vf = spec.postFilterSuffix.replace(/^,/, "");
    const args: string[] = [
      "-hide_banner",
      "-v", "error",
      ...spec.preInputArgs,
      "-f", "lavfi",
      "-i", "color=c=black:s=640x360:r=30:d=0.1",
      "-frames:v", "1",
    ];
    if (vf) {
      args.push("-vf", vf);
    }
    args.push(...spec.encodeArgs, "-f", "mpegts", "pipe:1");

    const res = spawnSync("ffmpeg", args, {
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 4500,
    });
    if (res.status === 0) {
      return { ok: true };
    }
    return { ok: false, reason: summarizeProbeError(res.stderr || "") };
  } catch (err: any) {
    return { ok: false, reason: err?.message || "Falha ao testar dispositivo" };
  }
}

export function detectEncoderHardware(forceRefresh = false): FfmpegDetectionSummary {
  if (forceRefresh) {
    clearFailedHardwareCodecs();
    selectedHardwareProfiles.clear();
  } else if (cachedDetection) {
    return cachedDetection;
  }

  let ffmpegAvailable = false;
  let ffmpegVersion = "";
  const compiledEncoders = new Set<string>();

  try {
    const out = execSync("ffmpeg -version", { encoding: "utf8", timeout: 4000 });
    const firstLine = out.split(/\r?\n/)[0] || "";
    if (firstLine.toLowerCase().includes("ffmpeg")) {
      ffmpegAvailable = true;
      ffmpegVersion = firstLine.replace("ffmpeg version ", "").split(" ")[0] || "installed";
    }
  } catch {
    ffmpegAvailable = false;
  }

  if (ffmpegAvailable) {
    try {
      const encOut = execSync("ffmpeg -encoders", { encoding: "utf8", timeout: 4000 });
      for (const line of encOut.split(/\r?\n/)) {
        const match = line.match(/^\s*V[A-Z.]*\s+([^\s]+)\s+/);
        if (match) compiledEncoders.add(match[1].trim());
      }
    } catch {
      // ignore
    }
  }

  const probeParams = sanitizeEncodeParams({
    bitrateKbps: 2500,
    isSlate: false,
    fps: 30,
    keyintSeconds: 2,
  });

  const probeCandidate = (
    id: Exclude<EncoderHardwareId, "auto" | "cpu">,
    label: string,
    codec: string,
    extraGuard?: () => string | null
  ): EncoderHardwareOption => {
    const compiled = compiledEncoders.has(codec);
    if (!ffmpegAvailable || !compiled) {
      return {
        id,
        label,
        codec,
        available: false,
        compiledInFfmpeg: compiled,
        reason: ffmpegAvailable ? `Encoder ${codec} não compilado neste FFmpeg` : "FFmpeg ausente",
      };
    }

    const guardReason = extraGuard ? extraGuard() : null;
    if (guardReason) {
      return {
        id,
        label,
        codec,
        available: false,
        compiledInFfmpeg: compiled,
        reason: guardReason,
      };
    }

    const runtimeFailure = failedHardwareCodecs.get(codec);
    if (runtimeFailure) {
      return {
        id,
        label,
        codec,
        available: false,
        compiledInFfmpeg: compiled,
        reason: `Fallback automático (${runtimeFailure})`,
      };
    }

    const candidates = getProfileCandidates(id, "ultrafast", probeParams);
    let lastReason = "Dispositivo não disponível";
    for (const candidate of candidates) {
      const probe = testHardwareSpec(candidate.spec);
      if (probe.ok) {
        selectedHardwareProfiles.set(id, candidate.profile);
        return {
          id,
          label,
          codec,
          available: true,
          compiledInFfmpeg: compiled,
          reason:
            candidate.profile === "compat"
              ? "Hardware ativo (modo compatível)"
              : "Hardware ativo e verificado",
        };
      }
      if (probe.reason) lastReason = probe.reason;
    }

    return {
      id,
      label,
      codec,
      available: false,
      compiledInFfmpeg: compiled,
      reason: lastReason,
    };
  };

  const cpuOption: EncoderHardwareOption = {
    id: "cpu",
    label: "CPU / Software (libx264)",
    codec: "libx264",
    available: ffmpegAvailable && compiledEncoders.has("libx264"),
    compiledInFfmpeg: compiledEncoders.has("libx264"),
    reason: ffmpegAvailable ? "Compatibilidade universal" : "FFmpeg ausente",
  };

  const nvencOption = probeCandidate("nvenc", "NVIDIA NVENC (GPU)", "h264_nvenc");
  const qsvOption = probeCandidate("qsv", "Intel Quick Sync (QSV)", "h264_qsv");
  const amfOption = probeCandidate("amf", "AMD Radeon AMF (GPU)", "h264_amf");
  const vaapiOption = probeCandidate("vaapi", "Linux VAAPI (Intel/AMD GPU)", "h264_vaapi", () =>
    process.platform !== "linux"
      ? "Disponível apenas no Linux"
      : !fs.existsSync("/dev/dri/renderD128")
        ? "Dispositivo /dev/dri/renderD128 ausente"
        : null
  );
  const vtOption = probeCandidate("videotoolbox", "Apple VideoToolbox (GPU)", "h264_videotoolbox", () =>
    process.platform !== "darwin" ? "Disponível apenas no macOS" : null
  );

  const nonAutoOptions = [cpuOption, nvencOption, qsvOption, amfOption, vaapiOption, vtOption];
  const autoPick = pickAutoHardware(nonAutoOptions);

  const hardwareOptions: EncoderHardwareOption[] = [
    {
      id: "auto",
      label: "Automático (GPU se disponível, senão CPU)",
      codec: autoPick.codec,
      available: nonAutoOptions.some((o) => o.available),
      compiledInFfmpeg: true,
      reason: autoPick.reason,
    },
    ...nonAutoOptions,
  ];

  cachedDetection = {
    ffmpegAvailable,
    ffmpegVersion,
    compiledEncoders,
    hardwareOptions,
  };
  return cachedDetection;
}

export function buildVideoEncoderSpec(params: {
  hardware: EncoderHardwareId;
  speedPreset: EncoderSpeedPreset;
  bitrateKbps: number;
  isSlate: boolean;
  fps: number;
  keyintSeconds: number;
  safeSoftwareFallback?: boolean;
  cpuThreads?: number;
}): VideoEncodeArgsSpec {
  const detection = detectEncoderHardware(false);
  let chosen: Exclude<EncoderHardwareId, "auto"> = "cpu";

  if (params.safeSoftwareFallback) {
    chosen = "cpu";
  } else if (params.hardware === "auto") {
    chosen = pickAutoHardware(detection.hardwareOptions).id;
  } else {
    const found = detection.hardwareOptions.find((o) => o.id === params.hardware);
    if (found?.available && !failedHardwareCodecs.has(found.codec)) {
      chosen = params.hardware;
    } else {
      chosen = "cpu";
    }
  }

  const safeParams = sanitizeEncodeParams(params);
  const hostCores = Math.max(1, os.cpus().length);
  const autoCpuThreads = hostCores >= 4 ? Math.max(2, Math.min(8, hostCores - 1)) : 0;
  const cpuThreads = params.cpuThreads && params.cpuThreads > 0 ? params.cpuThreads : params.isSlate ? 2 : autoCpuThreads;
  const candidates = getProfileCandidates(
    chosen,
    params.speedPreset,
    safeParams,
    params.safeSoftwareFallback,
    cpuThreads
  );
  const preferredProfile = selectedHardwareProfiles.get(chosen);
  const matched = preferredProfile ? candidates.find((c) => c.profile === preferredProfile) : undefined;
  return (matched || candidates[0]).spec;
}
