/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import fs from "fs";
import os from "os";
import net from "net";
import path from "path";
import crypto from "crypto";
import { execFile, spawn, spawnSync, type ChildProcess } from "child_process";
import { promisify } from "util";
import WebSocket from "ws";
import { AssetType, type Asset, type GoogleAdsAdvertiser, type GoogleAdsCreative } from "../../src/types.js";
import type { PlayoutDatabase } from "../../src/serverDb.js";
import { findBrowserExecutable } from "../../src/htmlOverlayCompositor.js";

const execFileAsync = promisify(execFile);

export interface RegionOption {
  code: string;
  name: string;
  regionNum: number;
}

export const SUPPORTED_REGIONS: Record<string, RegionOption> = {
  anywhere: { code: "anywhere", name: "Global (Qualquer País)", regionNum: 0 },
  BR: { code: "BR", name: "Brasil", regionNum: 2076 },
  US: { code: "US", name: "Estados Unidos", regionNum: 2840 },
  PT: { code: "PT", name: "Portugal", regionNum: 2620 },
  ES: { code: "ES", name: "Espanha", regionNum: 2724 },
  AR: { code: "AR", name: "Argentina", regionNum: 2032 },
  MX: { code: "MX", name: "México", regionNum: 2484 },
  GB: { code: "GB", name: "Reino Unido", regionNum: 2826 },
  DE: { code: "DE", name: "Alemanha", regionNum: 2276 },
  FR: { code: "FR", name: "França", regionNum: 2250 },
  IT: { code: "IT", name: "Itália", regionNum: 2380 },
  CA: { code: "CA", name: "Canadá", regionNum: 2124 },
  JP: { code: "JP", name: "Japão", regionNum: 2392 },
  AU: { code: "AU", name: "Austrália", regionNum: 2036 },
  CL: { code: "CL", name: "Chile", regionNum: 2152 },
  CO: { code: "CO", name: "Colômbia", regionNum: 2170 },
  UY: { code: "UY", name: "Uruguai", regionNum: 2858 },
};

interface ResolvedPreviewMetadata {
  imageUrl?: string;
  videoUrl?: string;
  youtubeVideoId?: string;
  htmlPreviewUrl?: string;
  width?: number;
  height?: number;
  cachedAt: number;
}

const previewResolveCache = new Map<string, ResolvedPreviewMetadata>();
const PREVIEW_CACHE_TTL_MS = 30 * 60 * 1000;

async function fetchTextSafe(url: string, timeoutMs = 10000): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "curl",
      [
        "-sSL",
        "--max-time",
        String(Math.ceil(timeoutMs / 1000)),
        "-A",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "-H",
        "Accept-Language: pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
        url,
      ],
      { maxBuffer: 10 * 1024 * 1024, timeout: timeoutMs + 2000 }
    );
    if (stdout && stdout.trim()) return stdout;
  } catch {
    // Fallback to native fetch if curl fails or isn't installed
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8",
      },
    });
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function downloadBinarySafe(url: string, destPath: string, timeoutMs = 20000): Promise<boolean> {
  try {
    await execFileAsync(
      "curl",
      [
        "-sSL",
        "--max-time",
        String(Math.ceil(timeoutMs / 1000)),
        "-A",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
        "-o",
        destPath,
        url,
      ],
      { timeout: timeoutMs + 2000 }
    );
    if (fs.existsSync(destPath) && fs.statSync(destPath).size > 200) return true;
  } catch {
    // fallback to fetch
  }

  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const arr = await res.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length < 200) return false;
    fs.writeFileSync(destPath, buf);
    return true;
  } catch {
    return false;
  }
}

async function getFreeTcpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 9299;
      srv.close(() => resolve(port));
    });
  });
}

class GoogleAdsCdpBridge {
  private proc: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private userDataDir: string | null = null;
  private bootPromise: Promise<boolean> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private nextCmdId = 100;
  private pending = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void }>();

  private scheduleIdleClose() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.close();
    }, 4 * 60 * 1000);
    this.idleTimer.unref?.();
  }

  public close() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    for (const [, waiter] of this.pending.entries()) {
      waiter.reject(new Error("Google Ads browser bridge closed"));
    }
    this.pending.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    if (this.proc) {
      try {
        this.proc.kill("SIGKILL");
      } catch {}
      this.proc = null;
    }
    if (this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {}
      this.userDataDir = null;
    }
  }

  private async ensureSession(): Promise<boolean> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.scheduleIdleClose();
      return true;
    }
    if (this.bootPromise) {
      return this.bootPromise;
    }

    this.bootPromise = (async () => {
      try {
        const browser = findBrowserExecutable();
        if (!browser) return false;
        this.close();

        const debugPort = await getFreeTcpPort();
        this.userDataDir = path.join(os.tmpdir(), `gads_bridge_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`);
        fs.mkdirSync(this.userDataDir, { recursive: true });

        const flags = [
          browser.isHeadlessShell ? "--headless" : "--headless=new",
          "--no-sandbox",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          `--remote-debugging-port=${debugPort}`,
          `--user-data-dir=${this.userDataDir}`,
          "https://adstransparency.google.com/?region=BR",
        ];

        const proc = spawn(browser.path, flags, { stdio: "ignore" });
        this.proc = proc;
        proc.on("exit", () => {
          if (this.proc === proc) {
            this.proc = null;
            this.ws = null;
          }
        });

        let pageWsUrl = "";
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 250));
          try {
            const listRes = await fetch(`http://127.0.0.1:${debugPort}/json`);
            if (!listRes.ok) continue;
            const targets: any[] = await listRes.json();
            const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
            if (page?.webSocketDebuggerUrl) {
              pageWsUrl = page.webSocketDebuggerUrl;
              break;
            }
          } catch {}
        }

        if (!pageWsUrl) {
          this.close();
          return false;
        }

        const ws = new WebSocket(pageWsUrl);
        this.ws = ws;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("CDP ws timeout")), 6000);
          ws.once("open", () => {
            clearTimeout(timer);
            resolve();
          });
          ws.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });

        ws.on("message", (raw) => {
          try {
            const msg = JSON.parse(raw.toString());
            if (typeof msg.id === "number" && this.pending.has(msg.id)) {
              const waiter = this.pending.get(msg.id)!;
              this.pending.delete(msg.id);
              if (msg.error) waiter.reject(new Error(msg.error.message || "CDP error"));
              else waiter.resolve(msg.result);
            }
          } catch {}
        });
        ws.on("close", () => {
          if (this.ws === ws) this.ws = null;
        });

        // Wait briefly for initial page document readiness so session cookies are set
        await new Promise((r) => setTimeout(r, 1500));
        this.scheduleIdleClose();
        return true;
      } catch (err) {
        console.warn("[Google Ads Bridge] Falha ao iniciar sessão Chromium:", err);
        this.close();
        return false;
      } finally {
        this.bootPromise = null;
      }
    })();

    return this.bootPromise;
  }

  private async evalPromise<T = any>(expression: string, timeoutMs = 15000): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("CDP session not open");
    }
    const id = ++this.nextCmdId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP evaluate timeout"));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res?.result?.value as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws!.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        })
      );
    });
  }

  public async postRpc(rpcUrl: string, postBody: string): Promise<any | null> {
    const ready = await this.ensureSession();
    if (!ready) return null;

    let rpcPath = rpcUrl;
    try {
      const parsed = new URL(rpcUrl);
      rpcPath = parsed.pathname + parsed.search;
    } catch {}

    const runFetch = async () => {
      const expr = `(async () => {
        const res = await fetch(${JSON.stringify(rpcPath)}, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
          body: ${JSON.stringify(postBody)}
        });
        const text = await res.text();
        return { status: res.status, text };
      })()`;
      return this.evalPromise<{ status: number; text: string }>(expr, 14000);
    };

    try {
      let result = await runFetch();
      if (!result || result.status !== 200) {
        // Refresh session once if Google invalidated cookies or returned 403/302
        this.close();
        const rebooted = await this.ensureSession();
        if (!rebooted) return null;
        result = await runFetch();
      }
      if (!result || result.status !== 200 || !result.text) return null;
      const cleaned = result.text.replace(/^\)\]\}'\s*/, "").trim();
      return JSON.parse(cleaned);
    } catch (err: any) {
      console.warn(`[Google Ads Bridge] Erro RPC (${rpcPath}):`, err?.message || err);
      return null;
    }
  }
}

const gadsBridge = new GoogleAdsCdpBridge();
process.on("exit", () => gadsBridge.close());

let directRpcBlockedUntil = 0;

async function rpcPost(url: string, payload: Record<string, any>): Promise<any> {
  const postData = "f.req=" + encodeURIComponent(JSON.stringify(payload));

  if (Date.now() > directRpcBlockedUntil) {
    try {
      const { stdout } = await execFileAsync(
        "curl",
        [
          "-sS",
          "-X",
          "POST",
          url,
          "--max-time",
          "8",
          "-H",
          "Content-Type: application/x-www-form-urlencoded",
          "-H",
          "Accept: application/json",
          "-H",
          "Origin: https://adstransparency.google.com",
          "-H",
          "Referer: https://adstransparency.google.com/",
          "-A",
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
          "--data-raw",
          postData,
        ],
        { maxBuffer: 12 * 1024 * 1024, timeout: 10000 }
      );
      const trimmed = (stdout || "").trim();
      if (trimmed && !trimmed.startsWith("<")) {
        return JSON.parse(trimmed.replace(/^\)\]\}'\s*/, "").trim());
      }
      // If Google returned HTML / 302 sorry challenge, bypass direct curl for 10 min and use Chromium bridge
      directRpcBlockedUntil = Date.now() + 10 * 60 * 1000;
    } catch {
      directRpcBlockedUntil = Date.now() + 10 * 60 * 1000;
    }
  }

  return gadsBridge.postRpc(url, postData);
}

function unescapeJsString(s: string): string {
  return s
    .replace(/\\u003d/gi, "=")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003c/gi, "<")
    .replace(/\\u003e/gi, ">")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
}

function extractYoutubeIdFromUrl(url: string): string | undefined {
  const m = url.match(/i\.ytimg\.com\/vi\/([a-zA-Z0-9_-]{8,15})\//i) ||
    url.match(/[?&]v=([a-zA-Z0-9_-]{8,15})/i) ||
    url.match(/youtu\.be\/([a-zA-Z0-9_-]{8,15})/i);
  return m ? m[1] : undefined;
}

export async function resolvePreviewContent(previewJsUrl: string): Promise<ResolvedPreviewMetadata> {
  if (!previewJsUrl || !previewJsUrl.includes("displayads-formats.googleusercontent.com")) {
    return { cachedAt: Date.now() };
  }

  const cached = previewResolveCache.get(previewJsUrl);
  if (cached && Date.now() - cached.cachedAt < PREVIEW_CACHE_TTL_MS) {
    return cached;
  }

  const meta: ResolvedPreviewMetadata = { cachedAt: Date.now() };

  try {
    const jsBody = await fetchTextSafe(previewJsUrl, 8000);
    if (!jsBody) return meta;

    // Only examine the payload tail where previewservice.* calls live
    const tail = jsBody.length > 16000 ? jsBody.slice(-16000) : jsBody;

    // 1. Direct Image call: insertPreviewImageContent(parentId, elemId, 'https://...', width, height)
    const imgMatch = tail.match(
      /insertPreviewImageContent\([^,]+,\s*[^,]+,\s*['"]([^'"]+)['"]\s*,\s*(\d+)\s*,\s*(\d+)/
    );
    if (imgMatch) {
      meta.imageUrl = unescapeJsString(imgMatch[1]);
      meta.width = parseInt(imgMatch[2], 10);
      meta.height = parseInt(imgMatch[3], 10);
      const ytId = extractYoutubeIdFromUrl(meta.imageUrl);
      if (ytId) {
        meta.youtubeVideoId = ytId;
      }
    }

    // 2. HTML iframe URL call: insertPreviewHtmlUrl(parentId, iframeId, 'https://...', width, height, ...)
    const htmlUrlMatch = tail.match(
      /insertPreviewHtmlUrl\([^,]+,\s*[^,]+,\s*['"]([^'"]+)['"]\s*,\s*(\d+)\s*,\s*(\d+)/
    );
    if (htmlUrlMatch) {
      meta.htmlPreviewUrl = unescapeJsString(htmlUrlMatch[1]);
      if (!meta.width) meta.width = parseInt(htmlUrlMatch[2], 10);
      if (!meta.height) meta.height = parseInt(htmlUrlMatch[3], 10);
    }

    // 3. Fallback metadata dimensions: "width":300,"height":250
    if (!meta.width || !meta.height) {
      const dimMatch = tail.match(/"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/);
      if (dimMatch) {
        meta.width = parseInt(dimMatch[1], 10);
        meta.height = parseInt(dimMatch[2], 10);
      }
    }

    // 4. Direct asset URL scan inside tail (tpc.googlesyndication, lh3, ytimg)
    if (!meta.imageUrl) {
      const directImgMatch = tail.match(
        /https:\/\/(?:tpc\.googlesyndication\.com\/simgad|lh\d\.googleusercontent\.com|i\.ytimg\.com\/vi)\/[^'"\s\\)]+/i
      );
      if (directImgMatch) {
        meta.imageUrl = unescapeJsString(directImgMatch[0]);
        const ytId = extractYoutubeIdFromUrl(meta.imageUrl);
        if (ytId) meta.youtubeVideoId = ytId;
      }
    }

    // 5. Fallback MP4 link if present
    const mp4Match = tail.match(/https:\/\/[^'"\s\\)]+\.mp4[^'"\s\\)]*/i);
    if (mp4Match) {
      meta.videoUrl = unescapeJsString(mp4Match[0]);
    }
  } catch {
    // non-fatal
  }

  previewResolveCache.set(previewJsUrl, meta);
  if (previewResolveCache.size > 400) {
    const oldestKey = previewResolveCache.keys().next().value;
    if (oldestKey) previewResolveCache.delete(oldestKey);
  }
  return meta;
}

export async function getAdvertiserByDomain(domain: string): Promise<GoogleAdsAdvertiser | null> {
  const reqPayload = {
    "2": 5,
    "3": { "12": { "1": domain, "2": true } },
    "7": { "1": 1 },
  };
  const data = await rpcPost(
    "https://adstransparency.google.com/anji/_/rpc/SearchService/SearchCreatives?authuser=0",
    reqPayload
  );
  if (data?.["1"] && Array.isArray(data["1"]) && data["1"].length > 0) {
    const first = data["1"][0];
    return {
      id: first["1"],
      name: first["12"] || domain,
      domain,
    };
  }
  return null;
}

export async function searchAdvertisers(query: string, regionCode = "anywhere"): Promise<GoogleAdsAdvertiser[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  // Support direct Google Ads Transparency URL or Advertiser ID (AR...)
  const directArMatch = cleanQuery.match(/\b(AR\d{12,24})\b/i);
  if (directArMatch) {
    const advId = directArMatch[1].toUpperCase();
    const creatives = await searchCreatives(advId, { count: 1, regionCode: "anywhere" });
    return [
      {
        id: advId,
        name: creatives.creatives[0]?.advertiserName || `Anunciante ${advId.slice(-6)}`,
        adsCount: creatives.creatives.length > 0 ? undefined : 0,
      },
    ];
  }

  const data = await rpcPost(
    "https://adstransparency.google.com/anji/_/rpc/SearchService/SearchSuggestions?authuser=0",
    { "1": cleanQuery, "2": 20, "3": 20 }
  );

  const directAdvs: GoogleAdsAdvertiser[] = [];
  const seenIds = new Set<string>();
  const domainSuggestions: string[] = [];

  for (const item of Array.isArray(data?.["1"]) ? data["1"] : []) {
    if (item["1"] && item["1"]["1"] && item["1"]["2"]) {
      const advName = String(item["1"]["1"]);
      const advId = String(item["1"]["2"]);
      const country = String(item["1"]["3"] || "");
      const adsCountStr = item["1"]["4"]?.["2"]?.["2"] || item["1"]["4"]?.["2"]?.["1"] || "0";
      const adsCount = parseInt(String(adsCountStr), 10) || 0;

      if (!seenIds.has(advId)) {
        seenIds.add(advId);
        directAdvs.push({ id: advId, name: advName, country, adsCount });
      }
    } else if (item["2"] && item["2"]["1"]) {
      domainSuggestions.push(String(item["2"]["1"]));
    }
  }

  // Score and rank advertisers by selected region + ad volume
  const upperRegion = (regionCode || "").toUpperCase();
  directAdvs.sort((a, b) => {
    const aReg = a.country?.toUpperCase() === upperRegion ? 1 : 0;
    const bReg = b.country?.toUpperCase() === upperRegion ? 1 : 0;
    if (aReg !== bReg) return bReg - aReg;
    return (b.adsCount || 0) - (a.adsCount || 0);
  });

  // Resolve top 2 domain suggestions (keep after exact regional advertisers unless user searched a domain)
  const looksLikeDomain = cleanQuery.includes(".") && !cleanQuery.includes(" ");
  const domainResolved: GoogleAdsAdvertiser[] = [];
  for (const domain of domainSuggestions.slice(0, 2)) {
    try {
      const advInfo = await getAdvertiserByDomain(domain);
      if (advInfo && !seenIds.has(advInfo.id)) {
        seenIds.add(advInfo.id);
        domainResolved.push(advInfo);
      }
    } catch {}
  }

  if (directAdvs.length === 0 && domainResolved.length === 0 && looksLikeDomain) {
    const cleanDomain = cleanQuery.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const advInfo = await getAdvertiserByDomain(cleanDomain);
    if (advInfo) domainResolved.push(advInfo);
  }

  return looksLikeDomain ? [...domainResolved, ...directAdvs] : [...directAdvs, ...domainResolved];
}

export async function searchCreatives(
  advertiserId: string,
  options: {
    count?: number;
    domain?: string;
    regionCode?: string;
    formatFilter?: "ALL" | "IMAGE" | "VIDEO" | "TEXT";
  } = {}
): Promise<{ creatives: GoogleAdsCreative[]; regionFallback: boolean }> {
  const count = Math.min(options.count || 24, 60);
  const regionConfig = options.regionCode && SUPPORTED_REGIONS[options.regionCode];

  const runQuery = async (useRegion: boolean) => {
    const filterObj: Record<string, any> = {
      "13": { "1": [advertiserId] },
    };
    if (options.domain) {
      filterObj["12"] = { "1": options.domain, "2": true };
    }
    if (useRegion && regionConfig && regionConfig.regionNum > 0) {
      filterObj["8"] = [regionConfig.regionNum];
    }
    if (options.formatFilter === "TEXT") filterObj["4"] = [1];
    else if (options.formatFilter === "IMAGE") filterObj["4"] = [2];
    else if (options.formatFilter === "VIDEO") filterObj["4"] = [3];

    return rpcPost(
      "https://adstransparency.google.com/anji/_/rpc/SearchService/SearchCreatives?authuser=0",
      { "2": count, "3": filterObj, "7": { "1": 1 } }
    );
  };

  let regionFallback = false;
  let data = await runQuery(true);
  let rawItems: any[] = Array.isArray(data?.["1"]) ? data["1"] : [];

  // Automatic global fallback when region has 0 creatives for the chosen brand
  if (rawItems.length === 0 && regionConfig && regionConfig.regionNum > 0) {
    data = await runQuery(false);
    rawItems = Array.isArray(data?.["1"]) ? data["1"] : [];
    if (rawItems.length > 0) {
      regionFallback = true;
    }
  }

  const parsedBase: GoogleAdsCreative[] = rawItems.map((item) => {
    const crId = String(item["2"] || "");
    const advId = String(item["1"] || advertiserId);
    const advName = String(item["12"] || "Google Advertiser");
    const formatCode4 = Number(item["4"] || 0); // 1=TEXT, 2=IMAGE, 3=VIDEO
    const format13 = Number(item["13"] || 0);

    let format: "IMAGE" | "VIDEO" | "TEXT" = "IMAGE";
    if (formatCode4 === 1) format = "TEXT";
    else if (formatCode4 === 3 || format13 === 4 || format13 === 8 || format13 === 18 || format13 === 36) format = "VIDEO";
    else format = "IMAGE";

    let imageUrl: string | undefined;
    let previewUrl: string | undefined;
    let width: number | undefined;
    let height: number | undefined;
    let dimensions: string | undefined;

    const directHtml = item["3"]?.["3"]?.["2"];
    if (typeof directHtml === "string" && directHtml) {
      const srcMatch = directHtml.match(/src="([^"]+)"/);
      if (srcMatch) imageUrl = srcMatch[1].replace(/&amp;/g, "&");
      const wMatch = directHtml.match(/width="(\d+)"/);
      const hMatch = directHtml.match(/height="(\d+)"/);
      if (wMatch) width = parseInt(wMatch[1], 10);
      if (hMatch) height = parseInt(hMatch[1], 10);
      if (width && height) dimensions = `${width}x${height}`;
    }

    const previewJs = item["3"]?.["1"]?.["4"];
    if (typeof previewJs === "string" && previewJs) {
      previewUrl = previewJs;
    }

    let firstShown: string | undefined;
    let lastShown: string | undefined;
    if (item["6"]?.["1"]) {
      try {
        firstShown = new Date(parseInt(item["6"]["1"], 10) * 1000).toISOString();
      } catch {}
    }
    if (item["7"]?.["1"]) {
      try {
        lastShown = new Date(parseInt(item["7"]["1"], 10) * 1000).toISOString();
      } catch {}
    }

    return {
      id: crId,
      advertiserId: advId,
      advertiserName: advName,
      format,
      formatCode: formatCode4 || format13,
      imageUrl,
      previewUrl,
      transparencyUrl: `https://adstransparency.google.com/advertiser/${advId}/creative/${crId}`,
      firstShown,
      lastShown,
      width,
      height,
      dimensions,
    };
  });

  // Batch-resolve previewUrl content.js payloads in parallel (max 6 concurrent, up to top 24 items)
  const needsPreviewResolve = parsedBase.filter((c) => !c.imageUrl && c.previewUrl).slice(0, 24);
  const BATCH_SIZE = 6;
  for (let i = 0; i < needsPreviewResolve.length; i += BATCH_SIZE) {
    const batch = needsPreviewResolve.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (creative) => {
        if (!creative.previewUrl) return;
        const resolved = await resolvePreviewContent(creative.previewUrl);
        if (resolved.imageUrl) {
          creative.imageUrl = resolved.imageUrl;
          creative.resolvedFromPreview = true;
        }
        if (resolved.youtubeVideoId) {
          creative.youtubeVideoId = resolved.youtubeVideoId;
          creative.format = "VIDEO";
        }
        if (resolved.videoUrl) {
          creative.videoUrl = resolved.videoUrl;
          creative.format = "VIDEO";
        }
        if (resolved.htmlPreviewUrl) {
          creative.htmlPreviewUrl = resolved.htmlPreviewUrl;
          creative.resolvedFromPreview = true;
        }
        if (resolved.width && resolved.height) {
          creative.width = resolved.width;
          creative.height = resolved.height;
          creative.dimensions = `${resolved.width}x${resolved.height}`;
        }
      })
    );
  }

  return { creatives: parsedBase, regionFallback };
}

export async function getCreativeDetails(advertiserId: string, creativeId: string): Promise<any> {
  const data = await rpcPost(
    "https://adstransparency.google.com/anji/_/rpc/LookupService/GetCreativeById?authuser=0",
    { "1": advertiserId, "2": creativeId, "5": { "1": 1 } }
  );
  if (!data?.["1"]) return null;

  const details = data["1"];
  const formatCode = Number(details["8"] || 0);
  const format = formatCode === 1 ? "TEXT" : formatCode === 2 ? "IMAGE" : "VIDEO";

  let imageUrl: string | undefined;
  let previewUrl: string | undefined;
  let youtubeVideoId: string | undefined;
  let htmlPreviewUrl: string | undefined;

  for (const asset of Array.isArray(details["5"]) ? details["5"] : []) {
    if (asset["3"]?.["2"]) {
      const m = String(asset["3"]["2"]).match(/src="([^"]+)"/);
      if (m) imageUrl = m[1].replace(/&amp;/g, "&");
    }
    const candidateJs = asset["1"]?.["4"] || asset["2"]?.["4"];
    if (candidateJs && !previewUrl) previewUrl = candidateJs;
  }

  if (previewUrl) {
    const resolved = await resolvePreviewContent(previewUrl);
    if (!imageUrl && resolved.imageUrl) imageUrl = resolved.imageUrl;
    if (resolved.youtubeVideoId) youtubeVideoId = resolved.youtubeVideoId;
    if (resolved.htmlPreviewUrl) htmlPreviewUrl = resolved.htmlPreviewUrl;
  }

  let lastShownDate = "";
  if (details["4"]?.["1"]) {
    try {
      lastShownDate = new Date(parseInt(details["4"]["1"], 10) * 1000).toISOString();
    } catch {}
  }

  return {
    creativeId,
    advertiserId,
    advertiserName: details["22"]?.["1"] || "",
    format,
    formatCode,
    imageUrl,
    youtubeVideoId,
    htmlPreviewUrl,
    mediaUrl: imageUrl || previewUrl,
    lastShownDate,
    transparencyUrl: `https://adstransparency.google.com/advertiser/${advertiserId}/creative/${creativeId}`,
  };
}

function buildRenderPreviewHtml(previewUrl: string): string {
  const htmlParentId = "fletch-render-preview-" + crypto.randomBytes(4).toString("hex");
  let targetJsUrl = previewUrl;
  if (targetJsUrl.includes("htmlParentId=")) {
    targetJsUrl = targetJsUrl.replace(/htmlParentId=[^&]+/, `htmlParentId=${htmlParentId}`);
  } else {
    targetJsUrl += `${targetJsUrl.includes("?") ? "&" : "?"}htmlParentId=${htmlParentId}`;
  }
  const safeUrl = targetJsUrl.replace(/"/g, "%22");
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%;
      display: flex; align-items: center; justify-content: center;
      background: #0d0f12; overflow: hidden;
    }
    #${htmlParentId} { display: flex; align-items: center; justify-content: center; }
  </style>
</head>
<body>
  <div id="${htmlParentId}"></div>
  <script src="${safeUrl}"></script>
</body>
</html>`;
}

export interface GoogleAdsRoutesDeps {
  app: express.Express;
  db: PlayoutDatabase;
  port: number;
  dataDir: string;
  overlayMediaDir: string;
  capturePreviewPng: (url: string, width?: number, height?: number) => Promise<Buffer | null>;
}

export function registerGoogleAdsRoutes(deps: GoogleAdsRoutesDeps) {
  const { app, db, port, dataDir, overlayMediaDir, capturePreviewPng } = deps;
  const commercialsDir = path.join(dataDir, "commercials");
  if (!fs.existsSync(commercialsDir)) fs.mkdirSync(commercialsDir, { recursive: true });

  app.get("/api/ads-transparency/regions", (_req, res) => {
    res.json(Object.values(SUPPORTED_REGIONS));
  });

  app.get("/api/ads-transparency/search", async (req, res) => {
    const q = String(req.query.q || "").trim();
    const region = String(req.query.region || "anywhere").trim();
    if (!q) {
      res.status(400).json({ error: "Termo de busca (q) é obrigatório." });
      return;
    }
    try {
      const advertisers = await searchAdvertisers(q, region);
      res.json(advertisers);
    } catch (err: any) {
      res.status(500).json({ error: `Erro na busca do Google Ads: ${err.message}` });
    }
  });

  app.get("/api/ads-transparency/creatives", async (req, res) => {
    const advertiserId = String(req.query.advertiserId || "").trim();
    const domain = String(req.query.domain || "").trim();
    const region = String(req.query.region || "anywhere").trim();
    const formatFilter = (req.query.format as any) || "ALL";
    const count = parseInt(String(req.query.count || "24"), 10) || 24;

    if (!advertiserId && !domain) {
      res.status(400).json({ error: "advertiserId ou domain é obrigatório." });
      return;
    }

    try {
      const result = await searchCreatives(advertiserId, {
        domain: domain || undefined,
        regionCode: region,
        formatFilter,
        count,
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: `Erro ao obter anúncios: ${err.message}` });
    }
  });

  app.get("/api/ads-transparency/creative-detail", async (req, res) => {
    const advertiserId = String(req.query.advertiserId || "").trim();
    const creativeId = String(req.query.creativeId || "").trim();
    if (!advertiserId || !creativeId) {
      res.status(400).json({ error: "advertiserId e creativeId são obrigatórios." });
      return;
    }
    try {
      const details = await getCreativeDetails(advertiserId, creativeId);
      if (!details) {
        res.status(404).json({ error: "Detalhes do anúncio não encontrados." });
        return;
      }
      res.json(details);
    } catch (err: any) {
      res.status(500).json({ error: `Erro ao obter detalhes: ${err.message}` });
    }
  });

  app.get("/api/ads-transparency/render-preview", (req, res) => {
    const previewUrl = String(req.query.previewUrl || "");
    if (!previewUrl) {
      res.status(400).send("previewUrl é obrigatório.");
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(buildRenderPreviewHtml(previewUrl));
  });

  // Resolves any creative (direct image, YouTube preview, or HTML preview) into a real local image file
  async function materializeCreativeImage(params: {
    creativeId?: string;
    imageUrl?: string;
    previewUrl?: string;
    destDir: string;
    filePrefix: string;
  }): Promise<{ localPath: string; fileName: string } | null> {
    const safeId = (params.creativeId || String(Date.now())).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    let resolvedImage = params.imageUrl;

    if (!resolvedImage && params.previewUrl) {
      if (params.previewUrl.includes("displayads-formats.googleusercontent.com")) {
        const meta = await resolvePreviewContent(params.previewUrl);
        resolvedImage = meta.imageUrl;
      } else if (/\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(params.previewUrl)) {
        resolvedImage = params.previewUrl;
      }
    }

    if (resolvedImage) {
      const extGuess = /\.png(\?|$)/i.test(resolvedImage)
        ? ".png"
        : /\.webp(\?|$)/i.test(resolvedImage)
          ? ".webp"
          : ".jpg";
      const fileName = `${params.filePrefix}_${safeId}_${Date.now()}${extGuess}`;
      const localPath = path.join(params.destDir, fileName);
      const ok = await downloadBinarySafe(resolvedImage, localPath);
      if (ok) return { localPath, fileName };
    }

    // Fallback: screenshot rendered preview via native Chromium/Edge CDP
    if (params.previewUrl) {
      const renderUrl = `http://127.0.0.1:${port}/api/ads-transparency/render-preview?previewUrl=${encodeURIComponent(
        params.previewUrl
      )}`;
      const png = await capturePreviewPng(renderUrl, 1280, 720);
      if (png && png.length > 500) {
        const fileName = `${params.filePrefix}_${safeId}_${Date.now()}.png`;
        const localPath = path.join(params.destDir, fileName);
        fs.writeFileSync(localPath, png);
        return { localPath, fileName };
      }
    }

    return null;
  }

  app.post("/api/ads-transparency/import-commercial", async (req, res) => {
    const { creativeId, advertiserName, title, imageUrl, previewUrl, youtubeVideoId, duration, weight } = req.body || {};
    if (!imageUrl && !previewUrl && !youtubeVideoId) {
      res.status(400).json({ error: "Criativo sem mídia válida para importação." });
      return;
    }

    const durSeconds = Math.max(5, Math.min(180, Number(duration) || 15));
    const safeId = String(creativeId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);

    try {
      let localMediaPath = "";
      let webMediaUrl = "";

      // 1. If YouTube video ad and yt-dlp is installed on the host, download real MP4 commercial
      if (youtubeVideoId) {
        const ytOut = path.join(commercialsDir, `gads_${safeId}_${Date.now()}.mp4`);
        const ytUrl = `https://www.youtube.com/watch?v=${youtubeVideoId}`;
        try {
          const check = spawnSync("yt-dlp", ["--version"], { encoding: "utf8", timeout: 2000 });
          if (check.status === 0) {
            await execFileAsync(
              "yt-dlp",
              ["-f", "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best", "--merge-output-format", "mp4", "-o", ytOut, ytUrl],
              { timeout: 45000 }
            );
            if (fs.existsSync(ytOut) && fs.statSync(ytOut).size > 5000) {
              localMediaPath = ytOut;
            }
          }
        } catch {
          // fallback cleanly to image -> MP4 render below
        }
      }

      // 2. Otherwise materialize real image/screenshot and render a clean playable 1280x720 MP4 commercial via FFmpeg
      if (!localMediaPath) {
        const imgAsset = await materializeCreativeImage({
          creativeId,
          imageUrl: imageUrl || (youtubeVideoId ? `https://i.ytimg.com/vi/${youtubeVideoId}/hqdefault.jpg` : undefined),
          previewUrl,
          destDir: commercialsDir,
          filePrefix: "gads_src",
        });

        if (!imgAsset) {
          res.status(422).json({ error: "Não foi possível capturar a imagem ou vídeo real deste anúncio." });
          return;
        }

        const mp4Path = path.join(commercialsDir, `gads_${safeId}_${Date.now()}.mp4`);
        const ffRes = spawnSync(
          "ffmpeg",
          [
            "-y",
            "-loop",
            "1",
            "-i",
            imgAsset.localPath,
            "-f",
            "lavfi",
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=44100",
            "-t",
            String(durSeconds),
            "-vf",
            "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=#0d0f12,format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-r",
            "30",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            mp4Path,
          ],
          { encoding: "utf8", timeout: 45000 }
        );

        try {
          fs.unlinkSync(imgAsset.localPath);
        } catch {}

        if (ffRes.status === 0 && fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 2000) {
          localMediaPath = mp4Path;
        } else {
          res.status(500).json({ error: "FFmpeg não conseguiu gerar o comercial .mp4 a partir do anúncio." });
          return;
        }
      }

      webMediaUrl = `/api/media/stream-local?path=${encodeURIComponent(localMediaPath)}`;

      const assetTitle = title || `[Comercial] ${advertiserName || "Anúncio"}`;
      const newAsset: Asset = {
        id: "a-" + crypto.randomBytes(4).toString("hex"),
        title: assetTitle,
        type: AssetType.COMERCIAL,
        url: webMediaUrl,
        duration: durSeconds,
        weight: Math.max(1, Math.min(10, Number(weight) || 5)),
        activeHoursStart: 0,
        activeHoursEnd: 23,
        lastPlayed: 0,
        createdAt: Date.now(),
      };

      db.addAsset(newAsset);
      res.status(201).json({ success: true, asset: newAsset, localPath: localMediaPath });
    } catch (err: any) {
      res.status(500).json({ error: `Erro ao importar comercial: ${err.message}` });
    }
  });

  app.post("/api/ads-transparency/import-overlay", async (req, res) => {
    const { creativeId, advertiserName, title, imageUrl, previewUrl, position } = req.body || {};
    if (!imageUrl && !previewUrl) {
      res.status(400).json({ error: "Criativo sem mídia válida para banner." });
      return;
    }

    try {
      const materialized = await materializeCreativeImage({
        creativeId,
        imageUrl,
        previewUrl,
        destDir: overlayMediaDir,
        filePrefix: "gads_banner",
      });

      if (!materialized) {
        res.status(422).json({ error: "Não foi possível salvar a arte real do anúncio." });
        return;
      }

      const pos =
        position === "top-left" || position === "top-right" || position === "bottom-left" || position === "bottom-right"
          ? position
          : "bottom-right";

      const overlayTitle = title || `Patrocínio · ${advertiserName || "Anunciante"}`;
      const newOverlay = {
        id: "o-" + crypto.randomBytes(4).toString("hex"),
        name: overlayTitle,
        code: "",
        active: true,
        zIndex: 15,
        createdAt: Date.now(),
        overlayType: "media" as const,
        mediaUrl: `/overlay-media/${materialized.fileName}`,
        burnInFfmpeg: true,
        position: pos as "top-left" | "top-right" | "bottom-left" | "bottom-right",
        scale: 0.75,
        opacity: 1,
        lottieTrigger: "always" as const,
        htmlFilePath: "",
        targetCategories: [],
      };

      db.addCustomOverlay(newOverlay);
      res.status(201).json({ success: true, overlay: newOverlay });
    } catch (err: any) {
      res.status(500).json({ error: `Erro ao criar overlay: ${err.message}` });
    }
  });
}
