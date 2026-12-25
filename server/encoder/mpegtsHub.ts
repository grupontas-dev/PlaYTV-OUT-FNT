/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import { spawn, type ChildProcess } from "child_process";
import type { Request, Response } from "express";
import {
  buildGstreamerHlsRemuxArgs,
  buildGstreamerRtmpOutputArgs,
  buildGstreamerSrtOutputArgs,
  buildGstreamerUdpMulticastArgs,
  detectGstreamerRuntime,
  maskStreamUri,
} from "./gstreamer.js";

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
  srtRunning: boolean;
  srtMode: "caller" | "listener";
  srtUriMasked: string;
  srtLatencyMs: number;
  srtLastError: string | null;
  udpRunning: boolean;
  udpTarget: string;
  udpTtl: number;
  udpLastError: string | null;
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
 * Zero-copy in-memory MPEG-TS ring buffer & multi-protocol GStreamer fan-out hub for VTX.
 *
 * Receives a single continuous MPEG-TS stream from the GStreamer master encoder
 * and fans it out simultaneously with zero video reencoding to:
 *  - Unlimited HTTP MPEG-TS clients (/live/stream.ts — instant play in PotPlayer/VLC)
 *  - GStreamer rolling HLS remuxer (hlssink2, 10-segment rolling window -> /live/hls/)
 *  - Optional GStreamer SRT output (srtsink caller/listener)
 *  - Optional GStreamer UDP Multicast output (udpsink)
 *  - Optional GStreamer RTMP Push relay (flvmux -> rtmpsink)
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

  // GStreamer rolling HLS remux child (hlssink2, zero re-encode)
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

  // GStreamer RTMP relay child (flvmux -> rtmpsink, zero re-encode)
  private rtmpProc: ChildProcess | null = null;
  private rtmpUrl = "";
  private rtmpLastError: string | null = null;
  private rtmpRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private rtmpWantRunning = false;

  // GStreamer SRT output child (srtsink, zero re-encode)
  private srtProc: ChildProcess | null = null;
  private srtConfig: { uri: string; mode: "caller" | "listener"; latencyMs: number } | null = null;
  private srtLastError: string | null = null;
  private srtRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private srtWantRunning = false;

  // GStreamer UDP Multicast output child (udpsink, zero re-encode)
  private udpProc: ChildProcess | null = null;
  private udpConfig: { host: string; port: number; ttl: number } | null = null;
  private udpLastError: string | null = null;
  private udpRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private udpWantRunning = false;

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

  private writeToChild(proc: ChildProcess | null, aligned: Buffer): void {
    if (proc?.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      if (proc.stdin.writableLength < MAX_CLIENT_BACKLOG_BYTES) {
        try {
          proc.stdin.write(aligned);
        } catch {}
      }
    }
  }

  private primePsiTables(proc: ChildProcess): void {
    if (this.lastPatPacket && this.lastPmtPacket) {
      try {
        proc.stdin?.write(this.lastPatPacket);
        proc.stdin?.write(this.lastPmtPacket);
      } catch {}
    }
  }

  /**
   * Push raw bytes from the master encoder's MPEG-TS stdout stream.
   * Aligns chunks to 188-byte TS packets, caches PAT/PMT tables, stores in RAM ring buffer,
   * and fans out synchronously to HTTP clients + GStreamer HLS/SRT/UDP/RTMP sinks.
   */
  public push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;
    this.active = true;
    this.totalBytesIn += chunk.length;
    this.windowBytesIn += chunk.length;

    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;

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
      this.remainder =
        combined.length > TS_PACKET_SIZE * 4
          ? combined.subarray(combined.length - TS_PACKET_SIZE)
          : Buffer.from(combined);
      return;
    }

    const isAlreadyAligned = this.remainder.length === 0 && offset === 0 && usableBytes === combined.length;
    const aligned = isAlreadyAligned ? combined : Buffer.from(combined.subarray(offset, offset + usableBytes));
    const remStart = offset + usableBytes;
    this.remainder = remStart < combined.length ? Buffer.from(combined.subarray(remStart)) : Buffer.alloc(0);

    this.inspectPsiTables(aligned);

    this.ringChunks.push(aligned);
    this.ringBytes += aligned.length;
    this.trimRingBuffer();

    // Zero-reencode fan-out to GStreamer sinks
    this.writeToChild(this.hlsProc, aligned);
    this.writeToChild(this.rtmpProc, aligned);
    this.writeToChild(this.srtProc, aligned);
    this.writeToChild(this.udpProc, aligned);

    // Fan-out to connected HTTP MPEG-TS clients (PotPlayer, VLC, IPTV)
    if (this.clients.size > 0) {
      for (const [id, client] of this.clients) {
        const res = client.res;
        if (res.writableEnded || res.destroyed) {
          this.clients.delete(id);
          continue;
        }
        if (res.writableLength > MAX_CLIENT_BACKLOG_BYTES) {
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
        const pkt = aligned.subarray(i, i + TS_PACKET_SIZE);
        if (!this.lastPatPacket || !this.lastPatPacket.equals(pkt)) {
          this.lastPatPacket = Buffer.from(pkt);
        }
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
        const pkt = aligned.subarray(i, i + TS_PACKET_SIZE);
        if (!this.lastPmtPacket || !this.lastPmtPacket.equals(pkt)) {
          this.lastPmtPacket = Buffer.from(pkt);
        }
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

  public handleHttpClient(req: Request, res: Response): void {
    res.setHeader("Content-Type", "video/mp2t");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("X-VTX-Protocol", "MPEG-TS Direct (GStreamer)");
    res.flushHeaders?.();

    const id = this.nextClientId++;
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "local").split(",")[0].trim();
    const userAgent = String(req.headers["user-agent"] || "unknown").slice(0, 120);
    const client: HubClient = { id, res, connectedAt: Date.now(), bytesSent: 0, ip, userAgent };
    this.clients.set(id, client);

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

  private stopProcess(
    proc: ChildProcess | null,
    timer: ReturnType<typeof setTimeout> | null
  ): void {
    if (timer) clearTimeout(timer);
    if (!proc) return;
    try {
      proc.stdin?.end();
    } catch {}
    try {
      proc.kill("SIGTERM");
    } catch {}
  }

  // -------- GStreamer Rolling HLS Output (default 10 segments) --------
  public startHlsRemux(opts: {
    playlistPath: string;
    segmentPattern: string;
    segmentSeconds: number;
    listSize: number;
  }): void {
    const safeSeg = Math.max(2, Math.min(10, Math.round(opts.segmentSeconds || 4)));
    const safeList = Math.max(3, Math.min(20, Math.round(opts.listSize || 10)));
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
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.hlsLastError = "GStreamer (gst-launch-1.0) ausente — disponível no container Docker.";
      return;
    }

    const cfg = this.hlsConfig;
    try {
      fs.mkdirSync(path.dirname(cfg.playlistPath), { recursive: true });
    } catch {}

    const args = buildGstreamerHlsRemuxArgs(cfg);
    try {
      const proc = spawn("gst-launch-1.0", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.hlsProc = proc;
      this.hlsLastError = null;
      proc.stdin?.on("error", () => {});
      this.primePsiTables(proc);

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line && !/pipeline is prerolling|redistribute latency/i.test(line)) {
          this.hlsLastError = line.slice(0, 180);
        }
      });

      proc.on("error", (err) => {
        if (this.hlsProc === proc) this.hlsProc = null;
        this.hlsLastError = err.message.slice(0, 180);
      });

      proc.on("close", (code) => {
        if (this.hlsProc === proc) this.hlsProc = null;
        if (this.hlsWantRunning && code !== 0) {
          this.hlsRestartTimer = setTimeout(() => {
            if (this.hlsWantRunning && !this.hlsProc) this.spawnHlsRemuxProcess();
          }, 1200);
        }
      });
    } catch (err: any) {
      this.hlsLastError = err?.message || "Falha ao iniciar remux HLS GStreamer";
      this.hlsProc = null;
    }
  }

  private stopHlsRemuxProcess(): void {
    const p = this.hlsProc;
    const t = this.hlsRestartTimer;
    this.hlsProc = null;
    this.hlsRestartTimer = null;
    this.stopProcess(p, t);
  }

  public stopHlsRemux(): void {
    this.hlsWantRunning = false;
    this.stopHlsRemuxProcess();
  }

  // -------- GStreamer RTMP Push Output (flvmux -> rtmpsink) --------
  public startRtmpRelay(targetUrl: string): void {
    this.rtmpUrl = targetUrl.trim();
    this.rtmpWantRunning = Boolean(this.rtmpUrl);
    this.stopRtmpRelayProcess();
    if (!this.rtmpWantRunning) return;
    this.spawnRtmpRelayProcess();
  }

  private spawnRtmpRelayProcess(): void {
    if (!this.rtmpWantRunning || !this.rtmpUrl) return;
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.rtmpLastError = "GStreamer (gst-launch-1.0) ausente — disponível no container Docker.";
      return;
    }

    const args = buildGstreamerRtmpOutputArgs(this.rtmpUrl);
    try {
      const proc = spawn("gst-launch-1.0", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.rtmpProc = proc;
      this.rtmpLastError = null;
      proc.stdin?.on("error", () => {});
      this.primePsiTables(proc);

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line) this.rtmpLastError = line.slice(0, 180);
      });

      proc.on("error", (err) => {
        if (this.rtmpProc === proc) this.rtmpProc = null;
        this.rtmpLastError = err.message.slice(0, 180);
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
      this.rtmpLastError = err?.message || "Falha ao iniciar saída RTMP GStreamer";
      this.rtmpProc = null;
    }
  }

  private stopRtmpRelayProcess(): void {
    const p = this.rtmpProc;
    const t = this.rtmpRestartTimer;
    this.rtmpProc = null;
    this.rtmpRestartTimer = null;
    this.stopProcess(p, t);
  }

  public stopRtmpRelay(): void {
    this.rtmpWantRunning = false;
    this.rtmpUrl = "";
    this.stopRtmpRelayProcess();
  }

  // -------- GStreamer SRT Output (srtsink caller/listener) --------
  public startSrtOutput(opts: { uri: string; mode: "caller" | "listener"; latencyMs: number }): void {
    this.srtConfig = {
      uri: opts.uri.trim(),
      mode: opts.mode === "listener" ? "listener" : "caller",
      latencyMs: Math.max(20, Math.min(5000, Math.round(opts.latencyMs || 120))),
    };
    this.srtWantRunning = Boolean(this.srtConfig.uri);
    this.stopSrtProcess();
    if (!this.srtWantRunning) return;
    this.spawnSrtProcess();
  }

  private spawnSrtProcess(): void {
    if (!this.srtWantRunning || !this.srtConfig) return;
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.srtLastError = "GStreamer (gst-launch-1.0) ausente — disponível no container Docker.";
      return;
    }

    const args = buildGstreamerSrtOutputArgs(this.srtConfig);
    try {
      const proc = spawn("gst-launch-1.0", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.srtProc = proc;
      this.srtLastError = null;
      proc.stdin?.on("error", () => {});
      this.primePsiTables(proc);

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line) this.srtLastError = line.slice(0, 180);
      });

      proc.on("error", (err) => {
        if (this.srtProc === proc) this.srtProc = null;
        this.srtLastError = err.message.slice(0, 180);
      });

      proc.on("close", (code) => {
        if (this.srtProc === proc) this.srtProc = null;
        if (this.srtWantRunning && code !== 0) {
          this.srtRestartTimer = setTimeout(() => {
            if (this.srtWantRunning && !this.srtProc) this.spawnSrtProcess();
          }, 2000);
        }
      });
    } catch (err: any) {
      this.srtLastError = err?.message || "Falha ao iniciar saída SRT GStreamer";
      this.srtProc = null;
    }
  }

  private stopSrtProcess(): void {
    const p = this.srtProc;
    const t = this.srtRestartTimer;
    this.srtProc = null;
    this.srtRestartTimer = null;
    this.stopProcess(p, t);
  }

  public stopSrtOutput(): void {
    this.srtWantRunning = false;
    this.stopSrtProcess();
  }

  // -------- GStreamer UDP Multicast Output (udpsink) --------
  public startUdpOutput(opts: { host: string; port: number; ttl: number }): void {
    this.udpConfig = {
      host: opts.host.trim(),
      port: Math.max(1024, Math.min(65535, Math.round(opts.port || 5000))),
      ttl: Math.max(1, Math.min(64, Math.round(opts.ttl || 4))),
    };
    this.udpWantRunning = Boolean(this.udpConfig.host);
    this.stopUdpProcess();
    if (!this.udpWantRunning) return;
    this.spawnUdpProcess();
  }

  private spawnUdpProcess(): void {
    if (!this.udpWantRunning || !this.udpConfig) return;
    const gst = detectGstreamerRuntime(false);
    if (!gst.available) {
      this.udpLastError = "GStreamer (gst-launch-1.0) ausente — disponível no container Docker.";
      return;
    }

    const args = buildGstreamerUdpMulticastArgs(this.udpConfig);
    try {
      const proc = spawn("gst-launch-1.0", args, { stdio: ["pipe", "ignore", "pipe"] });
      this.udpProc = proc;
      this.udpLastError = null;
      proc.stdin?.on("error", () => {});
      this.primePsiTables(proc);

      proc.stderr?.on("data", (buf: Buffer) => {
        const line = buf.toString("utf8").trim().split(/\r?\n/).pop() || "";
        if (line) this.udpLastError = line.slice(0, 180);
      });

      proc.on("error", (err) => {
        if (this.udpProc === proc) this.udpProc = null;
        this.udpLastError = err.message.slice(0, 180);
      });

      proc.on("close", (code) => {
        if (this.udpProc === proc) this.udpProc = null;
        if (this.udpWantRunning && code !== 0) {
          this.udpRestartTimer = setTimeout(() => {
            if (this.udpWantRunning && !this.udpProc) this.spawnUdpProcess();
          }, 2000);
        }
      });
    } catch (err: any) {
      this.udpLastError = err?.message || "Falha ao iniciar saída UDP Multicast GStreamer";
      this.udpProc = null;
    }
  }

  private stopUdpProcess(): void {
    const p = this.udpProc;
    const t = this.udpRestartTimer;
    this.udpProc = null;
    this.udpRestartTimer = null;
    this.stopProcess(p, t);
  }

  public stopUdpOutput(): void {
    this.udpWantRunning = false;
    this.stopUdpProcess();
  }

  public isHlsRemuxRunning(): boolean {
    return Boolean(this.hlsProc && !this.hlsProc.killed && this.hlsProc.exitCode === null);
  }

  public isRtmpRelayRunning(): boolean {
    return Boolean(this.rtmpProc && !this.rtmpProc.killed && this.rtmpProc.exitCode === null);
  }

  public isSrtRunning(): boolean {
    return Boolean(this.srtProc && !this.srtProc.killed && this.srtProc.exitCode === null);
  }

  public isUdpRunning(): boolean {
    return Boolean(this.udpProc && !this.udpProc.killed && this.udpProc.exitCode === null);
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
      hlsListSize: this.hlsConfig?.listSize || 10,
      hlsLastError: this.hlsLastError,
      rtmpRelayRunning: this.isRtmpRelayRunning(),
      rtmpRelayUrl: maskStreamUri(this.rtmpUrl),
      rtmpLastError: this.rtmpLastError,
      srtRunning: this.isSrtRunning(),
      srtMode: this.srtConfig?.mode || "caller",
      srtUriMasked: this.srtConfig?.uri ? maskStreamUri(this.srtConfig.uri) : "",
      srtLatencyMs: this.srtConfig?.latencyMs || 120,
      srtLastError: this.srtLastError,
      udpRunning: this.isUdpRunning(),
      udpTarget: this.udpConfig ? `${this.udpConfig.host}:${this.udpConfig.port}` : "",
      udpTtl: this.udpConfig?.ttl || 4,
      udpLastError: this.udpLastError,
      patSeen: Boolean(this.lastPatPacket),
      pmtSeen: Boolean(this.lastPmtPacket),
    };
  }

  public destroy(): void {
    clearInterval(this.statsTimer);
    this.stopHlsRemux();
    this.stopRtmpRelay();
    this.stopSrtOutput();
    this.stopUdpOutput();
    for (const [, client] of this.clients) {
      try {
        client.res.end();
      } catch {}
    }
    this.clients.clear();
  }
}
