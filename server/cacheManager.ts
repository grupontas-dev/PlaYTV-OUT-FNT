/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";

export interface CacheStatsSnapshot {
  fileCount: number;
  totalSizeBytes: number;
  totalSizeMB: number;
  maxCacheMB: number;
  usedPercent: number;
  evictedCount: number;
  purgedTempCount: number;
  lastSweepAt: number | null;
}

interface CacheFileEntry {
  name: string;
  fullPath: string;
  contentId: string;
  size: number;
  mtimeMs: number;
  atimeMs: number;
  isTemp: boolean;
}

const TEMP_EXT_RE = /\.(part|tmp|download|crdownload)$/i;
const DEFAULT_MAX_CACHE_MB = 3072;
const DEFAULT_STATS_TTL_MS = 5000;
const DEFAULT_STALE_TEMP_MS = 10 * 60 * 1000;
const DEFAULT_MAX_SUBS_CACHE_FILES = 32;

export class OptimizedCacheManager {
  private readonly cacheDir: string;
  private readonly subsCacheDir: string;
  private readonly getMaxCacheMB: () => number;
  private readonly getProtectedIds: () => Set<string>;
  private readonly accessTimes = new Map<string, number>();

  private cachedStats: CacheStatsSnapshot = {
    fileCount: 0,
    totalSizeBytes: 0,
    totalSizeMB: 0,
    maxCacheMB: DEFAULT_MAX_CACHE_MB,
    usedPercent: 0,
    evictedCount: 0,
    purgedTempCount: 0,
    lastSweepAt: null,
  };
  private lastStatsAt = 0;
  private statsRefreshPromise: Promise<CacheStatsSnapshot> | null = null;
  private sweepRunning = false;
  private evictedCount = 0;
  private purgedTempCount = 0;
  private lastSweepAt: number | null = null;

  constructor(options: {
    cacheDir: string;
    subsCacheDir?: string;
    getMaxCacheMB: () => number;
    getProtectedIds: () => Set<string>;
  }) {
    this.cacheDir = options.cacheDir;
    this.subsCacheDir = options.subsCacheDir || "";
    this.getMaxCacheMB = options.getMaxCacheMB;
    this.getProtectedIds = options.getProtectedIds;
    this.ensureDirSync(this.cacheDir);
  }

  private ensureDirSync(dir: string) {
    try {
      if (dir && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    } catch {
      // ignore
    }
  }

  private safeMaxCacheBytes(): { maxMB: number; maxBytes: number } {
    const raw = Number(this.getMaxCacheMB());
    const maxMB = Number.isFinite(raw) ? Math.max(256, Math.min(102400, Math.round(raw))) : DEFAULT_MAX_CACHE_MB;
    return { maxMB, maxBytes: maxMB * 1024 * 1024 };
  }

  private extractContentId(filename: string): string {
    return filename.split(".")[0] || "";
  }

  public touch(contentId: string) {
    if (!contentId) return;
    this.accessTimes.set(contentId, Date.now());
  }

  public getCachedStats(): CacheStatsSnapshot {
    const now = Date.now();
    if (now - this.lastStatsAt > DEFAULT_STATS_TTL_MS && !this.statsRefreshPromise) {
      void this.refreshStatsAsync();
    }
    const { maxMB } = this.safeMaxCacheBytes();
    const usedPercent = maxMB > 0 ? Math.min(100, Math.round((this.cachedStats.totalSizeMB / maxMB) * 100)) : 0;
    return {
      ...this.cachedStats,
      maxCacheMB: maxMB,
      usedPercent,
      evictedCount: this.evictedCount,
      purgedTempCount: this.purgedTempCount,
      lastSweepAt: this.lastSweepAt,
    };
  }

  public async refreshStatsAsync(): Promise<CacheStatsSnapshot> {
    if (this.statsRefreshPromise) return this.statsRefreshPromise;
    this.statsRefreshPromise = (async () => {
      try {
        const entries = await this.scanDirAsync(this.cacheDir);
        const valid = entries.filter((e) => !e.isTemp);
        const totalSizeBytes = valid.reduce((sum, e) => sum + e.size, 0);
        const totalSizeMB = Math.round(totalSizeBytes / 1024 / 1024);
        const { maxMB } = this.safeMaxCacheBytes();
        this.cachedStats = {
          fileCount: valid.length,
          totalSizeBytes,
          totalSizeMB,
          maxCacheMB: maxMB,
          usedPercent: maxMB > 0 ? Math.min(100, Math.round((totalSizeMB / maxMB) * 100)) : 0,
          evictedCount: this.evictedCount,
          purgedTempCount: this.purgedTempCount,
          lastSweepAt: this.lastSweepAt,
        };
        this.lastStatsAt = Date.now();
      } catch {
        // ignore transient read error
      } finally {
        this.statsRefreshPromise = null;
      }
      return this.cachedStats;
    })();
    return this.statsRefreshPromise;
  }

  private async scanDirAsync(dir: string): Promise<CacheFileEntry[]> {
    const results: CacheFileEntry[] = [];
    let names: string[] = [];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return results;
    }

    await Promise.all(
      names.map(async (name) => {
        const fullPath = path.join(dir, name);
        try {
          const st = await fs.promises.stat(fullPath);
          if (!st.isFile()) return;
          const contentId = this.extractContentId(name);
          const trackedAt = this.accessTimes.get(contentId) || 0;
          results.push({
            name,
            fullPath,
            contentId,
            size: st.size,
            mtimeMs: st.mtimeMs,
            atimeMs: Math.max(st.atimeMs || 0, st.mtimeMs || 0, trackedAt),
            isTemp: TEMP_EXT_RE.test(name),
          });
        } catch {
          // file vanished concurrently
        }
      })
    );

    return results;
  }

  public async findCachedFilePath(contentId: string): Promise<string | null> {
    if (!contentId) return null;
    try {
      const names = await fs.promises.readdir(this.cacheDir);
      const match = names.find((f) => !TEMP_EXT_RE.test(f) && this.extractContentId(f) === contentId);
      if (!match) return null;
      this.touch(contentId);
      return path.join(this.cacheDir, match);
    } catch {
      return null;
    }
  }

  public async deleteByContentId(contentId: string): Promise<void> {
    if (!contentId) return;
    this.accessTimes.delete(contentId);
    try {
      const names = await fs.promises.readdir(this.cacheDir);
      await Promise.all(
        names
          .filter((name) => this.extractContentId(name) === contentId)
          .map(async (name) => {
            try {
              await fs.promises.unlink(path.join(this.cacheDir, name));
            } catch {
              // ignore
            }
          })
      );
      void this.refreshStatsAsync();
    } catch {
      // ignore
    }
  }

  /**
   * Ensures enough budget under vpsMaxCacheMB before starting a preventive download.
   * Evicts oldest unprotected entries (LRU) and returns whether caching is allowed.
   */
  public async canAcceptPreventiveDownload(activeDownloadCount: number): Promise<{ allowed: boolean; reason?: string }> {
    if (activeDownloadCount >= 1) {
      return { allowed: false, reason: "Já existe um pré-download em andamento." };
    }
    const { maxMB, maxBytes } = this.safeMaxCacheBytes();
    await this.sweepAsync(false);
    const stats = await this.refreshStatsAsync();
    // Reserve at least 15% headroom (or 128 MB minimum) so preventive downloads never exceed disk cap
    const reserveBytes = Math.min(maxBytes * 0.25, Math.max(128 * 1024 * 1024, maxBytes * 0.15));
    if (stats.totalSizeBytes >= maxBytes - reserveBytes) {
      // Try one more strict LRU eviction pass down to 70% of limit
      await this.evictToTargetBytes(Math.floor(maxBytes * 0.7));
      const updated = await this.refreshStatsAsync();
      if (updated.totalSizeBytes >= maxBytes - 64 * 1024 * 1024) {
        return {
          allowed: false,
          reason: `Limite de cache atingido (${updated.totalSizeMB}/${maxMB} MB). Pré-download adiado para proteger o disco.`,
        };
      }
    }
    return { allowed: true };
  }

  private async evictToTargetBytes(targetBytes: number): Promise<number> {
    const entries = await this.scanDirAsync(this.cacheDir);
    const protectedIds = this.getProtectedIds();
    const valid = entries.filter((e) => !e.isTemp);
    let totalBytes = valid.reduce((sum, e) => sum + e.size, 0);
    if (totalBytes <= targetBytes) return 0;

    // Sort least-recently-used first
    const evictable = valid
      .filter((e) => !protectedIds.has(e.contentId))
      .sort((a, b) => a.atimeMs - b.atimeMs);

    let removed = 0;
    for (const file of evictable) {
      if (totalBytes <= targetBytes) break;
      try {
        await fs.promises.unlink(file.fullPath);
        totalBytes -= file.size;
        this.accessTimes.delete(file.contentId);
        this.evictedCount += 1;
        removed += 1;
      } catch {
        // ignore
      }
    }
    return removed;
  }

  /**
   * Async housekeeping pass: removes orphaned temp files, enforces TTL/non-protected cleanup,
   * enforces vpsMaxCacheMB LRU limit, and prunes stale subtitle cache artifacts.
   */
  public async sweepAsync(removeAllUnprotected = true): Promise<{ evicted: number; purgedTemp: number }> {
    if (this.sweepRunning) return { evicted: 0, purgedTemp: 0 };
    this.sweepRunning = true;
    let evicted = 0;
    let purgedTemp = 0;

    try {
      const now = Date.now();
      const protectedIds = this.getProtectedIds();
      const { maxBytes } = this.safeMaxCacheBytes();
      const entries = await this.scanDirAsync(this.cacheDir);

      // 1. Purge abandoned temporary/partial downloads
      for (const entry of entries) {
        if (!entry.isTemp) continue;
        if (protectedIds.has(entry.contentId)) continue;
        if (now - entry.mtimeMs > DEFAULT_STALE_TEMP_MS || removeAllUnprotected) {
          try {
            await fs.promises.unlink(entry.fullPath);
            this.purgedTempCount += 1;
            purgedTemp += 1;
          } catch {
            // ignore
          }
        }
      }

      // 2. Remove unprotected expired cache items when requested (transition sweep)
      const valid = entries.filter((e) => !e.isTemp);
      let remaining: CacheFileEntry[] = [];
      for (const entry of valid) {
        if (removeAllUnprotected && entry.contentId && !protectedIds.has(entry.contentId)) {
          try {
            await fs.promises.unlink(entry.fullPath);
            this.accessTimes.delete(entry.contentId);
            this.evictedCount += 1;
            evicted += 1;
          } catch {
            remaining.push(entry);
          }
        } else {
          remaining.push(entry);
        }
      }

      // 3. Enforce strict LRU cap against vpsMaxCacheMB even if removeAllUnprotected=false
      let totalBytes = remaining.reduce((sum, e) => sum + e.size, 0);
      if (totalBytes > maxBytes) {
        const candidates = remaining
          .filter((e) => !protectedIds.has(e.contentId))
          .sort((a, b) => a.atimeMs - b.atimeMs);
        for (const entry of candidates) {
          if (totalBytes <= maxBytes) break;
          try {
            await fs.promises.unlink(entry.fullPath);
            totalBytes -= entry.size;
            this.accessTimes.delete(entry.contentId);
            this.evictedCount += 1;
            evicted += 1;
          } catch {
            // ignore
          }
        }
      }

      // 4. Prune old cached subtitle files
      if (this.subsCacheDir) {
        await this.pruneSubsCacheAsync();
      }

      this.lastSweepAt = Date.now();
      await this.refreshStatsAsync();
    } catch {
      // ignore
    } finally {
      this.sweepRunning = false;
    }

    return { evicted, purgedTemp };
  }

  private async pruneSubsCacheAsync() {
    try {
      const names = await fs.promises.readdir(this.subsCacheDir);
      if (names.length <= DEFAULT_MAX_SUBS_CACHE_FILES) return;
      const items = (
        await Promise.all(
          names.map(async (name) => {
            const full = path.join(this.subsCacheDir, name);
            try {
              const st = await fs.promises.stat(full);
              return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
            } catch {
              return null;
            }
          })
        )
      )
        .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (let i = DEFAULT_MAX_SUBS_CACHE_FILES; i < items.length; i++) {
        try {
          await fs.promises.unlink(items[i].full);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  public async purgeAllAsync(): Promise<{ deletedCount: number; freedBytes: number }> {
    let deletedCount = 0;
    let freedBytes = 0;
    try {
      const entries = await this.scanDirAsync(this.cacheDir);
      await Promise.all(
        entries.map(async (entry) => {
          try {
            await fs.promises.unlink(entry.fullPath);
            deletedCount += 1;
            freedBytes += entry.size;
            this.accessTimes.delete(entry.contentId);
          } catch {
            // ignore
          }
        })
      );
      if (this.subsCacheDir) {
        try {
          const subFiles = await fs.promises.readdir(this.subsCacheDir);
          await Promise.all(
            subFiles.map(async (f) => {
              try {
                await fs.promises.unlink(path.join(this.subsCacheDir, f));
              } catch {
                // ignore
              }
            })
          );
        } catch {
          // ignore
        }
      }
      this.lastSweepAt = Date.now();
      await this.refreshStatsAsync();
    } catch {
      // ignore
    }
    return { deletedCount, freedBytes };
  }
}
