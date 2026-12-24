/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface RenderBufferStatus {
  enabled: boolean;
  targetSeconds: number;
  bufferedSeconds: number;
  bufferedBytes: number;
  queuedChunks: number;
  underruns: number;
  maxBytes: number;
}

interface BufferedChunk {
  data: Buffer;
  enqueuedAtMs: number;
  releaseAtMs: number;
}

/**
 * Lightweight MPEG-TS jitter/delay buffer sitting strictly between the FFmpeg
 * playout producer (render) and transmission outputs (HLS muxer + RTMP relay).
 * Absorbs micro-stalls and movie-to-movie producer swaps with zero viewer drop.
 */
export class RenderDelayBuffer {
  private queue: BufferedChunk[] = [];
  private queuedBytes = 0;
  private targetSeconds = 4;
  private readonly maxBytes: number;
  private drainTimer: NodeJS.Timeout | null = null;
  private underruns = 0;
  private hadFlow = false;
  private readonly onRelease: (chunk: Buffer) => void;

  constructor(options: {
    targetSeconds?: number;
    maxBytes?: number;
    onRelease: (chunk: Buffer) => void;
  }) {
    this.targetSeconds = this.clampSeconds(options.targetSeconds ?? 4);
    this.maxBytes = Math.max(4 * 1024 * 1024, options.maxBytes ?? 32 * 1024 * 1024);
    this.onRelease = options.onRelease;
  }

  private clampSeconds(val: number): number {
    if (!Number.isFinite(val)) return 4;
    return Math.max(0, Math.min(15, Math.round(val)));
  }

  public getTargetSeconds(): number {
    return this.targetSeconds;
  }

  public setTargetSeconds(seconds: number): number {
    const next = this.clampSeconds(seconds);
    const prev = this.targetSeconds;
    this.targetSeconds = next;

    if (next === 0) {
      this.flushAll();
      return next;
    }

    // Re-time queued chunks smoothly when buffer delay is reduced/increased live
    if (next !== prev && this.queue.length > 0) {
      const targetMs = next * 1000;
      for (const item of this.queue) {
        item.releaseAtMs = item.enqueuedAtMs + targetMs;
      }
      this.ensureDrainLoop();
    }
    return next;
  }

  public push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;

    if (this.targetSeconds <= 0) {
      this.hadFlow = true;
      this.onRelease(chunk);
      return;
    }

    const now = performance.now();
    // Copy defensively so upstream callers reusing/slicing buffers never mutate queued packets
    const copy = Buffer.from(chunk);
    this.queue.push({
      data: copy,
      enqueuedAtMs: now,
      releaseAtMs: now + this.targetSeconds * 1000,
    });
    this.queuedBytes += copy.length;
    this.hadFlow = true;

    // Protect RAM on extreme bitrates by releasing oldest chunks early instead of dropping them
    while (this.queuedBytes > this.maxBytes && this.queue.length > 0) {
      const oldest = this.queue.shift()!;
      this.queuedBytes -= oldest.data.length;
      this.onRelease(oldest.data);
    }

    this.ensureDrainLoop();
  }

  public flushAll(): void {
    this.stopDrainLoop();
    if (this.queue.length === 0) return;
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      this.queuedBytes -= item.data.length;
      this.onRelease(item.data);
    }
    this.queuedBytes = 0;
  }

  public clear(): void {
    this.stopDrainLoop();
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.hadFlow = false;
  }

  public getStatus(): RenderBufferStatus {
    let bufferedSeconds = 0;
    if (this.queue.length > 1) {
      const oldest = this.queue[0];
      const newest = this.queue[this.queue.length - 1];
      bufferedSeconds = Math.min(this.targetSeconds, Math.max(0, (newest.enqueuedAtMs - oldest.enqueuedAtMs) / 1000));
    }
    return {
      enabled: this.targetSeconds > 0,
      targetSeconds: this.targetSeconds,
      bufferedSeconds: Number(bufferedSeconds.toFixed(1)),
      bufferedBytes: this.queuedBytes,
      queuedChunks: this.queue.length,
      underruns: this.underruns,
      maxBytes: this.maxBytes,
    };
  }

  private ensureDrainLoop(): void {
    if (this.drainTimer || this.queue.length === 0) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drainDueChunks();
    }, 35);
    this.drainTimer.unref?.();
  }

  private stopDrainLoop(): void {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
  }

  private drainDueChunks(): void {
    const now = performance.now();
    let released = 0;

    while (this.queue.length > 0 && this.queue[0].releaseAtMs <= now) {
      const item = this.queue.shift()!;
      this.queuedBytes -= item.data.length;
      this.onRelease(item.data);
      released++;
    }

    if (this.queue.length === 0) {
      if (this.hadFlow && released > 0 && this.targetSeconds > 0) {
        this.underruns += 1;
      }
      return;
    }

    const nextInMs = Math.max(10, Math.min(50, Math.round(this.queue[0].releaseAtMs - performance.now())));
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drainDueChunks();
    }, nextInMs);
    this.drainTimer.unref?.();
  }

  public dispose(): void {
    this.clear();
  }
}
