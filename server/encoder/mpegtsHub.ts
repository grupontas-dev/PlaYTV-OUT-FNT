/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import { spawn, type ChildProcess } from "child_process";
import type { Request, Response } from "express";

export interface MpegtsHubStats {
  active: boolean;
  clients: number;
  bytesIn: number;
  bytesOut: number;
  inputBitrateKbps: number;
  ringBufferUsedBytes: number;
  ringBufferCapBytes: number;
  ringBufferMb: number;
  hlsRemuxRunning: boolean;
  hlsSegmentSeconds: number;
  hlsListSize: number;
  hlsLastError: string | null;
  rtmpRelayRunning: boolean;
  rtmpRelayUrl: string;
  rtmpLastError: string | null;
  patSeen: boolean;
  pmtSeen: boolean;
}

interface HubClient {
  id: number;
  res: Response;
  connectedAt: number;
  bytesSent: number;
  ip: string;
  userAgent: string;
}

const TS_PACKET_SIZE = 188;
const MAX_CLIENT_BACKLOG_BYTES = 4 * 1024 * 1024;
const PRE_ROLL_MAX_BYTES = 1.5 * 1024 * 1024;

/**
 * Zero-copy in-memory MPEG-TS ring buffer & multi-protocol fan-out hub for VTX.
 *
 * Receives a single continuous MPEG-TS stream from the master FFmpeg encoder
 * and fans it out simultaneously with zero video reencoding to:
 *  - Unlimited HTTP MPEG-TS clients (/live/stream.ts — instant play in PotPlayer/VLC)
 *  - Lightweight HLS remuxer (-c copy -> /live/hls/stream.m3u8)
 *  - Optional RTMP relay (-c copy -> rtmp://...)
 */
export class VtxMpegtsHub {
  private clients = new Map<number, HubClient>();
  private nextClientId = 1;
  private remainder: Buffer = Buffer.alloc(0);
  private ringChunks: Buffer[] = [];
  private ringBytes = 0;
  private ringCapBytes = 8 * 1024 * 1024;
  private ringBufferMb = 8;

  private lastPatPacket: Buffer | null = null;
  private pmtPid: number | null = null;
  private lastPmtPacket: Buffer | null = null;

  private totalBytesIn = 0;
  private totalBytesOut = 0;
  private windowBytesIn = 0;
  private windowStartedAt = Date.now();
  private inputBitrateKbps = 0;
  private active = false;

  // Lightweight HLS remux child (-c copy, <2% CPU)
  private hlsProc: ChildProcess | null = null;
  private hlsConfig: {
    playlistPath: string;
    segmentPattern: string;
    segmentSeconds: number;
    listSize: number;
  } | null = null;
  private hlsLastError: string | null = null;
  private hlsRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private hlsWantRunning = false;

  // Optional RTMP relay child (-c copy)
  private rtmpProc: ChildProcess | null = null;
  private rtmpUrl = "";
  private rtmpLastError: string | null = null;
  private rtmpRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private rtmpWantRunning = false;

  private statsTimer: ReturnType<typeof setInterval>;

  constructor(initialRingBufferMb = 8) {
    this.setRingBufferMb(initialRingBufferMb);
    this.statsTimer = setInterval(() => {
      const now = Date.now();
      const elapsedSec = Math.max(0.25, (now - this.windowStartedAt) / 1000);
      this.inputBitrateKbps = Math.round(((this.windowBytesIn * 8) / 1000) / elapsedSec);
      this.windowBytesIn = 0;
      this.windowStartedAt = now;
    }, 1500);
    this.statsTimer.unref?.();
  }

  public setRingBufferMb(mb: number): void {
    const safeMb = Math.max(2, Math.min(64, Math.round(Number(mb) || 8)));
    this.ringBufferMb = safeMb;
    this.ringCapBytes = safeMb * 1024 * 1024;
    this.trimRingBuffer();
  }

  public getRingBufferMb(): number {
    return this.ringBufferMb;
  }

  public markActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.inputBitrateKbps = 0;
      this.windowBytesIn = 0;
    }
  }

  public resetStream(): void {
    this.remainder = Buffer.alloc(0);
    this.ringChunks = [];
    this.ringBytes = 0;
    this.lastPatPacket = null;
    this.pmtPid = null;
    this.lastPmtPacket = null;
  }

  /**
   * Push raw bytes from the master encoder's MPEG-TS stdout stream.
   * Aligns chunks to 188-byte TS packets, caches PAT/PMT tables, stores in RAM ring buffer,
   * and fans out synchronously to HTTP clients + HLS remuxer + RTMP relay.
   */
  public push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;
    this.active = true;
    this.totalBytesIn += chunk.length;
    this.windowBytesIn += chunk.length;

    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;

    // Locate first valid MPEG-TS sync byte (0x47)
    let offset = 0;
    while (offset + TS_PACKET_SIZE <= combined.length) {
      if (combined[offset] === 0x47) {
        if (offset + TS_PACKET_SIZE * 2 <= combined.length) {
          if (combined[offset + TS_PACKET_SIZE] === 0x47) break;
        } else {
          break;
        }
      }
      offset++;
    }

    const usableBytes = Math.floor((combined.length - offset) / TS_PACKET_SIZE) * TS_PACKET_SIZE;
    if (usableBytes <= 0) {
      this.remainder = combined.length > TS_PACKET_SIZE * 4 ? combined.subarray(combined.length - TS_PACKET_SIZE) : Buffer.from(combined);
      return;
    }

    const aligned = Buffer.from(combined.subarray(offset, offset + usableBytes));
    const remStart = offset + usableBytes;
    this.remainder = remStart < combined.length ? Buffer.from(combined.subarray(remStart)) : Buffer.alloc(0);

    // Sniff PAT (PID 0x0000) and PMT packets so new HTTP clients sync immediately
    this.inspectPsiTables(aligned);

    // Append to RAM ring buffer
    this.ringChunks.push(aligned);
    this.ringBytes += aligned.length;
    this.trimRingBuffer();

    // Fan-out to HLS remuxer (-c copy)
    if (this.hlsProc?.stdin && !this.hlsProc.stdin.destroyed && this.hlsProc.stdin.writable) {
      if (this.hlsProc.stdin.writableLength < MAX_CLIENT_BACKLOG_BYTES) {
        try {
          this.hlsProc.stdin.write(aligned);
        } catch {}
      }
    }

    // Fan-out to external RTMP relay (-c copy)
    if (this.rtmpProc?.stdin && !this.rtmpProc.stdin.destroyed && this.rtmpProc.stdin.writable) {
      if (this.rtmpProc.stdin.writableLength < MAX_CLIENT_BACKLOG_BYTES) {
        try {
          this.rtmpProc.stdin.write(aligned);
        } catch {}
      }
    }

    // Fan-out to connected HTTP MPEG-TS clients (PotPlayer, VLC, IPTV)
    if (this.clients.size > 0) {
      for (const [id, client] of this.clients) {
        const res = client.res;
        if (res.writableEnded || res.destroyed) {
          this.clients.delete(id);
          continue;
        }
        if (res.writableLength > MAX_CLIENT_BACKLOG_BYTES) {
          // Drop hopelessly stalled client so it cannot starve memory or live broadcast
          try {
            res.end();
          } catch {}
          this.clients.delete(id);
          continue;
        }
        try {
          res.write(aligned);
          client.bytesSent += aligned.length;
          this.totalBytesOut += aligned.length;
        } catch {
          this.clients.delete(id);
        }
      }
    }
  }

  private inspectPsiTables(aligned: Buffer): void {
    for (let i = 0; i + TS_PACKET_SIZE <= aligned.length; i += TS_PACKET_SIZE) {
      if (aligned[i] !== 0x47) continue;
      const pid = ((aligned[i + 1] & 0x1f) << 8) | aligned[i + 2];
      if (pid === 0x0000) {
        this.lastPatPacket = Buffer.from(aligned.subarray(i, i + TS_PACKET_SIZE));
        const pusi = (aligned[i + 1] & 0x40) !== 0;
        const afc = (aligned[i + 3] >> 4) & 0x03;
        if (pusi && (afc === 1 || afc === 3)) {
          let p = i + 4;
          if (afc === 3) p += 1 + aligned[p];
          if (p + 13 < i + TS_PACKET_SIZE) {
            const pointer = aligned[p];
            const sec = p + 1 + pointer;
            if (sec + 12 < i + TS_PACKET_SIZE && aligned[sec] === 0x00) {
              const pmtPid = ((aligned[sec + 10] & 0x1f) << 8) | aligned[sec + 11];
              if (pmtPid > 0 && pmtPid < 0x1fff) {
                this.pmtPid = pmtPid;
              }
            }
          }
        }
      } else if (this.pmtPid !== null && pid === this.pmtPid) {
        this.lastPmtPacket = Buffer.from(aligned.subarray(i, i + TS_PACKET_SIZE));
      }
    }
  }

  private trimRingBuffer(): void {
    while (this.ringBytes > this.ringCapBytes && this.ringChunks.length > 1) {
      const removed = this.ringChunks.shift();
      if (removed) this.ringBytes -= removed.length;
    }
  }

  private buildPreRollBuffer(): Buffer[] {
    const out: Buffer[] = [];
    if (this.lastPatPacket) out.push(this.lastPatPacket);
    if (this.lastPmtPacket) out.push(this.lastPmtPacket);

    const budget = Math.min(this.ringCapBytes, PRE_ROLL_MAX_BYTES);
    let collected = 0;
    const recent: Buffer[] = [];
    for (let i = this.ringChunks.length - 1; i >= 0 && collected < budget; i--) {
      const c = this.ringChunks[i];
      recent.unshift(c);
      collected += c.length;
    }
    return [...out, ...recent];
  }

  /**
   * Attach an HTTP response as a continuous MPEG-TS live viewer (PotPlayer / VLC / ffplay).
   */
  public handleHttpClient(req: Request, res: Response): void {
    res.setHeader("Content-Type", "video/mp2t");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("X-Accel-Buffering", "no"); // Bypass Nginx proxy buffering
    res.setHeader("X-VTX-Protocol", "MPEG-TS Direct");
    res.flushHeaders?.();

    const id = this.nextClientId++;
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "local").split(",")[0].trim();
    const userAgent = String(req.headers["user-agent"] || "unknown").slice(0, 120);
    const client: HubClient = { id, res, connectedAt: Date.now(), bytesSent: 0, ip, userAgent };
    this.clients.set(id, client);

    // Send instant PAT/PMT + pre-roll burst so PotPlayer starts immediately
    const preRoll = this.buildPreRollBuffer();
    for (const buf of preRoll) {
      if (res.writableEnded || res.destroyed) break;
      try {
        res.write(buf);
        client.bytesSent += buf.length;
        this.totalBytesOut += buf.length;
      } catch {
        this.clients.delete(id);
        return;
      }
    }

    const cleanup = () => {
      this.clients.delete(id);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  /**
   * Start or reconfigure the zero-reencode HLS remuxer (-c copy) fed by the ring buffer hub.
   */
  public startHlsRemux(opts: {
    playlistPath: string;
    segmentPattern: string;
    segmentSeconds: number;
    listSize: number;
  }): void {
    const safeSeg = Math.max(2, Math.min(10, Math.round(opts.segmentSeconds || 4)));
    const safeList = Math.max(3, Math.min(12, Math.round(opts.listSize || 6)));
    this.hlsConfig = {
      playlistPath: opts.playlistPath,
      segmentPattern: opts.segmentPattern,
      segmentSeconds: safeSeg,
      listSize: safeList,
    };
    this.hlsWantRunning = true;
    this.stopHlsRemuxProcess();
    this.spawnHlsRemuxProcess();
  }

  private spawnHlsRemuxProcess(): void {
    if (!this.hlsWantRunning || !this.hlsConfig) return;
    const cfg = this.hlsConfig;
    try {
      fs.mkdirSync(path.dirname(cfg.playlistPath), { recursive: true });
    } catch {}

    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-nostdin",
      "-fflags",
      "+genpts+discardcorrupt",
      "-analyzeduration",
      "1000000",
      "-probesize",
      "1048576",
      "-f",
      "mpegts",
      "-i",
      "pipe:0",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c",
      "copy",
      "-f",
      "hls",
      "-hls_time",
      String(cfg.segmentSeconds),
      "-hls_list_size",
      String(cfg.listSize),
      "-hls_delete_threshold",
      "4",
      "-hls_flags",
      "delete_segments+independent_segments+program_date_time+omit_endlist",
      "-hls_segment_filename",
      cfg.segmentPattern,
      cfg.playlistPath,
    ];

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.hlsProc = proc;
      this.hlsLastError = null;
      proc.stdin?.on("error", () => {});

      // Prime new remuxer with latest PAT/PMT so it parses streams instantaneously
      if (this.lastPatPacket && this.lastPmtPacket) {
        try {
          proc.stdin?.write(this.lastPatPacket);
          proc.stdin?.write(this.lastPmtPacket);
        } catch {}
      }

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line && !/deprecated|non-monotonous/i.test(line)) {
          this.hlsLastError = line.slice(0, 180);
        }
      });

      proc.on("close", (code) => {
        if (this.hlsProc === proc) this.hlsProc = null;
        if (this.hlsWantRunning && code !== 0) {
          this.hlsRestartTimer = setTimeout(() => {
            if (this.hlsWantRunning && !this.hlsProc) this.spawnHlsRemuxProcess();
          }, 800);
        }
      });
    } catch (err: any) {
      this.hlsLastError = err?.message || "Falha ao iniciar remux HLS";
      this.hlsProc = null;
    }
  }

  private stopHlsRemuxProcess(): void {
    if (this.hlsRestartTimer) {
      clearTimeout(this.hlsRestartTimer);
      this.hlsRestartTimer = null;
    }
    const p = this.hlsProc;
    this.hlsProc = null;
    if (p) {
      try {
        p.stdin?.end();
      } catch {}
      try {
        p.kill("SIGTERM");
      } catch {}
    }
  }

  public stopHlsRemux(): void {
    this.hlsWantRunning = false;
    this.stopHlsRemuxProcess();
  }

  /**
   * Start zero-reencode RTMP relay (-c copy -> FLV) fed directly from the same MPEG-TS bus.
   */
  public startRtmpRelay(targetUrl: string): void {
    this.rtmpUrl = targetUrl.trim();
    this.rtmpWantRunning = Boolean(this.rtmpUrl);
    this.stopRtmpRelayProcess();
    if (!this.rtmpWantRunning) return;
    this.spawnRtmpRelayProcess();
  }

  private spawnRtmpRelayProcess(): void {
    if (!this.rtmpWantRunning || !this.rtmpUrl) return;
    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-nostdin",
      "-fflags",
      "+genpts+nobuffer",
      "-analyzeduration",
      "1000000",
      "-probesize",
      "1048576",
      "-f",
      "mpegts",
      "-i",
      "pipe:0",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c",
      "copy",
      "-bsf:a",
      "aac_adtstoasc",
      "-f",
      "flv",
      "-flvflags",
      "no_duration_filesize",
      this.rtmpUrl,
    ];

    try {
      const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.rtmpProc = proc;
      this.rtmpLastError = null;
      proc.stdin?.on("error", () => {});

      if (this.lastPatPacket && this.lastPmtPacket) {
        try {
          proc.stdin?.write(this.lastPatPacket);
          proc.stdin?.write(this.lastPmtPacket);
        } catch {}
      }

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line) this.rtmpLastError = line.slice(0, 180);
      });

      proc.on("close", (code) => {
        if (this.rtmpProc === proc) this.rtmpProc = null;
        if (this.rtmpWantRunning && code !== 0) {
          this.rtmpRestartTimer = setTimeout(() => {
            if (this.rtmpWantRunning && !this.rtmpProc) this.spawnRtmpRelayProcess();
          }, 1500);
        }
      });
    } catch (err: any) {
      this.rtmpLastError = err?.message || "Falha ao iniciar relay RTMP";
      this.rtmpProc = null;
    }
  }

  private stopRtmpRelayProcess(): void {
    if (this.rtmpRestartTimer) {
      clearTimeout(this.rtmpRestartTimer);
      this.rtmpRestartTimer = null;
    }
    const p = this.rtmpProc;
    this.rtmpProc = null;
    if (p) {
      try {
        p.stdin?.end();
      } catch {}
      try {
        p.kill("SIGTERM");
      } catch {}
    }
  }

  public stopRtmpRelay(): void {
    this.rtmpWantRunning = false;
    this.rtmpUrl = "";
    this.stopRtmpRelayProcess();
  }

  public isHlsRemuxRunning(): boolean {
    return Boolean(this.hlsProc && !this.hlsProc.killed && this.hlsProc.exitCode === null);
  }

  public isRtmpRelayRunning(): boolean {
    return Boolean(this.rtmpProc && !this.rtmpProc.killed && this.rtmpProc.exitCode === null);
  }

  public getStats(): MpegtsHubStats {
    return {
      active: this.active,
      clients: this.clients.size,
      bytesIn: this.totalBytesIn,
      bytesOut: this.totalBytesOut,
      inputBitrateKbps: this.inputBitrateKbps,
      ringBufferUsedBytes: this.ringBytes,
      ringBufferCapBytes: this.ringCapBytes,
      ringBufferMb: this.ringBufferMb,
      hlsRemuxRunning: this.isHlsRemuxRunning(),
      hlsSegmentSeconds: this.hlsConfig?.segmentSeconds || 4,
      hlsListSize: this.hlsConfig?.listSize || 6,
      hlsLastError: this.hlsLastError,
      rtmpRelayRunning: this.isRtmpRelayRunning(),
      rtmpRelayUrl: this.rtmpUrl ? "rtmp://••••" : "",
      rtmpLastError: this.rtmpLastError,
      patSeen: Boolean(this.lastPatPacket),
      pmtSeen: Boolean(this.lastPmtPacket),
    };
  }

  public destroy(): void {
    clearInterval(this.statsTimer);
    this.stopHlsRemux();
    this.stopRtmpRelay();
    for (const [, client] of this.clients) {
      try {
        client.res.end();
      } catch {}
    }
    this.clients.clear();
  }
}
