/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import { spawn, spawnSync } from "child_process";
import type { PythonLiveHealthReport, PythonMediaReport } from "../../src/types.js";

export interface PythonEnvironmentStatus {
  available: boolean;
  pythonBinary: string;
  pythonVersion: string;
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  ffprobeAvailable: boolean;
  ffprobeVersion: string;
  scriptPath: string;
  cachedReportsCount: number;
}

class PythonMediaAnalyzerService {
  private cacheFilePath: string;
  private scriptPath: string;
  private reports = new Map<string, PythonMediaReport>();
  private inFlight = new Map<string, Promise<PythonMediaReport>>();
  private pythonBinaryCache: string | null = null;
  private envCache: { checkedAt: number; value: PythonEnvironmentStatus } | null = null;

  constructor(dataDir = path.join(process.cwd(), "data")) {
    this.cacheFilePath = path.join(dataDir, "python_analysis_cache.json");
    this.scriptPath = path.resolve(process.cwd(), "server", "scripts", "python_media_analyzer.py");
    this.loadCache();
  }

  private loadCache() {
    try {
      if (!fs.existsSync(this.cacheFilePath)) return;
      const raw = fs.readFileSync(this.cacheFilePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, val] of Object.entries(parsed)) {
          if (val && typeof val === "object") {
            this.reports.set(key, val as PythonMediaReport);
          }
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }

  private saveCache() {
    try {
      const dir = path.dirname(this.cacheFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const obj: Record<string, PythonMediaReport> = {};
      for (const [k, v] of this.reports.entries()) {
        obj[k] = v;
      }
      fs.writeFileSync(this.cacheFilePath, JSON.stringify(obj, null, 2), "utf8");
    } catch {
      // ignore disk write issues
    }
  }

  private resolvePythonBinary(): string | null {
    if (this.pythonBinaryCache) return this.pythonBinaryCache;
    for (const candidate of ["python3", "python"]) {
      try {
        const res = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 4000 });
        if (res.status === 0) {
          this.pythonBinaryCache = candidate;
          return candidate;
        }
      } catch {}
    }
    return null;
  }

  public checkEnvironment(force = false): PythonEnvironmentStatus {
    const now = Date.now();
    if (!force && this.envCache && now - this.envCache.checkedAt < 15_000) {
      return {
        ...this.envCache.value,
        cachedReportsCount: this.reports.size,
      };
    }

    const bin = this.resolvePythonBinary();
    const base: PythonEnvironmentStatus = {
      available: false,
      pythonBinary: bin || "",
      pythonVersion: "",
      ffmpegAvailable: false,
      ffmpegVersion: "",
      ffprobeAvailable: false,
      ffprobeVersion: "",
      scriptPath: this.scriptPath,
      cachedReportsCount: this.reports.size,
    };

    if (!bin || !fs.existsSync(this.scriptPath)) {
      this.envCache = { checkedAt: now, value: base };
      return base;
    }

    try {
      const res = spawnSync(bin, [this.scriptPath, "env"], { encoding: "utf8", timeout: 7000 });
      if (res.status === 0 && res.stdout) {
        const data = JSON.parse(res.stdout.trim());
        const status: PythonEnvironmentStatus = {
          available: Boolean(data.available),
          pythonBinary: bin,
          pythonVersion: String(data.pythonVersion || ""),
          ffmpegAvailable: Boolean(data.ffmpegAvailable),
          ffmpegVersion: String(data.ffmpegVersion || ""),
          ffprobeAvailable: Boolean(data.ffprobeAvailable),
          ffprobeVersion: String(data.ffprobeVersion || ""),
          scriptPath: this.scriptPath,
          cachedReportsCount: this.reports.size,
        };
        this.envCache = { checkedAt: now, value: status };
        return status;
      }
    } catch {}

    this.envCache = { checkedAt: now, value: base };
    return base;
  }

  public getReport(cacheKey: string): PythonMediaReport | null {
    return this.reports.get(cacheKey) || null;
  }

  public getAllReports(): Record<string, PythonMediaReport> {
    const out: Record<string, PythonMediaReport> = {};
    for (const [k, v] of this.reports.entries()) {
      out[k] = v;
    }
    return out;
  }

  private runPythonJson<T>(args: string[], timeoutMs = 150_000): Promise<T> {
    const bin = this.resolvePythonBinary();
    if (!bin) {
      return Promise.reject(new Error("Python 3 não está instalado neste servidor."));
    }
    if (!fs.existsSync(this.scriptPath)) {
      return Promise.reject(new Error("Script server/scripts/python_media_analyzer.py não encontrado."));
    }

    return new Promise<T>((resolve, reject) => {
      const proc = spawn(bin, [this.scriptPath, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          proc.kill("SIGKILL");
        } catch {}
        reject(new Error("Análise Python expirou por tempo limite."));
      }, timeoutMs);
      timer.unref?.();

      proc.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString("utf8");
      });
      proc.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < 256 * 1024) stderr += chunk.toString("utf8");
      });

      proc.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      proc.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const trimmed = stdout.trim();
        if (code === 0 && trimmed) {
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && parsed.error) {
              reject(new Error(String(parsed.error)));
            } else {
              resolve(parsed as T);
            }
            return;
          } catch (err: any) {
            reject(new Error(`Saída JSON inválida do analisador Python: ${err?.message || ""}`));
            return;
          }
        }
        try {
          const errObj = JSON.parse(stderr.trim() || "{}");
          if (errObj?.error) {
            reject(new Error(String(errObj.error)));
            return;
          }
        } catch {}
        reject(new Error(stderr.trim().slice(0, 240) || `Analisador Python retornou código ${code}`));
      });
    });
  }

  public async analyzeMedia(opts: {
    cacheKey: string;
    targetInput: string;
    quick?: boolean;
    force?: boolean;
  }): Promise<PythonMediaReport> {
    if (!opts.force) {
      const existing = this.reports.get(opts.cacheKey);
      if (existing) return existing;
    }

    const pending = this.inFlight.get(opts.cacheKey);
    if (pending) return pending;

    const promise = (async () => {
      const args = ["file", opts.targetInput];
      if (opts.quick) args.push("--quick");
      const raw = await this.runPythonJson<Omit<PythonMediaReport, "cacheKey">>(args, opts.quick ? 100_000 : 240_000);
      const report: PythonMediaReport = {
        ...raw,
        cacheKey: opts.cacheKey,
      };
      this.reports.set(opts.cacheKey, report);
      this.saveCache();
      return report;
    })();

    this.inFlight.set(opts.cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(opts.cacheKey);
    }
  }

  public async analyzeLiveStream(m3u8Url: string): Promise<PythonLiveHealthReport> {
    return this.runPythonJson<PythonLiveHealthReport>(["live", m3u8Url], 20_000);
  }
}

export const pythonAnalyzer = new PythonMediaAnalyzerService(
  process.env.USER_DATA_PATH
    ? path.join(process.env.USER_DATA_PATH, "data")
    : path.join(process.cwd(), "data")
);
