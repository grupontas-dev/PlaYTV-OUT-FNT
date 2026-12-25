/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import { spawn, spawnSync } from "child_process";
import type { Writable } from "stream";

export type ActiveSignalLayer = "offline" | "media" | "obs_live";

export interface SignalGeneratorStats {
  active: boolean;
  width: number;
  height: number;
  fps: number;
  frameBytes: number;
  activeLayer: ActiveSignalLayer;
  clockTicks: number;
  offlineCuts: number;
  droppedTicks: number;
  mediaBufferFrames: number;
  mediaBufferCapacity: number;
  mediaAudioBytes: number;
  standbyReady: boolean;
  masterCodec: string;
  slateReady: boolean;
  masterPid: number | null;
}

export interface MediaDecoderConfig {
  sourceKey: string;
  title: string;
  input: string;
  isLocal: boolean;
  seekSeconds: number;
  audioPreferredIndex: number;
  hasAudio: boolean;
  audioUnknown?: boolean;
  burnSubtitleFilter?: string;
  bitmapSubIndex?: number | null;
  aspectChainParts: string[];
  width: number;
  height: number;
  fps: number;
}

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE_FRAME = CHANNELS * 2; // s16le stereo = 4 bytes

/**
 * Bounded raw video/audio ring buffer feeding the master signal clock.
 * Strictly drops/backpressures above capacity so 1080p60 raw frames never bloat RAM.
 */
export class RawFrameQueue {
  private videoFrames: Buffer[] = [];
  private videoRemainder: Buffer = Buffer.alloc(0);
  private lastVideoFrame: Buffer | null = null;
  private underrunTicks = 0;
  private audioChunks: Buffer[] = [];
  private audioBytes = 0;
  private readonly frameBytes: number;
  private readonly maxFrames: number;
  private readonly maxAudioBytes: number;
  private closed = false;
  private hadFrame = false;
  private onPauseVideo?: () => void;
  private onResumeVideo?: () => void;
  private videoPaused = false;
  private onFirstFrame?: () => void;
  private firstFrameFired = false;

  constructor(options: {
    frameBytes: number;
    maxFrames?: number;
    maxAudioBytes?: number;
    onPauseVideo?: () => void;
    onResumeVideo?: () => void;
    onFirstFrame?: () => void;
  }) {
    this.frameBytes = options.frameBytes;
    this.maxFrames = Math.max(2, Math.min(24, options.maxFrames ?? 12));
    this.maxAudioBytes = Math.max(32 * 1024, options.maxAudioBytes ?? 768 * 1024);
    this.onPauseVideo = options.onPauseVideo;
    this.onResumeVideo = options.onResumeVideo;
    this.onFirstFrame = options.onFirstFrame;
  }

  public pushVideoData(chunk: Buffer): void {
    if (this.closed || !chunk || chunk.length === 0) return;
    let combined = this.videoRemainder.length > 0 ? Buffer.concat([this.videoRemainder, chunk]) : chunk;
    let offset = 0;

    while (offset + this.frameBytes <= combined.length) {
      // Allocate an exact standalone frame copy so combined buffer can be GC'd immediately
      const frame = Buffer.allocUnsafe(this.frameBytes);
      combined.copy(frame, 0, offset, offset + this.frameBytes);
      offset += this.frameBytes;

      if (this.videoFrames.length >= this.maxFrames) {
        this.videoFrames.shift();
      }
      this.videoFrames.push(frame);
      this.hadFrame = true;

      if (!this.firstFrameFired) {
        this.firstFrameFired = true;
        this.onFirstFrame?.();
      }
    }

    if (offset < combined.length) {
      const rem = Buffer.allocUnsafe(combined.length - offset);
      combined.copy(rem, 0, offset);
      this.videoRemainder = rem;
    } else {
      this.videoRemainder = Buffer.alloc(0);
    }

    if (this.videoFrames.length >= this.maxFrames && !this.videoPaused) {
      this.videoPaused = true;
      this.onPauseVideo?.();
    }
  }

  public pushAudioData(chunk: Buffer): void {
    if (this.closed || !chunk || chunk.length === 0) return;
    const copy = Buffer.from(chunk);
    this.audioChunks.push(copy);
    this.audioBytes += copy.length;

    while (this.audioBytes > this.maxAudioBytes && this.audioChunks.length > 0) {
      const dropped = this.audioChunks.shift()!;
      this.audioBytes -= dropped.length;
    }
  }

  public popVideoFrame(): Buffer | null {
    const frame = this.videoFrames.shift() || null;
    if (frame) {
      this.lastVideoFrame = frame;
      this.underrunTicks = 0;
    }
    if (this.videoPaused && this.videoFrames.length <= Math.max(1, Math.floor(this.maxFrames * 0.6))) {
      this.videoPaused = false;
      this.onResumeVideo?.();
    }
    return frame;
  }

  /**
   * Pops the next decoded frame, or holds the previous decoded frame across short decoder
   * micro-jitter (up to maxHoldTicks) so minor queue underruns NEVER flicker to Fora do Ar.
   */
  public popVideoFrameOrHold(maxHoldTicks = 0): { frame: Buffer; held: boolean } | null {
    const frame = this.popVideoFrame();
    if (frame) {
      return { frame, held: false };
    }
    if (this.videoPaused) {
      this.videoPaused = false;
      this.onResumeVideo?.();
    }
    if (this.hadFrame && this.lastVideoFrame && !this.closed && this.underrunTicks < maxHoldTicks) {
      this.underrunTicks += 1;
      return { frame: this.lastVideoFrame, held: true };
    }
    return null;
  }

  public popAudioBytes(byteCount: number, silentFallback: Buffer): Buffer {
    if (byteCount <= 0) return silentFallback;
    if (this.audioBytes < byteCount) {
      if (this.audioBytes === 0) return silentFallback;
      // Pad partial audio tail cleanly with silence so audio never glitches or drops
      const out = Buffer.alloc(byteCount, 0);
      let written = 0;
      while (this.audioChunks.length > 0 && written < byteCount) {
        const head = this.audioChunks[0];
        const take = Math.min(head.length, byteCount - written);
        head.copy(out, written, 0, take);
        written += take;
        if (take >= head.length) this.audioChunks.shift();
        else this.audioChunks[0] = head.subarray(take);
        this.audioBytes -= take;
      }
      return out;
    }

    const head = this.audioChunks[0];
    if (head && head.length === byteCount) {
      this.audioChunks.shift();
      this.audioBytes -= byteCount;
      return head;
    }
    if (head && head.length > byteCount) {
      const slice = Buffer.allocUnsafe(byteCount);
      head.copy(slice, 0, 0, byteCount);
      this.audioChunks[0] = head.subarray(byteCount);
      this.audioBytes -= byteCount;
      return slice;
    }

    const out = Buffer.allocUnsafe(byteCount);
    let written = 0;
    while (written < byteCount && this.audioChunks.length > 0) {
      const cur = this.audioChunks[0];
      const take = Math.min(cur.length, byteCount - written);
      cur.copy(out, written, 0, take);
      written += take;
      if (take >= cur.length) this.audioChunks.shift();
      else this.audioChunks[0] = cur.subarray(take);
      this.audioBytes -= take;
    }
    return out;
  }

  public getVideoFrameCount(): number {
    return this.videoFrames.length;
  }

  public getCapacity(): number {
    return this.maxFrames;
  }

  public getAudioBytes(): number {
    return this.audioBytes;
  }

  public hasReceivedFrame(): boolean {
    return this.hadFrame;
  }

  public clear(): void {
    this.videoFrames.length = 0;
    this.videoRemainder = Buffer.alloc(0);
    this.lastVideoFrame = null;
    this.underrunTicks = 0;
    this.audioChunks.length = 0;
    this.audioBytes = 0;
    if (this.videoPaused) {
      this.videoPaused = false;
      this.onResumeVideo?.();
    }
  }

  public dispose(): void {
    this.closed = true;
    this.clear();
  }
}

/**
 * Generates a single pre-decoded raw yuv420p frame for the Base ("Fora do Ar") layer.
 * Zero dependency on any media file; held permanently in RAM until slate image or resolution changes.
 */
export function buildOfflineSlateYuvFrame(
  width: number,
  height: number,
  imagePath: string | null
): Buffer {
  const frameBytes = Math.floor((width * height * 3) / 2);

  if (imagePath && fs.existsSync(imagePath)) {
    try {
      const res = spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-v",
          "error",
          "-i",
          imagePath,
          "-frames:v",
          "1",
          "-vf",
          `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x0D0F12,setsar=1,format=yuv420p`,
          "-f",
          "rawvideo",
          "-pix_fmt",
          "yuv420p",
          "pipe:1",
        ],
        {
          encoding: "buffer",
          maxBuffer: frameBytes + 1024 * 1024,
          timeout: 6000,
        }
      );
      if (res.status === 0 && Buffer.isBuffer(res.stdout) && res.stdout.length >= frameBytes) {
        return Buffer.from(res.stdout.subarray(0, frameBytes));
      }
    } catch {
      // fall through to generated dark broadcast slate
    }
  }

  // Fallback: generate a clean dark slate (#0D0F12) in YUV420p without external files
  const fallback = Buffer.alloc(frameBytes);
  const ySize = width * height;
  // Approximate RGB(13, 15, 18) -> Y=21, U=129, V=127
  fallback.fill(21, 0, ySize);
  const uvSize = Math.floor(ySize / 4);
  fallback.fill(129, ySize, ySize + uvSize);
  fallback.fill(127, ySize + uvSize, frameBytes);
  return fallback;
}

const FALLBACK_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

/**
 * Generates a single transparent RGBA PNG matching exact overlay dimensions (~8KB at 1080p).
 * Ensures FFmpeg image2pipe opens in <5ms without waiting for probesize on tiny 1x1 frames.
 */
function buildBlankTransparentPng(width: number, height: number): Buffer {
  const safeW = Math.max(16, Math.round(width));
  const safeH = Math.max(16, Math.round(height));
  try {
    const res = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x00000000:s=${safeW}x${safeH}:d=1,format=rgba`,
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "pipe:1",
      ],
      {
        encoding: "buffer",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 4000,
      }
    );
    if (res.status === 0 && Buffer.isBuffer(res.stdout) && res.stdout.length >= 64) {
      return Buffer.from(res.stdout);
    }
  } catch {
    // fall through
  }
  return FALLBACK_1X1_PNG;
}

function isValidPngBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 24) return false;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return false;
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return w >= 16 && h >= 16;
}

export interface MasterEncoderStartOptions {
  width: number;
  height: number;
  fps: number;
  keyintSeconds: number;
  hlsPlaylistPath: string;
  hlsSegmentPattern: string;
  hlsListSize: number;
  hlsSegmentSeconds?: number;
  outputMode?: "multi_ts" | "hls_only";
  onMpegtsData?: (chunk: Buffer) => void;
  encoderPreInputArgs: string[];
  encoderPostFilterSuffix: string;
  encoderArgs: string[];
  codecName: string;
  audioKbps: number;
  useOverlayPipe: boolean;
  overlayWidth?: number;
  overlayHeight?: number;
  overlayFps?: number;
  onStats?: (stats: { fps?: string; bitrate?: string; speed?: string }) => void;
  onError?: (msg: string) => void;
  onClose?: (code: number | null, stderrTail: string) => void;
}

export interface DecodedMediaHandle {
  sourceKey: string;
  title: string;
  seekSeconds: number;
  proc: ReturnType<typeof spawn>;
  queue: RawFrameQueue;
  spawnedAt: number;
  stderrHistory: string[];
  eof: boolean;
  error: string | null;
}

/**
 * OBS-style 3-layer Master Signal Generator.
 * Runs ONE continuous master clock sending lockstep raw yuv420p + 48kHz stereo PCM
 * directly into ONE persistent master encoder & HLS generator (zero #EXT-X-DISCONTINUITY).
 */
export class MasterSignalGenerator {
  private width = 1920;
  private height = 1080;
  private fps = 60;
  private frameBytes = Math.floor((1920 * 1080 * 3) / 2);

  private slateFrame: Buffer = Buffer.alloc(0);
  private slateImagePath: string | null = null;
  private slateReady = false;

  private masterProc: ReturnType<typeof spawn> | null = null;
  private masterVideoIn: Writable | null = null;
  private masterAudioIn: Writable | null = null;
  private masterOverlayIn: Writable | null = null;
  private masterCodec = "libx264";
  private masterUsesOverlay = false;

  private clockTimer: NodeJS.Timeout | null = null;
  private nextTickAt = 0;
  private audioSampleRemainder = 0;
  private silentTickCache = new Map<number, Buffer>();

  private activeLayer: ActiveSignalLayer = "offline";
  private lastEmittedLayer: ActiveSignalLayer = "offline";
  private clockTicks = 0;
  private offlineCuts = 0;
  private droppedTicks = 0;

  private activeMedia: DecodedMediaHandle | null = null;
  private standbyMedia: DecodedMediaHandle | null = null;
  private obsQueue: RawFrameQueue | null = null;
  private obsConnected = false;

  private overlayFrameProvider: (() => Buffer) | null = null;
  private overlayEveryNTicks = 4;
  private overlayTickCounter = 0;
  private overlayInputWidth = 1920;
  private overlayInputHeight = 1080;
  private blankOverlayPng: Buffer = FALLBACK_1X1_PNG;
  private blankOverlayKey = "";

  public configure(width: number, height: number, fps: number, slateImagePath: string | null) {
    const dimsChanged = width !== this.width || height !== this.height || !this.slateReady;
    const slateChanged = slateImagePath !== this.slateImagePath;
    this.width = width;
    this.height = height;
    this.fps = Math.max(1, Math.min(60, Math.round(fps)));
    this.frameBytes = Math.floor((width * height * 3) / 2);

    if (dimsChanged || slateChanged) {
      this.slateImagePath = slateImagePath;
      this.slateFrame = buildOfflineSlateYuvFrame(width, height, slateImagePath);
      this.slateReady = true;
      this.silentTickCache.clear();
    }
  }

  public refreshSlate(slateImagePath: string | null) {
    this.slateImagePath = slateImagePath;
    this.slateFrame = buildOfflineSlateYuvFrame(this.width, this.height, slateImagePath);
    this.slateReady = true;
  }

  public setOverlayProvider(
    provider: () => Buffer,
    _getFps?: () => number,
    _isIdle?: () => boolean
  ) {
    this.overlayFrameProvider = provider;
  }

  private ensureBlankOverlayPng(width: number, height: number): Buffer {
    const key = `${width}x${height}`;
    if (this.blankOverlayKey !== key || this.blankOverlayPng.length < 64) {
      this.blankOverlayPng = buildBlankTransparentPng(width, height);
      this.blankOverlayKey = key;
    }
    return this.blankOverlayPng;
  }

  private getSafeOverlayFrame(): Buffer {
    const fallback = this.ensureBlankOverlayPng(this.overlayInputWidth, this.overlayInputHeight);
    if (!this.overlayFrameProvider) return fallback;
    try {
      const candidate = this.overlayFrameProvider();
      if (isValidPngBuffer(candidate)) {
        return candidate;
      }
    } catch {
      // fall through to cached transparent frame
    }
    return fallback;
  }

  public getFrameBytes(): number {
    return this.frameBytes;
  }

  public getDimensions(): { width: number; height: number; fps: number } {
    return { width: this.width, height: this.height, fps: this.fps };
  }

  public isMasterRunning(): boolean {
    return Boolean(this.masterProc && !this.masterProc.killed && this.masterProc.exitCode === null);
  }

  public startMasterEncoder(opts: MasterEncoderStartOptions): boolean {
    this.stopMasterEncoder(true);
    this.configure(opts.width, opts.height, opts.fps, this.slateImagePath);
    this.masterCodec = opts.codecName;
    this.masterUsesOverlay = opts.useOverlayPipe;

    const videoQueueSize = "64";
    const postSuffix = opts.encoderPostFilterSuffix || ",format=yuv420p";

    // Derive lockstep overlay pipe framerate (honors live-configured overlayFps!)
    const isCpuFullHd60 = opts.codecName === "libx264" && opts.width >= 1920 && opts.fps >= 50;
    const requestedOvFps = opts.overlayFps && opts.overlayFps >= 1 ? Math.min(30, Math.round(opts.overlayFps)) : isCpuFullHd60 ? 8 : Math.min(10, opts.fps);
    const targetOverlayFps = Math.max(1, Math.min(opts.fps, requestedOvFps));
    this.overlayEveryNTicks = Math.max(1, Math.round(opts.fps / targetOverlayFps));
    const overlayPipeFps = Math.max(1, Math.round(opts.fps / this.overlayEveryNTicks));
    this.overlayTickCounter = 0;

    const ovW = opts.overlayWidth && opts.overlayWidth >= 16 ? Math.round(opts.overlayWidth) : opts.width;
    const ovH = opts.overlayHeight && opts.overlayHeight >= 16 ? Math.round(opts.overlayHeight) : opts.height;
    this.overlayInputWidth = ovW;
    this.overlayInputHeight = ovH;
    const primeOverlayPng = opts.useOverlayPipe ? this.ensureBlankOverlayPng(ovW, ovH) : null;

    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-stats",
      "-nostdin",
      "-fflags",
      "nobuffer",
      "-flags",
      "low_delay",
      ...opts.encoderPreInputArgs,
      // Input 0: Master raw yuv420p video bus
      "-thread_queue_size",
      videoQueueSize,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "yuv420p",
      "-s",
      `${opts.width}x${opts.height}`,
      "-r",
      String(opts.fps),
      "-i",
      "pipe:0",
      // Input 1: Master raw 48kHz stereo PCM audio bus (low probesize avoids startup pipe deadlock)
      "-probesize",
      "32",
      "-analyzeduration",
      "0",
      "-thread_queue_size",
      "256",
      "-f",
      "s16le",
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      String(CHANNELS),
      "-i",
      "pipe:3",
    ];

    if (opts.useOverlayPipe) {
      // Input 2: Independent HTML/CDP PNG RGBA overlay layer (low probesize + exact lockstep rate)
      args.push(
        "-probesize",
        "32",
        "-analyzeduration",
        "0",
        "-thread_queue_size",
        "64",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-r",
        String(overlayPipeFps),
        "-i",
        "pipe:4"
      );
      const needsScale = ovW !== opts.width || ovH !== opts.height;
      const overlayChain = needsScale
        ? `[2:v]scale=${opts.width}:${opts.height}:flags=fast_bilinear[ov];[0:v][ov]overlay=0:0:shortest=0:format=yuv420:eval=init${postSuffix}[vout]`
        : `[0:v][2:v]overlay=0:0:shortest=0:format=yuv420:eval=init${postSuffix}[vout]`;
      args.push("-filter_complex", overlayChain, "-map", "[vout]", "-map", "1:a:0");
    } else {
      args.push("-map", "0:v:0", "-map", "1:a:0");
      const vf = postSuffix.replace(/^,/, "");
      if (vf) args.push("-vf", vf);
    }

    const useMultiTs = opts.outputMode !== "hls_only" && typeof opts.onMpegtsData === "function";
    const hlsSegSec = Math.max(2, Math.min(10, Math.round(opts.hlsSegmentSeconds || 4)));
    const hlsList = Math.max(3, Math.min(12, Math.round(opts.hlsListSize || 6)));

    args.push(
      "-vsync",
      "cfr",
      ...opts.encoderArgs,
      "-c:a",
      "aac",
      "-b:a",
      `${opts.audioKbps}k`,
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      String(CHANNELS),
      "-flush_packets",
      "1"
    );

    if (useMultiTs) {
      // Single continuous MPEG-TS stream piped directly to in-memory fan-out hub
      // (feeds /live/stream.ts + zero-reencode HLS remux + optional RTMP relay)
      args.push(
        "-mpegts_flags",
        "+resend_headers",
        "-muxdelay",
        "0",
        "-muxpreload",
        "0",
        "-f",
        "mpegts",
        "pipe:1"
      );
    } else {
      // Legacy direct HLS output
      args.push(
        "-avioflags",
        "direct",
        "-f",
        "hls",
        "-hls_time",
        String(hlsSegSec),
        "-hls_list_size",
        String(hlsList),
        "-hls_delete_threshold",
        "4",
        "-hls_flags",
        "delete_segments+independent_segments+program_date_time+omit_endlist",
        "-hls_segment_filename",
        opts.hlsSegmentPattern,
        opts.hlsPlaylistPath
      );
    }

    const stdoutMode = useMultiTs ? "pipe" : "ignore";
    const stdioConfig: any[] = opts.useOverlayPipe
      ? ["pipe", stdoutMode, "pipe", "pipe", "pipe"]
      : ["pipe", stdoutMode, "pipe", "pipe"];

    try {
      const proc = spawn("ffmpeg", args, { stdio: stdioConfig });
      this.masterProc = proc;
      this.masterVideoIn = proc.stdin || null;
      this.masterAudioIn = (proc.stdio[3] as Writable) || null;
      this.masterOverlayIn = opts.useOverlayPipe ? ((proc.stdio[4] as Writable) || null) : null;

      if (useMultiTs && proc.stdout && opts.onMpegtsData) {
        const onData = opts.onMpegtsData;
        proc.stdout.on("data", (chunk: Buffer) => {
          if (this.masterProc !== proc) return;
          onData(chunk);
        });
        proc.stdout.on("error", () => {});
      }

      this.masterVideoIn?.on("error", () => {});
      this.masterAudioIn?.on("error", () => {});
      this.masterOverlayIn?.on("error", () => {});

      // Prime audio and overlay pipes immediately so FFmpeg avformat_open_input completes in <5ms
      try {
        const primeAudioBytes = Math.ceil(SAMPLE_RATE / opts.fps) * BYTES_PER_SAMPLE_FRAME * 6;
        if (this.masterAudioIn && !this.masterAudioIn.destroyed) {
          this.masterAudioIn.write(Buffer.alloc(primeAudioBytes, 0));
        }
        if (this.masterOverlayIn && !this.masterOverlayIn.destroyed && primeOverlayPng) {
          const initialOv = this.getSafeOverlayFrame();
          this.masterOverlayIn.write(initialOv);
          this.masterOverlayIn.write(initialOv);
        }
      } catch {
        // ignore startup pipe race
      }

      const stderrHistory: string[] = [];
      proc.stderr?.on("data", (chunk: Buffer) => {
        if (this.masterProc !== proc) return;
        const text = chunk.toString("utf8");
        const fpsMatch = text.match(/fps=\s*([\d.]+)/);
        const brMatch = text.match(/bitrate=\s*([^\s]+)/);
        const spMatch = text.match(/speed=\s*([^\s]+)/);
        if (fpsMatch || brMatch || spMatch) {
          opts.onStats?.({
            fps: fpsMatch?.[1],
            bitrate: brMatch?.[1],
            speed: spMatch?.[1],
          });
        }
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (
            !line ||
            /^frame=\s*\d+/.test(line) ||
            /Guessed Channel Layout/i.test(line) ||
            /not enough frames to estimate rate/i.test(line)
          ) {
            continue;
          }
          stderrHistory.push(line);
          if (stderrHistory.length > 12) stderrHistory.shift();
        }
        if (/error|failed|cannot|invalid|unsupported/i.test(text) && !/queue blocking/i.test(text)) {
          const msg = (stderrHistory.slice(-2).join(" | ") || text.trim()).slice(0, 240);
          opts.onError?.(msg);
        }
      });

      proc.on("error", (err) => {
        if (this.masterProc !== proc) return;
        this.stopClock();
        this.masterProc = null;
        this.masterVideoIn = null;
        this.masterAudioIn = null;
        this.masterOverlayIn = null;
        opts.onClose?.(null, err.message);
      });

      proc.on("close", (code) => {
        if (this.masterProc !== proc) return;
        this.stopClock();
        this.masterProc = null;
        this.masterVideoIn = null;
        this.masterAudioIn = null;
        this.masterOverlayIn = null;
        opts.onClose?.(code, stderrHistory.slice(-3).join(" | ").slice(0, 240));
      });

      this.startClock();
      return true;
    } catch (err: any) {
      opts.onError?.(err?.message || "Falha ao iniciar gerador mestre HLS");
      return false;
    }
  }

  public stopMasterEncoder(immediate = false) {
    this.stopClock();
    const proc = this.masterProc;
    this.masterProc = null;
    this.masterVideoIn = null;
    this.masterAudioIn = null;
    this.masterOverlayIn = null;
    if (!proc) return;
    try {
      proc.removeAllListeners("close");
      proc.removeAllListeners("error");
      if (immediate) {
        proc.kill("SIGKILL");
      } else {
        proc.kill("SIGTERM");
        const t = setTimeout(() => {
          try {
            if (!proc.killed) proc.kill("SIGKILL");
          } catch {}
        }, 200);
        t.unref?.();
      }
    } catch {}
  }

  private getAudioBytesForNextTick(): number {
    const exactSamples = SAMPLE_RATE / this.fps + this.audioSampleRemainder;
    const samplesThisTick = Math.floor(exactSamples);
    this.audioSampleRemainder = exactSamples - samplesThisTick;
    return samplesThisTick * BYTES_PER_SAMPLE_FRAME;
  }

  private getSilentBuffer(byteCount: number): Buffer {
    let cached = this.silentTickCache.get(byteCount);
    if (!cached) {
      cached = Buffer.alloc(byteCount, 0);
      this.silentTickCache.set(byteCount, cached);
    }
    return cached;
  }

  private startClock() {
    this.stopClock();
    this.audioSampleRemainder = 0;
    const intervalMs = 1000 / this.fps;
    this.nextTickAt = performance.now();

    const tick = () => {
      if (!this.masterProc || !this.masterVideoIn || this.masterVideoIn.destroyed) return;

      const now = performance.now();
      const maxVideoBackpressure = this.frameBytes * 6; // absorbs micro-jitter without inflating latency
      const maxAudioBackpressure = 256 * 1024;
      const maxOverlayBackpressure = 2 * 1024 * 1024;

      const videoBlocked = this.masterVideoIn.writableLength > maxVideoBackpressure;
      const audioBlocked = Boolean(
        this.masterAudioIn && !this.masterAudioIn.destroyed && this.masterAudioIn.writableLength > maxAudioBackpressure
      );
      const overlayBlocked = Boolean(
        this.masterOverlayIn &&
          !this.masterOverlayIn.destroyed &&
          this.masterOverlayIn.writableLength > maxOverlayBackpressure
      );

      if (videoBlocked || audioBlocked || overlayBlocked) {
        // Skip video, audio, and overlay together so A/V/overlay lockstep stays exact even on CPU-bound hosts
        this.droppedTicks += 1;
        this.nextTickAt = now + intervalMs;
      } else {
        const audioBytesNeeded = this.getAudioBytesForNextTick();
        const silentAudio = this.getSilentBuffer(audioBytesNeeded);
        const maxHoldTicks = Math.max(30, this.fps * 3); // Hold last frame across up to 3s micro-jitter; hard-cut only on EOF/offline/real stall

        let videoFrame: Buffer = this.slateFrame;
        let audioChunk: Buffer = silentAudio;
        let nextLayer: ActiveSignalLayer = "offline";

        // Layer priority: OBS Live > Active Media > Instant Hard Cut to Offline Slate
        if (this.obsConnected && this.obsQueue) {
          const obsRes = this.obsQueue.popVideoFrameOrHold(maxHoldTicks);
          if (obsRes) {
            videoFrame = obsRes.frame;
            audioChunk = this.obsQueue.popAudioBytes(audioBytesNeeded, silentAudio);
            nextLayer = "obs_live";
          } else {
            nextLayer = "offline";
          }
        } else if (this.activeMedia) {
          const mediaRes = this.activeMedia.queue.popVideoFrameOrHold(maxHoldTicks);
          if (mediaRes) {
            videoFrame = mediaRes.frame;
            audioChunk = this.activeMedia.queue.popAudioBytes(audioBytesNeeded, silentAudio);
            nextLayer = "media";
          } else {
            nextLayer = "offline";
          }
        }

        if (this.lastEmittedLayer !== "offline" && nextLayer === "offline") {
          this.offlineCuts += 1;
        }
        this.lastEmittedLayer = nextLayer;
        this.activeLayer = nextLayer;
        this.clockTicks += 1;

        try {
          if (videoFrame.length === this.frameBytes) {
            this.masterVideoIn.write(videoFrame);
          } else {
            this.masterVideoIn.write(this.slateFrame);
          }
          if (this.masterAudioIn && !this.masterAudioIn.destroyed && this.masterAudioIn.writable) {
            this.masterAudioIn.write(audioChunk);
          }
          if (
            this.masterOverlayIn &&
            !this.masterOverlayIn.destroyed &&
            this.masterOverlayIn.writable &&
            this.overlayTickCounter % this.overlayEveryNTicks === 0
          ) {
            this.masterOverlayIn.write(this.getSafeOverlayFrame());
          }
          this.overlayTickCounter += 1;
        } catch {
          // broken pipe handled by close listener
        }

        this.nextTickAt += intervalMs;
        if (this.nextTickAt < now - intervalMs * 2) {
          this.nextTickAt = now + intervalMs;
        }
      }

      const delay = Math.max(1, Math.round(this.nextTickAt - performance.now()));
      this.clockTimer = setTimeout(tick, delay);
      this.clockTimer.unref?.();
    };

    this.clockTimer = setTimeout(tick, 5);
    this.clockTimer.unref?.();
  }

  private stopClock() {
    if (this.clockTimer) {
      clearTimeout(this.clockTimer);
      this.clockTimer = null;
    }
  }

  public setObsQueue(queue: RawFrameQueue | null, connected: boolean) {
    this.obsQueue = queue;
    this.obsConnected = connected;
  }

  public clearActiveMedia() {
    const cur = this.activeMedia;
    this.activeMedia = null;
    if (cur) this.killMediaHandle(cur);
  }

  public clearStandbyMedia() {
    const sb = this.standbyMedia;
    this.standbyMedia = null;
    if (sb) this.killMediaHandle(sb);
  }

  public getActiveMedia(): DecodedMediaHandle | null {
    return this.activeMedia;
  }

  public getStandbyMedia(): DecodedMediaHandle | null {
    return this.standbyMedia;
  }

  public promoteStandbyIfMatches(sourceKey: string, seekSeconds: number): boolean {
    const sb = this.standbyMedia;
    if (!sb) return false;
    if (
      sb.sourceKey === sourceKey &&
      Math.abs(sb.seekSeconds - seekSeconds) <= 2 &&
      !sb.eof &&
      !sb.proc.killed &&
      sb.proc.exitCode === null
    ) {
      this.standbyMedia = null;
      const old = this.activeMedia;
      this.activeMedia = sb;
      if (old) this.killMediaHandle(old);
      return true;
    }
    return false;
  }

  private killMediaHandle(handle: DecodedMediaHandle) {
    handle.queue.dispose();
    try {
      handle.proc.removeAllListeners("close");
      handle.proc.removeAllListeners("error");
      handle.proc.stdout?.removeAllListeners("data");
      (handle.proc.stdio?.[3] as any)?.removeAllListeners?.("data");
      handle.proc.kill("SIGKILL");
    } catch {}
  }

  public spawnMediaDecoder(
    cfg: MediaDecoderConfig,
    role: "active" | "standby",
    callbacks?: {
      onReady?: (handle: DecodedMediaHandle) => void;
      onEof?: (handle: DecodedMediaHandle, code: number | null) => void;
    }
  ): DecodedMediaHandle | null {
    const frameBytes = Math.floor((cfg.width * cfg.height * 3) / 2);
    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-nostdin",
      "-threads",
      "1",
      "-thread_queue_size",
      "256",
      "-fflags",
      "+genpts+discardcorrupt",
    ];
    if (cfg.seekSeconds > 0) {
      args.push("-ss", String(cfg.seekSeconds));
    }
    if (!cfg.isLocal && /^https?:\/\//i.test(cfg.input)) {
      args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "4");
    }
    args.push("-i", cfg.input);

    const aspectChain = cfg.aspectChainParts.join(",");
    const vfParts = [
      ...cfg.aspectChainParts,
      `fps=${cfg.fps}`,
      cfg.burnSubtitleFilter || "",
      "format=yuv420p",
    ].filter(Boolean);

    if (cfg.bitmapSubIndex !== null && cfg.bitmapSubIndex !== undefined) {
      args.push(
        "-filter_complex",
        `[0:v]${aspectChain}[vnorm];[vnorm][0:s:${cfg.bitmapSubIndex}]overlay=(W-w)/2:H-h:shortest=0,fps=${cfg.fps},format=yuv420p[vout]`,
        "-map",
        "[vout]"
      );
    } else {
      args.push("-map", "0:v:0", "-vf", vfParts.join(","));
    }

    // Raw video output -> pipe:1
    args.push("-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1");

    // Raw audio output -> pipe:3 (48kHz stereo s16le)
    if (cfg.hasAudio || cfg.audioUnknown) {
      const audioMap = cfg.audioUnknown ? "0:a:0?" : `0:a:${cfg.audioPreferredIndex}?`;
      args.push(
        "-map",
        audioMap,
        "-af",
        "aresample=async=1000:first_pts=0",
        "-f",
        "s16le",
        "-ar",
        String(SAMPLE_RATE),
        "-ac",
        String(CHANNELS),
        "pipe:3"
      );
    }

    const stdioCfg: any[] = ["ignore", "pipe", "pipe", "pipe"];
    try {
      const proc = spawn("ffmpeg", args, { stdio: stdioCfg });
      const handle: DecodedMediaHandle = {
        sourceKey: cfg.sourceKey,
        title: cfg.title,
        seekSeconds: cfg.seekSeconds,
        proc,
        queue: new RawFrameQueue({
          frameBytes,
          maxFrames: role === "standby" ? 8 : 12,
          maxAudioBytes: 768 * 1024,
          onPauseVideo: () => {
            try {
              proc.stdout?.pause();
              (proc.stdio[3] as any)?.pause?.();
            } catch {}
          },
          onResumeVideo: () => {
            try {
              proc.stdout?.resume();
              (proc.stdio[3] as any)?.resume?.();
            } catch {}
          },
          onFirstFrame: () => {
            callbacks?.onReady?.(handle);
          },
        }),
        spawnedAt: Date.now(),
        stderrHistory: [],
        eof: false,
        error: null,
      };

      if (role === "active") {
        const old = this.activeMedia;
        this.activeMedia = handle;
        if (old) this.killMediaHandle(old);
      } else {
        const old = this.standbyMedia;
        this.standbyMedia = handle;
        if (old) this.killMediaHandle(old);
      }

      proc.stdout?.on("data", (chunk: Buffer) => {
        if (role === "active" && this.activeMedia !== handle) return;
        if (role === "standby" && this.standbyMedia !== handle) return;
        handle.queue.pushVideoData(chunk);
      });

      const audioStream = proc.stdio[3] as NodeJS.ReadableStream | undefined;
      audioStream?.on("data", (chunk: Buffer) => {
        if (role === "active" && this.activeMedia !== handle) return;
        if (role === "standby" && this.standbyMedia !== handle) return;
        handle.queue.pushAudioData(chunk);
      });

      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8").trim();
        if (!text) return;
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || /^frame=\s*\d+/.test(line)) continue;
          handle.stderrHistory.push(line);
          if (handle.stderrHistory.length > 10) handle.stderrHistory.shift();
        }
        if (/error|failed|cannot|invalid|no such file/i.test(text)) {
          handle.error = (handle.stderrHistory.slice(-2).join(" | ") || text).slice(0, 220);
        }
      });

      proc.on("error", (err) => {
        handle.eof = true;
        handle.error = err.message;
        if (role === "active" && this.activeMedia === handle) {
          this.activeMedia = null;
        } else if (role === "standby" && this.standbyMedia === handle) {
          this.standbyMedia = null;
        }
        handle.queue.dispose();
        callbacks?.onEof?.(handle, null);
      });

      proc.on("close", (code) => {
        handle.eof = true;
        const isCurrentActive = role === "active" && this.activeMedia === handle;
        const isCurrentStandby = role === "standby" && this.standbyMedia === handle;
        if (isCurrentActive) {
          this.activeMedia = null;
        } else if (isCurrentStandby) {
          this.standbyMedia = null;
        }
        handle.queue.dispose();
        if (isCurrentActive || isCurrentStandby) {
          callbacks?.onEof?.(handle, code);
        }
      });

      return handle;
    } catch {
      return null;
    }
  }

  public getStats(): SignalGeneratorStats {
    const queue = this.obsConnected && this.obsQueue ? this.obsQueue : this.activeMedia?.queue || null;
    return {
      active: this.isMasterRunning(),
      width: this.width,
      height: this.height,
      fps: this.fps,
      frameBytes: this.frameBytes,
      activeLayer: this.activeLayer,
      clockTicks: this.clockTicks,
      offlineCuts: this.offlineCuts,
      droppedTicks: this.droppedTicks,
      mediaBufferFrames: queue ? queue.getVideoFrameCount() : 0,
      mediaBufferCapacity: queue ? queue.getCapacity() : 0,
      mediaAudioBytes: queue ? queue.getAudioBytes() : 0,
      standbyReady: Boolean(this.standbyMedia && this.standbyMedia.queue.hasReceivedFrame() && !this.standbyMedia.eof),
      masterCodec: this.masterCodec,
      slateReady: this.slateReady,
      masterPid: this.masterProc?.pid || null,
    };
  }

  public dispose() {
    this.clearStandbyMedia();
    this.clearActiveMedia();
    this.obsQueue?.dispose();
    this.obsQueue = null;
    this.stopMasterEncoder(true);
  }
}

export function resolveSafeSlatePath(dataDir: string): string | null {
  const exts = [".png", ".jpg", ".jpeg", ".webp"];
  for (const ext of exts) {
    const custom = path.join(dataDir, `off_air${ext}`);
    if (fs.existsSync(custom)) return custom;
  }
  const pubDir = path.join(process.cwd(), "public", "assets");
  for (const ext of exts) {
    const def = path.join(pubDir, `off_air${ext}`);
    if (fs.existsSync(def)) return def;
  }
  return null;
}
