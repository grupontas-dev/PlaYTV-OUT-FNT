/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import type express from "express";
import type {
  AudienceMinuteBucket,
  AudienceProgramStat,
  AudienceSourceKind,
  AudienceStatsSnapshot,
} from "../../src/types.js";

interface StoredMinuteBucket {
  minuteTs: number;
  label: string;
  samples: number;
  sumViewers: number;
  peakViewers: number;
  lastViewers: number;
  hlsPeak: number;
  tsPeak: number;
  uniqueCount: number;
  requests: number;
  bytesServed: number;
  programTitle: string;
  source: AudienceSourceKind;
}

interface PersistedAudienceData {
  sessionPeakViewers: number;
  sessionPeakAt: number | null;
  totalBytesServed: number;
  totalRequests: number;
  watchDurationSumMs: number;
  watchDurationCount: number;
  buckets: StoredMinuteBucket[];
}

interface ActiveHlsViewer {
  key: string;
  firstSeen: number;
  lastSeen: number;
  bytesServed: number;
  requests: number;
  lastMinuteKey: number;
}

interface ActiveTsViewer {
  id: string;
  key: string;
  connectedAt: number;
  bytesSent: number;
}

export interface AudienceContext {
  programTitle: string;
  source: AudienceSourceKind;
}

export class AudienceTracker {
  private filePath: string;
  private readonly HLS_ACTIVE_TIMEOUT_MS = 20_000;
  private readonly MAX_MINUTES = 180; // Keep up to 3 hours of minute-by-minute history
  private readonly MAX_VIEWER_TRACKING = 5000;

  private activeHlsViewers = new Map<string, ActiveHlsViewer>();
  private activeTsViewers = new Map<string, ActiveTsViewer>();
  private ipUaToLastVid = new Map<string, { vid: string; seenAt: number }>();

  private buckets = new Map<number, StoredMinuteBucket>();
  private bucketUniqueSets = new Map<number, Set<string>>();
  private windowUniqueLastSeen = new Map<string, { firstSeen: number; lastSeen: number }>();

  private sessionPeakViewers = 0;
  private sessionPeakAt: number | null = null;
  private totalBytesServed = 0;
  private totalRequests = 0;
  private watchDurationSumMs = 0;
  private watchDurationCount = 0;

  private dirty = false;
  private lastSaveAt = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.load();
  }

  private getMinuteTs(ts = Date.now()): number {
    return Math.floor(ts / 60_000) * 60_000;
  }

  private formatMinuteLabel(minuteTs: number): string {
    return new Date(minuteTs).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  private getClientIp(req: express.Request): string {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      return xff.split(",")[0].trim();
    }
    const realIp = req.headers["x-real-ip"];
    if (typeof realIp === "string" && realIp.trim()) {
      return realIp.trim();
    }
    return req.socket?.remoteAddress || req.ip || "unknown";
  }

  private hashIpUa(req: express.Request): string {
    const ip = this.getClientIp(req);
    const ua = String(req.headers["user-agent"] || "unknown").slice(0, 200);
    return crypto.createHash("sha256").update(`${ip}|${ua}`).digest("hex").slice(0, 16);
  }

  private sanitizeVid(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 64) return null;
    if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return null;
    return trimmed;
  }

  private ensureBucket(minuteTs: number, context?: AudienceContext): StoredMinuteBucket {
    let bucket = this.buckets.get(minuteTs);
    if (!bucket) {
      bucket = {
        minuteTs,
        label: this.formatMinuteLabel(minuteTs),
        samples: 0,
        sumViewers: 0,
        peakViewers: 0,
        lastViewers: 0,
        hlsPeak: 0,
        tsPeak: 0,
        uniqueCount: 0,
        requests: 0,
        bytesServed: 0,
        programTitle: context?.programTitle || "Aguardando programação",
        source: context?.source || "offline",
      };
      this.buckets.set(minuteTs, bucket);
      this.bucketUniqueSets.set(minuteTs, new Set());
      this.pruneOldBuckets(minuteTs);
    } else if (context) {
      if (context.programTitle && context.programTitle.trim()) {
        bucket.programTitle = context.programTitle.trim().slice(0, 100);
      }
      bucket.source = context.source;
    }
    return bucket;
  }

  private markUniqueInMinute(minuteTs: number, viewerKey: string, now: number) {
    let set = this.bucketUniqueSets.get(minuteTs);
    if (!set) {
      set = new Set();
      this.bucketUniqueSets.set(minuteTs, set);
    }
    const bucket = this.buckets.get(minuteTs);
    if (!set.has(viewerKey)) {
      set.add(viewerKey);
      if (bucket) {
        bucket.uniqueCount = Math.max(bucket.uniqueCount, set.size);
      }
    }

    const prev = this.windowUniqueLastSeen.get(viewerKey);
    if (prev) {
      prev.lastSeen = now;
    } else {
      this.windowUniqueLastSeen.set(viewerKey, { firstSeen: now, lastSeen: now });
      if (this.windowUniqueLastSeen.size > this.MAX_VIEWER_TRACKING) {
        const oldestKey = this.windowUniqueLastSeen.keys().next().value;
        if (oldestKey) this.windowUniqueLastSeen.delete(oldestKey);
      }
    }
  }

  private pruneOldBuckets(referenceMinuteTs = this.getMinuteTs()) {
    const cutoff = referenceMinuteTs - this.MAX_MINUTES * 60_000;
    for (const key of this.buckets.keys()) {
      if (key < cutoff) {
        this.buckets.delete(key);
        this.bucketUniqueSets.delete(key);
      }
    }
    const viewerCutoff = referenceMinuteTs - this.MAX_MINUTES * 60_000;
    for (const [k, v] of this.windowUniqueLastSeen.entries()) {
      if (v.lastSeen < viewerCutoff) {
        this.windowUniqueLastSeen.delete(k);
      }
    }
    const vidCutoff = Date.now() - 60_000;
    for (const [k, v] of this.ipUaToLastVid.entries()) {
      if (v.seenAt < vidCutoff) {
        this.ipUaToLastVid.delete(k);
      }
    }
  }

  private pruneExpiredHlsViewers(now = Date.now()) {
    for (const [key, viewer] of this.activeHlsViewers.entries()) {
      if (now - viewer.lastSeen > this.HLS_ACTIVE_TIMEOUT_MS) {
        const sessionMs = viewer.lastSeen - viewer.firstSeen;
        if (sessionMs >= 2000) {
          this.watchDurationSumMs += sessionMs;
          this.watchDurationCount += 1;
        }
        this.activeHlsViewers.delete(key);
      }
    }
  }

  public recordHlsHit(
    req: express.Request,
    kind: "manifest" | "segment",
    bytesServed: number,
    context?: AudienceContext
  ) {
    const now = Date.now();
    const minuteTs = this.getMinuteTs(now);
    const ipUaHash = this.hashIpUa(req);
    const rawVid = this.sanitizeVid(req.query?.vid);

    let viewerKey: string;
    if (rawVid) {
      this.ipUaToLastVid.set(ipUaHash, { vid: rawVid, seenAt: now });
      viewerKey = `hls:${rawVid}`;
    } else {
      const recent = this.ipUaToLastVid.get(ipUaHash);
      if (kind === "segment" && recent && now - recent.seenAt <= 30_000) {
        recent.seenAt = now;
        viewerKey = `hls:${recent.vid}`;
      } else {
        viewerKey = `hls-ip:${ipUaHash}`;
      }
    }

    const existing = this.activeHlsViewers.get(viewerKey);
    if (existing) {
      existing.lastSeen = now;
      existing.requests += 1;
      existing.bytesServed += Math.max(0, bytesServed);
      existing.lastMinuteKey = minuteTs;
    } else {
      this.activeHlsViewers.set(viewerKey, {
        key: viewerKey,
        firstSeen: now,
        lastSeen: now,
        bytesServed: Math.max(0, bytesServed),
        requests: 1,
        lastMinuteKey: minuteTs,
      });
    }

    const safeBytes = Math.max(0, Math.round(bytesServed || 0));
    const bucket = this.ensureBucket(minuteTs, context);
    bucket.requests += 1;
    bucket.bytesServed += safeBytes;
    this.totalRequests += 1;
    this.totalBytesServed += safeBytes;
    this.markUniqueInMinute(minuteTs, viewerKey, now);

    const liveCounts = this.getLiveCounts(now);
    if (liveCounts.total > bucket.peakViewers) bucket.peakViewers = liveCounts.total;
    if (liveCounts.hls > bucket.hlsPeak) bucket.hlsPeak = liveCounts.hls;
    if (liveCounts.ts > bucket.tsPeak) bucket.tsPeak = liveCounts.ts;
    bucket.lastViewers = liveCounts.total;
    if (liveCounts.total > this.sessionPeakViewers) {
      this.sessionPeakViewers = liveCounts.total;
      this.sessionPeakAt = now;
    }

    this.dirty = true;
    this.maybeSave(now);
  }

  public registerTsViewer(clientId: string, req: express.Request, context?: AudienceContext): string {
    const now = Date.now();
    const minuteTs = this.getMinuteTs(now);
    const ipUaHash = this.hashIpUa(req);
    const viewerKey = `ts:${ipUaHash}`;

    this.activeTsViewers.set(clientId, {
      id: clientId,
      key: viewerKey,
      connectedAt: now,
      bytesSent: 0,
    });

    const bucket = this.ensureBucket(minuteTs, context);
    bucket.requests += 1;
    this.totalRequests += 1;
    this.markUniqueInMinute(minuteTs, viewerKey, now);

    const liveCounts = this.getLiveCounts(now);
    if (liveCounts.total > bucket.peakViewers) bucket.peakViewers = liveCounts.total;
    if (liveCounts.ts > bucket.tsPeak) bucket.tsPeak = liveCounts.ts;
    bucket.lastViewers = liveCounts.total;
    if (liveCounts.total > this.sessionPeakViewers) {
      this.sessionPeakViewers = liveCounts.total;
      this.sessionPeakAt = now;
    }

    this.dirty = true;
    this.maybeSave(now);
    return viewerKey;
  }

  public recordTsChunkBroadcast(bytesPerClient: number, clientCount: number) {
    if (bytesPerClient <= 0 || clientCount <= 0) return;
    const total = bytesPerClient * clientCount;
    const minuteTs = this.getMinuteTs();
    const bucket = this.ensureBucket(minuteTs);
    bucket.bytesServed += total;
    this.totalBytesServed += total;
    for (const viewer of this.activeTsViewers.values()) {
      viewer.bytesSent += bytesPerClient;
    }
    this.dirty = true;
  }

  public unregisterTsViewer(clientId: string) {
    const viewer = this.activeTsViewers.get(clientId);
    if (!viewer) return;
    const sessionMs = Date.now() - viewer.connectedAt;
    if (sessionMs >= 1000) {
      this.watchDurationSumMs += sessionMs;
      this.watchDurationCount += 1;
    }
    this.activeTsViewers.delete(clientId);
    this.dirty = true;
  }

  public getLiveCounts(now = Date.now()): { total: number; hls: number; ts: number } {
    this.pruneExpiredHlsViewers(now);
    const hls = this.activeHlsViewers.size;
    const ts = this.activeTsViewers.size;
    return { total: hls + ts, hls, ts };
  }

  public sample(context: AudienceContext, now = Date.now()) {
    this.pruneExpiredHlsViewers(now);
    const minuteTs = this.getMinuteTs(now);
    const bucket = this.ensureBucket(minuteTs, context);
    const counts = this.getLiveCounts(now);

    bucket.samples += 1;
    bucket.sumViewers += counts.total;
    bucket.lastViewers = counts.total;
    if (counts.total > bucket.peakViewers) bucket.peakViewers = counts.total;
    if (counts.hls > bucket.hlsPeak) bucket.hlsPeak = counts.hls;
    if (counts.ts > bucket.tsPeak) bucket.tsPeak = counts.ts;

    for (const v of this.activeHlsViewers.values()) {
      this.markUniqueInMinute(minuteTs, v.key, now);
    }
    for (const v of this.activeTsViewers.values()) {
      this.markUniqueInMinute(minuteTs, v.key, now);
    }

    if (counts.total > this.sessionPeakViewers) {
      this.sessionPeakViewers = counts.total;
      this.sessionPeakAt = now;
    }

    this.dirty = true;
    this.maybeSave(now);
  }

  public getLightweightSummary() {
    const counts = this.getLiveCounts();
    return {
      liveViewers: counts.total,
      hlsViewers: counts.hls,
      tsViewers: counts.ts,
      peakViewers: this.sessionPeakViewers,
    };
  }

  public getSnapshot(minutesRaw = 60, context?: AudienceContext): AudienceStatsSnapshot {
    const minutes = Math.max(5, Math.min(this.MAX_MINUTES, Math.round(Number(minutesRaw) || 60)));
    const now = Date.now();
    const currentMinuteTs = this.getMinuteTs(now);
    const counts = this.getLiveCounts(now);

    if (context) {
      this.ensureBucket(currentMinuteTs, context);
    }

    const startMinuteTs = currentMinuteTs - (minutes - 1) * 60_000;
    const series: AudienceMinuteBucket[] = [];

    let windowPeak = 0;
    let windowPeakAt: number | null = null;
    let windowAvgSum = 0;
    let windowActiveMinutes = 0;
    let windowBytesServed = 0;
    let windowRequests = 0;

    const programMap = new Map<
      string,
      {
        title: string;
        source: AudienceSourceKind;
        minutes: number;
        peakViewers: number;
        avgSum: number;
        bytesServed: number;
      }
    >();

    for (let ts = startMinuteTs; ts <= currentMinuteTs; ts += 60_000) {
      const stored = this.buckets.get(ts);
      const isCurrent = ts === currentMinuteTs;
      if (stored) {
        const avgViewers =
          stored.samples > 0
            ? Math.round((stored.sumViewers / stored.samples) * 10) / 10
            : isCurrent
              ? counts.total
              : 0;
        const peakViewers = isCurrent ? Math.max(stored.peakViewers, counts.total) : stored.peakViewers;
        const activeViewers = isCurrent ? counts.total : stored.lastViewers;
        const row: AudienceMinuteBucket = {
          minuteTs: ts,
          label: stored.label || this.formatMinuteLabel(ts),
          activeViewers,
          avgViewers,
          peakViewers,
          uniqueViewers: stored.uniqueCount,
          hlsViewers: isCurrent ? counts.hls : stored.hlsPeak,
          tsViewers: isCurrent ? counts.ts : stored.tsPeak,
          requests: stored.requests,
          bytesServed: stored.bytesServed,
          programTitle: stored.programTitle,
          source: stored.source,
        };
        series.push(row);

        if (peakViewers > windowPeak) {
          windowPeak = peakViewers;
          windowPeakAt = ts;
        }
        windowAvgSum += avgViewers;
        windowActiveMinutes += 1;
        windowBytesServed += stored.bytesServed;
        windowRequests += stored.requests;

        const progKey = `${stored.source}|${stored.programTitle}`;
        const existingProg = programMap.get(progKey);
        if (existingProg) {
          existingProg.minutes += 1;
          existingProg.peakViewers = Math.max(existingProg.peakViewers, peakViewers);
          existingProg.avgSum += avgViewers;
          existingProg.bytesServed += stored.bytesServed;
        } else {
          programMap.set(progKey, {
            title: stored.programTitle,
            source: stored.source,
            minutes: 1,
            peakViewers,
            avgSum: avgViewers,
            bytesServed: stored.bytesServed,
          });
        }
      } else {
        series.push({
          minuteTs: ts,
          label: this.formatMinuteLabel(ts),
          activeViewers: 0,
          avgViewers: 0,
          peakViewers: 0,
          uniqueViewers: 0,
          hlsViewers: 0,
          tsViewers: 0,
          requests: 0,
          bytesServed: 0,
          programTitle: "",
          source: "offline",
        });
      }
    }

    const windowCutoff = startMinuteTs;
    let uniqueInWindow = 0;
    for (const v of this.windowUniqueLastSeen.values()) {
      if (v.lastSeen >= windowCutoff) {
        uniqueInWindow += 1;
      }
    }

    let durationSumMs = this.watchDurationSumMs;
    let durationCount = this.watchDurationCount;
    for (const v of this.activeHlsViewers.values()) {
      const d = now - v.firstSeen;
      if (d >= 2000) {
        durationSumMs += d;
        durationCount += 1;
      }
    }
    for (const v of this.activeTsViewers.values()) {
      const d = now - v.connectedAt;
      if (d >= 2000) {
        durationSumMs += d;
        durationCount += 1;
      }
    }

    const avgViewersWindow =
      windowActiveMinutes > 0 ? Math.round((windowAvgSum / windowActiveMinutes) * 10) / 10 : 0;
    const avgWatchSeconds =
      durationCount > 0 ? Math.round(durationSumMs / durationCount / 1000) : 0;

    const programRanking: AudienceProgramStat[] = Array.from(programMap.values())
      .filter((p) => p.title && p.title.trim())
      .map((p) => ({
        title: p.title,
        source: p.source,
        minutes: p.minutes,
        peakViewers: p.peakViewers,
        avgViewers: p.minutes > 0 ? Math.round((p.avgSum / p.minutes) * 10) / 10 : 0,
        bytesServed: p.bytesServed,
      }))
      .sort((a, b) => b.peakViewers - a.peakViewers || b.avgViewers - a.avgViewers || b.minutes - a.minutes)
      .slice(0, 10);

    const currentMinuteBucket = this.buckets.get(currentMinuteTs);

    return {
      generatedAt: now,
      windowMinutes: minutes,
      live: {
        totalViewers: counts.total,
        hlsViewers: counts.hls,
        tsViewers: counts.ts,
        currentMinutePeak: Math.max(counts.total, currentMinuteBucket?.peakViewers || 0),
        currentProgramTitle: context?.programTitle || currentMinuteBucket?.programTitle || "Aguardando programação",
        currentSource: context?.source || currentMinuteBucket?.source || "offline",
      },
      summary: {
        sessionPeakViewers: this.sessionPeakViewers,
        sessionPeakAt: this.sessionPeakAt,
        windowPeakViewers: windowPeak,
        windowPeakAt,
        avgViewersWindow,
        uniqueInWindow,
        totalRequests: windowRequests,
        bytesServedWindow: windowBytesServed,
        totalBytesServed: this.totalBytesServed,
        avgWatchSeconds,
      },
      series,
      programRanking,
    };
  }

  public reset() {
    this.buckets.clear();
    this.bucketUniqueSets.clear();
    this.windowUniqueLastSeen.clear();
    this.sessionPeakViewers = 0;
    this.sessionPeakAt = null;
    this.totalBytesServed = 0;
    this.totalRequests = 0;
    this.watchDurationSumMs = 0;
    this.watchDurationCount = 0;
    this.dirty = true;
    this.flush();
  }

  private maybeSave(now = Date.now()) {
    if (!this.dirty) return;
    if (now - this.lastSaveAt < 10_000) return;
    this.flush();
  }

  public flush() {
    if (!this.dirty) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.pruneOldBuckets();
      const data: PersistedAudienceData = {
        sessionPeakViewers: this.sessionPeakViewers,
        sessionPeakAt: this.sessionPeakAt,
        totalBytesServed: this.totalBytesServed,
        totalRequests: this.totalRequests,
        watchDurationSumMs: this.watchDurationSumMs,
        watchDurationCount: this.watchDurationCount,
        buckets: Array.from(this.buckets.values()).sort((a, b) => a.minuteTs - b.minuteTs),
      };
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
      fs.renameSync(tmp, this.filePath);
      this.dirty = false;
      this.lastSaveAt = Date.now();
    } catch {
      // ignore transient disk write errors
    }
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedAudienceData>;
      this.sessionPeakViewers = Math.max(0, Number(parsed.sessionPeakViewers) || 0);
      this.sessionPeakAt = typeof parsed.sessionPeakAt === "number" ? parsed.sessionPeakAt : null;
      this.totalBytesServed = Math.max(0, Number(parsed.totalBytesServed) || 0);
      this.totalRequests = Math.max(0, Number(parsed.totalRequests) || 0);
      this.watchDurationSumMs = Math.max(0, Number(parsed.watchDurationSumMs) || 0);
      this.watchDurationCount = Math.max(0, Number(parsed.watchDurationCount) || 0);
      if (Array.isArray(parsed.buckets)) {
        for (const b of parsed.buckets) {
          if (typeof b?.minuteTs === "number") {
            this.buckets.set(b.minuteTs, {
              minuteTs: b.minuteTs,
              label: b.label || this.formatMinuteLabel(b.minuteTs),
              samples: Math.max(0, Number(b.samples) || 0),
              sumViewers: Math.max(0, Number(b.sumViewers) || 0),
              peakViewers: Math.max(0, Number(b.peakViewers) || 0),
              lastViewers: Math.max(0, Number(b.lastViewers) || 0),
              hlsPeak: Math.max(0, Number(b.hlsPeak) || 0),
              tsPeak: Math.max(0, Number(b.tsPeak) || 0),
              uniqueCount: Math.max(0, Number(b.uniqueCount) || 0),
              requests: Math.max(0, Number(b.requests) || 0),
              bytesServed: Math.max(0, Number(b.bytesServed) || 0),
              programTitle: typeof b.programTitle === "string" ? b.programTitle : "Aguardando programação",
              source:
                b.source === "playout" || b.source === "obs_live" || b.source === "break" || b.source === "offline"
                  ? b.source
                  : "offline",
            });
          }
        }
      }
      this.pruneOldBuckets();
    } catch {
      // ignore corrupted file and start fresh
    }
  }
}
