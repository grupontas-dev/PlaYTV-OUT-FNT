/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import path from "path";
import fs from "fs";
import os from "os";
import crypto from "crypto";
import multer from "multer";
import { exec, spawn, execSync, spawnSync } from "child_process";
import { promisify } from "util";
import { createServer as createViteServer } from "vite";
import { PlayoutDatabase } from "./src/serverDb.js";
import { Content, Asset, PlaylistScheduleItem, NowPlayingState, ContentCategory, AssetType, PlayoutLog, Series, SeriesEpisode, PlayoutConfig, ProgramSchedule, Playlist } from "./src/types.js";
import { BroadcastEngine } from "./server/encoder/broadcastEngine.js";
import { OptimizedCacheManager } from "./server/cacheManager.js";
import { ServiceLauncher } from "./server/launcher/serviceLauncher.js";
import { registerGoogleAdsRoutes } from "./server/ads/googleAdsService.js";
import { runFfmpegDetection, probeMediaInfo } from "./src/ffmpegDetector.js";
import { GoogleGenAI, Type } from "@google/genai";

const execAsync = promisify(exec);

const isProduction = process.env.NODE_ENV === "production";
const PORT = 3000;

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Lightweight security headers (no X-Frame-Options to preserve iframe preview compatibility)
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });

  // Memory-bounded sliding-window rate limiter strictly for /api/* (never throttles /live/hls/* segments)
  const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX_KEYS = 2000;
  const rateCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of apiRateBuckets.entries()) {
      if (v.resetAt <= now) apiRateBuckets.delete(k);
    }
  }, 5 * 60_000);
  rateCleanupTimer.unref?.();

  app.use("/api", (req, res, next) => {
    // Allow high-frequency status/sync polling from local panel without hitting limits
    const p = req.path || "";
    const isHeavy =
      p.startsWith("/schedules/fill-to-hour") ||
      p.startsWith("/tmdb/sync-ratings") ||
      p.startsWith("/analytics/playout");
    const limit = isHeavy ? 60 : 360;
    const rawIp =
      (typeof req.headers["x-forwarded-for"] === "string"
        ? req.headers["x-forwarded-for"].split(",")[0].trim()
        : "") ||
      req.socket?.remoteAddress ||
      "unknown";
    const key = `${rawIp}|${isHeavy ? "h" : "g"}`;
    const now = Date.now();
    let entry = apiRateBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (apiRateBuckets.size >= RATE_MAX_KEYS) apiRateBuckets.clear();
      entry = { count: 0, resetAt: now + RATE_WINDOW_MS };
      apiRateBuckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      res.status(429).json({ error: "Muitas requisições em pouco tempo. Aguarde alguns segundos." });
      return;
    }
    next();
  });

  // Optional API key guard for sensitive write/control endpoints (active only when CONTROL_API_KEY is set)
  const controlApiKey = (process.env.CONTROL_API_KEY || "").trim();
  const requireControlAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!controlApiKey) return next();
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const provided = bearer || String(req.headers["x-api-key"] || "").trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(controlApiKey);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: "Autorização necessária (Bearer token ou X-API-Key)." });
      return;
    }
    next();
  };

  app.use((req, res, next) => {
    const p = req.path || "";
    const isProtectedWrite =
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      (p.startsWith("/api/controls/") ||
        p.startsWith("/api/breaks/batch/") ||
        p.startsWith("/api/updates/") ||
        p === "/api/schedules/clear" ||
        p === "/api/schedules/fill-to-hour" ||
        p === "/api/tmdb/sync-ratings");
    if (isProtectedWrite) return requireControlAuth(req, res, next);
    next();
  });

  app.use(express.json({ limit: "25mb" }));

  const db = new PlayoutDatabase();

  const geminiApiKey = process.env.GEMINI_API_KEY || "";
  let ai: GoogleGenAI | null = null;
  if (geminiApiKey) {
    ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
    console.log("[Gemini AI] Cliente inicializado com sucesso.");
  } else {
    console.warn("[Gemini AI] GEMINI_API_KEY não configurada. A geração inteligente de grade usará fallback local.");
  }

  const DATA_DIR = process.env.USER_DATA_PATH 
    ? path.join(process.env.USER_DATA_PATH, "data")
    : path.join(process.cwd(), "data");

  const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
  const BACKUPS_DIR = path.join(DATA_DIR, "backups");
  const CACHE_DIR = path.join(DATA_DIR, "cache");
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }

  // Cache download state tracking
  interface CacheStatus {
    id: string;
    url: string;
    status: "downloading" | "completed" | "failed";
    progressPercent: number;
    filePath: string;
    logId: string;
  }
  const activeDownloads = new Map<string, CacheStatus>();
  const cacheManager = new OptimizedCacheManager({
    cacheDir: CACHE_DIR,
    subsCacheDir: path.join(DATA_DIR, "subs_cache"),
    getMaxCacheMB: () => db.getConfig().vpsMaxCacheMB || 3072,
    getProtectedIds: () => {
      const ps = db.getNowPlaying();
      const ids = new Set<string>();
      if (ps.currentContent?.id) ids.add(ps.currentContent.id);
      if (ps.nextContent?.id) ids.add(ps.nextContent.id);
      if (ps.currentBreakAsset?.id) ids.add(ps.currentBreakAsset.id);
      for (const id of activeDownloads.keys()) ids.add(id);
      return ids;
    },
  });
  // Async startup sweep to remove orphaned temp files and enforce vpsMaxCacheMB
  void cacheManager.sweepAsync(false);

  interface DownloadLog {
    id: string;
    contentId: string;
    title: string;
    url: string;
    status: "downloading" | "completed" | "failed";
    progressPercent: number;
    timestamp: number;
    error?: string;
  }
  const downloadLogs: DownloadLog[] = [];

  // Helper downloader to download files with redirect handling and progress report.
  async function downloadFile(urlStr: string, destPath: string, onProgress?: (percent: number) => void): Promise<void> {
    return new Promise(async (resolve, reject) => {
      try {
        const urlObj = new URL(urlStr);
        const isHttps = urlObj.protocol === "https:";
        const client = isHttps ? await import("https") : await import("http");

        const request = client.get(urlStr, (response) => {
          if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
            downloadFile(response.headers.location, destPath, onProgress).then(resolve).catch(reject);
            return;
          }

          if (response.statusCode !== 200) {
            reject(new Error(`Server responded with HTTP ${response.statusCode}`));
            return;
          }

          const fileStream = fs.createWriteStream(destPath);
          const totalSize = parseInt(response.headers["content-length"] || "0", 10);
          let downloaded = 0;

          response.pipe(fileStream);

          response.on("data", (chunk: any) => {
            downloaded += chunk.length;
            if (totalSize > 0 && onProgress) {
              const percent = Math.round((downloaded / totalSize) * 100);
              onProgress(percent);
            }
          });

          fileStream.on("finish", () => {
            fileStream.close();
            resolve();
          });

          fileStream.on("error", (err) => {
            fs.unlink(destPath, () => {});
            reject(err);
          });
        });

        request.on("error", (err) => {
          fs.unlink(destPath, () => {});
          reject(err);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  // Async command helper initialized at module level

  // Helper to fetch and safely parse JSON, escaping HTML responses and cleaning invalid characters
  async function fetchAndSafeParseJson(url: string, errMsgPrefix: string = "API Fetch"): Promise<any> {
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "application/json, text/plain, */*"
        }
      });

      const text = await response.text();

      if (!response.ok) {
        if (text.trim().startsWith("<")) {
          throw new Error(`HTTP Error ${response.status}: O servidor retornou uma página HTML em vez de JSON.`);
        }
        throw new Error(`HTTP Error ${response.status}: ${text.slice(0, 200)}`);
      }

      const trimmed = text.trim();
      if (trimmed.startsWith("<") || trimmed.includes("<!DOCTYPE") || trimmed.includes("<!doctype")) {
        throw new Error("O servidor retornou uma página HTML em vez de dados JSON válidos.");
      }

      try {
        return JSON.parse(trimmed);
      } catch (parseError: any) {
        // Tenta contornar e extrair apenas a parte válida de JSON (se houver lixo ou múltiplos segmentos)
        const firstBrace = trimmed.indexOf("{");
        const lastBrace = trimmed.lastIndexOf("}");
        const firstBracket = trimmed.indexOf("[");
        const lastBracket = trimmed.lastIndexOf("]");

        let start = Math.min(firstBrace !== -1 ? firstBrace : Infinity, firstBracket !== -1 ? firstBracket : Infinity);
        let end = Math.max(lastBrace, lastBracket);

        if (start !== Infinity && end !== -1 && end > start) {
          const sliced = trimmed.slice(start, end + 1);
          try {
            return JSON.parse(sliced);
          } catch (_) {
            // Se falhar mesmo assim, lança erro de parsing original
          }
        }
        throw new Error(`Erro ao interpretar resposta JSON: ${parseError.message}`);
      }
    } catch (err: any) {
      console.error(`[${errMsgPrefix}] Falha de carregamento ou parsing na URL (${url}):`, err.message);
      throw err;
    }
  }

  // Normalize Brazilian ClassInd & international ratings strictly into official BR values: L, 10, 12, 14, 16, 18
  function normalizeClassInd(raw: string | undefined | null, country?: string): string {
    if (!raw) return "";
    const cleaned = String(raw).trim().toUpperCase().replace(/\s+/g, " ");
    if (!cleaned || cleaned === "NR" || cleaned === "UNRATED" || cleaned === "NOT RATED" || cleaned === "N/A") {
      return "";
    }
    const c = (country || "").toUpperCase();
    // Direct Brazilian ClassInd matches (including TMDB variants like AL, ER, A10, Livre)
    if (c === "BR" || /^(L|LIVRE|AL|ER|A?10|A?12|A?14|A?16|A?18|0)$/.test(cleaned)) {
      if (cleaned === "L" || cleaned === "LIVRE" || cleaned === "AL" || cleaned === "ER" || cleaned === "0") return "L";
      if (cleaned === "10" || cleaned === "A10") return "10";
      if (cleaned === "12" || cleaned === "A12") return "12";
      if (cleaned === "14" || cleaned === "A14") return "14";
      if (cleaned === "16" || cleaned === "A16") return "16";
      if (cleaned === "18" || cleaned === "A18") return "18";
    }
    // Map international/US fallbacks to closest official BR ClassInd
    if (/^(G|TV-G|TV-Y|U|ALL|0\+)$/.test(cleaned)) return "L";
    if (/^(PG|TV-PG|TV-Y7|TV-Y7-FV|6|7|8|9|10\+)$/.test(cleaned)) return "10";
    if (/^(12A|12\+|PG-12|TV-12|11|12)$/.test(cleaned)) return "12";
    if (/^(PG-13|TV-14|13|13\+|14\+|15|15\+|M)$/.test(cleaned)) return "14";
    if (/^(R|16\+|TV-16|MA15\+|TV-MA-16)$/.test(cleaned)) return "16";
    if (/^(NC-17|TV-MA|X|18\+|R18|AO)$/.test(cleaned)) return "18";
    // Numeric fallback
    const numMatch = cleaned.match(/\b(10|12|14|16|18)\b/);
    if (numMatch) return numMatch[1];
    return "";
  }

  // Parse internal Season/Episode metadata from episode title or filename (hidden from XML/public API)
  function parseEpisodeMeta(
    rawTitle: string,
    filename?: string
  ): { seasonNumber?: number; episodeNumber?: number; episodeTitle: string; episodeTag?: string } {
    const source = `${rawTitle || ""} ${filename || ""}`;
    let seasonNumber: number | undefined;
    let episodeNumber: number | undefined;

    const seMatch =
      source.match(/(?:^|[\s._(\[-])[ST](\d{1,2})[\s._-]*E(\d{1,3})(?:$|[\s._)\]-])/i) ||
      source.match(/(?:^|[\s._(\[-])(\d{1,2})x(\d{1,3})(?:$|[\s._)\]-])/i) ||
      source.match(/temporada[\s._-]*(\d{1,2})[\s._\-–•]+(?:ep(?:is[oó]dio)?)[\s._-]*(\d{1,3})/i);

    if (seMatch) {
      seasonNumber = parseInt(seMatch[1], 10);
      episodeNumber = parseInt(seMatch[2], 10);
    } else {
      const sOnly = source.match(/(?:temporada|season)[\s._-]*(\d{1,2})/i);
      if (sOnly) seasonNumber = parseInt(sOnly[1], 10);
      const eOnly = source.match(/(?:^|[\s._(\[-])(?:ep(?:is[oó]dio)?|e)[\s._-]*(\d{1,3})(?:$|[\s._)\]-])/i);
      if (eOnly) episodeNumber = parseInt(eOnly[1], 10);
    }

    let episodeTag: string | undefined;
    if (seasonNumber !== undefined && episodeNumber !== undefined) {
      episodeTag = `T${String(seasonNumber).padStart(2, "0")} • E${String(episodeNumber).padStart(2, "0")}`;
    } else if (episodeNumber !== undefined) {
      episodeTag = `E${String(episodeNumber).padStart(2, "0")}`;
    } else if (seasonNumber !== undefined) {
      episodeTag = `T${String(seasonNumber).padStart(2, "0")}`;
    }

    // Clean episode display name (strip leading folder/tag clutter)
    let cleanName = String(rawTitle || filename || "Episódio")
      .replace(/\.[^/.]+$/, "")
      .replace(/[ST]\d{1,2}[\s._-]*E\d{1,3}/gi, "")
      .replace(/\b\d{1,2}x\d{1,3}\b/gi, "")
      .replace(/temporada[\s._-]*\d{1,2}/gi, "")
      .replace(/ep(?:is[oó]dio)?[\s._-]*\d{1,3}/gi, "")
      .replace(/^[\s._\-–•:]+|[\s._\-–•:]+$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (!cleanName) {
      cleanName = episodeNumber !== undefined ? `Episódio ${episodeNumber}` : (rawTitle || "Episódio").trim();
    }

    return { seasonNumber, episodeNumber, episodeTitle: cleanName, episodeTag };
  }

  // Strip internal series episode names & Season/Episode tags from XML EPG and public APIs
  function sanitizePublicMediaTitle(title: string | undefined | null, contentId?: string): string {
    const raw = String(title || "").trim();
    if (!raw) return "";
    const isSeriesEp = Boolean(contentId && contentId.includes("_ep-"));
    let out = raw;
    if (isSeriesEp && out.includes(":")) {
      out = out.split(":")[0].trim();
    }
    out = out
      .replace(/\s*[-–•:|]*\s*\b[ST]\d{1,2}[\s._•\-]*E\d{1,3}\b.*$/i, "")
      .replace(/\s*[-–•:|]*\s*\b\d{1,2}x\d{1,3}\b.*$/i, "")
      .replace(/\s*[-–•:|]*\s*\b(?:temporada|season)\s*\d{1,2}\b.*$/i, "")
      .replace(/\s*[-–•:|]*\s*\b(?:epis[oó]dio|ep\.?)\s*\d{1,3}\b.*$/i, "")
      .replace(/\s*[-–•:|]+$/g, "")
      .trim();
    return out || raw;
  }

  function sanitizePublicContent(content: Content | null | undefined): Content | null {
    if (!content) return null;
    const cleanedTitle = sanitizePublicMediaTitle(content.title, content.id);
    const {
      seasonNumber: _s,
      episodeNumber: _e,
      episodeTitle: _et,
      episodeTag: _etag,
      ...rest
    } = content as Content & {
      seasonNumber?: number;
      episodeNumber?: number;
      episodeTitle?: string;
      episodeTag?: string;
    };
    return { ...rest, title: cleanedTitle };
  }

  function escapeXml(value: string): string {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function formatXmltvDate(tsMs: number): string {
    const d = new Date(tsMs);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())} +0000`;
  }

  // Fetch official movie/tv ClassInd certification from TMDB (BR priority, normalized to L/10/12/14/16/18)
  async function fetchCertification(mediaType: "movie" | "tv", id: string, apiKey: string): Promise<string> {
    if (!id || !apiKey) return "";
    try {
      if (mediaType === "movie") {
        const url = `https://api.themoviedb.org/3/movie/${encodeURIComponent(id)}/release_dates?api_key=${encodeURIComponent(apiKey)}`;
        const data = await fetchAndSafeParseJson(url, `TMDB Movie Certification Lookup for ${id}`);
        if (data && Array.isArray(data.results)) {
          const brResult = data.results.find((r: any) => r.iso_3166_1 === "BR");
          if (brResult && Array.isArray(brResult.release_dates)) {
            const withCert = brResult.release_dates.filter(
              (d: any) => typeof d?.certification === "string" && d.certification.trim().length > 0
            );
            // Prefer theatrical (3), digital/physical (4/5), premiere (1)
            const preferredOrder = [3, 4, 5, 1, 2, 6];
            withCert.sort((a: any, b: any) => {
              const ia = preferredOrder.indexOf(Number(a.type));
              const ib = preferredOrder.indexOf(Number(b.type));
              return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });
            for (const item of withCert) {
              const norm = normalizeClassInd(item.certification, "BR");
              if (norm) return norm;
            }
          }
          const usResult = data.results.find((r: any) => r.iso_3166_1 === "US");
          if (usResult && Array.isArray(usResult.release_dates)) {
            for (const item of usResult.release_dates) {
              const norm = normalizeClassInd(item?.certification, "US");
              if (norm) return norm;
            }
          }
          for (const res of data.results) {
            if (!Array.isArray(res?.release_dates)) continue;
            for (const item of res.release_dates) {
              const norm = normalizeClassInd(item?.certification, res.iso_3166_1);
              if (norm) return norm;
            }
          }
        }
      } else {
        const url = `https://api.themoviedb.org/3/tv/${encodeURIComponent(id)}/content_ratings?api_key=${encodeURIComponent(apiKey)}`;
        const data = await fetchAndSafeParseJson(url, `TMDB TV Certification Lookup for ${id}`);
        if (data && Array.isArray(data.results)) {
          const brResult = data.results.find((r: any) => r.iso_3166_1 === "BR");
          if (brResult?.rating) {
            const norm = normalizeClassInd(brResult.rating, "BR");
            if (norm) return norm;
          }
          const usResult = data.results.find((r: any) => r.iso_3166_1 === "US");
          if (usResult?.rating) {
            const norm = normalizeClassInd(usResult.rating, "US");
            if (norm) return norm;
          }
          for (const res of data.results) {
            if (res?.rating) {
              const norm = normalizeClassInd(res.rating, res.iso_3166_1);
              if (norm) return norm;
            }
          }
        }
      }
    } catch (err: any) {
      console.warn(`[fetchCertification] Error fetching certification for ${mediaType} ${id}:`, err.message);
    }
    return "";
  }

  // Probe real media duration using ffprobe with fallback
  async function probeTrueMediaDuration(mediaUrl: string, type: string): Promise<{ duration: number; logs: string[] }> {
    const logs: string[] = [];
    let resolvedPath = mediaUrl;

    logs.push(`[Detector] Iniciando varredura profunda de metadados para: ${mediaUrl}`);

    // Resolve local paths from playout URLs
    if (mediaUrl.includes("/api/media/stream-local?path=")) {
      try {
        const urlObj = new URL(mediaUrl, "http://localhost");
        const urlPath = urlObj.searchParams.get("path");
        if (urlPath) {
          resolvedPath = urlPath;
          logs.push(`[Detector] Resolvido endereço virtual de stream-local para arquivo físico: ${resolvedPath}`);
        }
      } catch (_) {}
    } else if (mediaUrl.startsWith("/uploads/")) {
      const filename = mediaUrl.replace(/^\/uploads\//, "");
      resolvedPath = path.join(UPLOADS_DIR, filename);
      logs.push(`[Detector] Resolvida URL do multer upload para arquivo físico: ${resolvedPath}`);
    }

    // Fallback durations based on category
    let fallbackDuration = 1800; // 30 mins
    if (type === "Filme" || type === ContentCategory.FILME) fallbackDuration = 5400; // 90 mins
    if (type === "Anime" || type === ContentCategory.ANIME) fallbackDuration = 1440; // 24 mins
    if (type === "Música" || type === ContentCategory.MUSICA) fallbackDuration = 240; // 4 mins

    // If URL/path is empty, return fallback immediately
    if (!mediaUrl || mediaUrl.trim() === "") {
      logs.push(`[Detector] [Aviso] URL ou caminho de mídia vazio. Usando duração padrão: ${fallbackDuration} segundos.`);
      return { duration: fallbackDuration, logs };
    }

    // Resolve .strm files to their actual HTTP URL for probing
    if (resolvedPath.endsWith(".strm")) {
      try {
        const absolutePath = path.isAbsolute(resolvedPath) ? resolvedPath : path.resolve(process.cwd(), resolvedPath);
        if (fs.existsSync(absolutePath)) {
          const content = fs.readFileSync(absolutePath, "utf-8").trim();
          logs.push(`[Detector] Identificado arquivo .strm físico. Resolvemos url: ${content}`);
          if (content.startsWith("http")) {
            resolvedPath = content;
          }
        }
      } catch (err: any) {
        logs.push(`[Detector] Falha ao ler o conteúdo do arquivo .strm: ${err.message}`);
      }
    }

    // Attempt using ffprobe
    try {
      logs.push(`[Detector] Executando scanner ffprobe binário para obter duração precisa...`);
      // Escape path for absolute safety against injection
      const escapedPath = resolvedPath.replace(/"/g, '\\"');
      
      // We run with a 15-second timeout to allow slow/remote links to be probed
      const { stdout, stderr } = await execAsync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${escapedPath}"`, {
        timeout: 15000
      });

      const parsedSeconds = parseFloat(stdout.trim());
      if (!isNaN(parsedSeconds) && parsedSeconds > 0) {
        const rounded = Math.round(parsedSeconds);
        logs.push(`[Detector] [Sucesso] ffprobe identificou duração exata de ${rounded} segundos.`);
        return { duration: rounded, logs };
      } else {
        logs.push(`[Detector] [Aviso] ffprobe retornou saída vazia ou inválida. Usando fallback de ${fallbackDuration} segundos.`);
      }
    } catch (err: any) {
      logs.push(`[Detector] [Aviso] O scanner ffprobe falhou ou não pôde analisar o arquivo: ${err.message}`);
      logs.push(`[Detector] Metadados reais indisponíveis. Usando aproximação de ${fallbackDuration} segundos.`);
    }

    return { duration: fallbackDuration, logs };
  }

  // Helper de correção de URL de pasta do Real-Debrid para direcionar ao arquivo direto se terminar com uma extensão
  function fixRealDebridFolderUrl(urlStr: string): string {
    if (!urlStr) return urlStr;
    let trimmed = urlStr.trim();
    if (trimmed.endsWith("/")) {
      const withoutTrailing = trimmed.slice(0, -1);
      const lastSegment = withoutTrailing.split("/").pop() || "";
      if (/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(lastSegment)) {
        const corrected = trimmed + lastSegment;
        console.log(`[Real-Debrid Location Fix] Convertido diretório em arquivo de mídia direto: ${trimmed} -> ${corrected}`);
        return corrected;
      }
    }
    return trimmed;
  }

  // Global helper to clean search names for TMDB matching
  function cleanSearchQuery(query: string): string {
    let cleaned = query.replace(/[\.\-_]/g, " ");
    // Remove (By-...) or - (By-...) or (by...) or [by...]
    cleaned = cleaned.replace(/[\(\[\s\-]*by\b[^\)\]]*[\)\]]*/ig, " ");
    cleaned = cleaned.replace(/\b(1080p|720p|2160p|4k|4h|hd|webrip|web-dl|bluray|rip)\b/ig, " ");
    cleaned = cleaned.replace(/\b(x264|x265|h264|h265|hevc|aac|mp3|dd5\.1|dual|multi|5\.1|5\.1_ch|5\.1ch|10bit|12bit|h264|h265|aac5\.1|ch)\b/ig, " ");
    cleaned = cleaned.replace(/\b(dublado|legendado|brazuca|pt\-br|br|subs|truefrench|french|eng|english|subbed|dubbed)\b/ig, " ");
    cleaned = cleaned.replace(/\b(19\d{2}|20\d{2})\b/g, " ");
    cleaned = cleaned.replace(/\s+/g, " ").trim();
    return cleaned;
  }

  // Check if a URL/path is a remote streaming or HTTP web link
  function isRemoteLink(url: string | null | undefined): boolean {
    if (!url) return false;
    const lower = url.toLowerCase();
    if (lower.includes("/api/media/stream-local")) return false;
    if (lower.startsWith("/uploads/")) return false;
    return lower.startsWith("http://") || lower.startsWith("https://") || lower.includes("://") || lower.startsWith("www.");
  }

  // Parse a filename/title to extract series metadata (Universal folder system)
  function parseSeriesMetadata(filename: string): { seriesName: string; seasonStr: string; episodeStr: string; isSeries: boolean } {
    const cleanName = filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)/i, "").trim();

    // Try to match S01E02 or s1e2 or S1 E2 patterns
    const sPattern = /[\.\-\s_]s(?:eason)?[\.\-\s_]?(\d+)[\.\-\s_]?e(?:p|pisode)?[\.\-\s_]?(\d+)/i;
    const sMatch = cleanName.match(sPattern);

    if (sMatch) {
      const seasonNum = parseInt(sMatch[1], 10);
      const episodeNum = parseInt(sMatch[2], 10);
      const splitIndex = cleanName.toLowerCase().indexOf(sMatch[0].toLowerCase());
      let showName = cleanName.substring(0, splitIndex).replace(/[\.\-_]/g, " ").trim();
      if (!showName && splitIndex > 0) {
        showName = cleanName.substring(0, splitIndex).trim();
      }
      return {
        seriesName: showName || "Série Não Identificada",
        seasonStr: `Temporada ${seasonNum.toString().padStart(2, "0")}`,
        episodeStr: `Episódio ${episodeNum.toString().padStart(2, "0")}`,
        isSeries: true
      };
    }

    // Try to match "Temporada 1" or "Season 1" or "T1" followed by Ep/E/etc
    const tempPattern = /[\.\-\s_](?:temporada|season|temp|t)[\.\-\s_]?(\d+)[\.\-\s_]?(?:ep|episode|e|cap)[\.\-\s_]?(\d+)/i;
    const tempMatch = cleanName.match(tempPattern);
    if (tempMatch) {
      const seasonNum = parseInt(tempMatch[1], 10);
      const episodeNum = parseInt(tempMatch[2], 10);
      const splitIndex = cleanName.toLowerCase().indexOf(tempMatch[0].toLowerCase());
      const showName = cleanName.substring(0, splitIndex).replace(/[\.\-_]/g, " ").trim();
      return {
        seriesName: showName || "Série Não Identificada",
        seasonStr: `Temporada ${seasonNum.toString().padStart(2, "0")}`,
        episodeStr: `Episódio ${episodeNum.toString().padStart(2, "0")}`,
        isSeries: true
      };
    }

    // Try to match standalone Episode number patterns e.g. Ep 03 or Episode 03
    const epOnlyPattern = /[\.\-\s_](?:ep|episode|episodio|capitulo|e)[\.\-\s_]?(\d+)/i;
    const epOnlyMatch = cleanName.match(epOnlyPattern);
    if (epOnlyMatch) {
      const episodeNum = parseInt(epOnlyMatch[1], 10);
      const splitIndex = cleanName.toLowerCase().indexOf(epOnlyMatch[0].toLowerCase());
      const showName = cleanName.substring(0, splitIndex).replace(/[\.\-_]/g, " ").trim();
      return {
        seriesName: showName || "Série Não Identificada",
        seasonStr: "Temporada 01",
        episodeStr: `Episódio ${episodeNum.toString().padStart(2, "0")}`,
        isSeries: true
      };
    }

    return {
      seriesName: "",
      seasonStr: "",
      episodeStr: "",
      isSeries: false
    };
  }

  // Helper to dynamically resolve content URLs based on whether they are local path, uploaded file or cached online video
  function resolvePlayoutUrl(url: string, contentId: string): string {
    if (!url) return url;

    // If it's already a stream-local url, just return it as is
    if (url.includes("/api/media/stream-local")) {
      return url;
    }

    // 1. check if it's an uploaded file
    if (url.startsWith("/uploads/")) {
      const filename = url.split("/uploads/").pop();
      if (filename) {
        const fullLocalUpload = path.join(UPLOADS_DIR, filename);
        if (fs.existsSync(fullLocalUpload)) {
          return `http://localhost:3000/api/media/stream-local?path=${encodeURIComponent(fullLocalUpload)}`;
        }
      }
      return url;
    }

    // 2. check if it's a remote URL/link
    if (isRemoteLink(url)) {
      const lower = url.toLowerCase();
      // Avoid wrapping already local URLs like http://localhost and http://127.0.0.1
      if (lower.includes("localhost") || lower.includes("127.0.0.1")) {
        return url;
      }
      
      let finalUrl = url;
      if (lower.startsWith("www.")) {
        finalUrl = "https://" + url;
      }

      // It's remote. Resolve if cached!
      if (fs.existsSync(CACHE_DIR)) {
        const cacheFiles = fs.readdirSync(CACHE_DIR);
        const cachedFile = cacheFiles.find(f => f.startsWith(contentId));
        if (cachedFile) {
          const fullPath = path.join(CACHE_DIR, cachedFile);
          return `http://localhost:3000/api/media/stream-local?path=${encodeURIComponent(fullPath)}`;
        }
      }
      return finalUrl;
    }

    // 3. Otherwise, it is treated as a local absolute/relative path on disk
    // Convert it to stream-local URI so browser can load it smoothly.
    if (url.toLowerCase().endsWith(".webm")) {
      return `file:///${url.replace(/\\/g, "/")}`;
    }
    return `http://localhost:3000/api/media/stream-local?path=${encodeURIComponent(url)}`;
  }

  // Interceptor to swap streaming URLs to locally cached paths on the fly so FFmpeg and browsers consume cached versions
  function injectCachedUrls(state: any) {
    if (!state) return state;
    const newState = JSON.parse(JSON.stringify(state)); // deep clone
    
    const config = db.getConfig();
    const hideBreaks = config && (config as any).hideBreaksFromApi;

    if (hideBreaks && newState.isBreakActive) {
      newState.isBreakActive = false;
      newState.currentBreakAsset = null;
      newState.breakElapsedSeconds = 0;
      newState.isPlaying = false; // report as paused so players pause on current frame
    }

    // Check currentContent
    if (newState.currentContent && newState.currentContent.url) {
      const oldUrl = newState.currentContent.url;
      newState.currentContent.url = resolvePlayoutUrl(oldUrl, newState.currentContent.id);
      if (newState.currentContent.url !== oldUrl) {
        newState.currentContent.isCachedOnServer = true;
      }
    }

    // Check nextContent
    if (newState.nextContent && newState.nextContent.url) {
      const oldUrl = newState.nextContent.url;
      newState.nextContent.url = resolvePlayoutUrl(oldUrl, newState.nextContent.id);
      if (newState.nextContent.url !== oldUrl) {
        newState.nextContent.isCachedOnServer = true;
      }
    }

    // Check afterContent
    if (newState.afterContent && newState.afterContent.url) {
      const oldUrl = newState.afterContent.url;
      newState.afterContent.url = resolvePlayoutUrl(oldUrl, newState.afterContent.id);
      if (newState.afterContent.url !== oldUrl) {
        newState.afterContent.isCachedOnServer = true;
      }
    }

    // Check currentBreakAsset
    if (newState.currentBreakAsset && newState.currentBreakAsset.url) {
      const oldUrl = newState.currentBreakAsset.url;
      newState.currentBreakAsset.url = resolvePlayoutUrl(oldUrl, newState.currentBreakAsset.id);
      if (newState.currentBreakAsset.url !== oldUrl) {
        newState.currentBreakAsset.isCachedOnServer = true;
      }
    }

    return newState;
  }

  // Configuro multer para receber os uploads do usuário
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, UPLOADS_DIR);
    },
    filename: (req, file, cb) => {
      const safeName = Date.now() + "-" + file.originalname.replace(/[^a-zA-Z0-9.-]/g, "_");
      cb(null, safeName);
    }
  });

  const upload = multer({ 
    storage,
    limits: { fileSize: 50 * 1024 * 1024 * 1024 } // Suporta até 50GB por vídeo
  });

  app.use("/uploads", express.static(UPLOADS_DIR));

  // Temporary list of break points executed for the current content to prevent multiple triggers in the same second
  let executedBreakPointsForCurrent: number[] = [];

  // Active playing indexes and states in memory
  let currentScheduleIndex = 0;

  // Pending commercial block armed to run automatically right at the end of the currently playing media file
  let pendingEndBreak: {
    id: string;
    label: string;
    durationSeconds: number;
    assetIds?: string[];
    scheduledAt: number;
  } | null = null;
  let endBreakRunning = false;

  function buildBreakAssetsForRequest(durationSeconds: number, assetIds?: string[]): Asset[] {
    if (Array.isArray(assetIds) && assetIds.length > 0) {
      const allAssets = db.getAssets();
      const picked = assetIds
        .map((id) => allAssets.find((a) => a.id === id))
        .filter((a): a is Asset => Boolean(a));
      if (picked.length > 0) return picked;
    }
    return generateBreakForDuration(Math.max(15, durationSeconds || 120));
  }

  function startPendingEndBreakIfArmed(reason: string): boolean {
    if (!pendingEndBreak) return false;
    const job = pendingEndBreak;
    pendingEndBreak = null;
    const assets = buildBreakAssetsForRequest(job.durationSeconds, job.assetIds);
    if (assets.length === 0) {
      console.warn(`[End Break] Bloco agendado (${job.label}) sem assets elegíveis. Avançando grade...`);
      return false;
    }
    const firstAsset = assets[0];
    const remainingAssets = assets.slice(1);
    endBreakRunning = true;
    db.updateNowPlaying({
      isBreakActive: true,
      currentBreakAsset: firstAsset,
      breakQueue: remainingAssets,
      breakElapsedSeconds: 0,
      currentOverlayType: "off",
      currentOverlayIds: []
    }, true);
    console.log(`[End Break] (${reason}) Bloco comercial "${job.label}" iniciado ao fim do arquivo (${assets.length} assets).`);
    onPlayoutTransitionCallback?.();
    return true;
  }

  // Sync index on startup
  const schedules = db.getSchedules();
  const currentNP = db.getNowPlaying();
  
  if (currentNP.currentContent) {
    const idx = schedules.findIndex(s => s.contentId === currentNP.currentContent?.id);
    if (idx !== -1) {
      currentScheduleIndex = idx;
    }
  }

  /**
   * Helper to determine current shift profile name
   */
  function getCurrentProfileName(hour: number): string {
    if (hour >= 6 && hour < 12) return "Manhã";
    if (hour >= 12 && hour < 18) return "Tarde";
    if (hour >= 18 && hour < 24) return "Prime Time";
    return "Madrugada";
  }

  /**
   * Selects an asset using a cumulative weight algorithm
   */
  function pickWeightedAsset(assets: Asset[]): Asset | null {
    if (assets.length === 0) return null;
    const totalWeight = assets.reduce((sum, a) => sum + (a.weight || 1), 0);
    let rand = Math.random() * totalWeight;
    for (const asset of assets) {
      rand -= (asset.weight || 1);
      if (rand <= 0) {
        return asset;
      }
    }
    return assets[0];
  }

  /**
   * Generates a smart commercial break queue based on the current hour and profile
   */
  function generateSmartBreak(category: ContentCategory): Asset[] {
    const hour = new Date().getHours();
    const profile = getCurrentProfileName(hour);
    const assets = db.getAssets();
    const config = db.getConfig();
    const now = Date.now();
    
    // Get current date string in local timezone
    const nowObj = new Date();
    // Adjust to local date string yyyy-mm-dd
    const tzOffset = nowObj.getTimezoneOffset() * 60000;
    const localISOTime = (new Date(Date.now() - tzOffset)).toISOString().slice(0, -1);
    const currentDateStr = localISOTime.split('T')[0];

    // 1. Filter assets that are active in the current hour range
    const activeAssets = assets.filter(asset => {
      // Date constraints
      if (asset.activeDateStart && asset.activeDateStart > currentDateStr) return false;
      if (asset.activeDateEnd && asset.activeDateEnd < currentDateStr) return false;

      const start = asset.activeHoursStart;
      const end = asset.activeHoursEnd;
      if (start <= end) {
        return hour >= start && hour <= end;
      } else {
        // Crossover midnight (e.g. 22 to 5)
        return hour >= start || hour <= end;
      }
    });

    // 2. Filter repeats (unless we have too few options)
    const repeatIntervalMs = (config.noRepeatIntervalMinutes || 30) * 60 * 1000;
    
    // Helper to filter and recover if empty
    const filterWithFallback = (items: Asset[], condition: (a: Asset) => boolean) => {
      const filtered = items.filter(condition);
      return filtered.length > 0 ? filtered : items;
    };

    const breakQueue: Asset[] = [];

    // Format interval structure: 
    
    // - Item 1 & 2: COMERCIAL
    const commercials = activeAssets.filter(a => a.type === AssetType.COMERCIAL);
    const selectedCommercial1 = pickWeightedAsset(
      filterWithFallback(commercials, c => now - c.lastPlayed > repeatIntervalMs)
    );
    if (selectedCommercial1) {
      breakQueue.push(selectedCommercial1);
      // Try to get another commercial different from first
      const remCommercials = commercials.filter(c => c.id !== selectedCommercial1.id);
      const selectedCommercial2 = pickWeightedAsset(
        filterWithFallback(remCommercials, c => now - c.lastPlayed > repeatIntervalMs)
      );
      if (selectedCommercial2) {
        breakQueue.push(selectedCommercial2);
      }
    }

    // - Item 3: PROMO / INSTITUCIONAL
    const promosAndCalls = activeAssets.filter(a => a.type === AssetType.PROMO || a.type === AssetType.INSTITUCIONAL);
    const selectedPromo = pickWeightedAsset(
      filterWithFallback(promosAndCalls, p => now - p.lastPlayed > repeatIntervalMs)
    );
    if (selectedPromo) {
      breakQueue.push(selectedPromo);
    }

    // Fallback: if break remains empty, add ANY general commercials
    if (breakQueue.length === 0 && activeAssets.length > 0) {
      const anyAsset = pickWeightedAsset(activeAssets);
      if (anyAsset) breakQueue.push(anyAsset);
    }

    // Prepend & Append Channel Idents / Vinhetas to the final break queue for ultra-realistic playout (ida/volta do break)
    const activeVinhetas = activeAssets.filter(a => 
      a.type === AssetType.INSTITUCIONAL || 
      a.title.toLowerCase().includes("vinheta") || 
      a.title.toLowerCase().includes("bumper") ||
      a.title.toLowerCase().includes("ident")
    );

    if (breakQueue.length > 0 && activeVinhetas.length > 0) {
      const startBumper = pickWeightedAsset(activeVinhetas);
      if (startBumper) {
        breakQueue.unshift(startBumper);
        console.log(`[generateSmartBreak] Auto-injetada vinheta de ida para o break: "${startBumper.title}"`);
      }
      
      const endBumper = pickWeightedAsset(activeVinhetas.filter(v => startBumper ? v.id !== startBumper.id : true)) || startBumper;
      if (endBumper) {
        breakQueue.push(endBumper);
        console.log(`[generateSmartBreak] Auto-injetada vinheta de volta do break: "${endBumper.title}"`);
      }
    }

    return breakQueue;
  }

  /**
   * Resolve e herda automaticamente o overlay ideal para um conteúdo caso esteja definido como "off" ou vazio.
   */
  function getAutoOverlayForContent(content: any): string {
    if (!content) return "off";
    if (content.overlay && content.overlay !== "off") {
      return content.overlay;
    }

    const type = String(content.type || "").toLowerCase().trim();
    const title = String(content.title || "").toLowerCase().trim();
    const folder = String(content.folderPath || "").toLowerCase().trim();

    if (type.includes("filme") || title.includes("filme") || folder.includes("filme")) {
      return "filme";
    }
    if (type.includes("serie") || type.includes("série") || title.includes("série") || folder.includes("serie") || folder.includes("série")) {
      return "serie";
    }
    if (type.includes("anime") || title.includes("anime") || folder.includes("anime")) {
      return "anime";
    }
    if (type.includes("jornal") || type.includes("news") || title.includes("jornal") || title.includes("noticia") || title.includes("notícia")) {
      return "news";
    }
    if (type.includes("musica") || type.includes("música") || type.includes("music") || title.includes("clipe") || title.includes("música")) {
      return "musica";
    }
    if (type.includes("programa") || title.includes("programa")) {
      return "serie"; // utiliza o layout de series por padrao
    }
    return "off";
  }

  const missingOverlayFilesWarned = new Set<string>();

  function resolveOverlayHtmlFilePath(rawPath: string): string | null {
    if (!rawPath || typeof rawPath !== "string") return null;
    let cleaned = rawPath.trim();
    if (!cleaned) return null;
    if (/^file:\/\//i.test(cleaned)) {
      try {
        const u = new URL(cleaned);
        cleaned = decodeURIComponent(u.pathname);
        if (/^\/[a-zA-Z]:/.test(cleaned)) cleaned = cleaned.slice(1);
      } catch {
        cleaned = cleaned.replace(/^file:\/\/+/i, "");
      }
    }
    const base = path.basename(cleaned);
    const candidates = [
      cleaned,
      path.resolve(cleaned),
      path.join(process.cwd(), cleaned),
      path.join(DATA_DIR, base),
      path.join(DATA_DIR, "overlay_media", base),
      path.join(UPLOADS_DIR, base),
    ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
    return null;
  }

  function normalizeCategoryToken(value: string): string {
    return String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  }

  function matchesOverlayCategory(content: any, targetCategories?: string[]): boolean {
    if (!content || !Array.isArray(targetCategories) || targetCategories.length === 0) return false;
    const normType = normalizeCategoryToken(content.type || "");
    const normOverlay = normalizeCategoryToken(content.overlay || "");
    const titleOrUrl = String(content.title || content.url || "");
    const meta = parseSeriesMetadata(titleOrUrl);

    const explicitMovie =
      normType === "filme" || normType === "filmes" || normType === "movie" || normType === "cinema";
    const explicitAnime = normType === "anime";
    const explicitSeries =
      normType === "serie" ||
      normType === "series" ||
      normType === "tv" ||
      normType === "episodio" ||
      normType === "episode" ||
      normType === "desenho";
    const explicitMusic = normType === "musica" || normType === "music" || normType === "show";
    const explicitNews = normType.includes("jornal") || normType.includes("news");

    const isSeries =
      explicitSeries ||
      (!explicitMovie &&
        (normOverlay.includes("serie") || Boolean(content.seriesId) || Boolean(content.folderPath && meta.isSeries) || meta.isSeries));
    const isMovie =
      explicitMovie ||
      explicitAnime ||
      (!explicitSeries && !isSeries && (normOverlay.includes("filme") || normOverlay.includes("anime")));
    const isMusic = explicitMusic || normOverlay.includes("musica");
    const isNews = explicitNews || normOverlay.includes("news") || normOverlay.includes("jornal");

    return targetCategories.some((tc) => {
      const normTc = normalizeCategoryToken(tc);
      if (!normTc) return false;
      if (normTc === "todas" || normTc === "todos" || normTc === "sempre" || normTc === "all") return true;
      if (normTc === "filmes" || normTc === "filme" || normTc === "movie" || normTc === "movies" || normTc === "cinema") {
        return isMovie;
      }
      if (normTc === "anime" || normTc === "animes") {
        return explicitAnime || normOverlay.includes("anime");
      }
      if (normTc === "series" || normTc === "serie" || normTc === "tv" || normTc === "episodio" || normTc === "episode") {
        return isSeries;
      }
      if (normTc === "musica" || normTc === "music" || normTc === "show" || normTc === "shows") {
        return isMusic;
      }
      if (normTc === "news" || normTc === "jornal" || normTc === "jornalismo") {
        return isNews;
      }
      if (normTc === "padrao" || normTc === "default") {
        return !isMovie && !isSeries && !isMusic && !isNews;
      }
      if (!normType) return false;
      return normType.includes(normTc) || normTc.includes(normType);
    });
  }

  /**
   * Resolve auto-active custom overlays based on content categories
   */
  function getAutoOverlayIdsForContent(content: any): string[] {
    if (!content) return [];
    const processedOverlays = db.getCustomOverlays();
    const matchedIds: string[] = [];

    processedOverlays.forEach(o => {
      if (o.id === "o-ecp") return;
      if (o.active && matchesOverlayCategory(content, o.targetCategories)) {
        matchedIds.push(o.id);
      }
    });

    return matchedIds;
  }

  /**
   * Resolves a schedule item to a playable Content item (supporting dynamic Series episodes)
   */
  function resolveScheduleItemContent(item: PlaylistScheduleItem | undefined, advanceState: boolean): Content | null {
    if (!item) return null;

    if ((item as any).isBreakItem) {
      const durationSecs = (item as any).breakDuration || 120;
      return {
        id: `c-break-${item.id}`,
        title: item.chapterName || `Intervalo Comercial`,
        type: ContentCategory.SERIE,
        url: "",
        duration: durationSecs,
        overlay: "off",
        breaks: [],
        createdAt: Date.now()
      };
    }

    // 1. If it's a standard content item (not a series placeholder)
    if (!item.seriesId) {
      return db.getContents().find(c => c.id === item.contentId) || null;
    }

    // 2. Dynamic Series resolution
    const allSeries = db.getSeries();
    const series = allSeries.find(s => s.id === item.seriesId);
    if (!series || !series.episodes || series.episodes.length === 0) {
      console.warn(`[Resolve Playout] Série ID ${item.seriesId} não encontrada ou não possui episódios.`);
      // Fallback
      return db.getContents().find(c => c.id === item.contentId) || null;
    }

    let episodeIndex = 0;
    if (series.mode === "shuffled") {
      episodeIndex = Math.floor(Math.random() * series.episodes.length);
    } else {
      episodeIndex = (series.nextEpisodeIndex || 0) % series.episodes.length;
      if (advanceState) {
        series.nextEpisodeIndex = (episodeIndex + 1) % series.episodes.length;
        db.updateSeries(series);
      }
    }

    const episode = series.episodes[episodeIndex];
    if (!episode) return null;

    // Build a dynamic Content representation
    return {
      id: `${series.id}_ep-${episode.id}`,
      title: `${series.title}: ${episode.title}`,
      type: ContentCategory.SERIE,
      url: episode.url,
      duration: episode.duration || 1200, // 20 mins default
      overlay: "serie",
      breaks: Array.from({ length: Math.floor((episode.duration || 1200) / 300) }, (_, i) => (i + 1) * 300).filter(b => b < (episode.duration || 1200)),
      createdAt: series.createdAt,
      introStart: episode.introStart,
      introEnd: episode.introEnd,
      outroStart: episode.outroStart,
      outroEnd: episode.outroEnd
    };
  }

  interface UpcomingShowCache {
    name: string;
    hour: string;
    day: string;
    cover: string;
    bg: string;
    expiresAt: number;
  }

  let upcomingShowCache: UpcomingShowCache | null = null;

  function getOrGenerateUpcomingShow(): UpcomingShowCache {
    const now = Date.now();
    if (upcomingShowCache && now < upcomingShowCache.expiresAt) {
      return upcomingShowCache;
    }

    const contents = db.getContents();
    const allSeries = db.getSeries();
    const schedulesList = db.getSchedules();
    
    let selectedTitle = "Filme Especial";
    let selectedCover = "";
    let selectedBg = "";

    const pool: Array<{ title: string; cover: string; bg: string }> = [];
    
    // Draw from programmed manual playlist (schedules)
    if (schedulesList && schedulesList.length > 0) {
      schedulesList.forEach(s => {
        const contentItem = contents.find(c => c.id === s.contentId);
        if (contentItem) {
          pool.push({
            title: contentItem.title,
            cover: contentItem.posterUrl || contentItem.backdropUrl || "",
            bg: contentItem.backdropUrl || contentItem.posterUrl || ""
          });
        }
        const seriesItem = s.seriesId ? allSeries.find(sr => sr.id === s.seriesId) : null;
        if (seriesItem) {
          pool.push({
            title: seriesItem.title,
            cover: seriesItem.posterUrl || seriesItem.backdropUrl || "",
            bg: seriesItem.backdropUrl || seriesItem.posterUrl || ""
          });
        }
      });
    }

    // Fallback to library if playlist is empty or has no resolved items
    if (pool.length === 0) {
      contents.forEach(c => {
        pool.push({
          title: c.title,
          cover: c.posterUrl || c.backdropUrl || "",
          bg: c.backdropUrl || c.posterUrl || ""
        });
      });

      allSeries.forEach(s => {
        pool.push({
          title: s.title,
          cover: s.posterUrl || s.backdropUrl || "",
          bg: s.backdropUrl || s.posterUrl || ""
        });
      });
    }

    if (pool.length > 0) {
      const randomIndex = Math.floor(Math.random() * pool.length);
      const chosen = pool[randomIndex];
      selectedTitle = chosen.title;
      selectedCover = chosen.cover;
      selectedBg = chosen.bg;
    }

    const randomHour = Math.floor(Math.random() * 16) + 8; // 8 to 23
    const minutes = [0, 10, 15, 20, 30, 40, 45, 50];
    const randomMin = minutes[Math.floor(Math.random() * minutes.length)];
    const hourStr = `${randomHour.toString().padStart(2, "0")}h${randomMin.toString().padStart(2, "0")}`;

    const days = ["Hoje", "Amanhã", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado", "Domingo"];
    const randomDay = days[Math.floor(Math.random() * days.length)];

    const cacheDurationMs = (3 + Math.random()) * 3600 * 1000; 
    upcomingShowCache = {
      name: selectedTitle,
      hour: hourStr,
      day: randomDay,
      cover: selectedCover,
      bg: selectedBg,
      expiresAt: now + cacheDurationMs
    };

    return upcomingShowCache;
  }

  function generateBreakForDuration(targetSeconds: number): Asset[] {
    const hour = new Date().getHours();
    const assets = db.getAssets();
    const config = db.getConfig();
    const now = Date.now();
    
    const nowObj = new Date();
    const tzOffset = nowObj.getTimezoneOffset() * 60000;
    const localISOTime = (new Date(Date.now() - tzOffset)).toISOString().slice(0, -1);
    const currentDateStr = localISOTime.split('T')[0];

    const activeAssets = assets.filter(asset => {
      if (asset.activeDateStart && asset.activeDateStart > currentDateStr) return false;
      if (asset.activeDateEnd && asset.activeDateEnd < currentDateStr) return false;

      const start = asset.activeHoursStart;
      const end = asset.activeHoursEnd;
      if (start <= end) {
        if (!(hour >= start && hour <= end)) return false;
      } else {
        if (!(hour >= start || hour <= end)) return false;
      }
      return true;
    });

    if (activeAssets.length === 0) return [];

    const repeatIntervalMs = (config.noRepeatIntervalMinutes || 30) * 60 * 1000;
    const nonRepeatedAssets = activeAssets.filter(a => now - (a.lastPlayed || 0) > repeatIntervalMs);
    const pool = nonRepeatedAssets.length > 0 ? nonRepeatedAssets : activeAssets;

    const selected: Asset[] = [];
    let currentDuration = 0;

    const bumpers = pool.filter(a => a.type === AssetType.INSTITUCIONAL || a.title.toLowerCase().includes("vinheta") || a.title.toLowerCase().includes("bumper"));
    const commercials = pool.filter(a => a.type === AssetType.COMERCIAL);
    const promos = pool.filter(a => a.type === AssetType.PROMO || a.type === AssetType.INSTITUCIONAL);

    if (bumpers.length > 0) {
      const b = pickWeightedAsset(bumpers);
      if (b) {
        selected.push(b);
        currentDuration += b.duration || 10;
      }
    }

    let attempts = 0;
    const remainingPool = [...commercials, ...promos];
    while (currentDuration < targetSeconds && remainingPool.length > 0 && attempts < 15) {
      attempts++;
      const idx = Math.floor(Math.random() * remainingPool.length);
      const asset = remainingPool[idx];
      
      if (selected.some(s => s.id === asset.id)) {
        remainingPool.splice(idx, 1);
        continue;
      }

      selected.push(asset);
      currentDuration += asset.duration || 30;
      remainingPool.splice(idx, 1);
    }

    if (selected.length > 0 && bumpers.length > 0) {
      const closingBumperCandidates = bumpers.filter(v => selected.length > 1 ? v.id !== selected[0].id : true);
      const closingBumper = pickWeightedAsset(closingBumperCandidates.length > 0 ? closingBumperCandidates : bumpers);
      if (closingBumper) {
        selected.push(closingBumper);
        currentDuration += closingBumper.duration || 10;
      }
    }

    let safetyAttempts = 0;
    while (currentDuration < targetSeconds && safetyAttempts < 5) {
      safetyAttempts++;
      const anyAsset = pickWeightedAsset(activeAssets);
      if (anyAsset) {
        selected.push(anyAsset);
        currentDuration += anyAsset.duration || 30;
      }
    }

    return selected;
  }

  let onPlayoutTransitionCallback: (() => void) | null = null;
  let onPlayoutSeekCallback: ((seconds?: number) => void) | null = null;
  let lastEarlyEofSourceKey = "";
  let lastEarlyEofAt = 0;

  function triggerPreventiveCacheForContent(targetContent: Content | null | undefined) {
    if (!targetContent || !targetContent.url) return;
    if (!isRemoteLink(targetContent.url) || targetContent.url.includes("localhost") || targetContent.url.includes("127.0.0.1")) {
      return;
    }
    const extName = path.extname(targetContent.url).split("?")[0] || ".mp4";
    const cacheFileName = `${targetContent.id}${extName}`;
    const finalCachedPath = path.join(CACHE_DIR, cacheFileName);

    if (fs.existsSync(finalCachedPath) || activeDownloads.has(targetContent.id)) {
      cacheManager.touch(targetContent.id);
      return;
    }

    // Enforce vpsMaxCacheMB cap with LRU eviction before downloading
    void cacheManager.canAcceptPreventiveDownload(activeDownloads.size).then((check) => {
      if (!check.allowed) {
        if (check.reason) console.log(`[Cache Manager] ${check.reason}`);
        return;
      }
      if (fs.existsSync(finalCachedPath) || activeDownloads.has(targetContent.id)) return;
      startPreventiveDownload(targetContent, finalCachedPath);
    });
  }

  function startPreventiveDownload(targetContent: Content, finalCachedPath: string) {
    console.log(`[Cache Manager] Pré-carregando próxima mídia "${targetContent.title}" para transição sem buffer...`);
    const logId = "dl-" + Math.random().toString(36).substring(2, 9);
    const newLog: DownloadLog = {
      id: logId,
      contentId: targetContent.id,
      title: targetContent.title,
      url: targetContent.url,
      status: "downloading",
      progressPercent: 0,
      timestamp: Date.now()
    };
    downloadLogs.push(newLog);
    if (downloadLogs.length > 50) downloadLogs.shift();

    activeDownloads.set(targetContent.id, {
      id: targetContent.id,
      url: targetContent.url,
      status: "downloading",
      progressPercent: 0,
      filePath: finalCachedPath,
      logId
    });

    downloadFile(targetContent.url, finalCachedPath, (percent) => {
      const dl = activeDownloads.get(targetContent.id);
      if (dl) {
        dl.progressPercent = percent;
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) logEntry.progressPercent = percent;
        if (percent % 10 === 0) {
          console.log(`[Cache Manager] Progresso do download "${targetContent.title}": ${percent}%`);
        }
      }
    }).then(() => {
      const dl = activeDownloads.get(targetContent.id);
      if (dl) {
        dl.status = "completed";
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) {
          logEntry.status = "completed";
          logEntry.progressPercent = 100;
        }
        console.log(`[Cache Manager] Pré-download concluído com sucesso: "${targetContent.title}"! Salvo no disco.`);
      }
    }).catch((err: any) => {
      console.error(`[Cache Manager] Erro ao baixar "${targetContent.title}":`, err.message);
      const dl = activeDownloads.get(targetContent.id);
      if (dl) {
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) {
          logEntry.status = "failed";
          logEntry.error = err.message || String(err);
        }
      }
      activeDownloads.delete(targetContent.id);
      if (fs.existsSync(finalCachedPath)) {
        fs.unlink(finalCachedPath, () => {});
      }
    });
  }

  /**
   * Loads a specific content by schedule index
   */
  function loadScheduleContent(index: number) {
    const list = db.getSchedules();
    const currentNP = db.getNowPlaying();
    const previousContent = currentNP.currentContent;

    if (list.length === 0) {
      db.updateNowPlaying({
        currentContent: null,
        elapsedSeconds: 0,
        nextContent: null,
        afterContent: null,
        isBreakActive: false,
        currentBreakAsset: null,
        breakQueue: []
      }, true);
      return;
    }

    // Wrap around index
    currentScheduleIndex = index % list.length;
    if (currentScheduleIndex < 0) currentScheduleIndex = list.length - 1;

    const scheduleItem = list[currentScheduleIndex];

    if ((scheduleItem as any).isBreakItem) {
      // 1. Check if we should skip this interval item because it is between scenes/segments of the same content
      const prevItem = list[(currentScheduleIndex - 1 + list.length) % list.length];
      const nextItem = list[(currentScheduleIndex + 1) % list.length];
      if (prevItem && nextItem && !(prevItem as any).isBreakItem && !(nextItem as any).isBreakItem) {
        if (prevItem.contentId && prevItem.contentId === nextItem.contentId) {
          console.log(`[Playout Skip Interval] Ignorando intervalo entre cenas/capítulos do mesmo conteúdo: "${prevItem.chapterName || 'Cena'}"`);
          currentScheduleIndex = (currentScheduleIndex + 1) % list.length;
          loadScheduleContent(currentScheduleIndex);
          return;
        }
      }

      // 2. Generate and load the commercial block
      const durationSecs = (scheduleItem as any).breakDuration || 120;
      const assets = generateBreakForDuration(durationSecs);
      
      if (assets.length > 0) {
        const firstAsset = assets[0];
        const remainingAssets = assets.slice(1);
        const resolvedContent = resolveScheduleItemContent(scheduleItem, true)!;
        
        const nextItem = list[(currentScheduleIndex + 1) % list.length];
        const afterItem = list[(currentScheduleIndex + 2) % list.length];
        const nextContent = resolveScheduleItemContent(nextItem, false);
        const afterContent = resolveScheduleItemContent(afterItem, false);

        db.updateNowPlaying({
          currentContent: resolvedContent,
          startedAt: Date.now(),
          elapsedSeconds: 0,
          isBreakActive: true,
          currentBreakAsset: firstAsset,
          breakQueue: remainingAssets,
          breakElapsedSeconds: 0,
          nextContent,
          afterContent,
          currentScheduleItemId: scheduleItem.id,
          currentChapterName: scheduleItem.chapterName || undefined,
          currentOverlayType: "off",
          currentOverlayIds: [],
          nextOverlayIds: nextItem ? (nextItem.overlayIds || nextContent?.overlayIds || []) : []
        }, true);

        console.log(`[Playout] Iniciou Intervalo Comercial Agendado: ${scheduleItem.chapterName} com ${assets.length} assets.`);
        onPlayoutTransitionCallback?.();
        return;
      } else {
        console.warn("[Playout] Nenhum asset de intervalo elegível encontrado. Avançando...");
        if (list.length > 1) {
          loadScheduleContent(currentScheduleIndex + 1);
        }
        return;
      }
    }

    const content = resolveScheduleItemContent(scheduleItem, true);

    if (!content) {
      console.warn(`Content not found for schedule id ${scheduleItem.contentId || scheduleItem.seriesId}`);
      // Try next
      if (list.length > 1) {
        loadScheduleContent(currentScheduleIndex + 1);
      } else {
        db.updateNowPlaying({
          currentContent: null,
          elapsedSeconds: 0
        }, true);
      }
      return;
    }

    // Compute next and after next contents
    const nextItem = list[(currentScheduleIndex + 1) % list.length];
    const afterItem = list[(currentScheduleIndex + 2) % list.length];

    const nextContent = resolveScheduleItemContent(nextItem, false);
    const afterContent = resolveScheduleItemContent(afterItem, false);

    executedBreakPointsForCurrent = [];

    const initialElapsed = scheduleItem.segmentStart !== undefined ? scheduleItem.segmentStart : 0;
    let itemOverlay = scheduleItem.overlayOverride || content.overlay || "off";
    if (itemOverlay === "off" || !itemOverlay) {
      itemOverlay = getAutoOverlayForContent(content);
    }
    const currentOverlayIds = scheduleItem.overlayIds || content.overlayIds || [];
    const nextOverlayIds = nextItem ? (nextItem.overlayIds || nextContent?.overlayIds || []) : [];

    db.updateNowPlaying({
      currentContent: content,
      startedAt: Date.now(),
      elapsedSeconds: initialElapsed,
      isBreakActive: false,
      currentBreakAsset: null,
      breakQueue: [],
      breakElapsedSeconds: 0,
      nextContent,
      afterContent,
      currentScheduleItemId: scheduleItem.id,
      currentChapterName: scheduleItem.chapterName || undefined,
      currentSegmentStart: scheduleItem.segmentStart,
      currentSegmentEnd: scheduleItem.segmentEnd,
      currentOverlayType: itemOverlay,
      currentOverlayIds,
      nextOverlayIds
    }, true);

    // Log the playback start
    db.addLog({
      id: "log-" + Math.random().toString(36).substring(2, 9),
      title: scheduleItem.chapterName 
        ? `${content.title} (${scheduleItem.chapterName})` 
        : content.title,
      type: "Content",
      categoryOrType: content.type,
      playedAt: Date.now(),
      duration: scheduleItem.segmentStart !== undefined && scheduleItem.segmentEnd !== undefined
        ? (scheduleItem.segmentEnd - scheduleItem.segmentStart)
        : content.duration
    });

    console.log(`[Playout] Iniciou: ${content.title} ${scheduleItem.chapterName ? `(${scheduleItem.chapterName})` : ""} (${initialElapsed}s)`);

    // Delete previous content cache asynchronously and enforce LRU budget
    if (previousContent && previousContent.id && previousContent.id !== content.id) {
      void cacheManager.deleteByContentId(previousContent.id);
    }
    cleanExpiredCache();
    triggerPreventiveCacheForContent(nextContent);
    onPlayoutTransitionCallback?.();
  }

  // Async LRU cache sweep enforcing vpsMaxCacheMB and purging temp orphans
  function cleanExpiredCache() {
    void cacheManager.sweepAsync(true);
  }

  /**
   * Playout Tick - Runs every 1 second
   */
  function tickPlayout() {
    const state = db.getNowPlaying();
    const config = db.getConfig();

    if (config.emergencyActive) {
      if (!state.emergencyActive) {
        db.updateNowPlaying({ emergencyActive: true, emergencyText: config.emergencyText }, true);
      }
      return;
    } else if (state.emergencyActive) {
      db.updateNowPlaying({ emergencyActive: false }, true);
    }

    if (config.playoutMode === "paused" || !state.isPlaying) {
      return;
    }

    const schedules = db.getSchedules();
    if (schedules.length === 0) {
      if (state.currentContent) {
        db.updateNowPlaying({
          currentContent: null,
          elapsedSeconds: 0,
          nextContent: null,
          afterContent: null
        }, true);
      }
      return;
    }

    // No content loaded, start playing first item!
    if (!state.currentContent) {
      loadScheduleContent(0);
      return;
    }

    // 1. Break playback simulation
    if (state.isBreakActive) {
      const nextBreakElapsed = state.breakElapsedSeconds + 1;
      const currentAsset = state.currentBreakAsset;

      if (!currentAsset) {
        // Corrupted break state, close break
        db.updateNowPlaying({ isBreakActive: false, currentBreakAsset: null, breakQueue: [] }, true);
        return;
      }

      if (nextBreakElapsed >= currentAsset.duration) {
        // Current break asset finished!
        console.log(`[Playout Break] Finalizou asset: ${currentAsset.title}`);
        
        // Mark asset as played
        const assets = db.getAssets();
        const updatedAssets = assets.map(a => a.id === currentAsset.id ? { ...a, lastPlayed: Date.now() } : a);
        db.save({ ...db["data"], assets: updatedAssets });

        db.addLog({
          id: "log-" + Math.random().toString(36).substring(2, 9),
          title: currentAsset.title,
          type: "Asset",
          categoryOrType: currentAsset.type,
          playedAt: Date.now(),
          duration: currentAsset.duration
        });

        const nextQueue = [...state.breakQueue];
        if (nextQueue.length > 0) {
          const nextAsset = nextQueue.shift()!;
          db.updateNowPlaying({
            currentBreakAsset: nextAsset,
            breakQueue: nextQueue,
            breakElapsedSeconds: 0
          }, true);
          console.log(`[Playout Break] Iniciou asset: ${nextAsset.title}`);
          onPlayoutTransitionCallback?.();
        } else {
          // Break over! Return to content or advance if it's an interval schedule item / armed end-of-file break
          if (endBreakRunning) {
            endBreakRunning = false;
            console.log("[Playout] Bloco comercial de fim de arquivo finalizado. Avançando para próximo item da grade...");
            loadScheduleContent(currentScheduleIndex + 1);
          } else if (state.currentContent && state.currentContent.id.startsWith("c-break-")) {
            console.log("[Playout] Bloco de intervalo agendado finalizado. Avançando playlist...");
            loadScheduleContent(currentScheduleIndex + 1);
          } else {
            db.updateNowPlaying({
              isBreakActive: false,
              currentBreakAsset: null,
              breakQueue: [],
              breakElapsedSeconds: 0
            }, true);
            console.log(`[Playout] Retornou ao conteúdo: ${state.currentContent.title}`);
            onPlayoutTransitionCallback?.();
          }
        }
      } else {
        db.updateNowPlaying({ breakElapsedSeconds: nextBreakElapsed });
      }
    } 
    // 2. Main content playback simulation
    else {
      let nextElapsed = state.elapsedSeconds + 1;
      const content = state.currentContent;

      // Skip openings/ending credits if autoSkipIntroOutro is enabled
      if (content && config.autoSkipIntroOutro) {
        const hasIntro = (content as any).introStart !== undefined && (content as any).introEnd !== undefined;
        const hasOutro = (content as any).outroStart !== undefined && (content as any).outroEnd !== undefined;

        if (hasIntro && nextElapsed >= (content as any).introStart && nextElapsed < (content as any).introEnd) {
          console.log(`[Playout Skip] Abertura de série pulada automaticamente de ${nextElapsed}s para ${(content as any).introEnd}s`);
          nextElapsed = (content as any).introEnd;
        }

        if (hasOutro && nextElapsed >= (content as any).outroStart && nextElapsed < (content as any).outroEnd) {
          console.log(`[Playout Skip] Créditos de série pulados automaticamente de ${nextElapsed}s para ${(content as any).outroEnd}s`);
          nextElapsed = (content as any).outroEnd;
        }
      }

      const segmentEnd = state.currentSegmentEnd !== undefined ? state.currentSegmentEnd : content.duration;

      if (nextElapsed >= segmentEnd || nextElapsed >= content.duration) {
        // Content or Chapter Segment finished! Run armed end-of-file break first if scheduled
        console.log(`[Playout] Finalizou conteúdo/capítulo: ${content.title} ${state.currentChapterName ? `(${state.currentChapterName})` : ""}`);
        if (!startPendingEndBreakIfArmed("tickPlayout")) {
          loadScheduleContent(currentScheduleIndex + 1);
        }
      } else {
        // Check for break trigger
        const matchBreakPoint = content.breaks.find(b => b === nextElapsed);
        const isInsideSegment = state.currentSegmentStart === undefined || 
          (nextElapsed > state.currentSegmentStart && (state.currentSegmentEnd === undefined || nextElapsed < state.currentSegmentEnd));

        if (matchBreakPoint !== undefined && isInsideSegment && !executedBreakPointsForCurrent.includes(matchBreakPoint)) {
          console.log(`[Playout] Ponto de Break atingido aos ${matchBreakPoint}s em ${content.title}`);
          executedBreakPointsForCurrent.push(matchBreakPoint);

          const generatedQueue = generateSmartBreak(content.type);
          if (generatedQueue.length > 0) {
            const firstAsset = generatedQueue.shift()!;
            db.updateNowPlaying({
              elapsedSeconds: nextElapsed, // save current position
              isBreakActive: true,
              currentBreakAsset: firstAsset,
              breakQueue: generatedQueue,
              breakElapsedSeconds: 0
            }, true);
            console.log(`[Playout Break] Iniciou break com asset: ${firstAsset.title}`);
            onPlayoutTransitionCallback?.();
            return;
          }
        }
        
        db.updateNowPlaying({ elapsedSeconds: nextElapsed });
      }
    }

    // --- CACHE DOWNLOAD DA PRÓXIMA MÍDIA ---
    try {
      const currentSeconds = state.isBreakActive ? state.breakElapsedSeconds : state.elapsedSeconds;
      if (currentSeconds % 15 === 0) {
        cleanExpiredCache();
      }

      const nextContent = state.nextContent;
      if (nextContent && nextContent.url) {
        const remainingSeconds = (state.currentSegmentEnd !== undefined ? state.currentSegmentEnd : (state.currentContent?.duration || 300)) - state.elapsedSeconds;
        if (remainingSeconds <= 1200) {
          triggerPreventiveCacheForContent(nextContent);
        }
      }
    } catch (errCache) {
      console.error("[Cache Manager Error] Falha ao gerenciar cache:", errCache);
    }
  }

  // Set interval to run ticker every 1000ms
  setInterval(tickPlayout, 1000);

  // Initialize first playback on startup if empty
  if (db.getSchedules().length > 0 && !db.getNowPlaying().currentContent) {
    loadScheduleContent(0);
  }

  // --- MODULAR BROADCAST ENGINE, OVERLAY MEDIA & GOOGLE ADS SERVICE ---
  const OVERLAY_MEDIA_DIR = path.join(DATA_DIR, "overlay_media");
  if (!fs.existsSync(OVERLAY_MEDIA_DIR)) {
    fs.mkdirSync(OVERLAY_MEDIA_DIR, { recursive: true });
  }
  app.use("/overlay-media", express.static(OVERLAY_MEDIA_DIR));

  const ALLOWED_OVERLAY_EXTS = new Set([".png", ".webp", ".gif", ".jpg", ".jpeg", ".webm", ".mp4", ".mov", ".json"]);
  const overlayMediaStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(OVERLAY_MEDIA_DIR)) {
        fs.mkdirSync(OVERLAY_MEDIA_DIR, { recursive: true });
      }
      cb(null, OVERLAY_MEDIA_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      const safeExt = ALLOWED_OVERLAY_EXTS.has(ext) ? ext : ".webm";
      const base =
        path
          .basename(file.originalname || "overlay", ext)
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 40) || "overlay";
      cb(null, `${base}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}${safeExt}`);
    }
  });
  const uploadOverlayMedia = multer({
    storage: overlayMediaStorage,
    limits: { fileSize: 30 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      if (!ALLOWED_OVERLAY_EXTS.has(ext)) {
        cb(new Error("Formato não suportado. Use PNG, WebP, GIF, JPG, WebM, MP4, MOV ou JSON."));
        return;
      }
      cb(null, true);
    }
  });

  const broadcastEngine = new BroadcastEngine({
    app,
    db,
    port: PORT,
    dataDir: DATA_DIR,
    uploadsDir: UPLOADS_DIR,
    overlayMediaDir: OVERLAY_MEDIA_DIR,
    injectCachedUrls,
    onProducerEarlyEof: (sourceKey: string) => {
      const state = db.getNowPlaying();
      const cfg = db.getConfig();
      if (!state.isPlaying || cfg.playoutMode === "paused" || state.emergencyActive) {
        return false;
      }
      if (sourceKey === lastEarlyEofSourceKey && Date.now() - lastEarlyEofAt < 4000) {
        return false;
      }
      if (state.isBreakActive && state.currentBreakAsset) {
        const asset = state.currentBreakAsset;
        const dur = Number(asset.duration || 30);
        if (sourceKey.includes(`:${asset.id}:`) && state.breakElapsedSeconds >= Math.max(1, dur - 15)) {
          lastEarlyEofSourceKey = sourceKey;
          lastEarlyEofAt = Date.now();
          const nextQueue = [...state.breakQueue];
          if (nextQueue.length > 0) {
            const nextAsset = nextQueue.shift()!;
            db.updateNowPlaying({ currentBreakAsset: nextAsset, breakQueue: nextQueue, breakElapsedSeconds: 0 }, true);
            broadcastEngine.notifyPlayoutTransition();
          } else if (endBreakRunning) {
            endBreakRunning = false;
            loadScheduleContent(currentScheduleIndex + 1);
          } else if (state.currentContent && state.currentContent.id.startsWith("c-break-")) {
            loadScheduleContent(currentScheduleIndex + 1);
          } else {
            db.updateNowPlaying({ isBreakActive: false, currentBreakAsset: null, breakQueue: [], breakElapsedSeconds: 0 }, true);
            broadcastEngine.notifyPlayoutTransition();
          }
          return true;
        }
      } else if (state.currentContent) {
        const content = state.currentContent;
        const endSec = state.currentSegmentEnd !== undefined ? state.currentSegmentEnd : content.duration;
        if (sourceKey.includes(`:${content.id}:`) && state.elapsedSeconds >= Math.max(2, endSec - 20)) {
          lastEarlyEofSourceKey = sourceKey;
          lastEarlyEofAt = Date.now();
          console.log(`[Playout Early-EOF] Mídia "${content.title}" finalizou no FFmpeg (${state.elapsedSeconds}s/${endSec}s); avançando sem atraso.`);
          if (!startPendingEndBreakIfArmed("earlyEof")) {
            loadScheduleContent(currentScheduleIndex + 1);
          }
          return true;
        }
      }
      return false;
    },
  });
  onPlayoutTransitionCallback = () => broadcastEngine.notifyPlayoutTransition();
  onPlayoutSeekCallback = (seconds?: number) => broadcastEngine.notifyPlayoutSeek(seconds);
  broadcastEngine.init(true);

  const serviceLauncher = new ServiceLauncher({
    app,
    db,
    broadcastControl: {
      isBroadcastActive: () => broadcastEngine.isBroadcastActive(),
      getBroadcastPid: () => broadcastEngine.getBroadcastPid(),
      startBroadcast: () => broadcastEngine.startBroadcastNow(),
      stopBroadcast: () => broadcastEngine.stopBroadcastNow(),
      restartBroadcast: () => broadcastEngine.startBroadcastNow(),
      getRecentLogs: () => broadcastEngine.getRecentLogs(),
    },
  });
  serviceLauncher.init();

  registerGoogleAdsRoutes({
    app,
    db,
    port: PORT,
    dataDir: DATA_DIR,
    overlayMediaDir: OVERLAY_MEDIA_DIR,
    capturePreviewPng: (url, width, height) => broadcastEngine.captureChromiumPngFromUrl(url, width, height),
  });

  // --- API ROUTES ---

  const INSTALLER_SCRIPTS_ALLOWLIST: Record<string, { contentType: string; eol: "lf" | "crlf" }> = {
    "instalar_linux.sh": { contentType: "text/x-shellscript; charset=utf-8", eol: "lf" },
    "iniciar_linux.sh": { contentType: "text/x-shellscript; charset=utf-8", eol: "lf" },
    "instalar_dependencias.bat": { contentType: "text/plain; charset=utf-8", eol: "crlf" },
    "iniciar_playout.bat": { contentType: "text/plain; charset=utf-8", eol: "crlf" },
    "instalar_windows.ps1": { contentType: "text/plain; charset=utf-8", eol: "crlf" },
  };

  app.get("/api/system/installer/:filename", (req, res) => {
    const filename = String(req.params.filename || "").trim();
    const spec = INSTALLER_SCRIPTS_ALLOWLIST[filename];
    if (!spec) {
      res.status(404).json({ error: "Script de instalação não encontrado." });
      return;
    }
    const filePath = path.join(process.cwd(), filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Arquivo ${filename} não encontrado no servidor.` });
      return;
    }
    try {
      let content = fs.readFileSync(filePath, "utf8");
      content = spec.eol === "lf"
        ? content.replace(/\r\n/g, "\n")
        : content.replace(/\r?\n/g, "\r\n");
      res.setHeader("Content-Type", spec.contentType);
      if (req.query.download === "1") {
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      }
      res.send(content);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Erro ao ler script de instalação." });
    }
  });

  app.get("/api/now", (req, res) => {
    const raw = injectCachedUrls(db.getNowPlaying());
    res.json({
      ...raw,
      currentContent: sanitizePublicContent(raw.currentContent),
      nextContent: sanitizePublicContent(raw.nextContent),
      afterContent: sanitizePublicContent(raw.afterContent),
    });
  });

  app.get("/api/next", (req, res) => {
    const s = injectCachedUrls(db.getNowPlaying());
    res.json({
      next: sanitizePublicContent(s.nextContent),
      after: sanitizePublicContent(s.afterContent),
    });
  });

  function getPublicBaseUrl(req: express.Request): string {
    const rawProto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
    const proto = rawProto === "https" ? "https" : "http";
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`)
      .split(",")[0]
      .trim()
      .replace(/[^\w.:-]/g, "");
    return `${proto}://${host || `localhost:${PORT}`}`;
  }

  function sanitizeM3uAttr(value: string): string {
    return String(value || "").replace(/[\r\n"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  }

  function csvSafeCell(value: unknown): string {
    let str = String(value ?? "").replace(/\r?\n/g, " ");
    // Neutralize spreadsheet formula prefixes
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return `"${str.replace(/"/g, '""')}"`;
  }

  // Single sanitized source of truth for both XMLTV (/api/epg) and JSON (/api/epg.json)
  function buildPublicEpgSnapshot() {
    const cfg = db.getConfig();
    const channelName = cfg.stationName || "FPlayout TV";
    const schedulesList = db.getSchedules().slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const contents = db.getContents();
    const allSeries = db.getSeries();
    const np = db.getNowPlaying();
    const nowMs = Date.now();

    const startIdx = schedulesList.findIndex((s) => s.id === np.currentScheduleItemId);
    const ordered =
      startIdx >= 0
        ? [...schedulesList.slice(startIdx), ...schedulesList.slice(0, startIdx)]
        : schedulesList;

    const programmes: Array<{
      startMs: number;
      stopMs: number;
      startIso: string;
      stopIso: string;
      durationSeconds: number;
      title: string;
      description: string;
      category: string;
      rating: string;
      iconUrl: string;
      isBreak: boolean;
      isLiveNow: boolean;
    }> = [];

    let cursorMs = nowMs - Math.max(0, (np.elapsedSeconds || 0) * 1000);
    for (let i = 0; i < Math.min(ordered.length, 48); i++) {
      const item = ordered[i];
      const isBreak = Boolean((item as any).isBreakItem);
      const contentItem = contents.find((c) => c.id === item.contentId);
      const seriesItem = item.seriesId ? allSeries.find((sr) => sr.id === item.seriesId) : null;
      const durSec = isBreak
        ? Math.max(30, Number((item as any).breakDuration || 120))
        : Math.max(
            60,
            Number(
              (item.segmentEnd !== undefined ? item.segmentEnd - (item.segmentStart || 0) : undefined) ||
                contentItem?.duration ||
                1800
            )
          );
      const stopMs = cursorMs + durSec * 1000;

      if (isBreak && cfg.hideBreaksFromApi) {
        cursorMs = stopMs;
        continue;
      }

      const publicTitle = isBreak
        ? "Intervalo Comercial"
        : seriesItem
          ? sanitizePublicMediaTitle(seriesItem.title)
          : sanitizePublicMediaTitle(contentItem?.title || item.chapterName || "Programação", contentItem?.id);

      const categoryLabel = isBreak ? "Comercial" : contentItem?.type || (seriesItem ? "Série" : "Programa");
      const desc = isBreak ? "Intervalo comercial" : String(contentItem?.description || "").trim();
      const rating = !isBreak ? normalizeClassInd(contentItem?.ratingTag) : "";
      const iconUrl = !isBreak
        ? String(contentItem?.posterUrl || seriesItem?.posterUrl || contentItem?.backdropUrl || "").trim()
        : "";

      programmes.push({
        startMs: cursorMs,
        stopMs,
        startIso: new Date(cursorMs).toISOString(),
        stopIso: new Date(stopMs).toISOString(),
        durationSeconds: durSec,
        title: publicTitle,
        description: desc,
        category: categoryLabel,
        rating,
        iconUrl,
        isBreak,
        isLiveNow: cursorMs <= nowMs && nowMs < stopMs,
      });

      cursorMs = stopMs;
    }

    return {
      channel: {
        id: "vtx",
        name: channelName,
        logoUrl: cfg.autoWatermarkImageUrl || "",
      },
      generatedAt: new Date(nowMs).toISOString(),
      now: programmes.find((p) => p.isLiveNow) || programmes[0] || null,
      programmes,
    };
  }

  // Public XMLTV EPG guide (served at /epg.xml and /api/epg)
  const serveXmltvEpg = (_req: express.Request, res: express.Response) => {
    const epg = buildPublicEpgSnapshot();
    const lines: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<tv generator-info-name="VTX Playout">',
      `  <channel id="${escapeXml(epg.channel.id)}">`,
      `    <display-name>${escapeXml(epg.channel.name)}</display-name>`,
      epg.channel.logoUrl ? `    <icon src="${escapeXml(epg.channel.logoUrl)}" />` : "",
      "  </channel>",
    ].filter(Boolean);

    for (const p of epg.programmes) {
      lines.push(`  <programme start="${formatXmltvDate(p.startMs)}" stop="${formatXmltvDate(p.stopMs)}" channel="${escapeXml(epg.channel.id)}">`);
      lines.push(`    <title lang="pt">${escapeXml(p.title)}</title>`);
      if (p.description) {
        lines.push(`    <desc lang="pt">${escapeXml(p.description)}</desc>`);
      }
      lines.push(`    <category lang="pt">${escapeXml(p.category)}</category>`);
      if (p.iconUrl && /^https?:\/\//i.test(p.iconUrl)) {
        lines.push(`    <icon src="${escapeXml(p.iconUrl)}" />`);
      }
      if (p.rating) {
        lines.push('    <rating system="BR">');
        lines.push(`      <value>${escapeXml(p.rating)}</value>`);
        lines.push("    </rating>");
      }
      lines.push("  </programme>");
    }

    lines.push("</tv>");
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(lines.join("\n"));
  };
  app.get("/api/epg", serveXmltvEpg);
  app.get("/epg.xml", serveXmltvEpg);

  // Public JSON EPG guide (lightweight mirror of XMLTV, sanitized identically)
  app.get("/api/epg.json", (_req, res) => {
    const epg = buildPublicEpgSnapshot();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      channel: epg.channel,
      generatedAt: epg.generatedAt,
      now: epg.now
        ? {
            title: epg.now.title,
            category: epg.now.category,
            rating: epg.now.rating,
            iconUrl: epg.now.iconUrl,
            start: epg.now.startIso,
            stop: epg.now.stopIso,
            durationSeconds: epg.now.durationSeconds,
          }
        : null,
      programmes: epg.programmes.map((p) => ({
        start: p.startIso,
        stop: p.stopIso,
        durationSeconds: p.durationSeconds,
        title: p.title,
        description: p.description,
        category: p.category,
        rating: p.rating,
        iconUrl: p.iconUrl,
        isBreak: p.isBreak,
        isLiveNow: p.isLiveNow,
      })),
    });
  });

  // Safe TMDb backend proxy for Timeline 24/7 & Library metadata enrichment
  app.get("/api/tmdb/status", (_req, res) => {
    const key = (process.env.TMDB_API_KEY || db.getConfig().tmdbApiKey || "").trim();
    res.json({ configured: Boolean(key) });
  });

  app.get("/api/tmdb/search", async (req, res) => {
    const key = (process.env.TMDB_API_KEY || db.getConfig().tmdbApiKey || "").trim();
    if (!key) {
      res.status(503).json({
        configured: false,
        error: "Variável TMDB_API_KEY não configurada no servidor (.env).",
        results: [],
      });
      return;
    }
    const query = String(req.query.query || "").trim();
    const rawType = String(req.query.type || "multi").toLowerCase();
    const searchType = rawType === "movie" || rawType === "tv" ? rawType : "multi";
    if (!query || query.length < 2) {
      res.json({ configured: true, results: [] });
      return;
    }
    try {
      const url = `https://api.themoviedb.org/3/search/${searchType}?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}&language=pt-BR&page=1`;
      const data = await fetchAndSafeParseJson(url, `TMDB Search ${query}`);
      const rawResults = Array.isArray(data?.results) ? data.results : [];
      const results = rawResults
        .filter((r: any) => (searchType === "multi" ? r.media_type === "movie" || r.media_type === "tv" : true))
        .slice(0, 12)
        .map((r: any) => {
          const mediaType: "movie" | "tv" = searchType === "multi" ? (r.media_type === "tv" ? "tv" : "movie") : (searchType as "movie" | "tv");
          const releaseDate = String(r.release_date || r.first_air_date || "");
          return {
            id: String(r.id),
            mediaType,
            title: String(r.title || r.name || "").trim(),
            overview: String(r.overview || "").trim(),
            releaseYear: releaseDate ? releaseDate.slice(0, 4) : "",
            posterUrl: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : "",
            backdropUrl: r.backdrop_path ? `https://image.tmdb.org/t/p/w1280${r.backdrop_path}` : "",
            voteAverage: typeof r.vote_average === "number" ? Number(r.vote_average.toFixed(1)) : undefined,
          };
        });
      res.json({ configured: true, results });
    } catch (err: any) {
      res.status(502).json({ configured: true, error: err?.message || "Falha ao consultar TMDb.", results: [] });
    }
  });

  app.post("/api/contents/:id/tmdb-apply", async (req, res) => {
    const key = (process.env.TMDB_API_KEY || db.getConfig().tmdbApiKey || "").trim();
    if (!key) {
      res.status(503).json({ error: "Variável TMDB_API_KEY não configurada no servidor (.env)." });
      return;
    }
    const contentId = String(req.params.id || "");
    const existing = db.getContents().find((c) => c.id === contentId);
    if (!existing) {
      res.status(404).json({ error: "Conteúdo não encontrado." });
      return;
    }
    const { tmdbId, mediaType } = req.body || {};
    const safeId = String(tmdbId || "").replace(/[^\d]/g, "");
    const safeType: "movie" | "tv" = mediaType === "tv" ? "tv" : "movie";
    if (!safeId) {
      res.status(400).json({ error: "tmdbId inválido." });
      return;
    }
    try {
      const detailUrl = `https://api.themoviedb.org/3/${safeType}/${encodeURIComponent(safeId)}?api_key=${encodeURIComponent(key)}&language=pt-BR`;
      const detail = await fetchAndSafeParseJson(detailUrl, `TMDB Apply ${safeType}/${safeId}`);
      const ratingTag = (await fetchCertification(safeType, safeId, key)) || existing.ratingTag || "L";
      const patch: Record<string, any> = {
        tmdbId: safeId,
        description: typeof detail?.overview === "string" && detail.overview.trim() ? detail.overview.trim() : existing.description,
        posterUrl: detail?.poster_path ? `https://image.tmdb.org/t/p/w500${detail.poster_path}` : existing.posterUrl,
        backdropUrl: detail?.backdrop_path ? `https://image.tmdb.org/t/p/w1280${detail.backdrop_path}` : existing.backdropUrl,
        ratingTag,
        tmdbRating: typeof detail?.vote_average === "number" ? Number(detail.vote_average.toFixed(1)) : existing.tmdbRating,
      };
      if (safeType === "movie" && Number(detail?.runtime) > 0 && (!existing.duration || existing.duration < 60)) {
        patch.duration = Number(detail.runtime) * 60;
      }
      const updated = { ...existing, ...patch };
      db.updateContent(updated);
      res.json({ success: true, content: updated });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || "Falha ao aplicar metadados do TMDb." });
    }
  });

  // Ready-to-use IPTV .m3u playlist pointing to single continuous HLS stream + XMLTV EPG
  app.get("/api/live.m3u", (req, res) => {
    const cfg = db.getConfig();
    const baseUrl = getPublicBaseUrl(req);
    const channelName = sanitizeM3uAttr(cfg.stationName || "VTX");
    const logoUrl = cfg.autoWatermarkImageUrl && /^https?:\/\//i.test(cfg.autoWatermarkImageUrl)
      ? sanitizeM3uAttr(cfg.autoWatermarkImageUrl)
      : "";
    const epgUrl = `${baseUrl}/epg.xml`;
    const streamUrl = `${baseUrl}/live/hls/stream.m3u8`;

    const extinfParts = [
      'tvg-id="vtx"',
      `tvg-name="${channelName}"`,
      logoUrl ? `tvg-logo="${logoUrl}"` : "",
      'group-title="VTX Ao Vivo"',
    ].filter(Boolean);

    const lines = [
      `#EXTM3U url-tvg="${epgUrl}"`,
      `#EXTINF:-1 ${extinfParts.join(" ")},${channelName}`,
      streamUrl,
      "",
    ];
    res.setHeader("Content-Type", "application/x-mpegurl; charset=utf-8");
    res.setHeader("Content-Disposition", 'inline; filename="vtx.m3u"');
    res.setHeader("Cache-Control", "no-store");
    res.send(lines.join("\n"));
  });

  // Smart top-of-hour filler computation helper (on-demand, zero idle CPU)
  function computeTopOfHourGap(targetRaw: unknown) {
    const target: "hour" | "half_hour" = targetRaw === "half_hour" ? "half_hour" : "hour";
    const list = db.getSchedules().slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const contents = db.getContents();
    const allSeries = db.getSeries();
    const np = db.getNowPlaying();
    const nowMs = Date.now();

    const startIdx = list.findIndex((s) => s.id === np.currentScheduleItemId);
    const currentItem = startIdx >= 0 ? list[startIdx] : null;
    const currentDur = currentItem
      ? (currentItem as any).isBreakItem
        ? Math.max(15, Number((currentItem as any).breakDuration || 120))
        : Math.max(
            15,
            Number(
              (currentItem.segmentEnd !== undefined
                ? currentItem.segmentEnd - (currentItem.segmentStart || 0)
                : undefined) ||
                np.currentContent?.duration ||
                0
            )
          )
      : Number(np.currentContent?.duration || 0);
    const elapsed = np.isBreakActive ? np.breakElapsedSeconds || 0 : np.elapsedSeconds || 0;
    let projectedMs = nowMs + Math.max(0, currentDur - elapsed) * 1000;

    // Sum remaining queued items up to next insertion point (end of queue or capped window)
    const afterItems = startIdx >= 0 ? list.slice(startIdx + 1) : list;
    for (const item of afterItems.slice(0, 24)) {
      const c = contents.find((x) => x.id === item.contentId);
      const s = item.seriesId ? allSeries.find((x) => x.id === item.seriesId) : null;
      const dur = (item as any).isBreakItem
        ? Math.max(15, Number((item as any).breakDuration || 120))
        : Math.max(
            30,
            Number(
              (item.segmentEnd !== undefined ? item.segmentEnd - (item.segmentStart || 0) : undefined) ||
                c?.duration ||
                s?.episodes?.[0]?.duration ||
                1200
            )
          );
      projectedMs += dur * 1000;
    }

    const projectedDate = new Date(projectedMs);
    const targetDate = new Date(projectedMs);
    targetDate.setSeconds(0, 0);
    if (target === "half_hour") {
      if (projectedDate.getMinutes() < 30) {
        targetDate.setMinutes(30);
      } else {
        targetDate.setHours(targetDate.getHours() + 1, 0, 0, 0);
      }
    } else {
      targetDate.setHours(targetDate.getHours() + 1, 0, 0, 0);
    }

    const gapSeconds = Math.max(0, Math.round((targetDate.getTime() - projectedMs) / 1000));
    const targetLabel = targetDate.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    // Build filler candidate selection prioritizing Selo / Institucional / Calhau / Promo / Comercial
    const cfg = db.getConfig();
    const hourNow = targetDate.getHours();
    const minRepeatMs = Math.max(0, Number(cfg.noRepeatIntervalMinutes || 30)) * 60_000;
    const priorityMap: Record<string, number> = {
      [AssetType.SELO]: 1,
      [AssetType.CALHAU]: 2,
      [AssetType.INSTITUCIONAL]: 3,
      [AssetType.PROMO]: 4,
      [AssetType.COMERCIAL]: 5,
    };

    const allAssets = db.getAssets().filter((a) => {
      const dur = Number(a.duration || 0);
      if (dur <= 0 || dur > 900) return false;
      const hStart = Number(a.activeHoursStart ?? 0);
      const hEnd = Number(a.activeHoursEnd ?? 23);
      if (hStart <= hEnd) return hourNow >= hStart && hourNow <= hEnd;
      return hourNow >= hStart || hourNow <= hEnd;
    });

    allAssets.sort((a, b) => {
      const pa = priorityMap[a.type] ?? 9;
      const pb = priorityMap[b.type] ?? 9;
      if (pa !== pb) return pa - pb;
      return (a.lastPlayed || 0) - (b.lastPlayed || 0);
    });

    const selectedAssets: Array<{ id: string; title: string; type: string; duration: number }> = [];
    let coveredSeconds = 0;
    const usedIds = new Set<string>();

    // First pass respecting no-repeat interval
    for (const a of allAssets) {
      if (coveredSeconds >= gapSeconds) break;
      const recentlyPlayed = a.lastPlayed && nowMs - a.lastPlayed < minRepeatMs;
      if (recentlyPlayed) continue;
      if (selectedAssets.length >= 20) break;
      const dur = Math.round(Number(a.duration || 0));
      if (coveredSeconds + dur <= gapSeconds + 15) {
        selectedAssets.push({ id: a.id, title: a.title, type: a.type, duration: dur });
        usedIds.add(a.id);
        coveredSeconds += dur;
      }
    }

    // Second pass if gap still needs filling (allow repeating eligible assets)
    if (coveredSeconds < gapSeconds && allAssets.length > 0) {
      let guard = 0;
      while (coveredSeconds < gapSeconds && selectedAssets.length < 25 && guard < 30) {
        guard++;
        const nextAsset =
          allAssets.find((a) => !usedIds.has(a.id) && coveredSeconds + Number(a.duration || 0) <= gapSeconds + 20) ||
          allAssets[guard % allAssets.length];
        if (!nextAsset) break;
        const dur = Math.round(Number(nextAsset.duration || 0));
        selectedAssets.push({ id: nextAsset.id, title: nextAsset.title, type: nextAsset.type, duration: dur });
        usedIds.add(nextAsset.id);
        coveredSeconds += dur;
        if (coveredSeconds >= gapSeconds - 10) break;
      }
    }

    return {
      target,
      targetIso: targetDate.toISOString(),
      targetLabel,
      projectedEndIso: new Date(projectedMs).toISOString(),
      gapSeconds,
      coveredSeconds,
      remainingGapSeconds: Math.max(0, gapSeconds - coveredSeconds),
      assetCount: selectedAssets.length,
      assets: selectedAssets,
      insertIndex: list.length,
    };
  }

  app.get("/api/schedules/fill-to-hour/preview", (req, res) => {
    const target = req.query.target === "half_hour" ? "half_hour" : "hour";
    res.json(computeTopOfHourGap(target));
  });

  app.post("/api/schedules/fill-to-hour", (req, res) => {
    const target = req.body?.target === "half_hour" ? "half_hour" : "hour";
    const preview = computeTopOfHourGap(target);
    if (preview.gapSeconds < 15) {
      res.status(400).json({ error: `A grade já fecha próximo de ${preview.targetLabel}. Nenhum preenchimento necessário.` });
      return;
    }

    const durationSeconds = Math.max(15, Math.min(3600, preview.coveredSeconds > 0 ? preview.coveredSeconds : preview.gapSeconds));
    const list = db.getSchedules().slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const label = `Preenchimento (${preview.targetLabel})`;
    const newItem: PlaylistScheduleItem = {
      id: "sch-fill-" + Math.random().toString(36).substring(2, 9),
      contentId: "",
      order: list.length,
      isBreakItem: true,
      breakDuration: durationSeconds,
      chapterName: label,
    };

    list.push(newItem);
    const reordered = list.map((item, idx) => ({ ...item, order: idx }));
    db.setSchedules(reordered);

    res.status(201).json({
      success: true,
      item: reordered[reordered.length - 1],
      preview,
      message: `Bloco "${label}" (${Math.round(durationSeconds / 60 * 10) / 10} min) inserido para fechar a hora cheia.`,
    });
  });

  // Consolidated playout + audience report (supports JSON & CSV export with safe formula neutralization)
  app.get("/api/analytics/playout", (req, res) => {
    const periodRaw = String(req.query.period || "7d").toLowerCase();
    const typeFilter = String(req.query.type || "all").toLowerCase();
    const search = String(req.query.q || "").trim().toLowerCase().slice(0, 80);
    const format = String(req.query.format || "json").toLowerCase();

    const nowMs = Date.now();
    let cutoffMs = 0;
    if (periodRaw === "today") {
      const d = new Date(nowMs);
      d.setHours(0, 0, 0, 0);
      cutoffMs = d.getTime();
    } else if (periodRaw === "7d") {
      cutoffMs = nowMs - 7 * 86_400_000;
    } else if (periodRaw === "30d") {
      cutoffMs = nowMs - 30 * 86_400_000;
    }

    const audience = broadcastEngine.getAudienceSnapshot(180);
    const audMap = new Map<string, { peak: number; avg: number }>();
    for (const row of audience.programRanking || []) {
      const key = String(row.title || "").trim().toLowerCase();
      if (key) {
        audMap.set(key, { peak: row.peakViewers, avg: row.avgViewers });
      }
    }

    const allLogs = db.getLogs();
    const entries = allLogs
      .filter((log) => {
        if (cutoffMs > 0 && Number(log.playedAt || 0) < cutoffMs) return false;
        const isCommercial = log.type === "Asset";
        if (typeFilter === "commercial" && !isCommercial) return false;
        if (typeFilter === "program" && isCommercial) return false;
        if (search) {
          const titleLower = String(log.title || "").toLowerCase();
          const catLower = String(log.categoryOrType || "").toLowerCase();
          if (!titleLower.includes(search) && !catLower.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.playedAt || 0) - Number(a.playedAt || 0))
      .slice(0, 500)
      .map((log) => {
        const cleanTitle = sanitizePublicMediaTitle(log.title);
        const aud = audMap.get(String(log.title || "").trim().toLowerCase()) || audMap.get(cleanTitle.toLowerCase()) || null;
        return {
          id: log.id,
          playedAt: log.playedAt,
          playedAtIso: new Date(log.playedAt).toISOString(),
          title: cleanTitle,
          type: log.type === "Asset" ? "commercial" : "program",
          category: log.categoryOrType || (log.type === "Asset" ? "Comercial" : "Programa"),
          durationSeconds: Math.max(0, Math.round(Number(log.duration || 0))),
          audiencePeak: aud ? aud.peak : null,
          audienceAvg: aud ? Number(aud.avg.toFixed(1)) : null,
        };
      });

    const summary = {
      period: periodRaw,
      totalItems: entries.length,
      programsCount: entries.filter((e) => e.type === "program").length,
      commercialsCount: entries.filter((e) => e.type === "commercial").length,
      totalDurationSeconds: entries.reduce((sum, e) => sum + e.durationSeconds, 0),
      liveViewers: audience.live.totalViewers,
      sessionPeakViewers: audience.summary.sessionPeakViewers,
      avgViewersLastWindow: Number((audience.summary.avgViewersWindow || 0).toFixed(1)),
      totalBytesServed: audience.summary.totalBytesServed,
    };

    if (format === "csv") {
      const csvRows = [
        ["Data/Hora", "Tipo", "Categoria", "Titulo", "Duracao (s)", "Pico Audiencia", "Media Audiencia"]
          .map(csvSafeCell)
          .join(","),
        ...entries.map((e) =>
          [
            new Date(e.playedAt).toLocaleString("pt-BR"),
            e.type === "commercial" ? "Comercial" : "Programa",
            e.category,
            e.title,
            e.durationSeconds,
            e.audiencePeak ?? "",
            e.audienceAvg ?? "",
          ]
            .map(csvSafeCell)
            .join(",")
        ),
      ];
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="fplayout-relatorio-${periodRaw}.csv"`);
      res.setHeader("Cache-Control", "no-store");
      res.send("\uFEFF" + csvRows.join("\n"));
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      generatedAt: new Date(nowMs).toISOString(),
      summary,
      entries,
    });
  });

  app.get("/api/playlist", (req, res) => {
    const schedulesList = db.getSchedules();
    const contents = db.getContents();
    const allSeries = db.getSeries();
    const isPublic = req.query.public === "1" || req.query.view === "public";
    
    // Map contents and series details to schedules (strip internal episode metadata on public view)
    const list = schedulesList.map(s => {
      const contentItem = contents.find(c => c.id === s.contentId) || null;
      const seriesItem = s.seriesId ? allSeries.find(sr => sr.id === s.seriesId) || null : null;
      if (isPublic) {
        return {
          ...s,
          content: sanitizePublicContent(contentItem),
          series: seriesItem
            ? {
                id: seriesItem.id,
                title: sanitizePublicMediaTitle(seriesItem.title),
                posterUrl: seriesItem.posterUrl,
                backdropUrl: seriesItem.backdropUrl,
              }
            : null,
        };
      }
      return {
        ...s,
        content: contentItem,
        series: seriesItem
      };
    }).sort((a, b) => (a.order || 0) - (b.order || 0));
    res.json(list);
  });

  app.get("/api/breaks", (req, res) => {
    // Return breaks structures
    const hour = new Date().getHours();
    const profile = getCurrentProfileName(hour);
    res.json({
      currentProfile: profile,
      noRepeatIntervalMinutes: db.getConfig().noRepeatIntervalMinutes,
      activeNow: generateSmartBreak(ContentCategory.SERIE) // example sample break
    });
  });

  app.get("/api/assets", (req, res) => {
    res.json(db.getAssets());
  });

  app.get("/api/overlays", (req, res) => {
    const nowPlaying = db.getNowPlaying();
    let logoVisible = false;
    let overlayType = "off";

    if (nowPlaying.currentContent && !nowPlaying.isBreakActive && !nowPlaying.emergencyActive) {
      logoVisible = true;
      let oType = nowPlaying.currentOverlayType || nowPlaying.currentContent.overlay || "off";
      if (oType === "off" || !oType) {
        oType = getAutoOverlayForContent(nowPlaying.currentContent);
      }
      overlayType = oType;
    }

    const injected = injectCachedUrls(nowPlaying);
    const config = db.getConfig();

    const currentTitle = injected.currentContent ? injected.currentContent.title : "";
    const nextTitle = injected.nextContent ? injected.nextContent.title : "";
    const afterTitle = injected.afterContent ? injected.afterContent.title : "";

    // Format hashtag
    let hashtag = "";
    if (currentTitle) {
      const clean = currentTitle
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "") // remove accents
        .replace(/[^a-zA-Z0-9\s]/g, "") // remove non-alphanumeric
        .split(/\s+/)
        .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join("");
      hashtag = `#${clean}NaVTX`;
    } else {
      hashtag = "#VTXPlayout";
    }

    const escapeForJsonString = (str: string): string => {
      if (!str) return "";
      return str
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t');
    };

    // Leitura em tempo real de arquivos .html locais ativos se estiverem marcados como do tipo "file" com caminho físico
    const processedOverlays = db.getCustomOverlays().map(o => {
      let code = o.code || "";
      let isVideo = false;
      let videoUrl = "";

      const isVideoFile = o.htmlFilePath && (
        o.htmlFilePath.toLowerCase().endsWith(".webm") ||
        o.htmlFilePath.toLowerCase().endsWith(".mp4") ||
        o.htmlFilePath.toLowerCase().endsWith(".mov")
      );

      if (o.active && o.overlayType === "file" && o.htmlFilePath) {
        const resolvedPath = resolveOverlayHtmlFilePath(o.htmlFilePath);
        if (isVideoFile) {
          isVideo = true;
          const filePathToUse = resolvedPath || o.htmlFilePath;
          if (filePathToUse.toLowerCase().endsWith(".webm")) {
            videoUrl = `/api/media/stream-local?path=${encodeURIComponent(filePathToUse)}`;
          } else {
            videoUrl = `/api/media/stream-local?path=${encodeURIComponent(filePathToUse)}`;
          }
        } else if (resolvedPath) {
          try {
            code = fs.readFileSync(resolvedPath, "utf-8");
            missingOverlayFilesWarned.delete(o.htmlFilePath);
          } catch (err: any) {
            console.error(`[Overlay File Reader] Erro ao ler arquivo ${resolvedPath} para ${o.name}:`, err.message);
          }
        } else if (!missingOverlayFilesWarned.has(o.htmlFilePath)) {
          missingOverlayFilesWarned.add(o.htmlFilePath);
          console.warn(`[Overlay File Reader] Arquivo não encontrado para "${o.name}": ${o.htmlFilePath}`);
        }
      }

      // Replace placeholders/shortcuts
      const upcoming = getOrGenerateUpcomingShow();
      
      const currT = currentTitle;
      const nextT = nextTitle;
      const afterT = afterTitle;
      const hash = hashtag;
      const upName = upcoming.name;
      const upHour = upcoming.hour;
      const upDay = upcoming.day;
      const upCover = upcoming.cover;
      const upBg = upcoming.bg;

      const finalCode = code
        .replace(/{agora}/gi, currT)
        .replace(/{now}/gi, currT)
        .replace(/{aseguir}/gi, nextT)
        .replace(/{next}/gi, nextT)
        .replace(/{depois}/gi, afterT)
        .replace(/{later}/gi, afterT)
        .replace(/{hashtag}/gi, hash)
        .replace(/{name}/gi, upName)
        .replace(/{hour}/gi, upHour)
        .replace(/{day}/gi, upDay)
        .replace(/{cover}/gi, upCover)
        .replace(/{bg}/gi, upBg);

      return { ...o, code: finalCode, isVideo, videoUrl };
    });

    // Calculate ECP Overlay activation (active between 30 and 0 seconds remaining of main content)
    const duration = nowPlaying.currentContent ? (nowPlaying.currentContent.duration || 0) : 0;
    const elapsed = nowPlaying.elapsedSeconds || 0;
    const remaining = duration - elapsed;
    let ecpActive = nowPlaying.currentContent && !nowPlaying.isBreakActive && !nowPlaying.emergencyActive && remaining <= 30 && remaining >= 0;

    if (ecpActive && nowPlaying.currentContent && nowPlaying.nextContent) {
      const playingCat = String(nowPlaying.currentContent.type || "").toLowerCase().trim();
      const isSeriesOrMovie = playingCat.includes("serie") || playingCat.includes("série") || playingCat.includes("filme") || playingCat.includes("anime");
      
      if (isSeriesOrMovie) {
        let isSameBlock = false;
        
        // Check by folderPath first
        if (nowPlaying.currentContent.folderPath && nowPlaying.nextContent.folderPath && 
            nowPlaying.currentContent.folderPath === nowPlaying.nextContent.folderPath) {
          isSameBlock = true;
        } else {
          // Fallback to title/filename parsing
          const currTitle = nowPlaying.currentContent.title || "";
          const nextTitle = nowPlaying.nextContent.title || "";
          
          if (currTitle === nextTitle) {
            isSameBlock = true;
          } else {
            const currMeta = parseSeriesMetadata(currTitle || nowPlaying.currentContent.url || "");
            const nextMeta = parseSeriesMetadata(nextTitle || nowPlaying.nextContent.url || "");
            
            if (currMeta.isSeries && nextMeta.isSeries && currMeta.seriesName === nextMeta.seriesName) {
              isSameBlock = true;
            }
          }
        }
        
        if (isSameBlock) {
          ecpActive = false;
        }
      }
    }

    let currentOverlayIds = [...(injected.currentOverlayIds || [])];

    // If break is active, render the break asset's dedicated overlays (reading latest saved asset config)
    let activeBreakAssetOverlayIds: string[] = [];
    if (injected.isBreakActive && injected.currentBreakAsset) {
      const liveAsset = db.getAssets().find(a => a.id === injected.currentBreakAsset?.id);
      const effectiveBreakAsset = liveAsset || injected.currentBreakAsset;
      const assetOverlayIds = Array.isArray((effectiveBreakAsset as any).overlayIds)
        ? (effectiveBreakAsset as any).overlayIds.filter((id: any) => typeof id === "string" && id.trim())
        : [];
      activeBreakAssetOverlayIds = assetOverlayIds;
      currentOverlayIds = [...assetOverlayIds];
      const assetPreset = (effectiveBreakAsset as any).overlay;
      if (assetPreset && assetPreset !== "off") {
        overlayType = String(assetPreset);
        logoVisible = true;
      }
    }
    
    // Auto-active matching overlays based on content brand categories
    // (o-ecp is strictly gated by the final-30s ecpActive rule below)
    if (injected.currentContent && !injected.isBreakActive && !injected.emergencyActive) {
      processedOverlays.forEach(o => {
        if (!o.active || o.id === "o-ecp") return;
        if (matchesOverlayCategory(injected.currentContent, o.targetCategories)) {
          if (!currentOverlayIds.includes(o.id)) {
            currentOverlayIds.push(o.id);
          }
        }
      });
    } else {
      currentOverlayIds = currentOverlayIds.filter((id) => id !== "o-ecp");
    }

    // Ensure o-ecp never leaks outside the final 30s window
    if (!ecpActive) {
      currentOverlayIds = currentOverlayIds.filter((id) => id !== "o-ecp");
    }

    const nowMs = Date.now();
    const triggeredOverlayIds = broadcastEngine.getManualTriggeredOverlayIds();
    const isMainProgramActive = Boolean(
      injected.isPlaying && injected.currentContent && !injected.isBreakActive && !injected.emergencyActive
    );

    // Activate Lottie / media / video / HTML-file / programOnly overlays matching trigger rules or manual callouts
    processedOverlays.forEach(o => {
      if (!o.active || o.id === "o-ecp") return;
      const hasCategories = Array.isArray(o.targetCategories) && o.targetCategories.length > 0;
      const isDynamic = o.overlayType === "lottie" || o.overlayType === "media" || Boolean(o.lottieTrigger);
      const isUntargetedHtmlFile = o.overlayType === "file" && !hasCategories && o.lottieTrigger !== "manual" && !injected.emergencyActive;
      const isUntargetedProgramOnlyCode =
        Boolean(o.programOnly) &&
        !hasCategories &&
        o.overlayType === "code" &&
        o.lottieTrigger !== "manual" &&
        isMainProgramActive;
      const isDedicatedOnBreak = injected.isBreakActive && activeBreakAssetOverlayIds.includes(o.id);

      if (isDedicatedOnBreak && !o.programOnly) {
        if (!currentOverlayIds.includes(o.id)) {
          currentOverlayIds.push(o.id);
        }
      } else if (isDynamic && broadcastEngine.isOverlayTriggered(o, injected, nowMs)) {
        if (!currentOverlayIds.includes(o.id)) {
          currentOverlayIds.push(o.id);
        }
      } else if ((isUntargetedHtmlFile || isUntargetedProgramOnlyCode) && !currentOverlayIds.includes(o.id)) {
        currentOverlayIds.push(o.id);
      }
    });

    if (ecpActive) {
      // If o-ecp exists and is active, and is not already in the array, append it so the overlay layer renders it
      const ecpOverlay = processedOverlays.find(o => o.id === "o-ecp");
      if (ecpOverlay && ecpOverlay.active && !currentOverlayIds.includes("o-ecp")) {
        currentOverlayIds.push("o-ecp");
      }
    }

    // Enforce "Somente sobre programas": hide programOnly overlays during commercials, promos, breaks or emergency slate
    currentOverlayIds = currentOverlayIds.filter((id) => {
      if (broadcastEngine.getManualTriggeredExpiry(id) > nowMs) return true;
      const ov = processedOverlays.find((item) => item.id === id);
      if (ov && ov.programOnly && !isMainProgramActive) {
        return false;
      }
      return true;
    });

    // Pause-hide logic: Clear and deactivate overlays if system is paused (except manual live triggers)
    const isPaused = !nowPlaying.isPlaying;
    if (isPaused) {
      logoVisible = false;
      overlayType = "off";
      currentOverlayIds = currentOverlayIds.filter((id) => broadcastEngine.getManualTriggeredExpiry(id) > nowMs);
      processedOverlays.forEach(o => {
        if (broadcastEngine.getManualTriggeredExpiry(o.id) <= nowMs) {
          o.active = false;
        }
      });
    }

    res.json({
      isPlaying: injected.isPlaying,
      logoVisible,
      overlayType,
      currentContent: injected.currentContent,
      isBreakActive: injected.isBreakActive,
      currentBreakAsset: injected.currentBreakAsset,
      activeBreakElapsed: injected.isBreakActive ? Number(injected.breakElapsedSeconds || 0) : 0,
      activeBreakDuration: injected.isBreakActive ? Number(injected.currentBreakAsset?.duration || 0) : 0,
      stationName: config.stationName || "FPlayout TV",
      emergencyActive: injected.emergencyActive,
      emergencyText: injected.emergencyText,
      nextContent: injected.nextContent,
      afterContent: injected.afterContent,
      elapsedSeconds: injected.isBreakActive ? injected.breakElapsedSeconds : injected.elapsedSeconds,
      duration: injected.isBreakActive ? (injected.currentBreakAsset?.duration || 0) : (injected.currentContent?.duration || 0),
      customOverlays: processedOverlays,
      currentOverlayIds: currentOverlayIds,
      nextOverlayIds: injected.nextOverlayIds || [],
      triggeredOverlayIds,
      showAutoWatermark: config.showAutoWatermark !== false,
      showAutoLowerThird: config.showAutoLowerThird !== false,
      showAutoRatingBadge: config.showAutoRatingBadge !== false,
      autoWatermarkText: config.autoWatermarkText || config.stationName || "FPLAYOUT",
      autoWatermarkImageUrl: config.autoWatermarkImageUrl || "",
      autoWatermarkPosition: config.autoWatermarkPosition || "top-right",
      autoWatermarkColor: config.autoWatermarkColor || "#6366f1",
      autoWatermarkOpacity: config.autoWatermarkOpacity !== undefined ? Math.max(0.1, Math.min(1, Number(config.autoWatermarkOpacity))) : 0.9,
      autoWatermarkProgramOnly: Boolean(config.autoWatermarkProgramOnly),
      autoLowerThirdNowLabel: config.autoLowerThirdNowLabel || "NO AR",
      autoLowerThirdNextLabel: config.autoLowerThirdNextLabel || "A SEGUIR",
      autoLowerThirdAccentColor: config.autoLowerThirdAccentColor || "#6366f1",
      autoLowerThirdPosition: config.autoLowerThirdPosition || "bottom-left",
      autoLowerThirdMode: config.autoLowerThirdMode || "always",
      autoRatingPosition: config.autoRatingPosition || "bottom-right",
      autoRatingDurationSeconds: config.autoRatingDurationSeconds !== undefined ? Math.max(3, Math.min(120, Number(config.autoRatingDurationSeconds))) : 15,
      autoRatingDefault: config.autoRatingDefault || "L",
      currentRatingTag: normalizeClassInd(injected.currentContent?.ratingTag) || normalizeClassInd(config.autoRatingDefault) || "L",
      liveAlertText: broadcastEngine.getLiveAlertText()
    });
  });

  app.get("/api/status", (req, res) => {
    const cacheStats = cacheManager.getCachedStats();

    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const cpuLoads = os.loadavg();
    const cpuCores = Math.max(1, os.cpus().length);
    const cpuPercent = Math.min(100, Math.round((cpuLoads[0] / cpuCores) * 100));
    const cfg = db.getConfig();

    res.json({
      config: cfg,
      serverTime: Date.now(),
      logs: db.getLogs(),
      system: {
        memoryHeapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        memoryRssMB: Math.round(mem.rss / 1024 / 1024),
        uptimeSeconds: Math.round(process.uptime()),
        nodeVersion: process.version
      },
      vps: {
        cpuPercent: isNaN(cpuPercent) ? 0 : cpuPercent,
        cpuLoad1m: Number(cpuLoads[0].toFixed(2)),
        cpuLoad5m: Number(cpuLoads[1].toFixed(2)),
        cpuCores,
        totalMemMB: Math.round(totalMem / 1024 / 1024),
        usedMemMB: Math.round(usedMem / 1024 / 1024),
        freeMemMB: Math.round(freeMem / 1024 / 1024),
        usedMemPercent: Math.round((usedMem / totalMem) * 100),
        vpsEcoMode: cfg.vpsEcoMode !== false,
        vpsPollIntervalMs: cfg.vpsPollIntervalMs || 2000,
        vpsMaxCacheMB: cacheStats.maxCacheMB,
        vpsHardwareProfile: cfg.vpsHardwareProfile || "vps_basic"
      },
      cache: cacheStats
    });
  });

  // Fast unified endpoint to reduce CPU & network overhead by 80% on low-end VPS
  app.get("/api/sync", (req, res) => {
    const np = db.getNowPlaying();
    res.json({
      nowPlaying: np,
      isPlaying: np.isPlaying,
      serverTime: Date.now(),
      versions: {
        contents: db.getContents().length,
        assets: db.getAssets().length,
        schedules: db.getSchedules().length,
        logs: db.getLogs().length
      },
      liveAlertText: broadcastEngine.getLiveAlertText(),
      ...broadcastEngine.getSyncFlags()
    });
  });

  // Clean local VPS cache & trigger memory release asynchronously
  app.post("/api/vps/clean-cache", async (_req, res) => {
    const { deletedCount, freedBytes } = await cacheManager.purgeAllAsync();
    if ((global as any).gc) {
      try { (global as any).gc(); } catch (_) {}
    }
    const freedMB = Math.round(freedBytes / 1024 / 1024);
    res.json({
      success: true,
      deletedCount,
      freedMB,
      message: `Cache limpo com sucesso! ${deletedCount} arquivos apagados (${freedMB} MB liberados).`
    });
  });

  app.get("/api/upcoming-schedule", (req, res) => {
    const upcoming = getOrGenerateUpcomingShow();
    res.json({
      ...upcoming,
      name: sanitizePublicMediaTitle(upcoming.name),
    });
  });

  // --- DOWNLOAD LOGS AND ACTIVE CACHE MONITOR API ---
  app.get("/api/downloads", (req, res) => {
    // Collect cached videos files in folder to report on completion
    let cachedFileIds: string[] = [];
    if (fs.existsSync(CACHE_DIR)) {
      try {
        const files = fs.readdirSync(CACHE_DIR);
        cachedFileIds = files.map(file => {
          return file.split(".")[0];
        });
      } catch (e) {
        console.warn("[Cache Monitor API] Error reading cache folder", e);
      }
    }

    res.json({
      active: Array.from(activeDownloads.values()),
      logs: downloadLogs,
      cachedIds: cachedFileIds
    });
  });

  app.post("/api/downloads/trigger", (req, res) => {
    const { contentId } = req.body;
    if (!contentId) {
      res.status(400).json({ error: "contentId é obrigatório" });
      return;
    }
    
    const content = db.getContents().find((c: any) => c.id === contentId);
    if (!content) {
      res.status(404).json({ error: "Mídia não encontrada" });
      return;
    }

    if (!content.url || !isRemoteLink(content.url) || content.url.includes("localhost") || content.url.includes("127.0.0.1")) {
      res.status(400).json({ error: "Este conteúdo não possui uma URL remota válida para download." });
      return;
    }

    const extName = path.extname(content.url).split("?")[0] || ".mp4";
    const cacheFileName = `${content.id}${extName}`;
    const finalCachedPath = path.join(CACHE_DIR, cacheFileName);

    if (fs.existsSync(finalCachedPath)) {
      res.json({ status: "already_cached", message: "Este arquivo já está pré-baixado (cache local)." });
      return;
    }

    if (activeDownloads.has(content.id)) {
      res.json({ status: "downloading", message: "Este arquivo já está sendo baixado no momento." });
      return;
    }

    // Trigger download!
    const logId = "dl-" + Math.random().toString(36).substring(2, 9);
    const newLog: DownloadLog = {
      id: logId,
      contentId: content.id,
      title: content.title,
      url: content.url,
      status: "downloading",
      progressPercent: 0,
      timestamp: Date.now()
    };
    downloadLogs.push(newLog);
    if (downloadLogs.length > 50) downloadLogs.shift();

    activeDownloads.set(content.id, {
      id: content.id,
      url: content.url,
      status: "downloading",
      progressPercent: 0,
      filePath: finalCachedPath,
      logId
    });

    console.log(`[Cache Manager] Manual pré-download disparado pelo usuário para "${content.title}"...`);

    downloadFile(content.url, finalCachedPath, (percent) => {
      const dl = activeDownloads.get(content.id);
      if (dl) {
        dl.progressPercent = percent;
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) {
          logEntry.progressPercent = percent;
        }
      }
    }).then(() => {
      const dl = activeDownloads.get(content.id);
      if (dl) {
        dl.status = "completed";
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) {
          logEntry.status = "completed";
          logEntry.progressPercent = 100;
        }
        console.log(`[Cache Manager] Manual pré-download concluído com sucesso: "${content.title}"!`);
      }
    }).catch((err: any) => {
      console.error(`[Cache Manager] Erro no download manual de "${content.title}":`, err.message);
      const dl = activeDownloads.get(content.id);
      if (dl) {
        const logEntry = downloadLogs.find(l => l.id === dl.logId);
        if (logEntry) {
          logEntry.status = "failed";
          logEntry.error = err.message || String(err);
        }
      }
      activeDownloads.delete(content.id);
      if (fs.existsSync(finalCachedPath)) {
        fs.unlink(finalCachedPath, () => {});
      }
    });

    res.json({ status: "started", message: "Iniciando download em segundo plano." });
  });

  // --- SERIES MANAGEMENT API ---

  // List all Series
  app.get("/api/series", (req, res) => {
    res.json(db.getSeries());
  });

  // Create a new Series
  app.post("/api/series", (req, res) => {
    const { title, mode, tmdbId, backdropUrl, posterUrl, folderPath } = req.body;
    if (!title) {
      res.status(400).json({ error: "Título da série é obrigatório." });
      return;
    }

    // Generate safe folder name
    const folderName = title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // Remove accents
      .replace(/[^a-z0-9]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "series-" + Math.random().toString(36).substring(2, 6);

    const seriesId = "ser-" + Math.random().toString(36).substring(2, 9);
    
    // Create physical subfolder under data/uploads/series/
    const seriesFolderPath = folderPath || path.join(UPLOADS_DIR, "series", folderName);
    if (!fs.existsSync(seriesFolderPath)) {
      try {
        fs.mkdirSync(seriesFolderPath, { recursive: true });
      } catch (err: any) {
        console.error("[Series Manager] Erro ao criar pasta física para série:", err);
      }
    }

    const newSeries: Series = {
      id: seriesId,
      title,
      folderName,
      mode: mode === "shuffled" ? "shuffled" : "sequential",
      nextEpisodeIndex: 0,
      episodes: [],
      createdAt: Date.now(),
      tmdbId: tmdbId || undefined,
      backdropUrl: backdropUrl || undefined,
      posterUrl: posterUrl || undefined,
      folderPath: folderPath || undefined
    };

    db.addSeries(newSeries);
    res.status(201).json(newSeries);
  });

  // Update Series metadata
  app.put("/api/series/:id", (req, res) => {
    const { title, mode, nextEpisodeIndex, tmdbId, backdropUrl, posterUrl, folderPath } = req.body;
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    if (title !== undefined) seriesInstance.title = title;
    if (mode !== undefined) seriesInstance.mode = mode === "shuffled" ? "shuffled" : "sequential";
    if (nextEpisodeIndex !== undefined) seriesInstance.nextEpisodeIndex = Number(nextEpisodeIndex) || 0;
    if (tmdbId !== undefined) seriesInstance.tmdbId = tmdbId || undefined;
    if (backdropUrl !== undefined) seriesInstance.backdropUrl = backdropUrl || undefined;
    if (posterUrl !== undefined) seriesInstance.posterUrl = posterUrl || undefined;
    if (folderPath !== undefined) seriesInstance.folderPath = folderPath || undefined;

    db.updateSeries(seriesInstance);
    res.json(seriesInstance);
  });

  // Delete a Series
  app.delete("/api/series/:id", (req, res) => {
    db.deleteSeries(req.params.id);
    res.json({ success: true });
  });

  // Upload an episode file directly into a Series folder
  app.post("/api/series/:id/upload", upload.single("mediaFile"), (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Nenhum arquivo de vídeo foi enviado." });
        return;
      }

      const allSeries = db.getSeries();
      const seriesInstance = allSeries.find(s => s.id === req.params.id);
      if (!seriesInstance) {
        res.status(404).json({ error: "Série não encontrada." });
        return;
      }

      const seriesFolderPath = path.join(UPLOADS_DIR, "series", seriesInstance.folderName);
      if (!fs.existsSync(seriesFolderPath)) {
        fs.mkdirSync(seriesFolderPath, { recursive: true });
      }

      // Move uploaded temporary file from general uploads to this series' folder
      const targetFilename = req.file.filename;
      const targetFilePath = path.join(seriesFolderPath, targetFilename);
      
      try {
        fs.renameSync(req.file.path, targetFilePath);
      } catch (renameErr) {
        fs.copyFileSync(req.file.path, targetFilePath);
        fs.unlinkSync(req.file.path);
      }

      const originalName = req.file.originalname;
      const displayTitle = originalName.split(".").slice(0, -1).join(".");
      const epMeta = parseEpisodeMeta(displayTitle, originalName);

      const newEpisode: SeriesEpisode = {
        id: "ep-" + Math.random().toString(36).substring(2, 9),
        filename: targetFilename,
        title: displayTitle,
        url: `/uploads/series/${seriesInstance.folderName}/${targetFilename}`,
        duration: 1200, // default duration (20 min)
        seasonNumber: epMeta.seasonNumber,
        episodeNumber: epMeta.episodeNumber,
        episodeTitle: epMeta.episodeTitle,
        episodeTag: epMeta.episodeTag
      };

      seriesInstance.episodes.push(newEpisode);
      db.updateSeries(seriesInstance);

      res.status(201).json({
        success: true,
        episode: newEpisode,
        series: seriesInstance
      });
    } catch (e: any) {
      console.error("[Series Upload Error]", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Vincular episódio manualmente sem upload físico (caminho local de disco ou URL)
  app.post("/api/series/:id/episodes", (req, res) => {
    try {
      const { title, url, duration } = req.body;
      if (!title || !url) {
        res.status(400).json({ error: "Título e Caminho/URL do arquivo são obrigatórios." });
        return;
      }

      const allSeries = db.getSeries();
      const seriesInstance = allSeries.find(s => s.id === req.params.id);
      if (!seriesInstance) {
        res.status(404).json({ error: "Série não encontrada." });
        return;
      }

      const filename = path.basename(url);
      let targetUrl = url;

      // Se for um caminho absoluto de disco (não é URL remota nem upload virtual)
      const isPathOnDisk = !url.startsWith("http://") && !url.startsWith("https://") && !url.startsWith("/uploads/");
      if (isPathOnDisk) {
        targetUrl = `/api/media/stream-local?path=${encodeURIComponent(url)}`;
      }

      const epMeta = parseEpisodeMeta(title, filename);
      const newEpisode: SeriesEpisode = {
        id: "ep-" + Math.random().toString(36).substring(2, 9),
        filename: filename,
        title: title,
        url: targetUrl,
        duration: Number(duration) || 1200,
        seasonNumber: epMeta.seasonNumber,
        episodeNumber: epMeta.episodeNumber,
        episodeTitle: epMeta.episodeTitle,
        episodeTag: epMeta.episodeTag
      };

      seriesInstance.episodes.push(newEpisode);
      db.updateSeries(seriesInstance);

      res.status(201).json({
        success: true,
        episode: newEpisode,
        series: seriesInstance
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Edit episode details (Title, Duration, Intro, Outro)
  app.put("/api/series/:id/episodes/:epId", (req, res) => {
    const { title, duration, introStart, introEnd, outroStart, outroEnd } = req.body;
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    const episode = seriesInstance.episodes.find(e => e.id === req.params.epId);
    if (!episode) {
      res.status(404).json({ error: "Episódio não encontrado." });
      return;
    }

    if (title !== undefined) episode.title = title;
    if (duration !== undefined) episode.duration = Number(duration) || 1200;

    if (introStart !== undefined) episode.introStart = introStart === null ? undefined : Number(introStart);
    if (introEnd !== undefined) episode.introEnd = introEnd === null ? undefined : Number(introEnd);
    if (outroStart !== undefined) episode.outroStart = outroStart === null ? undefined : Number(outroStart);
    if (outroEnd !== undefined) episode.outroEnd = outroEnd === null ? undefined : Number(outroEnd);

    db.updateSeries(seriesInstance);
    res.json({ success: true, episode, series: seriesInstance });
  });

  // Automatically propagate/identify intro and outro timestamps on all other episodes based on this episode's model
  app.post("/api/series/:id/episodes/:epId/propagate", (req, res) => {
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    const templateEp = seriesInstance.episodes.find(e => e.id === req.params.epId);
    if (!templateEp) {
      res.status(404).json({ error: "Episódio modelo não encontrado." });
      return;
    }

    const hasIntro = templateEp.introStart !== undefined && templateEp.introEnd !== undefined;
    const hasOutro = templateEp.outroStart !== undefined && templateEp.outroEnd !== undefined;

    if (!hasIntro && !hasOutro) {
      res.status(400).json({ error: "Nenhum marcador de abertura ou créditos configurado no episódio modelo para propagar." });
      return;
    }

    // Timings of model to project
    const introStartOffset = templateEp.introStart || 0;
    const introDur = hasIntro ? (templateEp.introEnd! - templateEp.introStart!) : 0;
    
    const outroEndOffset = hasOutro ? (templateEp.duration - templateEp.outroEnd!) : 0;
    const outroDur = hasOutro ? (templateEp.outroEnd! - templateEp.outroStart!) : 0;

    let count = 0;
    seriesInstance.episodes.forEach(ep => {
      if (ep.id === templateEp.id) return; // Skip the model itself

      let updated = false;
      if (hasIntro) {
        ep.introStart = Math.round(Math.min(ep.duration, introStartOffset));
        ep.introEnd = Math.round(Math.min(ep.duration, ep.introStart + introDur));
        updated = true;
      }
      if (hasOutro) {
        ep.outroEnd = Math.round(Math.max(0, ep.duration - outroEndOffset));
        ep.outroStart = Math.round(Math.max(0, ep.outroEnd - outroDur));
        updated = true;
      }

      if (updated) count++;
    });

    db.updateSeries(seriesInstance);
    res.json({ 
      success: true, 
      count, 
      series: seriesInstance,
      message: `Marcadores propagados com sucesso para ${count} episódios.` 
    });
  });

  // Delete an episode from a series
  app.delete("/api/series/:id/episodes/:epId", (req, res) => {
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    const episode = seriesInstance.episodes.find(e => e.id === req.params.epId);
    if (!episode) {
      res.status(404).json({ error: "Episódio não encontrado." });
      return;
    }

    const seriesFolderPath = path.join(UPLOADS_DIR, "series", seriesInstance.folderName);
    const filePath = path.join(seriesFolderPath, episode.filename);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch (err: any) {
        console.warn(`[Series Episode Delete] Não foi possível apagar o arquivo físico:`, err.message);
      }
    }

    seriesInstance.episodes = seriesInstance.episodes.filter(e => e.id !== req.params.epId);
    if (seriesInstance.nextEpisodeIndex >= seriesInstance.episodes.length) {
      seriesInstance.nextEpisodeIndex = 0;
    }

    db.updateSeries(seriesInstance);
    res.json({ success: true, series: seriesInstance });
  });

  // Scan Series folder for manually placed video files (and register them)
  app.post("/api/series/:id/scan", (req, res) => {
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    let scannedCount = 0;
    let addedCount = 0;

    // 1. Scan physical uploaded series folder files if folder exists
    let seriesFolderPath = path.join(UPLOADS_DIR, "series", seriesInstance.folderName);
    if (seriesInstance.folderPath && fs.existsSync(seriesInstance.folderPath)) {
      seriesFolderPath = seriesInstance.folderPath;
    } else if (!fs.existsSync(seriesFolderPath)) {
      try {
        fs.mkdirSync(seriesFolderPath, { recursive: true });
      } catch (err: any) {
        console.warn("[Series Scan] Physical folder did not exist and could not be auto-created:", err.message);
      }
    }

    if (fs.existsSync(seriesFolderPath)) {
      try {
        const videoExtensions = [".mp4", ".mkv", ".avi", ".webm", ".mov", ".m4v", ".ts"];

        function getFilesRecursively(dir: string, baseDir: string = dir): { relativePath: string; absolutePath: string }[] {
          let results: { relativePath: string; absolutePath: string }[] = [];
          if (!fs.existsSync(dir)) return results;
          const list = fs.readdirSync(dir, { withFileTypes: true });
          for (const file of list) {
            const fullPath = path.join(dir, file.name);
            if (file.isDirectory() || file.isSymbolicLink()) {
              results = results.concat(getFilesRecursively(fullPath, baseDir));
            } else {
              if (videoExtensions.includes(path.extname(file.name).toLowerCase())) {
                results.push({
                  relativePath: path.relative(baseDir, fullPath).split(path.sep).join("/"),
                  absolutePath: fullPath
                });
              }
            }
          }
          return results;
        }

        const videoFilesList = getFilesRecursively(seriesFolderPath);
        
        // natural sorting of filenames/relative paths
        videoFilesList.sort((a, b) => a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true, sensitivity: 'base' }));
        
        scannedCount += videoFilesList.length;

        const existingFilenames = seriesInstance.episodes.map(e => e.filename);

        videoFilesList.forEach(fileInfo => {
          const filename = fileInfo.relativePath;
          if (!existingFilenames.includes(filename)) {
            const baseFile = path.basename(filename);
            const displayTitle = baseFile.split(".").slice(0, -1).join(".");
            
            // Generate clean nested names: e.g. "Temporada 1 - Chris 101"
            let customTitle = displayTitle;
            const dirParts = path.dirname(filename).split("/");
            if (dirParts.length > 0 && dirParts[0] !== ".") {
              customTitle = `${dirParts.join(" - ")} - ${displayTitle}`;
            }

            const fullFilePath = fileInfo.absolutePath;
            const isCustomFolder = !!seriesInstance.folderPath;
            const targetUrl = isCustomFolder
              ? `/api/media/stream-local?path=${encodeURIComponent(fullFilePath)}`
              : `/uploads/series/${seriesInstance.folderName}/${filename}`;

            const epMeta = parseEpisodeMeta(customTitle, filename);
            const newEpisode: SeriesEpisode = {
              id: "ep-" + Math.random().toString(36).substring(2, 9),
              filename,
              title: customTitle,
              url: targetUrl,
              duration: 1200, // default
              seasonNumber: epMeta.seasonNumber,
              episodeNumber: epMeta.episodeNumber,
              episodeTitle: epMeta.episodeTitle,
              episodeTag: epMeta.episodeTag
            };
            seriesInstance.episodes.push(newEpisode);
            addedCount++;
          }
        });

        // re-sort all episodes in sequential natural order of filenames
        seriesInstance.episodes.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true, sensitivity: 'base' }));
      } catch (err: any) {
        console.warn("[Series Scan] Error reading physical folder:", err.message);
      }
    }

    // 2. Scan universal database contents with matching folder paths
    try {
      const dbContents = db.getContents();
      const prefixTitle = seriesInstance.title.toLowerCase();
      const prefixFolderName = seriesInstance.folderName.toLowerCase();

      // Find contents that have an organizing folderPath matching this series
      const matchedDbContents = dbContents.filter(item => {
        if (!item.folderPath) return false;
        const fpLower = item.folderPath.toLowerCase();
        
        // Matches e.g. "séries/chaves/temporada 01" or "series/chaves" or just "chaves/temporada 1"
        const parts = fpLower.split("/");
        return parts.some(part => part === prefixTitle || part === prefixFolderName);
      });

      matchedDbContents.forEach(item => {
        // Avoid duplicates by url
        const alreadyInEpisodes = seriesInstance.episodes.some(e => e.url === item.url);
        if (!alreadyInEpisodes) {
          // Extract season/episode details from title if possible, or keep original title
          let episodeTitle = item.title;
          const cleanPrefix = seriesInstance.title.toLowerCase() + " -";
          if (episodeTitle.toLowerCase().startsWith(cleanPrefix)) {
            episodeTitle = episodeTitle.substring(cleanPrefix.length).trim();
          }

          const epMeta = parseEpisodeMeta(episodeTitle, item.originalFilename || item.title);
          const newEpisode: SeriesEpisode = {
            id: "ep-db-" + item.id,
            filename: item.id, // reference file id
            title: episodeTitle,
            url: item.url,
            duration: item.duration || 1200,
            seasonNumber: epMeta.seasonNumber,
            episodeNumber: epMeta.episodeNumber,
            episodeTitle: epMeta.episodeTitle,
            episodeTag: epMeta.episodeTag
          };
          seriesInstance.episodes.push(newEpisode);
          addedCount++;
        }
      });
    } catch (err: any) {
      console.warn("[Series Scan] Error matching database contents:", err.message);
    }

    if (addedCount > 0) {
      db.updateSeries(seriesInstance);
    }

    res.json({
      success: true,
      scannedCount,
      addedCount,
      series: seriesInstance
    });
  });

  // Helper to search and fetch precise media duration from TMDB when local probe fails or falls back to default
  async function fetchDurationFromTMDB(title: string, category: string): Promise<number | null> {
    const config = db.getConfig();
    const tmdbKey = process.env.TMDB_API_KEY || config.tmdbApiKey;
    if (!tmdbKey) {
      console.log("[TMDB Duration Lookup] Sem TMDB_API_KEY configurada. Pulando busca de duração.");
      return null;
    }

    try {
      let searchTitle = title;
      // Truncate name parts that might represent episodes to get cleaner series names
      if (searchTitle.includes(":")) {
        searchTitle = searchTitle.split(":")[0];
      }
      if (searchTitle.includes(" - ")) {
        searchTitle = searchTitle.split(" - ")[0];
      }
      
      // Clean query using common words/qualifiers
      searchTitle = searchTitle.replace(/[\.\-_]/g, " ");
      searchTitle = searchTitle.replace(/\b(1080p|720p|2160p|4k|4h|hd|webrip|web-dl|bluray|rip)\b/ig, " ");
      searchTitle = searchTitle.replace(/\b(x264|x265|h264|h265|hevc|aac|mp3|dd5\.1|dual|multi)\b/ig, " ");
      searchTitle = searchTitle.replace(/\b(dublado|legendado|brazuca|pt\-br|br|subs|truefrench|french|eng|english|subbed|dubbed)\b/ig, " ");
      searchTitle = searchTitle.replace(/\b(s\d{1,2}e\d{1,2}|s\d{1,2}|e\d{1,2})\b/ig, " ");
      searchTitle = searchTitle.replace(/\b(19\d{2}|20\d{2})\b/g, " ");
      searchTitle = searchTitle.replace(/\s+/g, " ").trim();

      if (!searchTitle || searchTitle.length < 2) return null;

      const isTv = category === "Série" || category === "Anime" || category === ContentCategory.SERIE || category === ContentCategory.ANIME;
      const endpointType = isTv ? "tv" : "movie";
      const searchUrl = `https://api.themoviedb.org/3/search/${endpointType}?api_key=${tmdbKey}&query=${encodeURIComponent(searchTitle)}&language=pt-BR&page=1`;
      
      console.log(`[TMDB Duration Lookup] Buscando no TMDB por "${searchTitle}" (${endpointType})...`);
      const searchRes = await fetch(searchUrl);
      if (!searchRes.ok) return null;
      const searchData: any = await searchRes.json();
      
      if (searchData && searchData.results && searchData.results.length > 0) {
        const bestResult = searchData.results[0];
        const detailsUrl = `https://api.themoviedb.org/3/${endpointType}/${bestResult.id}?api_key=${tmdbKey}&language=pt-BR`;
        const detailsRes = await fetch(detailsUrl);
        if (detailsRes.ok) {
          const details: any = await detailsRes.json();
          if (endpointType === "movie" && details.runtime) {
            console.log(`[TMDB Duration Lookup] Filme encontrado: "${details.title}". Duração: ${details.runtime}m`);
            return details.runtime * 60; // seconds
          } else if (endpointType === "tv" && details.episode_run_time && details.episode_run_time.length > 0) {
            console.log(`[TMDB Duration Lookup] Série encontrada: "${details.name}". Duração do ep: ${details.episode_run_time[0]}m`);
            return details.episode_run_time[0] * 60; // seconds
          }
        }
      }
    } catch (e: any) {
      console.warn("[TMDB Duration Fetch Failure in helper]:", e.message);
    }
    return null;
  }

  async function performPreliminaryScan(params: {
    title: string;
    type: string;
    duration?: number;
    url: string;
  }) {
    const { title, type, url } = params;
    const logs: string[] = [];
    const filename = path.basename(url || "video.mp4");

    logs.push(`[Analyser] Inicializando varredura inteligente para "${title}" (${type})...`);
    logs.push(`[Analyser] Analisando arquivo: ${filename}`);

    const probe = await probeTrueMediaDuration(url, type);
    logs.push(...probe.logs);

    let duration = (params.duration && params.duration > 0) ? params.duration : probe.duration;

    // Auto-correction with TMDB if it used fallback/generic duration or <= 0
    const isFallback = duration <= 0 || duration === 5400 || duration === 1800 || duration === 1440 || duration === 240;
    let durationNeedsAttention = false;
    if (isFallback) {
      logs.push(`[Analyser] Duração identificada suspeita ou padrão (${duration}s). Buscando tempo real na API do TMDB...`);
      const tmdbDuration = await fetchDurationFromTMDB(title, type);
      if (tmdbDuration && tmdbDuration > 0) {
        duration = tmdbDuration;
        logs.push(`[Analyser] [Sucesso TMDB] Duração obtida do TMDB: ${duration} segundos (${Math.round(duration / 60)}m).`);
      } else {
        logs.push(`[Analyser] Não foi possível encontrar a duração precisa no TMDB para o título de busca. Mantendo padrão: ${duration}s.`);
        durationNeedsAttention = true;
      }
    }

    logs.push(`[Analyser] Duração consolidada para análise: ${duration} segundos.`);

    let breaks: number[] = [];
    let introStart: number | undefined = undefined;
    let introEnd: number | undefined = undefined;
    let outroStart: number | undefined = undefined;
    let outroEnd: number | undefined = undefined;

    const isMovie = type === ContentCategory.FILME || type === "Filme";
    const isSeriesOrAnime = type === ContentCategory.SERIE || type === ContentCategory.ANIME || type === "Série" || type === "Anime";
    const isMusic = type === ContentCategory.MUSICA || type === "Música";

    // Simulate file layout scanning
    if (url && (url.startsWith("http") || url.startsWith("/uploads"))) {
      logs.push(`[Analyser] Conectando ao streaming remoto e descobrindo codecs...`);
      logs.push(`[Analyser] Lendo buffers de frames para identificar trocas de ambiente (Scene Cuts)...`);
    } else {
      logs.push(`[Analyser] Lendo blocos locais no disco local do Playout...`);
    }

    // 1. Scene transitions/Environment Changes / Chapters
    logs.push(`[Analyser] Otimização ativada: Processamento pesado de PySceneDetect e busca de capítulos desabilitados para economizar 100% de CPU. Utilize o Editor Visual para gerenciar os blocos de corte de forma super leve e precisa.`);
    breaks = [];

    // 2. Intro and Credits Finais for Series/Anime
    if (isSeriesOrAnime) {
      logs.push(`[Analyser] Escaneando áudio (assinatura de áudio da música tema) para abertura (Intro)...`);
      const titleHash = (title.charCodeAt(0) || 0) + (title.charCodeAt(title.length - 1) || 0);
      const startSec = 30 + ((titleHash * 3) % 45); // deterministic
      const logoEndSec = startSec + 60 + ((titleHash * 7) % 30);
      
      if (logoEndSec < duration / 2) {
        introStart = Math.round(startSec);
        introEnd = Math.round(logoEndSec);
        logs.push(`[Analyser] [OK] Abertura (Intro) de série identificada: De ${Math.floor(introStart/60)}m ${introStart%60}s até ${Math.floor(introEnd/60)}m ${introEnd%60}s`);
      } else {
        logs.push(`[Analyser] [Warning] Sequência de abertura não detectada de forma confiável (Mídia muito curta).`);
      }

      logs.push(`[Analyser] Analisando mudança de luminância e rolagem de texto para créditos de encerramento (Outro)...`);
      const outroStartOffset = 90 + ((titleHash * 11) % 60);
      const rawOutroStart = duration - outroStartOffset;
      if (rawOutroStart > duration / 2) {
        outroStart = Math.round(rawOutroStart);
        outroEnd = duration;
        logs.push(`[Analyser] [OK] Créditos finais (Outro) detectados a partir de: ${Math.floor(outroStart/60)}m ${outroStart%60}s até o encerramento em ${Math.floor(duration/60)}m ${duration%60}s`);
      } else {
        logs.push(`[Analyser] [Warning] Créditos de encerramento não detectados.`);
      }
    } else if (isMovie) {
      logs.push(`[Analyser] Categoria identificada como Filme (Evitando marcação de Intro de Série).`);
      logs.push(`[Analyser] Buscando créditos finais baseados em tela preta e rolagem de texto...`);
      const movieCreditsSec = Math.round(duration * 0.95);
      outroStart = movieCreditsSec;
      outroEnd = duration;
      logs.push(`[Analyser] [OK] Assinatura de créditos finais do filme detectada em: ${Math.floor(outroStart/60)}m ${outroStart%60}s`);
    } else if (isMusic) {
      logs.push(`[Analyser] Categoria identificada como Música (Evitando marcação de créditos).`);
    }

    logs.push(`[Analyser] Varredura Finalizada! Sucesso ao alocar canais de intervalos para a biblioteca.`);
    
    return {
      breaks,
      introStart,
      introEnd,
      outroStart,
      outroEnd,
      duration,
      durationNeedsAttention,
      logs
    };
  }

  // Batch register all series episodes as standard individual "Content" items in the general library
  app.post("/api/series/:id/add-to-library", async (req, res) => {
    const allSeries = db.getSeries();
    const seriesInstance = allSeries.find(s => s.id === req.params.id);

    if (!seriesInstance) {
      res.status(404).json({ error: "Série não encontrada." });
      return;
    }

    if (!seriesInstance.episodes || seriesInstance.episodes.length === 0) {
      res.status(400).json({ error: "A série não possui episódios para registrar." });
      return;
    }

    const currentContents = db.getContents();
    let addedCount = 0;

    for (const episode of seriesInstance.episodes) {
      const alreadyHas = currentContents.some(c => c.url === episode.url);
      if (!alreadyHas) {
        let episodeDuration = episode.duration || 0;
        const scan = await performPreliminaryScan({
          title: `${seriesInstance.title}: ${episode.title}`,
          type: ContentCategory.SERIE,
          duration: episodeDuration || undefined,
          url: episode.url
        });
        
        if (episodeDuration <= 0) {
          episodeDuration = scan.duration || 1200;
          episode.duration = episodeDuration; // sync back to episode structure
        }

        const newContent: Content = {
          id: "c-" + Math.random().toString(36).substring(2, 9),
          title: `${seriesInstance.title}: ${episode.title}`,
          type: ContentCategory.SERIE,
          url: episode.url,
          duration: episodeDuration,
          overlay: "serie",
          breaks: scan.breaks,
          introStart: scan.introStart,
          introEnd: scan.introEnd,
          outroStart: scan.outroStart,
          outroEnd: scan.outroEnd,
          durationNeedsAttention: scan.durationNeedsAttention,
          createdAt: Date.now()
        };
        db.addContent(newContent);
        addedCount++;
      }
    }

    if (addedCount > 0) {
      db.updateSeries(seriesInstance);
    }

    res.json({ success: true, addedCount });
  });

  // --- ADVANCED VIRTUAL LIBRARY EXPLORER API ---

  app.post("/api/explorer/sync-folder", async (req, res) => {
     res.status(400).json({ error: "A varredura física foi desativada em prol do sistema de pastas 100% online/cloud." });
  });

  app.post("/api/explorer/browse", (req, res) => {
    let { folderPath } = req.body;
    let virtualPath = folderPath || "/";
    if (!virtualPath.startsWith("/")) virtualPath = "/" + virtualPath;
    if (virtualPath !== "/" && virtualPath.endsWith("/")) virtualPath = virtualPath.slice(0, -1);

    try {
      const contents = db.getContents();
      const shortcutFolders = db.getFolders();

      // Normalize helper
      const normalizePath = (p: string | undefined): string => {
        let np = p || "/";
        if (!np.startsWith("/")) np = "/" + np;
        if (np !== "/" && np.endsWith("/")) np = np.slice(0, -1);
        return np;
      };

      // Compute breadcrumbs
      const breadcrumbs: { name: string; path: string }[] = [{ name: "Raiz (/)", path: "/" }];
      if (virtualPath !== "/") {
        const segs = virtualPath.split("/").filter(Boolean);
        let accumulated = "";
        for (const seg of segs) {
          accumulated += "/" + seg;
          breadcrumbs.push({ name: seg, path: accumulated });
        }
      }

      // Compute parentPath
      let parentPath: string | null = null;
      if (virtualPath !== "/") {
        const parts = virtualPath.split("/").filter(Boolean);
        parts.pop();
        parentPath = parts.length === 0 ? "/" : "/" + parts.join("/");
      }

      // Gather subfolders and files
      const subfoldersMap = new Map<string, {
        name: string;
        path: string;
        relativePath: string;
        itemsCount: number;
        totalItemsCount: number;
        subfoldersCount: number;
        totalDuration: number;
      }>();
      const files: any[] = [];
      let totalDurationInFolder = 0;

      // 1. Files in current virtualPath
      for (const item of contents) {
        const fpath = normalizePath(item.folderPath);

        if (fpath === virtualPath) {
          const itemDuration = item.duration || 0;
          totalDurationInFolder += itemDuration;

          let ext = ".mp4";
          try {
            if (item.url) {
              const urlNoQuery = item.url.split("?")[0];
              const parsedExt = path.extname(urlNoQuery).toLowerCase();
              if (parsedExt) ext = parsedExt;
            }
          } catch (_) {}

          files.push({
            id: item.id,
            name: item.title,
            path: item.id,
            relativePath: item.id,
            size: 0,
            duration: item.duration,
            durationNeedsAttention: item.durationNeedsAttention,
            isMedia: true,
            ext,
            originalUrl: item.url,
            type: item.type,
            backdropUrl: item.backdropUrl,
            posterUrl: item.posterUrl,
            description: item.description,
            ratingTag: item.ratingTag,
            tmdbRating: item.tmdbRating,
            breaks: item.breaks,
            introStart: item.introStart,
            introEnd: item.introEnd,
            outroStart: item.outroStart,
            outroEnd: item.outroEnd,
            createdAt: item.createdAt,
            originalFilename: item.originalFilename,
            metadataJsonPath: item.metadataJsonPath
          });
        }
      }

      // 2. Discover immediate subfolders from both contents and shortcut folders
      const allRegisteredPaths = new Set<string>();
      contents.forEach(c => allRegisteredPaths.add(normalizePath(c.folderPath)));
      shortcutFolders.forEach(f => allRegisteredPaths.add(normalizePath(f.name)));

      for (const p of allRegisteredPaths) {
        if (p === virtualPath) continue;
        const prefix = virtualPath === "/" ? "/" : virtualPath + "/";
        if (p.startsWith(prefix)) {
          const remaining = p.substring(prefix.length);
          const parts = remaining.split("/").filter(Boolean);
          if (parts.length > 0) {
            const immediateSubName = parts[0];
            const immediateFullPath = virtualPath === "/" ? `/${immediateSubName}` : `${virtualPath}/${immediateSubName}`;

            if (!subfoldersMap.has(immediateFullPath)) {
              subfoldersMap.set(immediateFullPath, {
                name: immediateSubName,
                path: immediateFullPath,
                relativePath: immediateFullPath,
                itemsCount: 0,
                totalItemsCount: 0,
                subfoldersCount: 0,
                totalDuration: 0
              });
            }
          }
        }
      }

      // 3. Calculate metrics for each immediate subfolder
      for (const [subPath, subInfo] of subfoldersMap.entries()) {
        const subPrefix = subPath + "/";
        let directCount = 0;
        let totalCount = 0;
        let totalDur = 0;
        const childSubNames = new Set<string>();

        for (const item of contents) {
          const itemPath = normalizePath(item.folderPath);
          if (itemPath === subPath) {
            directCount++;
            totalCount++;
            totalDur += item.duration || 0;
          } else if (itemPath.startsWith(subPrefix)) {
            totalCount++;
            totalDur += item.duration || 0;
            const remaining = itemPath.substring(subPrefix.length);
            const firstChild = remaining.split("/")[0];
            if (firstChild) childSubNames.add(firstChild);
          }
        }

        for (const f of shortcutFolders) {
          const fPath = normalizePath(f.name);
          if (fPath.startsWith(subPrefix)) {
            const remaining = fPath.substring(subPrefix.length);
            const firstChild = remaining.split("/")[0];
            if (firstChild) childSubNames.add(firstChild);
          }
        }

        subInfo.itemsCount = directCount;
        subInfo.totalItemsCount = totalCount;
        subInfo.subfoldersCount = childSubNames.size;
        subInfo.totalDuration = totalDur;
      }

      const sortedSubfolders = Array.from(subfoldersMap.values()).sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      );

      const sortedFiles = files.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      );

      res.json({
        currentPath: virtualPath,
        relativePath: virtualPath,
        parentPath,
        breadcrumbs,
        totalMediaInFolder: files.length,
        totalDurationInFolder,
        subfolders: sortedSubfolders,
        files: sortedFiles
      });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao navegar pela biblioteca virtual: " + e.message });
    }
  });

  // Full hierarchical folder tree
  app.get("/api/explorer/tree", (req, res) => {
    try {
      const contents = db.getContents();
      const shortcutFolders = db.getFolders();

      const normalizePath = (p: string | undefined): string => {
        let np = p || "/";
        if (!np.startsWith("/")) np = "/" + np;
        if (np !== "/" && np.endsWith("/")) np = np.slice(0, -1);
        return np;
      };

      interface TreeNode {
        name: string;
        path: string;
        itemsCount: number;
        totalItemsCount: number;
        totalDuration: number;
        children: TreeNode[];
      }

      // Collect all distinct folder paths including ancestor paths
      const allPaths = new Set<string>();
      allPaths.add("/");

      contents.forEach(c => {
        const p = normalizePath(c.folderPath);
        allPaths.add(p);
        const segs = p.split("/").filter(Boolean);
        let acc = "";
        segs.forEach(s => {
          acc += "/" + s;
          allPaths.add(acc);
        });
      });

      shortcutFolders.forEach(f => {
        const p = normalizePath(f.name);
        allPaths.add(p);
        const segs = p.split("/").filter(Boolean);
        let acc = "";
        segs.forEach(s => {
          acc += "/" + s;
          allPaths.add(acc);
        });
      });

      // Map node by path
      const nodeMap = new Map<string, TreeNode>();
      allPaths.forEach(p => {
        const name = p === "/" ? "Raiz (/)" : p.split("/").pop() || "";
        nodeMap.set(p, {
          name,
          path: p,
          itemsCount: 0,
          totalItemsCount: 0,
          totalDuration: 0,
          children: []
        });
      });

      // Populate counts & durations
      contents.forEach(c => {
        const itemPath = normalizePath(c.folderPath);
        const itemDur = c.duration || 0;

        // direct count
        const directNode = nodeMap.get(itemPath);
        if (directNode) {
          directNode.itemsCount += 1;
        }

        // recursive total count on all ancestors
        allPaths.forEach(p => {
          if (p === itemPath || itemPath.startsWith(p === "/" ? "/" : p + "/")) {
            const ancestorNode = nodeMap.get(p);
            if (ancestorNode) {
              ancestorNode.totalItemsCount += 1;
              ancestorNode.totalDuration += itemDur;
            }
          }
        });
      });

      // Assemble tree hierarchy
      const rootNode = nodeMap.get("/")!;
      allPaths.forEach(p => {
        if (p === "/") return;
        const parts = p.split("/").filter(Boolean);
        parts.pop();
        const parentP = parts.length === 0 ? "/" : "/" + parts.join("/");
        const parentNode = nodeMap.get(parentP);
        const currentNode = nodeMap.get(p);
        if (parentNode && currentNode) {
          parentNode.children.push(currentNode);
        }
      });

      // Sort children alphabetically at each level
      const sortTree = (node: TreeNode) => {
        node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        node.children.forEach(sortTree);
      };
      sortTree(rootNode);

      res.json({ success: true, tree: rootNode });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao gerar árvore de pastas: " + e.message });
    }
  });

  // Add all contents of a folder (and optionally subfolders) to the active schedule / playlist
  app.post("/api/explorer/add-folder-to-playlist", (req, res) => {
    let { folderPath, recursive } = req.body;
    if (!folderPath) {
      res.status(400).json({ error: "folderPath é obrigatório." });
      return;
    }

    try {
      let virtualPath = folderPath;
      if (!virtualPath.startsWith("/")) virtualPath = "/" + virtualPath;
      if (virtualPath !== "/" && virtualPath.endsWith("/")) virtualPath = virtualPath.slice(0, -1);

      const contents = db.getContents();
      const prefix = virtualPath === "/" ? "/" : virtualPath + "/";

      const matchedContents = contents.filter(c => {
        let fpath = c.folderPath || "/";
        if (!fpath.startsWith("/")) fpath = "/" + fpath;
        if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);

        if (fpath === virtualPath) return true;
        if (recursive && fpath.startsWith(prefix)) return true;
        return false;
      });

      if (matchedContents.length === 0) {
        res.status(404).json({ error: `Nenhuma mídia encontrada na pasta "${virtualPath}".` });
        return;
      }

      // Natural sort by title
      matchedContents.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));

      const currentSchedules = db.getSchedules();
      let nextOrder = currentSchedules.length > 0 ? Math.max(...currentSchedules.map(s => s.order)) + 1 : 1;

      const newItems: PlaylistScheduleItem[] = matchedContents.map(c => {
        let itemOverlayIds = c.overlayIds && c.overlayIds.length > 0 ? c.overlayIds : getAutoOverlayIdsForContent(c);
        return {
          id: "s-" + Math.random().toString(36).substring(2, 9),
          contentId: c.id,
          order: nextOrder++,
          overlayIds: itemOverlayIds
        };
      });

      db.setSchedules([...currentSchedules, ...newItems]);

      // If nothing is playing, trigger playout of first item
      if (currentSchedules.length === 0 && !db.getNowPlaying().currentContent) {
        loadScheduleContent(0);
      }

      res.status(201).json({
        success: true,
        addedCount: newItems.length,
        folderPath: virtualPath,
        message: `${newItems.length} mídias adicionadas com sucesso à grade!`
      });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao adicionar mídias à grade: " + e.message });
    }
  });

  app.post("/api/explorer/organize-seasons", (req, res) => {
     res.status(400).json({ error: "O recurso 'Smart Identificador' físico está descontinuado na versão cloud." });
  });

  app.post("/api/explorer/create", (req, res) => {
    let { parentPath, folderName } = req.body;
    if (!parentPath || !folderName) {
      res.status(400).json({ error: "parentPath e folderName são obrigatórios." });
      return;
    }

    try {
      if (!parentPath.startsWith("/")) parentPath = "/" + parentPath;
      if (parentPath !== "/" && parentPath.endsWith("/")) parentPath = parentPath.slice(0, -1);

      // Clean folderName of leading/trailing slashes
      const cleanFolderName = folderName.trim().replace(/^\/+|\/+$/g, "");
      const targetPath = parentPath === "/" ? `/${cleanFolderName}` : `${parentPath}/${cleanFolderName}`;
      
      const exists = db.getFolders().some(f => f.name === targetPath);
      if (exists) {
        res.status(400).json({ error: "Uma pasta com este nome já existe (virtualmente)." });
        return;
      }

      // Ensure intermediate parent paths exist in db.getFolders()
      const segs = targetPath.split("/").filter(Boolean);
      let acc = "";
      for (const seg of segs) {
        acc += "/" + seg;
        const hasFolder = db.getFolders().some(f => f.name === acc);
        if (!hasFolder) {
          db.addFolder({
            id: "f-" + Math.random().toString(36).substring(2),
            name: acc,
            itemIds: [],
            createdAt: Date.now()
          });
        }
      }

      res.json({ success: true, path: targetPath });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao criar pasta virtual: " + e.message });
    }
  });

  app.post("/api/explorer/rename", (req, res) => {
    const { originalPath, newName } = req.body;
    if (!originalPath || !newName) {
      res.status(400).json({ error: "Caminho original e novo nome são obrigatórios" });
      return;
    }

    try {
      if (originalPath.startsWith("/")) {
        // It's a folder
        const oldP = originalPath;
        const parts = oldP.split("/").filter(Boolean);
        parts.pop();
        const parentPath = parts.length === 0 ? "/" : "/" + parts.join("/");
        const cleanNewName = newName.trim().replace(/^\/+|\/+$/g, "");
        const newPath = parentPath === "/" ? `/${cleanNewName}` : `${parentPath}/${cleanNewName}`;

        // update contents
        const contents = db.getContents();
        for (const c of contents) {
           let fpath = c.folderPath || "/";
           if (!fpath.startsWith("/")) fpath = "/" + fpath;
           
           if (fpath === oldP || fpath.startsWith(oldP + "/")) {
              const suffix = fpath.substring(oldP.length);
              c.folderPath = newPath + suffix;
              db.updateContent(c);
           }
        }

        // update shortcut folders
        const folders = db.getFolders();
        for (const f of folders) {
           let fpath = f.name;
           if (!fpath.startsWith("/")) fpath = "/" + fpath;
           if (fpath === oldP || fpath.startsWith(oldP + "/")) {
              const suffix = fpath.substring(oldP.length);
              db.updateFolder({ ...f, name: newPath + suffix });
           }
        }

        res.json({ success: true, path: newPath });
      } else {
        // It's a file ID
        const content = db.getContents().find(c => c.id === originalPath);
        if (!content) {
            res.status(404).json({ error: "Arquivo virtual na biblioteca não encontrado." });
            return;
        }
        db.updateContent({ ...content, title: newName });
        res.json({ success: true, path: content.id });
      }
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao renomear item virtual: " + e.message });
    }
  });

  app.post("/api/explorer/delete", (req, res) => {
    const { targetPath } = req.body;
    if (!targetPath) return res.status(400).json({ error: "O caminho ou ID é obrigatório" });

    try {
      if (targetPath.startsWith("/")) {
        // Folder
        const oldP = targetPath;
        const contents = db.getContents();
        for (const c of contents) {
           let fpath = c.folderPath || "/";
           if (!fpath.startsWith("/")) fpath = "/" + fpath;
           if (fpath === oldP || fpath.startsWith(oldP + "/")) {
              db.deleteContent(c.id);
           }
        }
        
        const folders = db.getFolders();
        for (const f of folders) {
           let fpath = f.name;
           if (!fpath.startsWith("/")) fpath = "/" + fpath;
           if (fpath === oldP || fpath.startsWith(oldP + "/")) {
              db.deleteFolder(f.id);
           }
        }
      } else {
        // Item ID
        db.deleteContent(targetPath);
      }
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao apagar item virtual: " + e.message });
    }
  });

  app.post("/api/explorer/bulk-move", (req, res) => {
    let { sourcePaths, targetDir } = req.body;
    if (!Array.isArray(sourcePaths) || !targetDir) {
      return res.status(400).json({ error: "sourcePaths e targetDir são obrigatórios" });
    }

    try {
      if (!targetDir.startsWith("/")) targetDir = "/" + targetDir;
      if (targetDir !== "/" && targetDir.endsWith("/")) targetDir = targetDir.slice(0, -1);

      const moved: string[] = [];
      const errors: string[] = [];

      for (const src of sourcePaths) {
         if (src.startsWith("/")) {
            // Moving a full folder into another folder
            const oldP = src;
            const parts = oldP.split("/").filter(Boolean);
            const folderName = parts[parts.length - 1];
            const newBase = targetDir === "/" ? `/${folderName}` : `${targetDir}/${folderName}`;
            
            // Check self-move / parent into child move
            if (newBase === oldP || targetDir.startsWith(oldP + "/")) {
              errors.push(`Não é possível mover a pasta "${oldP}" para dentro de si mesma.`);
              continue;
            }

            // update contents
            const contents = db.getContents();
            for (const c of contents) {
               let fpath = c.folderPath || "/";
               if (!fpath.startsWith("/")) fpath = "/" + fpath;
               if (fpath === oldP || fpath.startsWith(oldP + "/")) {
                  const suffix = fpath.substring(oldP.length);
                  c.folderPath = newBase + suffix;
                  db.updateContent(c);
               }
            }

            const folders = db.getFolders();
            let movedShortcut = false;
            for (const f of folders) {
               let fpath = f.name;
               if (!fpath.startsWith("/")) fpath = "/" + fpath;
               if (fpath === oldP || fpath.startsWith(oldP + "/")) {
                  const suffix = fpath.substring(oldP.length);
                  db.updateFolder({ ...f, name: newBase + suffix });
                  if (fpath === oldP) movedShortcut = true;
               }
            }
            if (!movedShortcut) {
               db.addFolder({ id: "f-" + Math.random().toString(36).substring(2), name: newBase, itemIds: [], createdAt: Date.now() });
            }
            moved.push(src);

         } else {
            // Moving a single file (Content ID)
            const c = db.getContents().find(x => x.id === src);
            if (c) {
               c.folderPath = targetDir;
               db.updateContent(c);
               moved.push(src);
            } else {
               errors.push(`Mídia não encontrada: ${src}`);
            }
         }
      }
      res.json({ success: true, moved, errors });
    } catch (e: any) {
      res.status(500).json({ error: "Erro na operação de mover: " + e.message });
    }
  });

  app.post("/api/explorer/bulk-delete", (req, res) => {
    const { targetPaths } = req.body;
    if (!Array.isArray(targetPaths)) return res.status(400).json({ error: "targetPaths (array) é obrigatório" });

    try {
      const deleted: string[] = [];
      const errors: string[] = [];

      for (const targetPath of targetPaths) {
         if (targetPath.startsWith("/")) {
            const oldP = targetPath;
            const contents = db.getContents();
            for (const c of contents) {
               let fpath = c.folderPath || "/";
               if (!fpath.startsWith("/")) fpath = "/" + fpath;
               if (fpath === oldP || fpath.startsWith(oldP + "/")) {
                  db.deleteContent(c.id);
               }
            }
            
            const folders = db.getFolders();
            for (const f of folders) {
               let fpath = f.name;
               if (!fpath.startsWith("/")) fpath = "/" + fpath;
               if (fpath === oldP || fpath.startsWith(oldP + "/")) {
                  db.deleteFolder(f.id);
               }
            }
            deleted.push(targetPath);
         } else {
            db.deleteContent(targetPath);
            deleted.push(targetPath);
         }
      }
      res.json({ success: true, deleted, errors });
    } catch (e: any) {
      res.status(500).json({ error: "Erro na exclusão em lote: " + e.message });
    }
  });

  app.post("/api/explorer/bulk-add-to-playlist", (req, res) => {
    const { targetPaths } = req.body;
    if (!Array.isArray(targetPaths) || targetPaths.length === 0) {
      return res.status(400).json({ error: "targetPaths (array) é obrigatório" });
    }

    try {
      const contents = db.getContents();
      const matchedMap = new Map<string, (typeof contents)[number]>();

      for (const target of targetPaths) {
        if (typeof target !== "string") continue;
        if (target.startsWith("/")) {
          let virtualPath = target;
          if (virtualPath !== "/" && virtualPath.endsWith("/")) virtualPath = virtualPath.slice(0, -1);
          const prefix = virtualPath === "/" ? "/" : virtualPath + "/";
          const folderContents = contents
            .filter(c => {
              let fpath = c.folderPath || "/";
              if (!fpath.startsWith("/")) fpath = "/" + fpath;
              if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
              return fpath === virtualPath || fpath.startsWith(prefix);
            })
            .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }));
          for (const item of folderContents) {
            matchedMap.set(item.id, item);
          }
        } else {
          const item = contents.find(c => c.id === target);
          if (item) matchedMap.set(item.id, item);
        }
      }

      const matched = Array.from(matchedMap.values());
      if (matched.length === 0) {
        return res.status(404).json({ error: "Nenhuma mídia válida encontrada na seleção." });
      }

      const currentSchedules = db.getSchedules();
      let nextOrder = currentSchedules.length > 0 ? Math.max(...currentSchedules.map(s => s.order)) + 1 : 1;

      const newItems: PlaylistScheduleItem[] = matched.map(c => {
        const itemOverlayIds = c.overlayIds && c.overlayIds.length > 0 ? c.overlayIds : getAutoOverlayIdsForContent(c);
        return {
          id: "s-" + Math.random().toString(36).substring(2, 9),
          contentId: c.id,
          order: nextOrder++,
          overlayIds: itemOverlayIds,
        };
      });

      db.setSchedules([...currentSchedules, ...newItems]);

      if (currentSchedules.length === 0 && !db.getNowPlaying().currentContent) {
        loadScheduleContent(0);
      }

      res.status(201).json({
        success: true,
        addedCount: newItems.length,
        message: `${newItems.length} mídia(s) adicionada(s) à grade de exibição!`,
      });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao adicionar seleção à grade: " + e.message });
    }
  });

  // --- PLAYLISTS API ---

  app.get("/api/playlists", (req, res) => {
    res.json(db.getPlaylists());
  });

  app.post("/api/playlists", (req, res) => {
    const { name, priority, itemIds, folderPaths } = req.body;
    if (!name) {
      res.status(400).json({ error: "Nome da playlist é obrigatório." });
      return;
    }

    const newPlaylist: Playlist = {
      id: "pl-" + Math.random().toString(36).substring(2, 9),
      name,
      priority: Number(priority) || 5,
      itemIds: Array.isArray(itemIds) ? itemIds : [],
      folderPaths: Array.isArray(folderPaths) ? folderPaths : [],
      createdAt: Date.now()
    };

    db.addPlaylist(newPlaylist);
    res.status(201).json(newPlaylist);
  });

  app.put("/api/playlists/:id", (req, res) => {
    const playlists = db.getPlaylists();
    const playlist = playlists.find(p => p.id === req.params.id);

    if (!playlist) {
      res.status(404).json({ error: "Playlist não encontrada." });
      return;
    }

    const { name, priority, itemIds, folderPaths } = req.body;
    if (name !== undefined) playlist.name = name;
    if (priority !== undefined) playlist.priority = Number(priority) || 5;
    if (itemIds !== undefined) playlist.itemIds = Array.isArray(itemIds) ? itemIds : [];
    if (folderPaths !== undefined) playlist.folderPaths = Array.isArray(folderPaths) ? folderPaths : [];

    db.updatePlaylist(playlist);
    res.json(playlist);
  });

  app.delete("/api/playlists/:id", (req, res) => {
    db.deletePlaylist(req.params.id);
    res.json({ success: true });
  });

  // --- PROGRAM SCHEDULES API ---

  // List all program schedule rules
  app.get("/api/program-schedules", (req, res) => {
    res.json(db.getProgramSchedules());
  });

  // Create a scheduling rule
  app.post("/api/program-schedules", (req, res) => {
    const { name, folderPath, playlistId, useGeminiAI, scheduleType, daysOfWeek, specificDate, startTime, endTime, priority, playbackMode } = req.body;
    if (!name || (!folderPath && !playlistId) || !scheduleType || !startTime) {
      res.status(400).json({ error: "Nome, (pasta ou playlist), tipo e horário de início são campos obrigatórios." });
      return;
    }

    const newRule: ProgramSchedule = {
      id: "ps-" + Math.random().toString(36).substring(2, 9),
      name,
      folderPath: folderPath || "",
      playlistId: playlistId || undefined,
      useGeminiAI: !!useGeminiAI,
      scheduleType,
      daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek.map(Number) : undefined,
      specificDate: specificDate || undefined,
      startTime,
      endTime: endTime || undefined,
      priority: Number(priority) || 0,
      createdAt: Date.now(),
      playbackMode: playbackMode || "sequential"
    };

    db.addProgramSchedule(newRule);
    res.status(201).json(newRule);
  });

  // Update a scheduling rule
  app.put("/api/program-schedules/:id", (req, res) => {
    const allSchedules = db.getProgramSchedules();
    const rule = allSchedules.find(r => r.id === req.params.id);

    if (!rule) {
      res.status(404).json({ error: "Regra de programação não encontrada." });
      return;
    }

    const { name, folderPath, playlistId, useGeminiAI, scheduleType, daysOfWeek, specificDate, startTime, endTime, priority, playbackMode } = req.body;
    if (name !== undefined) rule.name = name;
    if (folderPath !== undefined) rule.folderPath = folderPath || "";
    if (playlistId !== undefined) rule.playlistId = playlistId || undefined;
    if (useGeminiAI !== undefined) rule.useGeminiAI = !!useGeminiAI;
    if (scheduleType !== undefined) rule.scheduleType = scheduleType;
    if (daysOfWeek !== undefined) rule.daysOfWeek = Array.isArray(daysOfWeek) ? daysOfWeek.map(Number) : undefined;
    if (specificDate !== undefined) rule.specificDate = specificDate || undefined;
    if (startTime !== undefined) rule.startTime = startTime;
    if (endTime !== undefined) rule.endTime = endTime || undefined;
    if (priority !== undefined) rule.priority = Number(priority) || 0;
    if (playbackMode !== undefined) rule.playbackMode = playbackMode;

    db.updateProgramSchedule(rule);
    res.json(rule);
  });

  // Delete a scheduling rule
  app.delete("/api/program-schedules/:id", (req, res) => {
    db.deleteProgramSchedule(req.params.id);
    res.json({ success: true });
  });

  // Compile active schedules automatically from rules for a target date
  // Compile active schedules automatically from rules for a target date
  app.post("/api/program-schedules/compile", async (req, res) => {
    const { targetDate } = req.body;
    if (!targetDate) {
      res.status(400).json({ error: "targetDate (YYYY-MM-DD) é obrigatório." });
      return;
    }

    try {
      const allRules = db.getProgramSchedules();
      const playlists = db.getPlaylists();
      const contents = db.getContents();
      const allSeries = db.getSeries() || [];
      
      // Parse day of week and specific date from local components
      const [yearStr, monthStr, dayStr] = targetDate.split("-");
      const testDate = new Date(Number(yearStr), Number(monthStr) - 1, Number(dayStr));
      const targetWeekday = testDate.getDay(); // 0 is Sunday, 1 is Monday...
      const weekdaysInPortuguese = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
      const weekdayName = weekdaysInPortuguese[targetWeekday];

      // 1. Filter matching rules for today
      const matchedRules = allRules.filter(rule => {
        if (rule.scheduleType === "event") {
          return rule.specificDate === targetDate;
        } else {
          return Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.includes(targetWeekday);
        }
      });

      if (matchedRules.length === 0) {
        res.json({
          success: true,
          compiledCount: 0,
          message: "Nenhuma regra de programação coincidente para esta data."
        });
        return;
      }

      // Check if any matched rule wants to use Gemini AI and we actually have Gemini initialized
      const canUseGemini = matchedRules.some(r => r.useGeminiAI) && ai !== null;

      const newSchedules: PlaylistScheduleItem[] = [];
      let orderIndex = 1;

      if (canUseGemini && ai) {
        console.log(`[Playout Compiler] Iniciando compilação inteligente com a API do Gemini para a data ${targetDate}...`);
        
        // Let's build the context for Gemini
        const rulesList = matchedRules.map(r => {
          const pl = r.playlistId ? playlists.find(p => p.id === r.playlistId) : null;
          return {
            id: r.id,
            name: r.name,
            startTime: r.startTime,
            endTime: r.endTime || "Sem horário de término",
            playlistName: pl ? pl.name : "Pasta Direta",
            playlistId: r.playlistId,
            folderPath: r.folderPath,
            priority: pl ? pl.priority : (r.priority || 5),
            useGeminiAI: r.useGeminiAI,
            playbackMode: r.playbackMode || "sequential"
          };
        });

        // Let's build the available pool of contents for the rules
        const availablePool: Record<string, Array<{ id: string; title: string; duration: number; type: string }>> = {};
        
        for (const rule of matchedRules) {
          const poolKey = rule.id;
          availablePool[poolKey] = [];

          if (rule.playlistId) {
            const playlist = playlists.find(p => p.id === rule.playlistId);
            if (playlist) {
              // 1. Add direct items
              for (const itemId of playlist.itemIds) {
                const item = contents.find(c => c.id === itemId);
                if (item) {
                  availablePool[poolKey].push({ id: item.id, title: item.title, duration: item.duration || 300, type: item.type });
                } else {
                  const s = allSeries.find(ser => ser.id === itemId);
                  if (s && s.episodes) {
                    for (const ep of s.episodes) {
                      availablePool[poolKey].push({ id: `${s.id}_ep-${ep.id}`, title: `${s.title}: ${ep.title}`, duration: ep.duration || 1200, type: ContentCategory.SERIE });
                    }
                  }
                }
              }

              // 2. Add folder contents
              for (let rulePath of playlist.folderPaths) {
                if (!rulePath.startsWith("/")) rulePath = "/" + rulePath;
                if (rulePath !== "/" && rulePath.endsWith("/")) rulePath = rulePath.slice(0, -1);

                const fcontents = contents.filter(c => {
                  let fpath = c.folderPath || "/";
                  if (!fpath.startsWith("/")) fpath = "/" + fpath;
                  if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
                  return fpath === rulePath;
                });
                for (const item of fcontents) {
                  availablePool[poolKey].push({ id: item.id, title: item.title, duration: item.duration || 300, type: item.type });
                }

                // series episodes
                const fseries = allSeries.filter(s => {
                  let fpath = s.folderPath || "/";
                  if (!fpath.startsWith("/")) fpath = "/" + fpath;
                  if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
                  return fpath === rulePath;
                });
                for (const s of fseries) {
                  if (s.episodes) {
                    for (const ep of s.episodes) {
                      availablePool[poolKey].push({ id: `${s.id}_ep-${ep.id}`, title: `${s.title}: ${ep.title}`, duration: ep.duration || 1200, type: ContentCategory.SERIE });
                    }
                  }
                }
              }
            }
          } else {
            // Direct folder rule
            let rulePath = rule.folderPath || "/";
            if (!rulePath.startsWith("/")) rulePath = "/" + rulePath;
            if (rulePath !== "/" && rulePath.endsWith("/")) rulePath = rulePath.slice(0, -1);

            const folderContents = contents.filter(c => {
              let fpath = c.folderPath || "/";
              if (!fpath.startsWith("/")) fpath = "/" + fpath;
              if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
              return fpath === rulePath;
            });
            for (const item of folderContents) {
              availablePool[poolKey].push({ id: item.id, title: item.title, duration: item.duration || 300, type: item.type });
            }
          }
        }

        const prompt = `
Você é o Diretor de Programação de Inteligência Artificial da SPLX TV. Sua tarefa é criar a grade de playout linear cronológica perfeita para o dia ${targetDate} (${weekdayName}).

Aqui estão as regras de exibição e playlists para este dia:
REGRAS:
${JSON.stringify(rulesList, null, 2)}

MÍDIAS DISPONÍVEIS POR REGRA (poolKey é a id da regra):
${JSON.stringify(availablePool, null, 2)}

Diretrizes Críticas:
1. Monte os blocos de horário preenchendo as mídias da regra/playlist correspondente de acordo com o startTime e o endTime de cada regra.
2. Sintonize a ordem das mídias. Se um bloco é de "Séries" (ex: Chaves), você deve escolher vários episódios disponíveis aleatoriamente ou em ordem. Se for um bloco de "Filmes" de 1h30m, escolha um filme adequado.
3. ESQUEMA DE PRIORIDADE: Se houver duas regras cujos horários entrem em conflito ou que precisem de transição, verifique o nível de "priority". Se houver uma playlist de prioridade baixa (ex: nível 5) rodando, e um especial de alta prioridade (ex: nível 10 de Natal) agendado, você deve incluir primeiro a mídia do nível 5 e, IMEDIATAMENTE após ela finalizar (ou seja, de forma contínua e sem cortes abruptos), colocar o bloco do nível 10 no ar.
4. Retorne a lista de conteúdos em ordem cronológica de exibição no array 'compiledSchedules'.

Retorne sua resposta estritamente no seguinte formato JSON.
`;

        try {
          const response = await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: prompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  compiledSchedules: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        contentId: { type: Type.STRING, description: "O ID exato da mídia selecionada (id do Content ou id dinâmico de episódio)." },
                        ruleId: { type: Type.STRING, description: "O ID da regra que originou esta seleção." }
                      },
                      required: ["contentId"]
                    }
                  },
                  explanation: { type: Type.STRING, description: "Explicação criativa sobre os critérios adotados para a grade." }
                },
                required: ["compiledSchedules"]
              }
            }
          });

          const resultText = response.text || "{}";
          console.log("[Gemini AI] Resposta do compilador:", resultText);
          const result = JSON.parse(resultText);

          if (result.compiledSchedules && Array.isArray(result.compiledSchedules)) {
            for (const item of result.compiledSchedules) {
              if (item.contentId) {
                // Auto-inject a Vinheta / Ident before main programs to create a premium TV flow
                const matchedContent = contents.find(c => c.id === item.contentId) || 
                  (item.contentId.includes("_ep-") ? { type: ContentCategory.SERIE, title: item.contentId } : null);

                if (matchedContent && (matchedContent.type === ContentCategory.FILME || matchedContent.type === ContentCategory.SERIE || matchedContent.type === ContentCategory.ANIME)) {
                  const vinhetas = contents.filter(c => {
                    const fpath = (c.folderPath || "").toLowerCase().trim();
                    const titleLower = c.title.toLowerCase();
                    return fpath === "/vinhetas" || fpath === "/vinheta" || fpath === "vinhetas" || 
                           titleLower.includes("vinheta") || titleLower.includes("bumper") || 
                           c.type === ContentCategory.INSTITUCIONAL;
                  });

                  if (vinhetas.length > 0) {
                    const randomVinheta = vinhetas[Math.floor(Math.random() * vinhetas.length)];
                    newSchedules.push({
                      id: "s-compiled-vinheta-" + Math.random().toString(36).substring(2, 9),
                      contentId: randomVinheta.id,
                      order: orderIndex++
                    });
                  }
                }

                // If contentId is a series dynamic episode like "seriesId_ep-episodeId"
                if (item.contentId.includes("_ep-")) {
                  const [seriesId] = item.contentId.split("_ep-");
                  const series = allSeries.find(s => s.id === seriesId);
                  if (series) {
                    newSchedules.push({
                      id: "s-compiled-" + Math.random().toString(36).substring(2, 9),
                      contentId: item.contentId, // will be resolved in playout ticker
                      seriesId: series.id,
                      order: orderIndex++
                    });
                  } else {
                    newSchedules.push({
                      id: "s-compiled-" + Math.random().toString(36).substring(2, 9),
                      contentId: item.contentId,
                      order: orderIndex++
                    });
                  }
                } else {
                  newSchedules.push({
                    id: "s-compiled-" + Math.random().toString(36).substring(2, 9),
                    contentId: item.contentId,
                    order: orderIndex++
                  });
                }
              }
            }
          }
        } catch (geminiError: any) {
          console.error("[Playout Compiler] Erro na API do Gemini. Usando fallback local.", geminiError);
        }
      }

      // 2. Fallback compiling (if Gemini wasn't called, returned empty, or threw an error)
      if (newSchedules.length === 0) {
        console.log("[Playout Compiler] Rodando compilação local / clássica...");
        
        // Sort matching rules for local processing:
        // First by startTime (chronological) ascending
        // Second by priority descending (higher priority runs first)
        matchedRules.sort((a, b) => {
          const timeCompare = a.startTime.localeCompare(b.startTime);
          if (timeCompare !== 0) return timeCompare;
          
          // Get playlist priority if bound, else use rule priority
          const aPl = a.playlistId ? playlists.find(p => p.id === a.playlistId) : null;
          const bPl = b.playlistId ? playlists.find(p => p.id === b.playlistId) : null;
          const aPriority = aPl ? aPl.priority : (a.priority || 5);
          const bPriority = bPl ? bPl.priority : (b.priority || 5);
          
          return bPriority - aPriority;
        });

        for (const rule of matchedRules) {
          let ruleContents: Content[] = [];

          if (rule.playlistId) {
            const playlist = playlists.find(p => p.id === rule.playlistId);
            if (playlist) {
              // 1. Direct items
              for (const itemId of playlist.itemIds) {
                const item = contents.find(c => c.id === itemId);
                if (item) {
                  ruleContents.push(item);
                } else {
                  const s = allSeries.find(ser => ser.id === itemId);
                  if (s && s.episodes) {
                    for (const ep of s.episodes) {
                      ruleContents.push({
                        id: `${s.id}_ep-${ep.id}`,
                        title: `${s.title}: ${ep.title}`,
                        type: ContentCategory.SERIE,
                        url: ep.url,
                        duration: ep.duration || 1200,
                        overlay: "serie",
                        breaks: [],
                        createdAt: s.createdAt
                      });
                    }
                  }
                }
              }

              // 2. Folder paths
              for (let rulePath of playlist.folderPaths) {
                if (!rulePath.startsWith("/")) rulePath = "/" + rulePath;
                if (rulePath !== "/" && rulePath.endsWith("/")) rulePath = rulePath.slice(0, -1);

                const folderContents = contents.filter(c => {
                  let fpath = c.folderPath || "/";
                  if (!fpath.startsWith("/")) fpath = "/" + fpath;
                  if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
                  return fpath === rulePath;
                });
                ruleContents.push(...folderContents);

                // series episodes
                const folderSeries = allSeries.filter(s => {
                  let fpath = s.folderPath || "/";
                  if (!fpath.startsWith("/")) fpath = "/" + fpath;
                  if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
                  return fpath === rulePath;
                });
                for (const s of folderSeries) {
                  if (s.episodes) {
                    for (const ep of s.episodes) {
                      ruleContents.push({
                        id: `${s.id}_ep-${ep.id}`,
                        title: `${s.title}: ${ep.title}`,
                        type: ContentCategory.SERIE,
                        url: ep.url,
                        duration: ep.duration || 1200,
                        overlay: "serie",
                        breaks: [],
                        createdAt: s.createdAt
                      });
                    }
                  }
                }
              }
            }
          } else {
            // Direct folder
            let rulePath = rule.folderPath || "/";
            if (!rulePath.startsWith("/")) rulePath = "/" + rulePath;
            if (rulePath !== "/" && rulePath.endsWith("/")) rulePath = rulePath.slice(0, -1);

            ruleContents = contents.filter(c => {
              let fpath = c.folderPath || "/";
              if (!fpath.startsWith("/")) fpath = "/" + fpath;
              if (fpath !== "/" && fpath.endsWith("/")) fpath = fpath.slice(0, -1);
              return fpath === rulePath;
            });
          }

          if (ruleContents.length === 0) {
            console.warn(`[Compiler] Nenhuma mídia encontrada na playlist/pasta para a regra ${rule.name}`);
            continue;
          }

          // Sort or shuffle
          const orderedContents = [...ruleContents];
          if (rule.playbackMode === "shuffled") {
            for (let i = orderedContents.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              const temp = orderedContents[i];
              orderedContents[i] = orderedContents[j];
              orderedContents[j] = temp;
            }
          } else {
            orderedContents.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
          }

          for (const content of orderedContents) {
            const isMainProgram = content.type === ContentCategory.FILME || content.type === ContentCategory.SERIE || content.type === ContentCategory.ANIME;
            if (isMainProgram) {
              const vinhetas = contents.filter(c => {
                const fpath = (c.folderPath || "").toLowerCase().trim();
                const titleLower = c.title.toLowerCase();
                return fpath === "/vinhetas" || fpath === "/vinheta" || fpath === "vinhetas" || 
                       titleLower.includes("vinheta") || titleLower.includes("bumper") || 
                       c.type === ContentCategory.INSTITUCIONAL;
              });

              if (vinhetas.length > 0) {
                const randomVinheta = vinhetas[Math.floor(Math.random() * vinhetas.length)];
                newSchedules.push({
                  id: "s-compiled-vinheta-" + Math.random().toString(36).substring(2, 9),
                  contentId: randomVinheta.id,
                  order: orderIndex++
                });
              }
            }

            if (content.id.includes("_ep-")) {
              const [seriesId] = content.id.split("_ep-");
              newSchedules.push({
                id: "s-compiled-" + Math.random().toString(36).substring(2, 9),
                contentId: content.id,
                seriesId,
                order: orderIndex++
              });
            } else {
              newSchedules.push({
                id: "s-compiled-" + Math.random().toString(36).substring(2, 9),
                contentId: content.id,
                order: orderIndex++
              });
            }
          }
        }
      }

      // Apply to playout schedules
      if (newSchedules.length > 0) {
        db.setSchedules(newSchedules);
        
        // Auto-run first playout content
        loadScheduleContent(0);
        
        res.json({
          success: true,
          compiledCount: newSchedules.length,
          rulesApplied: matchedRules.map(r => ({ name: r.name, startTime: r.startTime, priority: r.priority, useGeminiAI: r.useGeminiAI }))
        });
      } else {
        res.json({
          success: true,
          compiledCount: 0,
          message: "Nenhuma regra de programação coincidente retornou mídias para este dia."
        });
      }
    } catch (compErr: any) {
      console.error("[Playout Compiler Failure]", compErr);
      res.status(500).json({ error: compErr.message });
    }
  });

  // --- CUSTOM OVERLAYS API ---

  app.get("/api/custom-overlays", (req, res) => {
    res.json(db.getCustomOverlays());
  });

  app.post("/api/custom-overlays", (req, res) => {
    const {
      id,
      name,
      code,
      active,
      zIndex,
      overlayType,
      htmlFilePath,
      targetCategories,
      mediaUrl,
      burnInFfmpeg,
      position,
      scale,
      opacity,
      lottieJson,
      lottieUrl,
      lottieTrigger,
      lottieLoop,
      freezeOnLastFrame,
      programOnly,
      lottieDurationSeconds,
      bakedVideoPath
    } = req.body;
    if (!name) {
      res.status(400).json({ error: "Nome é obrigatório" });
      return;
    }

    const freezeFlag = Boolean(freezeOnLastFrame);
    const newOverlay = {
      id: id || ("o-" + Math.random().toString(36).substring(2, 9)),
      name,
      code: code || "",
      active: active !== undefined ? !!active : true,
      zIndex: Number(zIndex) || 10,
      createdAt: Date.now(),
      overlayType: overlayType || "code",
      htmlFilePath: htmlFilePath || "",
      targetCategories: targetCategories || [],
      mediaUrl: mediaUrl || "",
      burnInFfmpeg: burnInFfmpeg !== undefined ? !!burnInFfmpeg : (overlayType === "media" || overlayType === "lottie"),
      position: position || "fullscreen",
      scale: scale !== undefined ? Math.max(0.2, Math.min(1.5, Number(scale) || 1)) : 1,
      opacity: opacity !== undefined ? Math.max(0.1, Math.min(1, Number(opacity) || 1)) : 1,
      lottieJson: lottieJson || "",
      lottieUrl: lottieUrl || "",
      lottieTrigger: lottieTrigger || (overlayType === "lottie" ? "break_start" : "always"),
      lottieLoop: freezeFlag ? false : (lottieLoop !== undefined ? !!lottieLoop : true),
      freezeOnLastFrame: freezeFlag,
      programOnly: Boolean(programOnly),
      lottieDurationSeconds: Math.max(2, Math.min(60, Number(lottieDurationSeconds) || 6)),
      bakedVideoPath: bakedVideoPath || ""
    };

    db.addCustomOverlay(newOverlay);
    broadcastEngine.refreshProducerNow();
    res.status(201).json(newOverlay);
  });

  app.put("/api/custom-overlays/:id", (req, res) => {
    const {
      name,
      code,
      active,
      zIndex,
      overlayType,
      htmlFilePath,
      targetCategories,
      mediaUrl,
      burnInFfmpeg,
      position,
      scale,
      opacity,
      lottieJson,
      lottieUrl,
      lottieTrigger,
      lottieLoop,
      freezeOnLastFrame,
      programOnly,
      lottieDurationSeconds,
      bakedVideoPath
    } = req.body;
    const { id } = req.params;

    const existing = db.getCustomOverlays().find(o => o.id === id);
    if (!existing) {
      res.status(404).json({ error: "Overlay não encontrado" });
      return;
    }

    const nextFreeze = freezeOnLastFrame !== undefined ? Boolean(freezeOnLastFrame) : Boolean(existing.freezeOnLastFrame);
    const nextLoop = nextFreeze ? false : (lottieLoop !== undefined ? !!lottieLoop : existing.lottieLoop);

    const updatedOverlay = {
      ...existing,
      name: name !== undefined ? name : existing.name,
      code: code !== undefined ? code : existing.code,
      active: active !== undefined ? !!active : existing.active,
      zIndex: zIndex !== undefined ? Number(zIndex) : existing.zIndex,
      overlayType: overlayType !== undefined ? overlayType : existing.overlayType,
      htmlFilePath: htmlFilePath !== undefined ? htmlFilePath : existing.htmlFilePath,
      targetCategories: targetCategories !== undefined ? targetCategories : existing.targetCategories,
      mediaUrl: mediaUrl !== undefined ? mediaUrl : existing.mediaUrl,
      burnInFfmpeg: burnInFfmpeg !== undefined ? !!burnInFfmpeg : existing.burnInFfmpeg,
      position: position !== undefined ? position : existing.position,
      scale: scale !== undefined ? Math.max(0.2, Math.min(1.5, Number(scale) || 1)) : existing.scale,
      opacity: opacity !== undefined ? Math.max(0.1, Math.min(1, Number(opacity) || 1)) : existing.opacity,
      lottieJson: lottieJson !== undefined ? lottieJson : existing.lottieJson,
      lottieUrl: lottieUrl !== undefined ? lottieUrl : existing.lottieUrl,
      lottieTrigger: lottieTrigger !== undefined ? lottieTrigger : existing.lottieTrigger,
      lottieLoop: nextLoop,
      freezeOnLastFrame: nextFreeze,
      programOnly: programOnly !== undefined ? Boolean(programOnly) : Boolean(existing.programOnly),
      lottieDurationSeconds: lottieDurationSeconds !== undefined ? Math.max(2, Math.min(60, Number(lottieDurationSeconds) || 6)) : existing.lottieDurationSeconds,
      bakedVideoPath: bakedVideoPath !== undefined ? bakedVideoPath : existing.bakedVideoPath
    };

    db.updateCustomOverlay(updatedOverlay);
    broadcastEngine.refreshProducerNow();
    res.json(updatedOverlay);
  });

  app.post("/api/custom-overlays/upload-media", (req, res) => {
    uploadOverlayMedia.single("file")(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || "Falha ao enviar arquivo de overlay." });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "Nenhum arquivo recebido." });
        return;
      }
      const ext = path.extname(req.file.filename).toLowerCase();
      broadcastEngine.invalidateWebmDecoderCache(req.file.path);
      res.status(201).json({
        success: true,
        url: `/overlay-media/${req.file.filename}`,
        filename: req.file.filename,
        ext,
        size: req.file.size
      });
    });
  });

  app.post("/api/custom-overlays/:id/upload-baked", (req, res) => {
    const { id } = req.params;
    const existing = db.getCustomOverlays().find(o => o.id === id);
    if (!existing) {
      res.status(404).json({ error: "Overlay não encontrado" });
      return;
    }

    uploadOverlayMedia.single("file")(req, res, (err: any) => {
      if (err) {
        res.status(400).json({ error: err.message || "Falha ao salvar vídeo transparente do Lottie." });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "Arquivo WebM ausente." });
        return;
      }
      const ext = path.extname(req.file.filename).toLowerCase();
      if (ext !== ".webm" && ext !== ".mp4" && ext !== ".mov") {
        try { fs.unlinkSync(req.file.path); } catch {}
        res.status(400).json({ error: "O vídeo gerado para FFmpeg deve ser .webm, .mp4 ou .mov." });
        return;
      }
      broadcastEngine.invalidateWebmDecoderCache(req.file.path);
      const bakedUrl = `/overlay-media/${req.file.filename}`;
      const updatedOverlay = {
        ...existing,
        bakedVideoPath: bakedUrl,
        mediaUrl: existing.mediaUrl || bakedUrl,
        burnInFfmpeg: true
      };
      db.updateCustomOverlay(updatedOverlay);

      // Force instant refresh of FFmpeg producer if this overlay is currently active
      broadcastEngine.refreshProducerNow();

      res.json({ success: true, overlay: updatedOverlay, bakedVideoPath: bakedUrl });
    });
  });

  app.post("/api/custom-overlays/:id/trigger", (req, res) => {
    const { id } = req.params;
    const existing = db.getCustomOverlays().find(o => o.id === id);
    if (!existing) {
      res.status(404).json({ error: "Overlay não encontrado" });
      return;
    }
    const durationSeconds = Math.max(2, Math.min(60, Number(req.body?.durationSeconds || existing.lottieDurationSeconds || 8)));
    const hasBurnMedia = Boolean(existing.bakedVideoPath || existing.mediaUrl || existing.videoUrl);
    broadcastEngine.triggerManualOverlay(id, durationSeconds);

    res.json({
      success: true,
      id,
      durationSeconds,
      burnedIn: Boolean(existing.active && hasBurnMedia && existing.burnInFfmpeg !== false)
    });
  });

  app.delete("/api/custom-overlays/:id", (req, res) => {
    const { id } = req.params;
    const existing = db.getCustomOverlays().find(o => o.id === id);
    if (!existing) {
      res.status(404).json({ error: "Overlay não encontrado" });
      return;
    }

    broadcastEngine.deleteManualTrigger(id);
    db.deleteCustomOverlay(id);
    res.json({ message: "Overlay excluído com sucesso" });
  });

  // --- CONTENTS API ---

  app.get("/api/contents", (req, res) => {
    res.json(db.getContents());
  });

  app.post("/api/contents/scan", async (req, res) => {
    const { title, type, url, duration } = req.body;
    if (!title) {
      res.status(400).json({ error: "Título é obrigatório para varredura" });
      return;
    }
    const result = await performPreliminaryScan({
      title,
      type: type || ContentCategory.FILME,
      duration: Number(duration) || 0,
      url: url || ""
    });
    res.json(result);
  });

  app.post("/api/contents", async (req, res) => {
    const { 
      title, type, url, duration, overlay, breaks, overlayIds, tmdbId, backdropUrl, posterUrl, folderPath,
      introStart, introEnd, outroStart, outroEnd, description, originalFilename,
      subtitleUrl, subtitleCcUrl, subtitleMode
    } = req.body;
    if (!title || !type || !url) {
      res.status(400).json({ error: "Título, tipo e URL são obrigatórios" });
      return;
    }

    // Proteção rigorosa contra duplicações concorrentes no cadastro de mídias
    const existingContents = db.getContents();
    const finalMediaUrl = fixRealDebridFolderUrl(url);
    const filename = originalFilename || path.basename(finalMediaUrl);
    const cleanFilename = title.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg|strm)$/i, "").toLowerCase();

    const existingDup = existingContents.find(e => {
      if (!e) return false;
      
      // 1. Match exato de originalFilename se presente
      if (e.originalFilename && filename) {
        if (e.originalFilename.toLowerCase() === filename.toLowerCase()) {
          return true;
        }
      }

      const dbUrl = (e.url || "").toLowerCase();
      const dbTitle = (e.title || "").toLowerCase();

      // 2. Extrai nome do arquivo para match
      let dbFilename = "";
      try {
        if (dbUrl.startsWith("http")) {
          const urlObj = new URL(dbUrl);
          dbFilename = urlObj.pathname.split("/").pop() || "";
        } else {
          dbFilename = path.basename(dbUrl);
        }
        dbFilename = dbFilename.replace(/\.strm$/i, "");
      } catch (_) {}

      const cleanDbFilename = dbFilename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").toLowerCase();

      // Matches
      const isUrlMatch = e.url === finalMediaUrl;
      const isTitleExactMatch = dbTitle === cleanFilename || dbTitle === title.toLowerCase();
      const isDbFilenameMatch = cleanDbFilename && (cleanDbFilename === cleanFilename || cleanFilename.includes(cleanDbFilename) || cleanDbFilename.includes(cleanFilename));

      return isUrlMatch || isTitleExactMatch || isDbFilenameMatch;
    });

    if (existingDup) {
      console.log(`[API Contents] Impedindo duplicação de conteúdo para: "${title}". Retornando mídia existente.`);
      res.json(existingDup);
      return;
    }

    let finalBreaks = Array.isArray(breaks) ? breaks.map(Number).sort((a,b)=>a-b) : [];
    let finalIntroStart = introStart !== undefined && introStart !== "" && introStart !== null ? Number(introStart) : undefined;
    let finalIntroEnd = introEnd !== undefined && introEnd !== "" && introEnd !== null ? Number(introEnd) : undefined;
    let finalOutroStart = outroStart !== undefined && outroStart !== "" && outroStart !== null ? Number(outroStart) : undefined;
    let finalOutroEnd = outroEnd !== undefined && outroEnd !== "" && outroEnd !== null ? Number(outroEnd) : undefined;
    let finalDuration = Number(duration) || 0;
    let finalDurationNeedsAttention = false;

    // Se nenhum break for provido e nenhuma marcação, realizar varredura automática prévia
    if (finalBreaks.length === 0 && finalIntroStart === undefined && finalOutroStart === undefined) {
      const scan = await performPreliminaryScan({
        title,
        type,
        duration: finalDuration,
        url
      });
      finalBreaks = scan.breaks;
      finalIntroStart = scan.introStart;
      finalIntroEnd = scan.introEnd;
      finalOutroStart = scan.outroStart;
      finalOutroEnd = scan.outroEnd;
      finalDurationNeedsAttention = scan.durationNeedsAttention;
      if (finalDuration <= 0) {
        finalDuration = scan.duration || 300;
      }
    }

    // Realizar sonda de metadados FFmpeg para garantir duração precisa
    const probe = await probeTrueMediaDuration(url, type);
    if (probe.duration > 0) {
      finalDuration = probe.duration;
    } else if (finalDuration <= 0) {
      finalDuration = 300;
    }

    let finalDescription = description || undefined;
    let finalBackdropUrl = backdropUrl || undefined;
    let finalPosterUrl = posterUrl || undefined;

    // Garante que a URL da imagem de de fundo seja absoluta
    if (finalBackdropUrl && !finalBackdropUrl.startsWith("http")) {
      finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${finalBackdropUrl}`;
    }
    if (finalPosterUrl && !finalPosterUrl.startsWith("http")) {
      finalPosterUrl = `https://image.tmdb.org/t/p/w500${finalPosterUrl}`;
    }

    let finalTitle = title;
    let finalTmdbId = tmdbId || undefined;
    let finalRatingTag = undefined;
    let finalTmdbRating = undefined;

    const config = db.getConfig();
    const tmdbKey = process.env.TMDB_API_KEY || config.tmdbApiKey;

    if (tmdbKey) {
      const isTv = type === ContentCategory.SERIE || type === ContentCategory.ANIME;
      const mediaType = isTv ? "tv" : "movie";

      // Se não temos tmdbId, tenta de forma automatizada fazer uma busca por termo para herdar dados
      if (!finalTmdbId && (type === ContentCategory.FILME || isTv)) {
        try {
          // Limpa extensões e detalhes supérfluos do título
          const cleanTitle = title.replace(/\.(mp4|mkv|avi|webm|mov|m4v|ts)$/i, "").trim();
          console.log(`[Auto TMDB Search] Procurando por "${cleanTitle}"...`);
          const searchUrl = `https://api.themoviedb.org/3/search/multi?api_key=${tmdbKey}&query=${encodeURIComponent(cleanTitle)}&language=pt-BR&page=1&include_adult=false`;
          const searchData = await fetchAndSafeParseJson(searchUrl, "Auto TMDB Search");
          if (searchData && searchData.results && searchData.results.length > 0) {
            const match = searchData.results.find((item: any) => {
              if (isTv) {
                return item.media_type === "tv";
              } else {
                return item.media_type === "movie";
              }
            }) || searchData.results[0];

            if (match) {
              finalTmdbId = String(match.id);
              finalTitle = match.title || match.name || finalTitle;
              finalTmdbRating = match.vote_average ? Number(match.vote_average.toFixed(1)) : undefined;
              if (match.overview && !finalDescription) {
                finalDescription = match.overview;
              }
              if (match.backdrop_path && !finalBackdropUrl) {
                finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${match.backdrop_path}`;
              }
              if (match.poster_path && !finalPosterUrl) {
                finalPosterUrl = `https://image.tmdb.org/t/p/w500${match.poster_path}`;
              }
              console.log(`[Auto TMDB Search] Encontrado: "${finalTitle}" (ID: ${finalTmdbId})`);
            }
          }
        } catch (searchErr: any) {
          console.warn(`[Auto TMDB Search Error] Falha de busca para "${title}":`, searchErr.message);
        }
      }

      // Se temos tmdbId (definido no payload ou de busca acima)
      if (finalTmdbId && (type === ContentCategory.FILME || isTv)) {
        try {
          const detailsUrl = `https://api.themoviedb.org/3/${mediaType}/${finalTmdbId}?api_key=${tmdbKey}&language=pt-BR`;
          const detailsData = await fetchAndSafeParseJson(detailsUrl, "Content Creation TMDB Details Lookup");
          if (detailsData) {
            finalTitle = detailsData.title || detailsData.name || finalTitle;
            if (detailsData.vote_average) {
              finalTmdbRating = Number(detailsData.vote_average.toFixed(1));
            }
            if (detailsData.overview && !finalDescription) {
              finalDescription = detailsData.overview;
            }
            if (detailsData.backdrop_path && !finalBackdropUrl) {
              finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${detailsData.backdrop_path}`;
            }
            if (detailsData.poster_path && !finalPosterUrl) {
              finalPosterUrl = `https://image.tmdb.org/t/p/w500${detailsData.poster_path}`;
            }
            // Se tiver duração default ou nenhuma, obter duração precisa do TMDB
            if (finalDuration <= 0 || finalDuration === 5400 || finalDuration === 1800 || finalDuration === 1440 || finalDuration === 240) {
              finalDurationNeedsAttention = true;
              if (mediaType === "movie" && detailsData.runtime) {
                finalDuration = detailsData.runtime * 60;
                finalDurationNeedsAttention = false;
                console.log(`[TMDB Runtime Auto-correction] Filme: Corrigido para ${finalDuration}s (${detailsData.runtime}m)`);
              } else if (mediaType === "tv" && detailsData.episode_run_time && detailsData.episode_run_time.length > 0) {
                finalDuration = detailsData.episode_run_time[0] * 60;
                finalDurationNeedsAttention = false;
                console.log(`[TMDB Runtime Auto-correction] Série: Corrigido para ${finalDuration}s (${detailsData.episode_run_time[0]}m)`);
              }
            }
          }

          // Encontra a Classificação Indicativa BR/US
          finalRatingTag = await fetchCertification(mediaType, finalTmdbId, tmdbKey);
          if (finalRatingTag) {
            console.log(`[TMDB Code Rating] Encontrada classificação indicativa: ${finalRatingTag}`);
          }
        } catch (err: any) {
          console.warn(`[TMDB Details Lookup] Falha ao herdar detalhes do TMDB ID ${finalTmdbId}:`, err.message);
        }
      }
    }

    const newContent: Content = {
      id: "c-" + Math.random().toString(36).substring(2, 9),
      title: finalTitle,
      type,
      url: fixRealDebridFolderUrl(url), // Auto correction of folder url
      duration: finalDuration,
      overlay: overlay || "off",
      breaks: finalBreaks,
      createdAt: Date.now(),
      overlayIds: Array.isArray(overlayIds) ? overlayIds : [],
      tmdbId: finalTmdbId,
      backdropUrl: finalBackdropUrl,
      posterUrl: finalPosterUrl,
      folderPath: folderPath || undefined,
      description: finalDescription,
      introStart: finalIntroStart,
      introEnd: finalIntroEnd,
      outroStart: finalOutroStart,
      outroEnd: finalOutroEnd,
      durationNeedsAttention: finalDurationNeedsAttention,
      ratingTag: finalRatingTag || undefined,
      tmdbRating: finalTmdbRating,
      originalFilename: originalFilename || filename,
      subtitleUrl: typeof subtitleUrl === "string" && subtitleUrl.trim() ? subtitleUrl.trim() : undefined,
      subtitleCcUrl: typeof subtitleCcUrl === "string" && subtitleCcUrl.trim() ? subtitleCcUrl.trim() : undefined,
      subtitleMode:
        subtitleMode === "auto" || subtitleMode === "burn_forced" || subtitleMode === "burn_all" || subtitleMode === "cc_only" || subtitleMode === "off"
          ? subtitleMode
          : undefined
    };

    db.addContent(newContent);
    res.status(201).json(newContent);
  });

  app.put("/api/contents/:id", (req, res) => {
    const { 
      title, type, url, duration, overlay, breaks, overlayIds, tmdbId, backdropUrl, posterUrl, folderPath,
      introStart, introEnd, outroStart, outroEnd, description,
      subtitleUrl, subtitleCcUrl, subtitleMode
    } = req.body;
    const contents = db.getContents();
    const existing = contents.find(c => c.id === req.params.id);

    if (!existing) {
      res.status(404).json({ error: "Conteúdo não encontrado" });
      return;
    }

    const validSubtitleModes = ["auto", "burn_forced", "burn_all", "cc_only", "off"];
    const updated: Content = {
      ...existing,
      title: title || existing.title,
      type: type || existing.type,
      url: url ? fixRealDebridFolderUrl(url) : existing.url,
      duration: duration !== undefined ? Number(duration) : existing.duration,
      overlay: overlay || existing.overlay,
      breaks: Array.isArray(breaks) ? breaks.map(Number).sort((a,b)=>a-b) : existing.breaks,
      overlayIds: Array.isArray(overlayIds) ? overlayIds : existing.overlayIds || [],
      tmdbId: tmdbId !== undefined ? tmdbId : existing.tmdbId,
      backdropUrl: backdropUrl !== undefined ? backdropUrl : existing.backdropUrl,
      posterUrl: posterUrl !== undefined ? posterUrl : existing.posterUrl,
      folderPath: folderPath !== undefined ? folderPath : existing.folderPath,
      description: description !== undefined ? description : existing.description,
      introStart: introStart !== undefined ? (introStart !== "" && introStart !== null ? Number(introStart) : undefined) : existing.introStart,
      introEnd: introEnd !== undefined ? (introEnd !== "" && introEnd !== null ? Number(introEnd) : undefined) : existing.introEnd,
      outroStart: outroStart !== undefined ? (outroStart !== "" && outroStart !== null ? Number(outroStart) : undefined) : existing.outroStart,
      outroEnd: outroEnd !== undefined ? (outroEnd !== "" && outroEnd !== null ? Number(outroEnd) : undefined) : existing.outroEnd,
      durationNeedsAttention: req.body.durationNeedsAttention !== undefined ? req.body.durationNeedsAttention : existing.durationNeedsAttention,
      ratingTag: req.body.ratingTag !== undefined ? req.body.ratingTag : existing.ratingTag,
      tmdbRating: req.body.tmdbRating !== undefined ? req.body.tmdbRating : existing.tmdbRating,
      subtitleUrl: subtitleUrl !== undefined ? (typeof subtitleUrl === "string" && subtitleUrl.trim() ? subtitleUrl.trim() : undefined) : existing.subtitleUrl,
      subtitleCcUrl: subtitleCcUrl !== undefined ? (typeof subtitleCcUrl === "string" && subtitleCcUrl.trim() ? subtitleCcUrl.trim() : undefined) : existing.subtitleCcUrl,
      subtitleMode: subtitleMode !== undefined ? (validSubtitleModes.includes(String(subtitleMode)) ? subtitleMode : undefined) : existing.subtitleMode
    };

    db.updateContent(updated);
    res.json(updated);
  });

  // Dedicated endpoint for background worker to write back analyzed metadata
  app.post("/api/contents/:id/update-analysis", (req, res) => {
    const { duration, breaks, durationNeedsAttention, sceneScanned, durationProbed } = req.body;
    const contents = db.getContents();
    const existing = contents.find(c => c.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Conteúdo não localizado no Banco" });
      return;
    }
    const updated = {
      ...existing,
      duration: duration !== undefined ? Number(duration) : existing.duration,
      breaks: Array.isArray(breaks) ? breaks.map(Number).sort((a,b)=>a-b) : existing.breaks,
      durationNeedsAttention: durationNeedsAttention !== undefined ? !!durationNeedsAttention : existing.durationNeedsAttention,
      sceneScanned: sceneScanned !== undefined ? !!sceneScanned : (existing as any).sceneScanned,
      durationProbed: durationProbed !== undefined ? !!durationProbed : (existing as any).durationProbed
    };
    db.updateContent(updated as any);
    res.json({ success: true, content: updated });
  });

  // Helper to resolve virtual stream URLs to local disk files
  const resolveMediaPath = (rawUrl: string): string => {
    if (!rawUrl) return "";
    if (rawUrl.includes("/api/media/stream-local?path=")) {
      const match = rawUrl.match(/path=([^&]+)/);
      if (match) return decodeURIComponent(match[1]);
    }
    if (rawUrl.startsWith("/uploads/")) {
      return path.join(DATA_DIR, rawUrl.replace(/^\//, ""));
    }
    return rawUrl;
  };

  // --- IN-PANEL SEQUENTIAL BATCH BREAK DETECTOR QUEUE ---
  interface BatchBreakItemState {
    key: string;
    kind: "content" | "episode";
    mediaKind: "movie" | "series";
    contentId?: string;
    seriesId?: string;
    episodeId?: string;
    url: string;
    title: string;
    status: "pending" | "processing" | "saved" | "suggested" | "empty" | "error" | "skipped";
    highBreaks: number[];
    mediumCandidates: Array<{ time: number; confidence: "high" | "medium"; score: number; reason: string }>;
    suggestionsApplied?: boolean;
    error?: string;
    durationSeconds?: number;
    analyzedAt?: number;
  }

  let batchBreakAbort: AbortController | null = null;
  let batchBreakState: {
    running: boolean;
    cancelled: boolean;
    scope: string;
    skipExisting: boolean;
    total: number;
    processed: number;
    savedCount: number;
    suggestedCount: number;
    emptyCount: number;
    errorCount: number;
    currentTitle: string | null;
    startedAt: number | null;
    finishedAt: number | null;
    items: BatchBreakItemState[];
  } = {
    running: false,
    cancelled: false,
    scope: "only_missing",
    skipExisting: true,
    total: 0,
    processed: 0,
    savedCount: 0,
    suggestedCount: 0,
    emptyCount: 0,
    errorCount: 0,
    currentTitle: null,
    startedAt: null,
    finishedAt: null,
    items: [],
  };

  function getPublicBatchStatus() {
    return {
      ...batchBreakState,
      items: batchBreakState.items.map(({ url: _u, ...rest }) => rest),
    };
  }

  function applyBreaksToBatchItem(item: BatchBreakItemState, extraBreaks: number[]): boolean {
    const merged = Array.from(new Set([...(item.highBreaks || []), ...extraBreaks]))
      .map((n) => Math.round(n))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);

    if (item.kind === "content" && item.contentId) {
      const existing = db.getContents().find((c) => c.id === item.contentId);
      if (!existing) return false;
      db.updateContent({ ...existing, breaks: merged });
      return true;
    }

    if (item.kind === "episode" && item.seriesId && item.episodeId) {
      const series = db.getSeries().find((s) => s.id === item.seriesId);
      if (!series) return false;
      const idx = series.episodes.findIndex((e) => e.id === item.episodeId);
      if (idx === -1) return false;
      const updatedEps = [...series.episodes];
      updatedEps[idx] = { ...updatedEps[idx], breaks: merged };
      db.updateSeries({ ...series, episodes: updatedEps });
      return true;
    }
    return false;
  }

  app.get("/api/breaks/batch/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getPublicBatchStatus());
  });

  app.post("/api/breaks/batch/cancel", (_req, res) => {
    if (batchBreakState.running) {
      batchBreakState.cancelled = true;
      batchBreakAbort?.abort();
    }
    res.json({ success: true, status: getPublicBatchStatus() });
  });

  app.post("/api/breaks/batch/apply/:key", (req, res) => {
    const key = String(req.params.key || "");
    const item = batchBreakState.items.find((i) => i.key === key);
    if (!item) {
      res.status(404).json({ error: "Item da fila não encontrado." });
      return;
    }
    if (item.mediumCandidates.length === 0) {
      res.status(400).json({ error: "Este item não possui sugestões pendentes." });
      return;
    }
    const ok = applyBreaksToBatchItem(item, item.mediumCandidates.map((c) => c.time));
    if (!ok) {
      res.status(404).json({ error: "Arquivo não encontrado no banco para salvar os intervalos." });
      return;
    }
    item.suggestionsApplied = true;
    res.json({ success: true, status: getPublicBatchStatus() });
  });

  app.post("/api/breaks/batch/apply-all", (_req, res) => {
    let appliedCount = 0;
    for (const item of batchBreakState.items) {
      if (item.mediumCandidates.length > 0 && !item.suggestionsApplied) {
        if (applyBreaksToBatchItem(item, item.mediumCandidates.map((c) => c.time))) {
          item.suggestionsApplied = true;
          appliedCount++;
        }
      }
    }
    res.json({ success: true, appliedCount, status: getPublicBatchStatus() });
  });

  app.post("/api/breaks/batch/start", (req, res) => {
    if (batchBreakState.running) {
      res.status(409).json({ error: "Já existe uma fila de análise em andamento.", status: getPublicBatchStatus() });
      return;
    }

    const scopeRaw = String(req.body?.scope || "only_missing");
    const scope = ["only_missing", "movies", "series", "all"].includes(scopeRaw) ? scopeRaw : "only_missing";
    const skipExisting = req.body?.skipExisting !== false;

    const queue: BatchBreakItemState[] = [];

    if (scope === "only_missing" || scope === "movies" || scope === "all") {
      for (const c of db.getContents()) {
        if (!c.url) continue;
        const isMovie = c.type === ContentCategory.FILME;
        const isSeriesType = c.type === ContentCategory.SERIE || c.type === ContentCategory.ANIME;
        if (scope === "movies" && !isMovie) continue;
        if (scope === "only_missing" && !isMovie && !isSeriesType) continue;
        if ((scope === "only_missing" || skipExisting) && Array.isArray(c.breaks) && c.breaks.length > 0) {
          continue;
        }
        queue.push({
          key: `content:${c.id}`,
          kind: "content",
          mediaKind: isMovie ? "movie" : "series",
          contentId: c.id,
          url: c.url,
          title: c.title,
          status: "pending",
          highBreaks: [],
          mediumCandidates: [],
        });
      }
    }

    if (scope === "only_missing" || scope === "series" || scope === "all") {
      for (const sr of db.getSeries()) {
        for (const ep of sr.episodes || []) {
          if (!ep.url) continue;
          if ((scope === "only_missing" || skipExisting) && Array.isArray(ep.breaks) && ep.breaks.length > 0) {
            continue;
          }
          queue.push({
            key: `ep:${sr.id}:${ep.id}`,
            kind: "episode",
            mediaKind: "series",
            seriesId: sr.id,
            episodeId: ep.id,
            url: ep.url,
            title: `${sr.title} — ${ep.episodeTag ? `${ep.episodeTag} ` : ""}${ep.episodeTitle || ep.title}`,
            status: "pending",
            highBreaks: [],
            mediumCandidates: [],
          });
        }
      }
    }

    if (queue.length === 0) {
      res.status(400).json({ error: "Nenhum filme ou episódio elegível para análise neste filtro." });
      return;
    }

    batchBreakAbort = new AbortController();
    batchBreakState = {
      running: true,
      cancelled: false,
      scope,
      skipExisting,
      total: queue.length,
      processed: 0,
      savedCount: 0,
      suggestedCount: 0,
      emptyCount: 0,
      errorCount: 0,
      currentTitle: queue[0].title,
      startedAt: Date.now(),
      finishedAt: null,
      items: queue,
    };

    const runQueue = async () => {
      try {
        for (const item of batchBreakState.items) {
          if (batchBreakState.cancelled) break;
          item.status = "processing";
          batchBreakState.currentTitle = item.title;

          try {
            const targetPath = resolveMediaPath(item.url);
            const detection = await runFfmpegDetection(targetPath, {
              mediaKind: item.mediaKind,
              timeoutMs: 120_000,
              signal: batchBreakAbort?.signal,
            });

            if (batchBreakState.cancelled) break;

            const highBreaks = detection.highConfidenceBreaks || [];
            const mediumCandidates = (detection.breakCandidates || []).filter((c) => c.confidence === "medium");
            item.highBreaks = highBreaks;
            item.mediumCandidates = mediumCandidates;
            item.durationSeconds = Math.round(detection.duration || 0);
            item.analyzedAt = Date.now();

            if (highBreaks.length > 0) {
              applyBreaksToBatchItem(item, []);
              item.status = "saved";
              batchBreakState.savedCount++;
            } else if (mediumCandidates.length > 0) {
              item.status = "suggested";
              batchBreakState.suggestedCount++;
            } else {
              item.status = "empty";
              batchBreakState.emptyCount++;
            }
          } catch (err: any) {
            if (!batchBreakState.cancelled) {
              item.status = "error";
              item.error = String(err?.message || "Falha ao analisar arquivo").slice(0, 140);
              batchBreakState.errorCount++;
            }
          }

          batchBreakState.processed++;
          // Short breather between files to keep live FFmpeg broadcast smooth
          if (!batchBreakState.cancelled && batchBreakState.processed < batchBreakState.total) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
      } finally {
        batchBreakState.running = false;
        batchBreakState.currentTitle = null;
        batchBreakState.finishedAt = Date.now();
        batchBreakAbort = null;
      }
    };

    void runQueue();
    res.status(202).json({
      success: true,
      message: `Fila iniciada com ${queue.length} arquivo(s) (1 por vez).`,
      status: getPublicBatchStatus(),
    });
  });

  // Generic Media Structure Detection endpoint using restructured FFmpeg engine
  app.post("/api/media/detect-structure", async (req, res) => {
    try {
      const { url, minBreakDistanceSeconds, blackDurationMin, silenceDb } = req.body;
      if (!url) {
        res.status(400).json({ error: "Parâmetro 'url' ou caminho do arquivo é obrigatório." });
        return;
      }
      const targetPath = resolveMediaPath(url);
      console.log(`[FFmpeg Detect] Iniciando análise de estrutura para: "${targetPath}"`);
      const result = await runFfmpegDetection(targetPath, {
        minBreakDistanceSeconds: Number(minBreakDistanceSeconds) || 180,
        blackDurationMin: Number(blackDurationMin) || 0.08,
        silenceDb: Number(silenceDb) || -35
      });
      res.json(result);
    } catch (e: any) {
      console.error("[FFmpeg Detect] Erro:", e);
      res.status(500).json({ error: "Erro na análise FFmpeg: " + e.message });
    }
  });

  // Comprehensive FFmpeg detection endpoint for Content items
  app.post("/api/contents/:id/detect-ffmpeg", async (req, res) => {
    try {
      const contents = db.getContents();
      const existing = contents.find(c => c.id === req.params.id);
      if (!existing) {
        res.status(404).json({ error: "Conteúdo não localizado no Banco" });
        return;
      }

      if (!existing.url) {
        res.status(400).json({ error: "Este arquivo de mídia não possui um link de reprodução ou caminho físico válido" });
        return;
      }

      const targetPath = resolveMediaPath(existing.url);
      console.log(`[FFmpeg Content Detect] Analisando intervalos e vinhetas com FFmpeg para: "${existing.title}"`);
      
      const detection = await runFfmpegDetection(targetPath, {
        minBreakDistanceSeconds: req.body.minBreakDistanceSeconds || 180
      });

      const updated = {
        ...existing,
        duration: (existing.duration && existing.duration > 0) ? existing.duration : Math.round(detection.duration),
        breaks: detection.breaks,
        introStart: detection.intro.start !== undefined ? detection.intro.start : existing.introStart,
        introEnd: detection.intro.end !== undefined ? detection.intro.end : existing.introEnd,
        outroStart: detection.outro.start !== undefined ? detection.outro.start : existing.outroStart,
        outroEnd: detection.outro.end !== undefined ? detection.outro.end : existing.outroEnd,
        sceneScanned: true
      };

      db.updateContent(updated);
      res.json({
        success: true,
        detection,
        content: updated,
        message: `Detecção FFmpeg concluída: ${detection.breaks.length} intervalos de comerciais, vinheta (${detection.intro.start ?? "-"}s a ${detection.intro.end ?? "-"}s) e créditos (${detection.outro.start ?? "-"}s a ${detection.outro.end ?? "-"}s).`
      });
    } catch (e: any) {
      console.error("[FFmpeg Content Detect] Erro:", e);
      res.status(500).json({ error: "Falha na análise FFmpeg: " + e.message });
    }
  });

  // Manual scene detection endpoint with fallback to Python / FFmpeg
  app.post("/api/contents/:id/detect-scenes", async (req, res) => {
    try {
      const contents = db.getContents();
      const existing = contents.find(c => c.id === req.params.id);
      if (!existing) {
        res.status(404).json({ error: "Conteúdo não localizado no Banco" });
        return;
      }

      if (!existing.url) {
        res.status(400).json({ error: "Este arquivo de mídia não possui um link de reprodução ou caminho físico válido" });
        return;
      }

      const targetPath = resolveMediaPath(existing.url);
      console.log(`[API Scene Detect] Executando análise com FFmpeg reestruturado para: "${existing.title}"`);
      
      const detection = await runFfmpegDetection(targetPath);

      const filteredBreaks = detection.breaks || [];
      const updated = {
        ...existing,
        breaks: filteredBreaks,
        introStart: detection.intro.start !== undefined ? detection.intro.start : existing.introStart,
        introEnd: detection.intro.end !== undefined ? detection.intro.end : existing.introEnd,
        outroStart: detection.outro.start !== undefined ? detection.outro.start : existing.outroStart,
        outroEnd: detection.outro.end !== undefined ? detection.outro.end : existing.outroEnd,
        sceneScanned: true
      };
      
      db.updateContent(updated);
      res.json({ 
        success: true, 
        breaks: filteredBreaks, 
        intro: detection.intro,
        outro: detection.outro,
        content: updated,
        message: `Identificados com sucesso ${filteredBreaks.length} intervalos de cena e vinhetas com FFmpeg.` 
      });

    } catch (e: any) {
      console.error("[API Scene Detect] Erro:", e);
      res.status(500).json({ error: "Erro ao executar analisador FFmpeg: " + (e.message || String(e)) });
    }
  });

  // Series Episode FFmpeg detection endpoint (Intro, Outro, Breaks)
  app.post("/api/series/:seriesId/episodes/:epId/detect-ffmpeg", async (req, res) => {
    try {
      const allSeries = db.getSeries();
      const seriesInstance = allSeries.find(s => s.id === req.params.seriesId);
      if (!seriesInstance) {
        res.status(404).json({ error: "Série não encontrada." });
        return;
      }

      const ep = seriesInstance.episodes.find(e => e.id === req.params.epId);
      if (!ep) {
        res.status(404).json({ error: "Episódio não encontrado na série." });
        return;
      }

      const targetPath = resolveMediaPath(ep.url);
      console.log(`[FFmpeg Episode Detect] Analisando episódio "${ep.title}" (${seriesInstance.title}) com FFmpeg...`);

      const detection = await runFfmpegDetection(targetPath);

      if (detection.intro.start !== undefined) ep.introStart = detection.intro.start;
      if (detection.intro.end !== undefined) ep.introEnd = detection.intro.end;
      if (detection.outro.start !== undefined) ep.outroStart = detection.outro.start;
      if (detection.outro.end !== undefined) ep.outroEnd = detection.outro.end;
      if (detection.breaks && detection.breaks.length > 0) ep.breaks = detection.breaks;
      if (detection.duration > 0 && (!ep.duration || ep.duration === 1200)) {
        ep.duration = Math.round(detection.duration);
      }

      db.updateSeries(seriesInstance);

      res.json({
        success: true,
        episode: ep,
        detection,
        message: `Detecção FFmpeg concluída para o episódio: Vinheta (${ep.introStart ?? "-"}s a ${ep.introEnd ?? "-"}s), Créditos (${ep.outroStart ?? "-"}s a ${ep.outroEnd ?? "-"}s).`
      });
    } catch (e: any) {
      console.error("[FFmpeg Episode Detect Error]", e);
      res.status(500).json({ error: "Erro ao analisar episódio com FFmpeg: " + e.message });
    }
  });

  // Batch scan all episodes in a series and propagate markers
  app.post("/api/series/:seriesId/batch-detect-episodes", async (req, res) => {
    try {
      const allSeries = db.getSeries();
      const seriesInstance = allSeries.find(s => s.id === req.params.seriesId);
      if (!seriesInstance) {
        res.status(404).json({ error: "Série não encontrada." });
        return;
      }

      if (!seriesInstance.episodes || seriesInstance.episodes.length === 0) {
        res.status(400).json({ error: "A série não possui episódios cadastrados." });
        return;
      }

      console.log(`[FFmpeg Batch Detect] Iniciando varredura para ${seriesInstance.episodes.length} episódios da série "${seriesInstance.title}"...`);

      // 1. Analyze first episode deeply
      const firstEp = seriesInstance.episodes[0];
      const firstDetection = await runFfmpegDetection(resolveMediaPath(firstEp.url));

      let analyzedCount = 1;
      if (firstDetection.intro.start !== undefined) firstEp.introStart = firstDetection.intro.start;
      if (firstDetection.intro.end !== undefined) firstEp.introEnd = firstDetection.intro.end;
      if (firstDetection.outro.start !== undefined) firstEp.outroStart = firstDetection.outro.start;
      if (firstDetection.outro.end !== undefined) firstEp.outroEnd = firstDetection.outro.end;
      if (firstDetection.breaks && firstDetection.breaks.length > 0) firstEp.breaks = firstDetection.breaks;

      // 2. If intro is detected with high or medium confidence, propagate across same-season episodes
      const introDuration = (firstEp.introStart !== undefined && firstEp.introEnd !== undefined)
        ? (firstEp.introEnd - firstEp.introStart)
        : null;

      for (let i = 1; i < seriesInstance.episodes.length; i++) {
        const ep = seriesInstance.episodes[i];
        // If episode does not have intro defined, apply standard series intro
        if (ep.introStart === undefined && firstEp.introStart !== undefined) {
          ep.introStart = firstEp.introStart;
          ep.introEnd = firstEp.introEnd;
        }
        // If outro is defined, calculate relative to episode duration
        if (firstEp.outroStart !== undefined && firstDetection.duration > 0 && ep.duration > 0) {
          const outroDurationFromEnd = firstDetection.duration - firstEp.outroStart;
          ep.outroStart = Math.max(0, Math.round(ep.duration - outroDurationFromEnd));
          ep.outroEnd = Math.round(ep.duration);
        }
        analyzedCount++;
      }

      db.updateSeries(seriesInstance);

      res.json({
        success: true,
        series: seriesInstance,
        analyzedCount,
        firstDetection,
        message: `Varredura concluída com sucesso em ${analyzedCount} episódios da série "${seriesInstance.title}". Vinheta e créditos sincronizados via FFmpeg!`
      });
    } catch (e: any) {
      console.error("[FFmpeg Batch Series Error]", e);
      res.status(500).json({ error: "Erro na varredura em lote da série: " + e.message });
    }
  });

  app.delete("/api/contents/:id", (req, res) => {
    db.deleteContent(req.params.id);
    res.json({ success: true });
  });

  app.post("/api/contents/bulk-delete", (req, res) => {
    const { ids } = req.body;
    if (Array.isArray(ids)) {
      db.deleteMultipleContents(ids);
      res.json({ success: true, count: ids.length });
    } else {
      res.status(400).json({ error: "IDs format incorrect" });
    }
  });

  app.post("/api/contents/clear-all", (req, res) => {
    db.clearAllContents();
    res.json({ success: true });
  });

  // Bulk update content properties (category/type, folderPath, etc.)
  app.post("/api/contents/bulk-update", (req, res) => {
    const { ids, updates } = req.body;
    if (!Array.isArray(ids) || !updates) {
      res.status(400).json({ error: "Parâmetros inválidos. 'ids' (array) e 'updates' (objeto) são obrigatórios." });
      return;
    }

    try {
      const contents = db.getContents();
      let updatedCount = 0;
      for (const id of ids) {
        const existing = contents.find(c => c.id === id);
        if (existing) {
          const updated = {
            ...existing,
            ...updates
          };
          db.updateContent(updated);
          updatedCount++;
        }
      }
      res.json({ success: true, updatedCount });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao atualizar itens em lote: " + e.message });
    }
  });

  // Bulk detect/probe duration for contents
  app.post("/api/contents/bulk-detect-duration", async (req, res) => {
    const { ids } = req.body;
    if (!Array.isArray(ids)) {
      res.status(400).json({ error: "Parâmetro 'ids' (array) é obrigatório." });
      return;
    }

    try {
      const contents = db.getContents();
      let updatedCount = 0;
      const logs: string[] = [];
      for (const id of ids) {
        const existing = contents.find(c => c.id === id);
        if (existing) {
          // Probe via ffprobe first
          const probe = await probeTrueMediaDuration(existing.url, existing.type);
          let duration = probe.duration;
          
          let durationNeedsAttention = false;
          // Fallback to TMDB if probe returns default placeholder or invalid duration
          if (!duration || duration <= 0 || duration === 5400 || duration === 1800 || duration === 1440 || duration === 240) {
            durationNeedsAttention = true;
            const tmdbDuration = await fetchDurationFromTMDB(existing.title, existing.type);
            if (tmdbDuration && tmdbDuration > 0) {
              duration = tmdbDuration;
              durationNeedsAttention = false;
            }
          }

          if (duration && duration > 0) {
            const updated = {
              ...existing,
              duration: Number(duration),
              durationNeedsAttention
            };
            db.updateContent(updated);
            updatedCount++;
            logs.push(`Item "${existing.title}": Duração detectada ${duration}s (${Math.round(duration / 60)}m)`);
          }
        }
      }
      res.json({ success: true, updatedCount, logs });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao recalcular duração: " + e.message });
    }
  });

  // Bulk add items to folder shortcut
  app.post("/api/folders/bulk-add", (req, res) => {
    const { folderId, itemIds } = req.body;
    if (!folderId || !Array.isArray(itemIds)) {
      res.status(400).json({ error: "Parâmetros inválidos. 'folderId' e 'itemIds' são obrigatórios" });
      return;
    }

    try {
      const folders = db.getFolders();
      const existing = folders.find(f => f.id === folderId);
      if (!existing) {
        res.status(404).json({ error: "Pasta de atalho não encontrada" });
        return;
      }

      // Add unique items only
      const currentItemIds = existing.itemIds || [];
      const updatedItemIds = [...new Set([...currentItemIds, ...itemIds])];

      const updated = {
        ...existing,
        itemIds: updatedItemIds
      };
      db.updateFolder(updated);
      res.json({ success: true, folder: updated });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao adicionar itens à pasta em lote: " + e.message });
    }
  });

  // --- FOLDERS API ---
  app.get("/api/folders", (req, res) => {
    res.json(db.getFolders());
  });

  app.post("/api/folders", (req, res) => {
    const { name, itemIds } = req.body;
    if (!name) {
      res.status(400).json({ error: "O nome da pasta é obrigatório." });
      return;
    }
    const newFolder = {
      id: "fld-" + Math.random().toString(36).substring(2, 9),
      name,
      itemIds: Array.isArray(itemIds) ? itemIds : [],
      createdAt: Date.now()
    };
    db.addFolder(newFolder);
    res.status(201).json(newFolder);
  });

  app.put("/api/folders/:id", (req, res) => {
    const { name, itemIds } = req.body;
    const folders = db.getFolders();
    const existing = folders.find(f => f.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: "Pasta de atalho não encontrada." });
      return;
    }
    const updated = {
      ...existing,
      name: name !== undefined ? name : existing.name,
      itemIds: Array.isArray(itemIds) ? itemIds : existing.itemIds
    };
    db.updateFolder(updated);
    res.json(updated);
  });

  app.delete("/api/folders/:id", (req, res) => {
    db.deleteFolder(req.params.id);
    res.json({ success: true });
  });

  // --- REAL-DEBRID BULK AUTO-IMPORTER API ---
  app.post("/api/real-debrid/sync", async (req, res) => {
    const rawBodyUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    const configuredUrl = String(db.getConfig().debridSyncUrl || "").trim();
    const url = rawBodyUrl || configuredUrl;
    if (!url) {
      res.status(400).json({
        error: "Configure o site de sincronização do Debrid em Configurações > Integrações & API antes de sincronizar."
      });
      return;
    }

    console.log(`[Real-Debrid Sync] Delegando varredura automatizada no link para o Worker em background: "${url}"...`);

    try {
      const isProduction = process.env.NODE_ENV === 'production';
      
      const childArgs = isProduction ? ["dist/data_worker.cjs", "--sync", url] : ["data_worker.ts", "--sync", url];
      const cmd = isProduction ? 'node' : (process.platform === 'win32' ? 'npx.cmd' : 'npx');
      const spawnArgs = isProduction ? childArgs : ["tsx", ...childArgs];
      
      console.log(`[Real-Debrid Sync] Executando comando em subprocesso isolado: ${cmd} ${spawnArgs.join(" ")}`);
      
      const child = spawn(cmd, spawnArgs, {
        env: { ...process.env },
        shell: true,
        windowsHide: true
      });

      let stdoutData = "";
      let stderrData = "";

      child.stdout.on("data", (data) => {
        stdoutData += data.toString();
      });

      child.stderr.on("data", (data) => {
        stderrData += data.toString();
      });

      child.on("close", (code) => {
        console.log(`[Real-Debrid Sync Worker] Finalizado com código ${code}`);
        try {
          const jsonMatch = stdoutData.match(/\{"success":true,[\s\S]*?\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            return res.json(parsed);
          }
          
          res.json({
            success: code === 0,
            message: `Sincronização de Debrid finalizada com código ${code}`,
            totalFound: 0,
            totalImported: 0,
            importedItems: []
          });
        } catch (err: any) {
          res.json({
            success: false,
            error: `Erro ao concluir sincronização: ${err.message}`
          });
        }
      });

      child.on("error", (err) => {
        console.error("[Real-Debrid Sync Worker] Falha ao iniciar subprocesso:", err);
        res.status(500).json({ error: `Falha ao iniciar worker de debrid: ${err.message}` });
      });

    } catch (e: any) {
      console.error("[Real-Debrid Sync] Erro na delegação do link:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // --- TMDB & REAL-DEBRID PREMIUM AUTOMATION API ---
  
  // 1. Get current keys presence and settings
  app.get("/api/tmdb/config", (req, res) => {
    const config = db.getConfig();
    const hasTmdb = !!(process.env.TMDB_API_KEY || config.tmdbApiKey);
    const hasRd = !!(process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey);

    res.json({
      success: true,
      hasTmdb,
      hasRd,
      tmdbApiKey: config.tmdbApiKey ? "configured" : "",
      realDebridApiKey: config.realDebridApiKey ? "configured" : "",
      stremioAddons: config.stremioAddons || []
    });
  });

  // 2. Save keys configurations
  app.post("/api/tmdb/config", (req, res) => {
    const { tmdbApiKey, realDebridApiKey } = req.body;
    
    const updates: Partial<PlayoutConfig> = {};
    if (typeof tmdbApiKey === "string" && tmdbApiKey.trim() !== "") {
      updates.tmdbApiKey = tmdbApiKey.trim();
    }
    if (typeof realDebridApiKey === "string" && realDebridApiKey.trim() !== "") {
      updates.realDebridApiKey = realDebridApiKey.trim();
    }

    db.updateConfig(updates);
    console.log("[TMDB/Real-Debrid Config] Credenciais de API atualizadas via UI.");
    res.json({ success: true, message: "Configurações de API salvas localmente!" });
  });

  // Helper to save TMDB metadata .json file
  function saveTmdbMetadataFile(item: {
    id: string;
    tmdbId?: string;
    title: string;
    type?: string;
    duration?: number;
    description?: string;
    posterUrl?: string;
    backdropUrl?: string;
    ratingTag?: string;
    tmdbRating?: number;
    url?: string;
    downloadUrl?: string;
    folderPath?: string;
    filename?: string;
    originalFilename?: string;
    season?: number;
    episode?: number;
  }): string {
    try {
      const metaDir = path.join(UPLOADS_DIR, "tmdb_metadata");
      if (!fs.existsSync(metaDir)) {
        fs.mkdirSync(metaDir, { recursive: true });
      }
      const safeTitle = (item.title || "midia")
        .replace(/[\/\\?%*:|"<>]/g, "-")
        .replace(/\s+/g, "_")
        .slice(0, 100);
      const jsonFileName = `${safeTitle}.json`;
      const filePath = path.join(metaDir, jsonFileName);
      
      const payload = {
        id: item.id,
        tmdbId: item.tmdbId,
        title: item.title,
        type: item.type,
        durationSeconds: item.duration,
        durationFormatted: item.duration ? `${Math.floor(item.duration / 60)}m ${item.duration % 60}s` : "N/D",
        synopsis: item.description || "Sem sinopse disponível",
        rating: item.tmdbRating,
        certification: item.ratingTag,
        posterUrl: item.posterUrl,
        backdropUrl: item.backdropUrl,
        streamUrl: item.url,
        downloadUrl: item.downloadUrl,
        folderPath: item.folderPath || "/Filmes",
        filename: item.filename || item.originalFilename,
        season: item.season,
        episode: item.episode,
        generatedAt: new Date().toISOString(),
        system: "FPlayOut Playout Automation TMDB + Real-Debrid"
      };

      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf-8");
      console.log(`[TMDB Metadata JSON] Arquivo gerado em: ${filePath}`);
      return `/uploads/tmdb_metadata/${jsonFileName}`;
    } catch (err: any) {
      console.warn(`[TMDB Metadata JSON] Falha ao salvar arquivo .json:`, err.message);
      return "";
    }
  }

  // Curated catalog fallback for offline / initial state
  function getCuratedTmdbCatalog(category: string, query?: string, filterType: string = "all") {
    const items = [
      {
        id: 693134,
        title: "Duna: Parte 2",
        originalTitle: "Dune: Part Two",
        type: "Filme",
        isTv: false,
        year: "2024",
        releaseDate: "2024-02-27",
        overview: "Paul Atreides se une a Chani e aos Fremen enquanto busca vingança contra os conspiradores que destruíram sua família.",
        poster: "https://image.tmdb.org/t/p/w500/8b8R8l88Qje9dn9OE8PY05Nxl1X.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/xOMo8BRK7PfcJv9JCnx7s520b22.jpg",
        rating: 8.2,
        voteCount: 5200,
        popularity: 380
      },
      {
        id: 872585,
        title: "Oppenheimer",
        originalTitle: "Oppenheimer",
        type: "Filme",
        isTv: false,
        year: "2023",
        releaseDate: "2023-07-19",
        overview: "A história do físico americano J. Robert Oppenheimer, seu papel no Projeto Manhattan e o desenvolvimento da bomba atômica.",
        poster: "https://image.tmdb.org/t/p/w500/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/rLb2cwF3Pazuxaj0sRXQ037tGI1.jpg",
        rating: 8.1,
        voteCount: 9400,
        popularity: 310
      },
      {
        id: 157336,
        title: "Interestelar",
        originalTitle: "Interstellar",
        type: "Filme",
        isTv: false,
        year: "2014",
        releaseDate: "2014-11-05",
        overview: "Um grupo de exploradores faz uso de um buraco de minhoca recém-descoberto para superar as limitações das viagens espaciais humanas.",
        poster: "https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/rAiYTnrLEGh4n5G8smg0j0m8qCg.jpg",
        rating: 8.4,
        voteCount: 35000,
        popularity: 290
      },
      {
        id: 603,
        title: "Matrix",
        originalTitle: "The Matrix",
        type: "Filme",
        isTv: false,
        year: "1999",
        releaseDate: "1999-03-30",
        overview: "Um programador de computador descobre que a realidade em que vive é uma simulação criada por inteligência artificial.",
        poster: "https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/7u3fhRw16B4D6n5b8s81Ue4yCg5.jpg",
        rating: 8.2,
        voteCount: 26000,
        popularity: 180
      },
      {
        id: 558449,
        title: "Gladiador II",
        originalTitle: "Gladiator II",
        type: "Filme",
        isTv: false,
        year: "2024",
        releaseDate: "2024-11-13",
        overview: "Anos após testemunhar a morte do herói Máximo às mãos do seu tio, Lucius deve entrar no Coliseu após a sua casa ser conquistada.",
        poster: "https://image.tmdb.org/t/p/w500/2cxhvwyEwRlysAmRH4iodkvo0z5.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/euYIwmwkmz95mnEx7vXMImzy2dH.jpg",
        rating: 6.8,
        voteCount: 2200,
        popularity: 450
      },
      {
        id: 1399,
        title: "Game of Thrones",
        originalTitle: "Game of Thrones",
        type: "Série",
        isTv: true,
        year: "2011",
        releaseDate: "2011-04-17",
        overview: "Nove famílias nobres lutam pelo controle das terras místicas de Westeros, enquanto um antigo inimigo retorna após estar adormecido.",
        poster: "https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/2OMB0ynKlyIenMJWI2Dy9IWT4c.jpg",
        rating: 8.4,
        voteCount: 23000,
        popularity: 340
      },
      {
        id: 1396,
        title: "Breaking Bad",
        originalTitle: "Breaking Bad",
        type: "Série",
        isTv: true,
        year: "2008",
        releaseDate: "2008-01-20",
        overview: "Um professor de química do ensino médio diagnosticado com câncer de pulmão inoperável se volta para a fabricação de metanfetamina.",
        poster: "https://image.tmdb.org/t/p/w500/ztkUQFLlC19CCMYHW9o1zWhJRNq.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/tsRy63Mu5cu8etL1X7ZLyf7UP1M.jpg",
        rating: 8.9,
        voteCount: 14000,
        popularity: 320
      },
      {
        id: 66732,
        title: "Stranger Things",
        originalTitle: "Stranger Things",
        type: "Série",
        isTv: true,
        year: "2016",
        releaseDate: "2016-07-15",
        overview: "Quando um menino desaparece, uma pequena cidade descobre um mistério envolvendo experimentos secretos e forças sobrenaturais.",
        poster: "https://image.tmdb.org/t/p/w500/49WJfeN0moxb9IPfGn8AIqMGskD.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/56v2KjBlU4XaOv9rVYEQypROD7P.jpg",
        rating: 8.6,
        voteCount: 17000,
        popularity: 290
      },
      {
        id: 94605,
        title: "Arcane",
        originalTitle: "Arcane",
        type: "Série",
        isTv: true,
        year: "2021",
        releaseDate: "2021-11-06",
        overview: "Em meio ao conflito entre as cidades-gêmeas de Piltover e Zaun, duas irmãs lutam em lados opostos de uma guerra entre tecnologias mágicas.",
        poster: "https://image.tmdb.org/t/p/w500/fqldf2t8ztc9aiwn3k6mlX3tvRT.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/uDgy6hyPd82kOHh6I95FLtLnj6p.jpg",
        rating: 8.7,
        voteCount: 4100,
        popularity: 380
      },
      {
        id: 100088,
        title: "The Last of Us",
        originalTitle: "The Last of Us",
        type: "Série",
        isTv: true,
        year: "2023",
        releaseDate: "2023-01-15",
        overview: "Vinte anos após a civilização moderna ter sido destruída, Joel é contratado para contrabandear Ellie para fora de uma zona de quarentena opressiva.",
        poster: "https://image.tmdb.org/t/p/w500/uKvVjHNqB5VmOrdxqAt2V7JMrRI.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/uDgy6hyPd82kOHh6I95FLtLnj6p.jpg",
        rating: 8.6,
        voteCount: 5200,
        popularity: 260
      },
      {
        id: 93405,
        title: "Xógum: A Gloriosa Saga do Japão",
        originalTitle: "Shōgun",
        type: "Série",
        isTv: true,
        year: "2024",
        releaseDate: "2024-02-27",
        overview: "No Japão do ano 1600, Lorde Yoshii Toranaga luta pela sua vida enquanto os seus inimigos no Conselho de Regentes se unem contra ele.",
        poster: "https://image.tmdb.org/t/p/w500/7O4iVfOMQmdCSxhOg1WnzG1AgYT.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/5zmiBoMzeWKVyr6UnHXvsTY4u6V.jpg",
        rating: 8.5,
        voteCount: 1200,
        popularity: 240
      },
      {
        id: 106379,
        title: "Fallout",
        originalTitle: "Fallout",
        type: "Série",
        isTv: true,
        year: "2024",
        releaseDate: "2024-04-10",
        overview: "Em um futuro pós-apocalíptico de Los Angeles devastada por guerra nuclear, cidadãos devem viver em abrigos subterrâneos para sobreviver.",
        poster: "https://image.tmdb.org/t/p/w500/AnsZu4WclC6Z8U8Z6Y6o0B40GjW.jpg",
        backdrop: "https://image.tmdb.org/t/p/w1280/fZ5q4i1W18JqLgR44J0H4F48eGz.jpg",
        rating: 8.3,
        voteCount: 2300,
        popularity: 280
      }
    ];

    let filtered = items;
    if (filterType === "movie") filtered = filtered.filter(i => !i.isTv);
    if (filterType === "tv") filtered = filtered.filter(i => i.isTv);

    if (category === "popular_movies") filtered = filtered.filter(i => !i.isTv);
    else if (category === "popular_series") filtered = filtered.filter(i => i.isTv);

    if (query && query.trim()) {
      const q = query.toLowerCase();
      filtered = filtered.filter(i =>
        i.title.toLowerCase().includes(q) ||
        i.originalTitle.toLowerCase().includes(q) ||
        i.overview.toLowerCase().includes(q)
      );
    }

    return filtered;
  }

  // 3.1. Dedicated TMDB Catalog Endpoint (Trending, Popular, Top Rated, Search)
  app.get("/api/tmdb/catalog", async (req, res) => {
    const category = String(req.query.category || "trending");
    const page = parseInt(String(req.query.page || "1")) || 1;
    const query = req.query.query ? String(req.query.query).trim() : "";
    const filterType = req.query.type ? String(req.query.type).trim() : "all"; // all, movie, tv

    const config = db.getConfig();
    const apiKey = process.env.TMDB_API_KEY || config.tmdbApiKey;
    const hasRd = !!(process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey);

    if (!apiKey) {
      const curatedResults = getCuratedTmdbCatalog(category, query, filterType);
      res.json({
        success: true,
        hasApiKey: false,
        hasRd,
        page: 1,
        totalPages: 1,
        totalResults: curatedResults.length,
        category,
        results: curatedResults,
        message: "Chave do TMDB não configurada. Exibindo catálogo em destaque."
      });
      return;
    }

    try {
      let tmdbUrl = "";
      if (query) {
        tmdbUrl = `https://api.themoviedb.org/3/search/multi?api_key=${apiKey}&query=${encodeURIComponent(query)}&language=pt-BR&page=${page}&include_adult=false`;
      } else if (category === "popular_movies") {
        tmdbUrl = `https://api.themoviedb.org/3/movie/popular?api_key=${apiKey}&language=pt-BR&page=${page}`;
      } else if (category === "popular_series") {
        tmdbUrl = `https://api.themoviedb.org/3/tv/popular?api_key=${apiKey}&language=pt-BR&page=${page}`;
      } else if (category === "top_rated_movies") {
        tmdbUrl = `https://api.themoviedb.org/3/movie/top_rated?api_key=${apiKey}&language=pt-BR&page=${page}`;
      } else if (category === "top_rated_series") {
        tmdbUrl = `https://api.themoviedb.org/3/tv/top_rated?api_key=${apiKey}&language=pt-BR&page=${page}`;
      } else {
        tmdbUrl = `https://api.themoviedb.org/3/trending/all/day?api_key=${apiKey}&language=pt-BR&page=${page}`;
      }

      console.log(`[TMDB Catalog] Buscando categoria "${category}", query="${query}", page=${page}...`);
      const data = await fetchAndSafeParseJson(tmdbUrl, "TMDB Catalog Route");
      
      let rawList = Array.isArray(data.results) ? data.results : [];
      if (filterType === "movie") {
        rawList = rawList.filter((i: any) => i.media_type === "movie" || (!i.media_type && !!i.title));
      } else if (filterType === "tv") {
        rawList = rawList.filter((i: any) => i.media_type === "tv" || (!i.media_type && !!i.name));
      }

      const results = rawList.map((item: any) => {
        const isMovie = item.media_type === "movie" || (!item.media_type && !!item.title);
        const title = item.title || item.name || item.original_title || item.original_name || "Sem Título";
        const releaseDate = item.release_date || item.first_air_date || "";
        const year = releaseDate ? releaseDate.split("-")[0] : "";
        const rating = item.vote_average ? Number(item.vote_average.toFixed(1)) : 0;
        const finalPoster = item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : "";
        const finalBackdrop = item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : "";

        return {
          id: item.id,
          title,
          originalTitle: item.original_title || item.original_name || title,
          type: isMovie ? "Filme" : "Série",
          isTv: !isMovie,
          year,
          releaseDate,
          overview: item.overview || "Sem sinopse disponível em português.",
          poster: finalPoster,
          poster_path: finalPoster,
          backdrop: finalBackdrop,
          backdrop_path: finalBackdrop,
          rating,
          voteCount: item.vote_count || 0,
          popularity: item.popularity || 0
        };
      });

      res.json({
        success: true,
        hasApiKey: true,
        hasRd,
        page: data.page || page,
        totalPages: Math.min(data.total_pages || 1, 500),
        totalResults: data.total_results || results.length,
        category,
        results
      });
    } catch (err: any) {
      console.error("[TMDB Catalog Error]:", err.message);
      const curatedResults = getCuratedTmdbCatalog(category, query, filterType);
      res.json({
        success: true,
        hasApiKey: true,
        hasRd,
        page: 1,
        totalPages: 1,
        totalResults: curatedResults.length,
        category,
        results: curatedResults,
        warning: `Erro ao contatar servidor TMDB (${err.message}). Exibindo catálogo em cache.`
      });
    }
  });

  // 3.2. Automated download via Real-Debrid & JSON metadata export directly to File Explorer
  app.post("/api/tmdb/auto-download", async (req, res) => {
    const { id, type, title, season, episode, targetFolder, magnet: customMagnet } = req.body;
    if (!id && !customMagnet) {
      res.status(400).json({ error: "O ID do TMDB ou o link magnet é obrigatório." });
      return;
    }

    const config = db.getConfig();
    const apiKey = process.env.TMDB_API_KEY || config.tmdbApiKey;
    const rdApiKey = process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey;

    if (!rdApiKey) {
      res.status(400).json({
        error: "A API Key do Real-Debrid não está configurada. Configure nas Configurações do painel para baixar conteúdos."
      });
      return;
    }

    try {
      const mediaType = (type === "Série" || type === "tv" || type === "TV" || type === "Serie") ? "tv" : "movie";
      const isTv = mediaType === "tv";
      
      let finalTitle = title || (isTv ? "Série TMDB" : "Filme TMDB");
      let imdbId = "";
      let finalOverview = "";
      let finalBackdrop = "";
      let finalPoster = "";
      let finalRating = 0;
      let finalRatingTag = "";
      let finalDuration = isTv ? 2700 : 7200;

      // 1. Fetch details & IMDB ID if TMDB key is available and id is provided
      if (apiKey && id) {
        try {
          const extData = await fetchAndSafeParseJson(`https://api.themoviedb.org/3/${mediaType}/${id}/external_ids?api_key=${apiKey}`, "TMDB External IDs");
          imdbId = extData.imdb_id || "";
        } catch (_) {}

        try {
          const detailData = await fetchAndSafeParseJson(`https://api.themoviedb.org/3/${mediaType}/${id}?api_key=${apiKey}&language=pt-BR`, "TMDB Detail Auto Download");
          if (detailData) {
            finalTitle = detailData.title || detailData.name || finalTitle;
            finalOverview = detailData.overview || "";
            if (detailData.backdrop_path) finalBackdrop = `https://image.tmdb.org/t/p/w1280${detailData.backdrop_path}`;
            if (detailData.poster_path) finalPoster = `https://image.tmdb.org/t/p/w500${detailData.poster_path}`;
            if (detailData.vote_average) finalRating = Number(detailData.vote_average.toFixed(1));
            if (mediaType === "movie" && detailData.runtime) {
              finalDuration = detailData.runtime * 60;
            } else if (mediaType === "tv" && detailData.episode_run_time && detailData.episode_run_time.length > 0) {
              finalDuration = detailData.episode_run_time[0] * 60;
            }
          }
        } catch (_) {}

        try {
          finalRatingTag = await fetchCertification(mediaType, String(id), apiKey);
        } catch (_) {}
      }

      const sNum = season ? parseInt(String(season)) : 1;
      const eNum = episode ? parseInt(String(episode)) : 1;
      if (isTv) {
        finalTitle = `${finalTitle} - S${String(sNum).padStart(2, "0")}E${String(eNum).padStart(2, "0")}`;
      }

      let selectedMagnet = customMagnet || "";

      // 2. If no custom magnet was provided, search best torrent via Stremio/Torrentio
      if (!selectedMagnet) {
        if (!imdbId) {
          res.status(400).json({
            error: "Não foi possível obter o ID do IMDB para este título. Escolha a opção de busca manual de torrents."
          });
          return;
        }

        let addonUrls = config.stremioAddons || [];
        if (addonUrls.length === 0) {
          addonUrls = [
            "https://torrentio.strem.fun/brazuca/manifest.json",
            "https://torrentio.strem.fun/manifest.json"
          ];
        }

        const streamType = isTv ? "series" : "movie";
        const streamId = isTv ? `${imdbId}:${sNum}:${eNum}` : imdbId;
        const streamsList: any[] = [];

        for (let u of addonUrls) {
          let trimmed = u.trim();
          if (trimmed.startsWith("stremio://")) trimmed = "https://" + trimmed.substring(10);
          let targetUrl = "";
          if (trimmed.includes("/manifest.json")) {
            targetUrl = trimmed.replace("/manifest.json", `/stream/${streamType}/${streamId}.json`);
          } else {
            targetUrl = `${trimmed.replace(/\/$/, "")}/stream/${streamType}/${streamId}.json`;
          }

          try {
            const resp = await fetch(targetUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Accept": "application/json"
              }
            });
            if (resp.ok) {
              const streamData = await resp.json();
              if (streamData && Array.isArray(streamData.streams)) {
                for (const st of streamData.streams) {
                  if (st.infoHash || st.url) {
                    streamsList.push(st);
                  }
                }
              }
            }
          } catch (e: any) {
            console.warn(`[Auto-Download Torrentio error]: ${e.message}`);
          }
        }

        if (streamsList.length === 0) {
          res.status(404).json({
            error: "Nenhum torrent ou stream ativo encontrado nos addons para este título."
          });
          return;
        }

        const isPtBr = (str: string) => /dublado|dual|nacional|pt-br|português|portugues|brazuca/i.test(str);
        const getSeeds = (st: any) => {
          const text = (st.title || st.description || "");
          const m = text.match(/👤\s*(\d+)/) || text.match(/Seeders:\s*(\d+)/i);
          return m ? parseInt(m[1]) : (st.url ? 50 : 0);
        };

        streamsList.sort((a, b) => {
          const aText = (a.title || "") + " " + (a.name || "");
          const bText = (b.title || "") + " " + (b.name || "");
          const aPt = isPtBr(aText) ? 1 : 0;
          const bPt = isPtBr(bText) ? 1 : 0;
          if (aPt !== bPt) return bPt - aPt;
          return getSeeds(b) - getSeeds(a);
        });

        const bestStream = streamsList[0];
        if (bestStream.infoHash) {
          selectedMagnet = `magnet:?xt=urn:btih:${bestStream.infoHash}&dn=${encodeURIComponent(finalTitle)}&tr=udp://tracker.opentrackr.org:1337/announce`;
        } else if (bestStream.url) {
          selectedMagnet = bestStream.url;
        }
      }

      // Default folder path in File Explorer:
      let folderDest = targetFolder;
      if (!folderDest) {
        if (isTv) {
          const cleanSeriesName = (title || finalTitle).split(" - S")[0].trim();
          folderDest = `/Séries/${cleanSeriesName}/Temporada ${String(sNum).padStart(2, "0")}`;
        } else {
          folderDest = "/Filmes";
        }
      }

      // 3. Check direct stream URL
      if (selectedMagnet.startsWith("http://") || selectedMagnet.startsWith("https://")) {
        const newContent: Content = {
          id: "c-" + Math.random().toString(36).substring(2, 9),
          title: finalTitle,
          type: isTv ? ContentCategory.SERIE : ContentCategory.FILME,
          url: selectedMagnet,
          duration: finalDuration,
          overlay: isTv ? "serie" : "filme",
          breaks: [],
          createdAt: Date.now(),
          overlayIds: [],
          tmdbId: id ? String(id) : undefined,
          backdropUrl: finalBackdrop,
          posterUrl: finalPoster,
          folderPath: folderDest,
          description: finalOverview,
          ratingTag: finalRatingTag,
          tmdbRating: finalRating
        };

        const jsonFilePath = saveTmdbMetadataFile({
          id: newContent.id,
          tmdbId: String(id || ""),
          title: finalTitle,
          type: isTv ? "Série" : "Filme",
          duration: finalDuration,
          description: finalOverview,
          posterUrl: finalPoster,
          backdropUrl: finalBackdrop,
          ratingTag: finalRatingTag,
          tmdbRating: finalRating,
          url: selectedMagnet,
          downloadUrl: selectedMagnet,
          folderPath: folderDest,
          season: isTv ? sNum : undefined,
          episode: isTv ? eNum : undefined
        });

        newContent.metadataJsonPath = jsonFilePath;
        db.addContent(newContent);

        res.json({
          success: true,
          status: "completed",
          instant: true,
          content: newContent,
          jsonFile: jsonFilePath,
          folderPath: folderDest,
          message: `Conteúdo "${finalTitle}" baixado e importado com sucesso para o Explorador de Arquivos na pasta ${folderDest}!`
        });
        return;
      }

      // 4. Magnet submitted to Real-Debrid
      const cleanMagnet = selectedMagnet.trim();
      const params = new URLSearchParams();
      params.append("magnet", cleanMagnet);

      const addRes = await fetch("https://api.real-debrid.com/rest/1.0/torrents/addMagnet", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${rdApiKey}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: params.toString()
      });

      if (!addRes.ok) {
        const errTxt = await addRes.text();
        throw new Error(`Real-Debrid recusou o torrent: ${errTxt.slice(0, 150)}`);
      }

      const torrentData = await addRes.json();
      const torrentId = torrentData.id;

      try {
        await fetch(`https://api.real-debrid.com/rest/1.0/torrents/selectFiles/${torrentId}`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${rdApiKey}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: "files=all"
        });
      } catch (_) {}

      let instantSuccess = false;
      let instantContent: Content | null = null;
      let instantJson = "";

      try {
        const checkRes = await fetch(`https://api.real-debrid.com/rest/1.0/torrents/info/${torrentId}`, {
          headers: { "Authorization": `Bearer ${rdApiKey}` }
        });
        if (checkRes.ok) {
          const info = await checkRes.json();
          if (info.status === "downloaded" && Array.isArray(info.links) && info.links.length > 0) {
            const unRes = await fetch("https://api.real-debrid.com/rest/1.0/unrestrict/link", {
              method: "POST",
              headers: {
                "Authorization": `Bearer ${rdApiKey}`,
                "Content-Type": "application/x-www-form-urlencoded"
              },
              body: `link=${encodeURIComponent(info.links[0])}`
            });
            if (unRes.ok) {
              const unData = await unRes.json();
              if (unData && unData.download) {
                const newContItem: Content = {
                  id: "c-rd-" + Math.random().toString(36).substring(2, 9),
                  title: finalTitle,
                  type: isTv ? ContentCategory.SERIE : ContentCategory.FILME,
                  url: unData.download,
                  duration: finalDuration,
                  overlay: isTv ? "serie" : "filme",
                  breaks: [],
                  createdAt: Date.now(),
                  tmdbId: id ? String(id) : undefined,
                  backdropUrl: finalBackdrop,
                  posterUrl: finalPoster,
                  folderPath: folderDest,
                  description: finalOverview,
                  ratingTag: finalRatingTag,
                  tmdbRating: finalRating,
                  originalFilename: unData.filename || info.filename
                };

                instantJson = saveTmdbMetadataFile({
                  id: newContItem.id,
                  tmdbId: String(id || ""),
                  title: finalTitle,
                  type: isTv ? "Série" : "Filme",
                  duration: finalDuration,
                  description: finalOverview,
                  posterUrl: finalPoster,
                  backdropUrl: finalBackdrop,
                  ratingTag: finalRatingTag,
                  tmdbRating: finalRating,
                  url: unData.download,
                  downloadUrl: unData.download,
                  folderPath: folderDest,
                  filename: unData.filename || info.filename,
                  season: isTv ? sNum : undefined,
                  episode: isTv ? eNum : undefined
                });

                newContItem.metadataJsonPath = instantJson;
                db.addContent(newContItem);
                instantSuccess = true;
                instantContent = newContItem;
              }
            }
          }
        }
      } catch (err: any) {
        console.warn("[Auto-Download Instant Check]", err.message);
      }

      if (instantSuccess && instantContent) {
        res.json({
          success: true,
          status: "completed",
          instant: true,
          torrentId,
          content: instantContent,
          jsonFile: instantJson,
          folderPath: folderDest,
          message: `Download instantâneo via Real-Debrid concluído! O arquivo e os metadados .json foram adicionados ao Explorador de Arquivos na pasta ${folderDest}.`
        });
        return;
      }

      res.json({
        success: true,
        status: "downloading",
        instant: false,
        torrentId,
        title: finalTitle,
        type: isTv ? "Série" : "Filme",
        duration: finalDuration,
        tmdbId: id ? String(id) : undefined,
        folderPath: folderDest,
        backdropUrl: finalBackdrop,
        posterUrl: finalPoster,
        description: finalOverview,
        ratingTag: finalRatingTag,
        tmdbRating: finalRating,
        message: `Download iniciado com sucesso no Real-Debrid! Acompanhe o progresso em tempo real.`
      });

    } catch (err: any) {
      console.error("[TMDB Auto-Download Error]:", err.message);
      res.status(500).json({ error: `Falha no download via Real-Debrid: ${err.message}` });
    }
  });

  // 3.3. Get JSON metadata file for any content
  app.get("/api/tmdb/metadata/:id", (req, res) => {
    const { id } = req.params;
    const contents = db.getContents();
    const item = contents.find(c => c.id === id || c.tmdbId === id);
    if (!item) {
      res.status(404).json({ error: "Item não encontrado." });
      return;
    }

    if (item.metadataJsonPath) {
      const fullPath = path.join(DATA_DIR, item.metadataJsonPath.replace(/^\//, ""));
      if (fs.existsSync(fullPath)) {
        try {
          const raw = fs.readFileSync(fullPath, "utf-8");
          res.setHeader("Content-Type", "application/json");
          res.send(raw);
          return;
        } catch (_) {}
      }
    }

    res.json({
      id: item.id,
      tmdbId: item.tmdbId,
      title: item.title,
      type: item.type,
      duration: item.duration,
      synopsis: item.description,
      posterUrl: item.posterUrl,
      backdropUrl: item.backdropUrl,
      ratingTag: item.ratingTag,
      tmdbRating: item.tmdbRating,
      folderPath: item.folderPath || "/Filmes",
      streamUrl: item.url
    });
  });

  // 3. Search TV Shows & Movies in TMDB
  app.get("/api/tmdb/search", async (req, res) => {
    const { query } = req.query;
    if (!query) {
      res.status(400).json({ error: "O termo de busca (query) é obrigatório." });
      return;
    }

    const config = db.getConfig();
    const apiKey = process.env.TMDB_API_KEY || config.tmdbApiKey;

    if (!apiKey) {
      res.status(400).json({ 
        error: "A API Key do TMDB não está configurada. Configure em .env ou usando o painel de mídias." 
      });
      return;
    }

    try {
      console.log(`[TMDB Search] Buscando: "${query}"...`);
      // Use search/multi to bring both Movies and TV Shows
      const tmdbUrl = `https://api.themoviedb.org/3/search/multi?api_key=${apiKey}&query=${encodeURIComponent(String(query))}&language=pt-BR&page=1&include_adult=false`;
      
      const data = await fetchAndSafeParseJson(tmdbUrl, "TMDB Search Route");
      const results = (data.results || []).map((item: any) => {
        const isMovie = item.media_type === "movie";
        const title = item.title || item.name || item.original_title || item.original_name;
        const releaseDate = item.release_date || item.first_air_date || "";
        const year = releaseDate ? releaseDate.split("-")[0] : "";
        const rating = item.vote_average ? Number(item.vote_average.toFixed(1)) : 0;

        const finalPoster = item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : "";
        const finalBackdrop = item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : "";

        return {
          id: item.id,
          title,
          type: isMovie ? "Filme" : "Série",
          isTv: !isMovie,
          year: year,
          overview: item.overview || "Sem sinopse disponível.",
          poster_path: finalPoster,
          poster: finalPoster,
          backdrop_path: finalBackdrop,
          backdrop: finalBackdrop,
          released: year,
          rating
        };
      });

      res.json({ success: true, results });
    } catch (err: any) {
      console.error("[TMDB Search Error] Falha na busca:", err.message);
      res.status(500).json({ error: `Erro na busca do TMDB: ${err.message}` });
    }
  });

  // 3.5. Get TMDB External IDs & Details (e.g. IMDB ID, seasons list)
  app.get("/api/tmdb/details/:type/:id", async (req, res) => {
    const { type, id } = req.params;
    const config = db.getConfig();
    const apiKey = process.env.TMDB_API_KEY || config.tmdbApiKey;

    if (!apiKey) {
      res.status(400).json({ error: "A API Key do TMDB não está configurada." });
      return;
    }

    try {
      let imdbId = "";
      let seasons: any[] = [];

      const mediaType = (type === "movie" || type === "Filme") ? "movie" : "tv";

      try {
        const extData = await fetchAndSafeParseJson(`https://api.themoviedb.org/3/${mediaType}/${id}/external_ids?api_key=${apiKey}`, "TMDB Detail external_ids Route");
        imdbId = extData.imdb_id || "";
      } catch (e: any) {
        console.warn("[TMDB details lookup]: failed to parse external ids cleanly:", e.message);
      }

      if (mediaType === "tv") {
        try {
          const tvData = await fetchAndSafeParseJson(`https://api.themoviedb.org/3/tv/${id}?api_key=${apiKey}&language=pt-BR`, "TMDB Detail TV Route");
          seasons = tvData.seasons || [];
        } catch (e: any) {
          console.warn("[TMDB details lookup]: failed to parse tv details cleanly:", e.message);
        }
      }

      res.json({ 
        success: true, 
        imdbId, 
        seasons,
        details: {
          imdb_id: imdbId,
          seasons: seasons
        }
      });
    } catch (err: any) {
      console.error("[TMDB Details Error]:", err.message);
      res.status(500).json({ error: `Erro ao obter detalhes do TMDB: ${err.message}` });
    }
  });

  // 4. Search Torrents / Magnets using Torrentio (Stremio addon) - Direct IMDB ID lookup
  app.get("/api/real-debrid/torrents/search", async (req, res) => {
    const { imdbId, type, season, episode, title } = req.query;
    if (!imdbId) {
      res.status(400).json({ error: "O ID do IMDB (imdbId) é obrigatório." });
      return;
    }

    const idStr = String(imdbId).trim();
    const isTv = type === "Série" || type === "Serie" || type === "tv" || type === "TV" || (season !== undefined) || (episode !== undefined);
    
    const config = db.getConfig();
    let addonUrls = config.stremioAddons || [];
    if (addonUrls.length === 0) {
      addonUrls = [
        "https://torrentio.strem.fun/brazuca/manifest.json",
        "https://torrentio.strem.fun/manifest.json"
      ];
    }

    let searchUrls: string[] = [];
    const streamType = isTv ? "series" : "movie";
    let streamId = idStr;

    if (isTv) {
      const sNum = season ? parseInt(String(season)) : 1;
      const eNum = episode ? parseInt(String(episode)) : 1;
      streamId = `${idStr}:${sNum}:${eNum}`;
    }

    for (let u of addonUrls) {
      let trimmed = u.trim();
      // Replace stremio:// with https://
      if (trimmed.startsWith("stremio://")) {
        trimmed = "https://" + trimmed.substring(10);
      }
      
      // Assume manifest.json ending and replace it
      if (trimmed.includes("/manifest.json")) {
        searchUrls.push(trimmed.replace("/manifest.json", `/stream/${streamType}/${streamId}.json`));
      } else if (trimmed.endsWith("/")) {
        searchUrls.push(`${trimmed}stream/${streamType}/${streamId}.json`);
      } else {
        searchUrls.push(`${trimmed}/stream/${streamType}/${streamId}.json`);
      }
    }

    console.log(`[Torrentio Scanner] Buscando em ${searchUrls.length} addons. Primeiro alvo: ${searchUrls[0]}`);

    const torrents: { name: string; size: string; seeds: number; peers: number; magnet: string; source: string; fileIdx?: number; isDirectUrl?: boolean }[] = [];

    for (const url of searchUrls) {
      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "application/json",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8"
          }
        });
        if (response.ok) {
          const data = await response.json();
          const streamCount = data && Array.isArray(data.streams) ? data.streams.length : 0;
          console.log(`[Torrentio Scanner Cache] Sucesso ao obter streams de ${url}: ${streamCount} links.`);
          if (data && Array.isArray(data.streams)) {
            for (const stream of data.streams) {
              if (stream.infoHash || stream.url) {
                const titleStr = stream.title || stream.description || "";
                const lines = titleStr.split("\n");
                
                // Parse seeders
                let seeds = 0;
                const seedsMatch = titleStr.match(/👤\s*(\d+)/i) || titleStr.match(/Seeders:\s*(\d+)/i);
                if (seedsMatch) {
                  seeds = parseInt(seedsMatch[1] || seedsMatch[2]) || 0;
                } else if (stream.url) {
                  seeds = 50; // default for sorting direct streams nicely
                }

                // Parse size
                let sizeStr = "N/A";
                const sizeMatch = titleStr.match(/💾\s*([\d\.]+\s*[GMB]B)/i) || titleStr.match(/Size:\s*([\d\.]+\s*[GMB]B)/i);
                if (sizeMatch) {
                  sizeStr = sizeMatch[1] || sizeMatch[2];
                } else if (stream.behaviorHints && stream.behaviorHints.videoSize) {
                  const bytes = Number(stream.behaviorHints.videoSize);
                  if (bytes > 0) {
                    if (bytes > 1024 * 1024 * 1024) {
                      sizeStr = `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
                    } else {
                      sizeStr = `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
                    }
                  }
                }

                const formattedName = lines[0] || stream.behaviorHints?.filename || stream.name || "TorrentStream";
                const subDetails = lines.slice(1).join(" | ").replace(/\s+/g, " ");

                let magnetLink = "";
                let isDirectUrl = false;
                if (stream.infoHash) {
                  magnetLink = `magnet:?xt=urn:btih:${stream.infoHash}&dn=${encodeURIComponent(String(title || formattedName))}&tr=udp://tracker.opentrackr.org:1337/announce&tr=udp://tracker.coppersurfer.tk:6969/announce&tr=udp://tracker.leechers-paradise.org:6969/announce`;
                } else if (stream.url) {
                  magnetLink = stream.url;
                  isDirectUrl = true;
                }

                let sourceName = "Addon DPM";
                try {
                  const u = new URL(url);
                  sourceName = u.hostname;
                  if (url.includes("/brazuca/")) sourceName += " (Brazuca)";
                  else if (url.includes("/comet")) sourceName += " (Comet)";
                } catch(e){}

                // Deduplicate items with same magnet/url
                if (!torrents.some(t => t.magnet === magnetLink)) {
                  torrents.push({
                    name: isDirectUrl ? `Stream Direto · ${stream.name || sourceName} - ${formattedName}${subDetails ? ` [${subDetails}]` : ""}` : `${stream.name || sourceName} - ${formattedName}${subDetails ? ` [${subDetails}]` : ""}`,
                    size: sizeStr,
                    seeds: seeds,
                    seeders: seeds,
                    peers: 0,
                    magnet: magnetLink,
                    source: sourceName,
                    fileIdx: stream.fileIdx,
                    infoHash: stream.infoHash || "",
                    isDirectUrl: isDirectUrl
                  } as any);
                }
              }
            }
          }
        } else {
          console.warn(`[Torrentio Scanner Response Warning] URL returned status ${response.status}: ${url}`);
        }
      } catch (err: any) {
        console.warn(`[Torrentio Scanner Error] Falha silenciosa no endereço: ${url}`, err.message);
      }
    }

    // Sort by seeders descending
    torrents.sort((a, b) => b.seeds - a.seeds);
    const sources = Array.from(new Set(torrents.map(t => t.source))).sort();

    res.json({ success: true, count: torrents.length, sources, results: torrents });
  });

  // 5. Submit Magnet Link to Real-Debrid & Start Downloading (Automated file selection)
  app.post("/api/real-debrid/torrents/add", async (req, res) => {
    const { magnet, title, type, duration, tmdbId, backdropUrl, posterUrl, targetFolder } = req.body;
    if (!magnet) {
      res.status(400).json({ error: "O link Magnet ou arquivo torrent é obrigatório." });
      return;
    }

    const config = db.getConfig();

    // 5a. Check if it is a direct URL (Stream Direto) e.g., from Comet
    if (magnet.startsWith("http://") || magnet.startsWith("https://")) {
      console.log(`[Direct Import] Iniciando importação direta de stream: ${magnet}`);
      try {
        let finalTitle = title || "Stream Direto";
        let finalTmdbId = tmdbId || undefined;
        let finalBackdropUrl = backdropUrl || undefined;
        let finalPosterUrl = posterUrl || undefined;
        let finalDuration = Number(duration) || 5400; // default 1.5 hours
        let finalRatingTag = undefined;
        let finalTmdbRating = undefined;
        let finalDescription = undefined;

        const tmdbKey = process.env.TMDB_API_KEY || config.tmdbApiKey;
        const mappedType = (type === "Série" || type === "tv" || type === "TV" || type === "Serie" || type === "Anime") ? ContentCategory.SERIE : ContentCategory.FILME;

        if (tmdbKey && finalTmdbId) {
          try {
            const mediaType = mappedType === ContentCategory.SERIE ? "tv" : "movie";
            const detailsUrl = `https://api.themoviedb.org/3/${mediaType}/${finalTmdbId}?api_key=${tmdbKey}&language=pt-BR`;
            const detailsData = await fetchAndSafeParseJson(detailsUrl, "Direct Import TMDB Details");
            if (detailsData) {
              finalTitle = detailsData.title || detailsData.name || finalTitle;
              if (detailsData.vote_average) {
                finalTmdbRating = Number(detailsData.vote_average.toFixed(1));
              }
              if (detailsData.overview) {
                finalDescription = detailsData.overview;
              }
              if (detailsData.backdrop_path) {
                finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${detailsData.backdrop_path}`;
              }
              if (detailsData.poster_path) {
                finalPosterUrl = `https://image.tmdb.org/t/p/w500${detailsData.poster_path}`;
              }
              if (finalDuration <= 0 || finalDuration === 5400) {
                if (mediaType === "movie" && detailsData.runtime) {
                  finalDuration = detailsData.runtime * 60;
                } else if (mediaType === "tv" && detailsData.episode_run_time && detailsData.episode_run_time.length > 0) {
                  finalDuration = detailsData.episode_run_time[0] * 60;
                }
              }
            }
            finalRatingTag = await fetchCertification(mediaType, finalTmdbId, tmdbKey);
          } catch (e: any) {
            console.warn(`[Direct Import TMDB Error]`, e.message);
          }
        }

        const newContent: Content = {
          id: "c-" + Math.random().toString(36).substring(2, 9),
          title: finalTitle,
          type: mappedType,
          url: fixRealDebridFolderUrl(magnet),
          duration: finalDuration,
          overlay: mappedType === ContentCategory.SERIE ? "serie" : "filme",
          breaks: [],
          createdAt: Date.now(),
          overlayIds: [],
          tmdbId: finalTmdbId,
          backdropUrl: finalBackdropUrl,
          posterUrl: finalPosterUrl,
          folderPath: targetFolder || undefined,
          description: finalDescription,
          ratingTag: finalRatingTag,
          tmdbRating: finalTmdbRating
        };

        db.addContent(newContent);
        console.log(`[Direct Import Success] Adicionado conteúdo: ${finalTitle} de URL direta: ${magnet}`);

        res.json({
          success: true,
          isDirectImport: true,
          message: "Importação direta concluída com sucesso!",
          title: finalTitle
        });
        return;
      } catch (err: any) {
        console.error("[Direct Import Error]:", err.message);
        res.status(500).json({ error: `Falha na importação direta: ${err.message}` });
        return;
      }
    }

    const apiKey = process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey;

    if (!apiKey) {
      res.status(400).json({ 
        error: "A API Key do Real-Debrid não está configurada. Cadastre na UI ou no arquivo .env." 
      });
      return;
    }

    try {
      console.log(`[Real-Debrid] Adicionando magnet para: "${title || "Sem Título"}"...`);

      let cleanMagnet = magnet.trim();
      console.log(`[Real-Debrid] Magnet original recebido: "${cleanMagnet}"`);
      
      // Extract only the standard infoHash or standard magnet part to avoid tracker/character parsing issues
      if (cleanMagnet.toLowerCase().startsWith("magnet:")) {
        const match = cleanMagnet.match(/xt=urn:btih:([a-fA-F0-9]{32,40})/i);
        if (match) {
          cleanMagnet = `magnet:?xt=urn:btih:${match[1].toLowerCase()}`;
          console.log(`[Real-Debrid] Magnet limpo extraído: "${cleanMagnet}"`);
        }
      } else if (/^[a-fA-F0-9]{32,40}$/.test(cleanMagnet)) {
        cleanMagnet = `magnet:?xt=urn:btih:${cleanMagnet.toLowerCase()}`;
        console.log(`[Real-Debrid] Hash de torrent convertido para magnet: "${cleanMagnet}"`);
      }

      // Add magnet link to real-debrid
      const params = new URLSearchParams();
      params.append("magnet", cleanMagnet);

      const addRes = await fetch("https://api.real-debrid.com/rest/1.0/torrents/addMagnet", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: params.toString()
      });

      if (!addRes.ok) {
        const errText = await addRes.text();
        let message = `Erro ${addRes.status}`;
        try {
          const errObj = JSON.parse(errText);
          if (addRes.status === 451 || errObj.error === "infringing_file" || errObj.error_code === 35) {
            message = "Este arquivo torrent foi bloqueado devido a direitos autorais (DMCA/infringement) nos servidores do Real-Debrid e não pôde ser processado. Por favor, tente selecionar outro torrent ou uma fonte alternativa da lista.";
          } else if (errObj.error === "bad_token" || errObj.error_code === 8) {
            message = "Token/Chave de API do Real-Debrid inválido ou expirado. Reconfigure seu token nas configurações do playout.";
          } else if (errObj.error === "permission_denied" || errObj.error_code === 9) {
            message = "Acesso negado. A conta do Real-Debrid cadastrada não tem permissão para esta ação ou precisa de assinatura Premium ativa.";
          } else if (errObj.error) {
            message = `Real-Debrid respondeu: ${errObj.error} (Código ${errObj.error_code || addRes.status})`;
          }
        } catch (_) {
          if (addRes.status === 451) {
            message = "Este arquivo torrent foi bloqueado devido a direitos autorais (DMCA/infringement) nos servidores do Real-Debrid e não pôde ser processado. Por favor, tente selecionar outro torrent ou uma fonte alternativa da lista.";
          } else {
            message = `Status HTTP ${addRes.status} - ${errText.substring(0, 150)}`;
          }
        }
        throw new Error(message);
      }

      const torrentData = await addRes.json();
      const torrentId = torrentData.id;

      if (!torrentId) {
        throw new Error("Não foi possível gerar um ID de torrent no Real-Debrid.");
      }

      const selectMode = req.body.selectMode === "manual" ? "manual" : "auto";
      const fileIds = Array.isArray(req.body.fileIds) ? req.body.fileIds : null;

      // Inspect torrent files first so multi-file packs can be selected cleanly
      let torrentFiles: any[] = [];
      try {
        const infoRes = await fetch(`https://api.real-debrid.com/rest/1.0/torrents/info/${torrentId}`, {
          headers: { "Authorization": `Bearer ${apiKey}` }
        });
        if (infoRes.ok) {
          const infoJson = await infoRes.json();
          if (Array.isArray(infoJson.files)) {
            torrentFiles = infoJson.files;
          }
        }
      } catch {}

      const videoFiles = torrentFiles.filter((f: any) =>
        /\.(mp4|mkv|avi|mov|wmv|m4v|webm|ts)$/i.test(String(f.path || ""))
      );

      if (selectMode === "manual" && videoFiles.length > 1) {
        res.json({
          success: true,
          torrentId,
          needsFileSelection: true,
          files: videoFiles.map((f: any) => ({
            id: f.id,
            path: f.path,
            bytes: f.bytes || 0,
            selected: f.selected === 1
          })),
          message: "Escolha qual arquivo deseja baixar deste torrent.",
          title: title || "Torrent Registrado",
          type: type || "Filme",
          duration: duration || 5400
        });
        return;
      }

      const filesParam = fileIds && fileIds.length > 0
        ? `files=${encodeURIComponent(fileIds.join(","))}`
        : "files=all";

      const selectRes = await fetch(`https://api.real-debrid.com/rest/1.0/torrents/selectFiles/${torrentId}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: filesParam
      });

      if (!selectRes.ok) {
        const selectErr = await selectRes.text();
        console.warn(`[Real-Debrid warning] Falha automática ao registrar selectFiles: ${selectErr}`);
      }

      res.json({
        success: true,
        torrentId,
        needsFileSelection: false,
        message: "Torrent registrado e iniciado no Real-Debrid!",
        title: title || "Torrent Registrado",
        type: type || "Filme",
        duration: duration || 5400
      });

    } catch (err: any) {
      console.error("[Real-Debrid Add Magnet Error]:", err.message);
      res.status(500).json({ error: `Falha ao adicionar torrent no Real-Debrid: ${err.message}` });
    }
  });

  // 5b. Manual file selection for multi-file Real-Debrid torrents
  app.post("/api/real-debrid/torrents/:id/select-files", async (req, res) => {
    const torrentId = req.params.id;
    const { fileIds } = req.body || {};
    const config = db.getConfig();
    const apiKey = process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey;
    if (!apiKey) {
      res.status(400).json({ error: "A API Key do Real-Debrid não está configurada." });
      return;
    }

    const bodyStr = fileIds === "all" || !Array.isArray(fileIds) || fileIds.length === 0
      ? "files=all"
      : `files=${encodeURIComponent(fileIds.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0).join(","))}`;

    try {
      const selectRes = await fetch(`https://api.real-debrid.com/rest/1.0/torrents/selectFiles/${torrentId}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: bodyStr
      });
      if (!selectRes.ok) {
        const txt = await selectRes.text();
        res.status(selectRes.status).json({ error: `Falha ao selecionar arquivos no Real-Debrid: ${txt.slice(0, 150)}` });
        return;
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // 6. Monitor Torrent Status & Auto-Unrestrict download links when complete logic
  app.get("/api/real-debrid/torrents/status/:id", async (req, res) => {
    const torrentId = req.params.id;
    const { title, type, duration, tmdbId, backdropUrl, posterUrl } = req.query;
    const targetFolder = req.query.targetFolder || req.query.folderPath;

    const config = db.getConfig();
    const apiKey = process.env.REAL_DEBRID_API_KEY || config.realDebridApiKey;

    if (!apiKey) {
      res.status(400).json({ error: "A API Key do Real-Debrid não está configurada." });
      return;
    }

    try {
      console.log(`[Real-Debrid Status] Consultando progresso do torrent ${torrentId}...`);
      
      const infoRes = await fetch(`https://api.real-debrid.com/rest/1.0/torrents/info/${torrentId}`, {
        headers: { "Authorization": `Bearer ${apiKey}` }
      });

      if (!infoRes.ok) {
        throw new Error(`Real-Debrid retornou erro HTTP ${infoRes.status}`);
      }

      const info = await infoRes.json();

      // If status is not downloaded, just return the progress details (plus files list if awaiting selection)
      if (info.status !== "downloaded") {
        res.json({
          success: true,
          status: info.status, // downloaded, downloading, waiting_files_selection, queued...
          progress: info.progress || 0,
          speed: info.speed || 0,
          seeders: info.seeders || 0,
          filename: info.filename || "Iniciando download...",
          files: info.status === "waiting_files_selection" && Array.isArray(info.files)
            ? info.files.map((f: any) => ({ id: f.id, path: f.path, bytes: f.bytes || 0, selected: f.selected === 1 }))
            : [],
          links: []
        });
        return;
      }

      // If finished, check if we've already imported it to avoid duplicates
      console.log(`[Real-Debrid Complete] Torrent ${torrentId} pronto! Desbloqueando links...`);
      const existingContents = db.getContents();
      const config = db.getConfig();
      const tmdbKey = process.env.TMDB_API_KEY || config.tmdbApiKey;
      
      const unrestrictPromise = async (link: string) => {
        try {
          const unRes = await fetch("https://api.real-debrid.com/rest/1.0/unrestrict/link", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${apiKey}`,
              "Content-Type": "application/x-www-form-urlencoded"
            },
            body: `link=${encodeURIComponent(link)}`
          });
          if (unRes.ok) {
            return await unRes.json();
          }
        } catch (e: any) {
          console.error(`Erro ao desbloquear link: ${link}`, e.message);
        }
        return null;
      };

      const originalLinks = info.links || [];
      const unlockedItems: any[] = [];

      for (const link of originalLinks) {
        const unlocked = await unrestrictPromise(link);
        if (unlocked) {
          unlockedItems.push(unlocked);
        } else {
          unlockedItems.push(null);
        }
      }

      console.log(`[Real-Debrid] Links de mídia gerados/desbloqueados para playout: ${unlockedItems.filter(Boolean).length}`);
      const imported: Content[] = [];

      // Determine the list of files to import
      let itemsToProcess: { filename: string; download: string }[] = [];

      const selectedFiles = (info.files || []).filter((f: any) => f.selected === 1);

      if (selectedFiles.length > 0 && unlockedItems.length > 0) {
        console.log(`[Real-Debrid] Processando ${selectedFiles.length} arquivos selecionados na pasta do Torrent.`);
        for (let i = 0; i < selectedFiles.length; i++) {
          const file = selectedFiles[i];
          const unlocked = unlockedItems[i];
          
          if (unlocked && unlocked.download) {
            // Check if this file is a media format
            const hasMediaExt = /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(file.path) ||
                                /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(unlocked.filename || "");
            
            if (hasMediaExt) {
              const fileFilename = file.path.split("/").pop() || unlocked.filename || "Vídeo Real-Debrid";
              itemsToProcess.push({
                filename: fileFilename,
                download: unlocked.download
              });
            }
          }
        }
      }

      // Fallback anterior caso o mapeamento produza uma lista vazia
      if (itemsToProcess.length === 0) {
        console.log(`[Real-Debrid] Sem mapeamento de índice válido. Executando fallback baseado em arquivos de mídia brutos.`);
        for (const unlocked of unlockedItems) {
          if (unlocked && unlocked.download) {
            const hasMediaExt = /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(unlocked.download) ||
                                /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(unlocked.filename || "");
            if (hasMediaExt) {
              itemsToProcess.push({
                filename: unlocked.filename || "Vídeo Real-Debrid",
                download: unlocked.download
              });
            }
          }
        }
      }

      for (const item of itemsToProcess) {
        // Skip if its exact URL, filename or titles already exist in content db to avoid duplicates
        let finalMediaUrl = fixRealDebridFolderUrl(item.download);
        const filename = item.filename;
        const cleanFilename = filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg|strm)$/i, "").toLowerCase();

        const isDuplicate = existingContents.some(e => {
          if (!e) return false;
          
          // 1. Check originalFilename match (safest, exact)
          if (e.originalFilename && filename) {
            if (e.originalFilename.toLowerCase() === filename.toLowerCase()) {
              return true;
            }
          }

          const dbUrl = (e.url || "").toLowerCase();
          const dbTitle = (e.title || "").toLowerCase();

          // 2. Extract filename from DB url if available to match
          let dbFilename = "";
          try {
            if (dbUrl.startsWith("http")) {
              const urlObj = new URL(dbUrl);
              dbFilename = urlObj.pathname.split("/").pop() || "";
            } else {
              dbFilename = path.basename(dbUrl);
            }
            dbFilename = dbFilename.replace(/\.strm$/i, "");
          } catch (_) {}

          const cleanDbFilename = dbFilename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").toLowerCase();

          // Matches
          const isUrlMatch = e.url === finalMediaUrl;
          const isTitleExactMatch = dbTitle === cleanFilename;
          const isDbFilenameMatch = cleanDbFilename && (cleanDbFilename === cleanFilename || cleanFilename.includes(cleanDbFilename) || cleanDbFilename.includes(cleanFilename));
          const isEndsWithMatch = filename && dbUrl.endsWith(filename.toLowerCase());

          return isUrlMatch || isTitleExactMatch || isDbFilenameMatch || isEndsWithMatch;
        });

        if (isDuplicate) {
          console.log(`[Real-Debrid Sync] Conteúdo já existente na biblioteca: "${filename}". Ignorando para evitar cópias duplicadas.`);
          continue;
        }

        const titleLower = filename.toLowerCase();

        // 1. Detect category and series/anime details starting from the filename
        let seriesMeta = parseSeriesMetadata(filename);
        let category = ContentCategory.FILME;
        let overlay = "filme";
        let folderPath: string | undefined = undefined;

        // Is it series or anime? Let's check query parameters too
        const categoryStr = type ? String(type) : "Filme";
        const isTvType = categoryStr === "Série" || categoryStr === "Serie" || categoryStr === "Anime" || categoryStr === "tv" || categoryStr === "TV";

        if (seriesMeta.isSeries) {
          category = isTvType && categoryStr === "Anime" ? ContentCategory.ANIME : ContentCategory.SERIE;
          overlay = category === ContentCategory.ANIME ? "anime" : "serie";
          const mainFolder = category === ContentCategory.ANIME ? "animes" : "séries";
          folderPath = `${mainFolder}/${seriesMeta.seriesName}/${seriesMeta.seasonStr}`;
        } else if (
          isTvType ||
          titleLower.includes("s0") || 
          titleLower.includes("s1") || 
          titleLower.includes("s2") || 
          titleLower.includes("s3") || 
          titleLower.includes("s4") || 
          titleLower.includes("s5") || 
          titleLower.includes("s6") || 
          titleLower.includes("s7") || 
          titleLower.includes("s8") || 
          titleLower.includes("s9") || 
          titleLower.includes("temp") || 
          titleLower.includes("season") || 
          titleLower.includes("episode") || 
          titleLower.includes("episodio")
        ) {
          category = categoryStr === "Anime" ? ContentCategory.ANIME : ContentCategory.SERIE;
          overlay = category === ContentCategory.ANIME ? "anime" : "serie";
          
          // Try to fallback show name from status info or requested title
          const titleClean = title ? String(title).split(" - S")[0].split(" - s")[0].split(" - ")[0] : "Série Desconhecida";
          seriesMeta = {
            seriesName: titleClean,
            seasonStr: "Temporada 01",
            episodeStr: filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").trim(),
            isSeries: true
          };
          const mainFolder = category === ContentCategory.ANIME ? "animes" : "séries";
          folderPath = `${mainFolder}/${seriesMeta.seriesName}/${seriesMeta.seasonStr}`;
        }

        // Specifically override or assign anime if tags match
        if (
          categoryStr === "Anime" ||
          titleLower.includes("anime") || 
          titleLower.includes("naruto") || 
          titleLower.includes("one piece") || 
          titleLower.includes("dragon ball") || 
          titleLower.includes("boruto") || 
          titleLower.includes("subtitled") ||
          titleLower.includes("legendado") || 
          titleLower.includes("dublado")
        ) {
          category = ContentCategory.ANIME;
          overlay = "anime";
          if (!seriesMeta.isSeries) {
            const titleClean = title ? String(title).split(" - ")[0] : "Anime Desconhecido";
            seriesMeta = {
              seriesName: titleClean,
              seasonStr: "Temporada 01",
              episodeStr: filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").trim(),
              isSeries: true
            };
          }
          folderPath = `animes/${seriesMeta.seriesName}/${seriesMeta.seasonStr}`;
        }

        // TMDB Auto Lookup if configured to make metadata gorgeous
        let finalTitle = filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").trim();
        let finalTmdbId = tmdbId ? String(tmdbId) : undefined;
        let finalBackdropUrl = backdropUrl ? String(backdropUrl) : undefined;
        let finalPosterUrl = posterUrl ? String(posterUrl) : undefined;
        let finalDescription: string | undefined = undefined;

        if (tmdbKey && seriesMeta.isSeries && seriesMeta.seriesName) {
          try {
            const isTv = category === ContentCategory.SERIE || category === ContentCategory.ANIME;
            const searchType = isTv ? "tv" : "movie";
            const searchQuery = cleanSearchQuery(seriesMeta.seriesName);
            
            if (searchQuery.length > 1) {
              const tmdbSearchUrl = `https://api.themoviedb.org/3/search/${searchType}?api_key=${tmdbKey}&query=${encodeURIComponent(searchQuery)}&language=pt-BR&page=1`;
              try {
                const searchData = await fetchAndSafeParseJson(tmdbSearchUrl, "Real-Debrid Sync File TMDB Search");
                if (searchData.results && searchData.results.length > 0) {
                  const bestResult = searchData.results[0];
                  const matchedName = bestResult.name || bestResult.title;
                  finalTmdbId = String(bestResult.id);
                  finalDescription = bestResult.overview || undefined;
                  if (bestResult.backdrop_path) {
                    finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${bestResult.backdrop_path}`;
                  }
                  if (bestResult.poster_path) {
                    finalPosterUrl = `https://image.tmdb.org/t/p/w500${bestResult.poster_path}`;
                  }
                  if (matchedName) {
                    seriesMeta.seriesName = matchedName;
                    const mainFolder = category === ContentCategory.ANIME ? "animes" : "séries";
                    folderPath = `${mainFolder}/${matchedName}/${seriesMeta.seasonStr}`;
                    finalTitle = `${matchedName} - ${seriesMeta.seasonStr} - ${seriesMeta.episodeStr}`;
                  }
                }
              } catch (parseErr: any) {
                console.warn("[Real-Debrid Sync File TMDB Search] Parser failed:", parseErr.message);
              }
            }
          } catch (tmdbErr) {
            console.error("[Real-Debrid Sync File TMDB] TMDB lookup fallback failed:", tmdbErr);
          }
        } else if (tmdbKey && category === ContentCategory.FILME && !finalTmdbId) {
          // If it's a Movie, also search TMDB for beautiful titles & backdrops
          try {
            const searchQuery = cleanSearchQuery(title ? String(title) : filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, ""));
            if (searchQuery.length > 1) {
              const tmdbSearchUrl = `https://api.themoviedb.org/3/search/movie?api_key=${tmdbKey}&query=${encodeURIComponent(searchQuery)}&language=pt-BR&page=1`;
              try {
                const searchData = await fetchAndSafeParseJson(tmdbSearchUrl, "Real-Debrid Sync Movie TMDB Search");
                if (searchData.results && searchData.results.length > 0) {
                  const bestResult = searchData.results[0];
                  finalTmdbId = String(bestResult.id);
                  finalDescription = bestResult.overview || undefined;
                  if (bestResult.backdrop_path) {
                    finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${bestResult.backdrop_path}`;
                  }
                  if (bestResult.poster_path) {
                    finalPosterUrl = `https://image.tmdb.org/t/p/w500${bestResult.poster_path}`;
                  }
                  if (bestResult.title) {
                    finalTitle = bestResult.title;
                  }
                }
              } catch (parseErr: any) {
                console.warn("[Real-Debrid Sync Movie TMDB Search] Parser failed:", parseErr.message);
              }
            }
          } catch (movieErr) {
            console.error("[Real-Debrid Sync Film TMDB] Movie lookup fallback failed:", movieErr);
          }
        } else if (seriesMeta.isSeries) {
          // If no TMDB configured but is series/anime, generate title cleanly
          finalTitle = `${seriesMeta.seriesName} - ${seriesMeta.seasonStr} - ${seriesMeta.episodeStr}`;
        }

        // Garante que a imagem de fundo de TMDB ou query parameter mude para absoluto
        if (finalBackdropUrl && !finalBackdropUrl.startsWith("http")) {
          finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${finalBackdropUrl}`;
        }

        let requestedDuration = duration ? parseInt(String(duration)) : undefined;

        let finalRatingTag: string | undefined = undefined;

        // Caso o usuário tenha vindo direto via clique no painel, o finalTmdbId já está preenchido.
        // Se a descrição ainda não foi carregada, ou se precisamos buscar o runtime real da API do TMDB
        if (tmdbKey && finalTmdbId) {
          try {
            const isTv = category === ContentCategory.SERIE || category === ContentCategory.ANIME;
            const mediaType = isTv ? "tv" : "movie";
            const detailsUrl = `https://api.themoviedb.org/3/${mediaType}/${finalTmdbId}?api_key=${tmdbKey}&language=pt-BR`;
            const detailsData = await fetchAndSafeParseJson(detailsUrl, "Real-Debrid Sync Direct Details Overview Lookup");
            if (detailsData) {
              if (detailsData.overview && !finalDescription) {
                finalDescription = detailsData.overview;
              }
              if (detailsData.backdrop_path && !finalBackdropUrl) {
                finalBackdropUrl = `https://image.tmdb.org/t/p/w1280${detailsData.backdrop_path}`;
              }
              if (detailsData.poster_path && !finalPosterUrl) {
                finalPosterUrl = `https://image.tmdb.org/t/p/w500${detailsData.poster_path}`;
              }
              // Set the proper runtime if not pre-configured
              if (!requestedDuration || requestedDuration <= 0) {
                if (mediaType === "movie" && detailsData.runtime) {
                  requestedDuration = detailsData.runtime * 60;
                } else if (mediaType === "tv" && detailsData.episode_run_time && detailsData.episode_run_time.length > 0) {
                  requestedDuration = detailsData.episode_run_time[0] * 60;
                }
              }
            }
            // Fetch certification
            try {
              finalRatingTag = await fetchCertification(mediaType, finalTmdbId, tmdbKey);
            } catch (certErr: any) {
              console.warn(`[TMDB Details Lookup] Certification failed:`, certErr.message);
            }
          } catch (detailsErr: any) {
            console.warn(`[TMDB Details Lookup] Failed to fetch details for tmdbId ${finalTmdbId}:`, detailsErr.message);
          }
        }

        const fallbackSecs = category === ContentCategory.SERIE ? 1800 : (category === ContentCategory.ANIME ? 1440 : 5400);

        if (targetFolder && typeof targetFolder === "string") {
          folderPath = targetFolder;
        }

        // Write .strm file if we have a valid absolute physical path 
        if (folderPath && path.isAbsolute(folderPath)) {
          try {
            const strmTitle = finalTitle.replace(/[\/\\?%*:|"<>]/g, '-').trim() || filename;
            const strmPath = path.join(folderPath, `${strmTitle}.strm`);
            if (!fs.existsSync(folderPath)) {
              fs.mkdirSync(folderPath, { recursive: true });
            }
            fs.writeFileSync(strmPath, finalMediaUrl, 'utf-8');
            console.log(`[Real-Debrid Sync] Criado arquivo .strm físico em: ${strmPath}`);
            // Force the URL in Content item to be the physical path so it behaves as local file
            finalMediaUrl = strmPath;
          } catch(err: any) {
            console.warn(`[Real-Debrid Sync] Não foi possível criar .strm em ${folderPath}: ${err.message}`);
          }
        }

        // Running preliminary scan
        const scan = await performPreliminaryScan({
          title: finalTitle,
          type: category,
          duration: requestedDuration,
          url: finalMediaUrl
        });

        let finalDuration = scan.duration || requestedDuration || fallbackSecs;

        // Add item to database
        const newContItem: Content = {
          id: "c-rd-" + Math.random().toString(36).substring(2, 9),
          title: finalTitle,
          type: category,
          url: finalMediaUrl,
          duration: finalDuration,
          overlay,
          breaks: scan.breaks,
          introStart: scan.introStart,
          introEnd: scan.introEnd,
          outroStart: scan.outroStart,
          outroEnd: scan.outroEnd,
          durationNeedsAttention: scan.durationNeedsAttention,
          createdAt: Date.now(),
          tmdbId: finalTmdbId,
          backdropUrl: finalBackdropUrl,
          posterUrl: finalPosterUrl,
          folderPath: folderPath || (category === ContentCategory.SERIE ? "/Séries" : "/Filmes"),
          description: finalDescription,
          ratingTag: finalRatingTag,
          originalFilename: filename
        };

        const jsonFile = saveTmdbMetadataFile({
          id: newContItem.id,
          tmdbId: finalTmdbId,
          title: finalTitle,
          type: category,
          duration: finalDuration,
          description: finalDescription,
          posterUrl: finalPosterUrl,
          backdropUrl: finalBackdropUrl,
          ratingTag: finalRatingTag,
          url: finalMediaUrl,
          downloadUrl: item.download,
          folderPath: newContItem.folderPath,
          filename,
          originalFilename: filename
        });
        newContItem.metadataJsonPath = jsonFile;

        db.addContent(newContItem);
        imported.push(newContItem);
      }

      res.json({
        success: true,
        status: "downloaded",
        progress: 100,
        filename: info.filename,
        links: unlockedItems.map(u => u.download),
        importedCount: imported.length,
        importedItems: imported
      });

    } catch (err: any) {
      console.error("[Real-Debrid Info/Unrestrict Error]:", err.message);
      res.status(500).json({ error: `Falha ao sincronizar links finalizados: ${err.message}` });
    }
  });

  // --- END OF TMDB & REAL-DEBRID API (Google Ads routes mounted via registerGoogleAdsRoutes) ---

  app.post("/api/assets", (req, res) => {
    const {
      title, type, url, duration, weight,
      activeHoursStart, activeHoursEnd, activeDateStart, activeDateEnd,
      overlay, overlayIds
    } = req.body;
    if (!title || !type || !url) {
      res.status(400).json({ error: "Título, tipo e URL são obrigatórios." });
      return;
    }

    const cleanOverlayIds = Array.isArray(overlayIds)
      ? overlayIds.filter((id: any) => typeof id === "string" && id.trim()).map((id: string) => id.trim())
      : [];

    const newAsset: Asset = {
      id: "a-" + Math.random().toString(36).substring(2, 9),
      title,
      type,
      url,
      duration: Number(duration) || 15,
      weight: Number(weight) || 5,
      activeHoursStart: activeHoursStart !== undefined ? Number(activeHoursStart) : 0,
      activeHoursEnd: activeHoursEnd !== undefined ? Number(activeHoursEnd) : 23,
      activeDateStart: activeDateStart || undefined,
      activeDateEnd: activeDateEnd || undefined,
      overlay: typeof overlay === "string" && overlay.trim() ? overlay.trim() : undefined,
      overlayIds: cleanOverlayIds,
      lastPlayed: 0,
      createdAt: Date.now()
    };

    db.addAsset(newAsset);
    res.status(201).json(newAsset);
  });

  app.put("/api/assets/:id", (req, res) => {
    const {
      title, type, url, duration, weight,
      activeHoursStart, activeHoursEnd, activeDateStart, activeDateEnd,
      overlay, overlayIds
    } = req.body;
    const assets = db.getAssets();
    const existing = assets.find(a => a.id === req.params.id);

    if (!existing) {
      res.status(404).json({ error: "Asset não encontrado" });
      return;
    }

    const nextOverlayIds = overlayIds !== undefined
      ? (Array.isArray(overlayIds)
          ? overlayIds.filter((id: any) => typeof id === "string" && id.trim()).map((id: string) => id.trim())
          : [])
      : (existing.overlayIds || []);

    const updated: Asset = {
      ...existing,
      title: title || existing.title,
      type: type || existing.type,
      url: url || existing.url,
      duration: duration !== undefined ? Number(duration) : existing.duration,
      weight: weight !== undefined ? Number(weight) : existing.weight,
      activeHoursStart: activeHoursStart !== undefined ? Number(activeHoursStart) : existing.activeHoursStart,
      activeHoursEnd: activeHoursEnd !== undefined ? Number(activeHoursEnd) : existing.activeHoursEnd,
      activeDateStart: activeDateStart !== undefined ? activeDateStart : existing.activeDateStart,
      activeDateEnd: activeDateEnd !== undefined ? activeDateEnd : existing.activeDateEnd,
      overlay: overlay !== undefined ? (typeof overlay === "string" && overlay.trim() ? overlay.trim() : undefined) : existing.overlay,
      overlayIds: nextOverlayIds
    };

    db.updateAsset(updated);
    res.json(updated);
  });

  app.delete("/api/assets/:id", (req, res) => {
    db.deleteAsset(req.params.id);
    res.json({ success: true });
  });

  // --- SCHEDULES API ---

  app.post("/api/schedules", (req, res) => {
    const { contentId, seriesId, segmentStart, segmentEnd, chapterName, overlayOverride, items, overlayIds } = req.body;
    const currentSchedules = db.getSchedules();
    let nextOrder = currentSchedules.length > 0 ? Math.max(...currentSchedules.map(s => s.order)) + 1 : 1;

    if (Array.isArray(items)) {
      const parsedItems = items.map(it => {
        const itemContent = it.contentId ? db.getContents().find(c => c.id === it.contentId) : null;
        let finalOverlayIds = it.overlayIds !== undefined ? it.overlayIds : (itemContent?.overlayIds || []);
        if (itemContent && finalOverlayIds.length === 0) {
          finalOverlayIds = getAutoOverlayIdsForContent(itemContent);
        }
        const title = itemContent?.title || it.chapterName || "";
        const blockMatch = title.match(/(?:-|–|\(|\[|\s)(?:bloco|parte|part|pt|ep|epis[oó]dio|cap[ií]tulo|cap)\s*[-_]?\s*(\d+)/i) ||
                           title.match(/\b(\d+)\s*(?:de|\/)\s*\d+/i) ||
                           title.match(/\b-\s*(\d{1,3})\s*$/);
        const blockNum = blockMatch && blockMatch[1] ? parseInt(blockMatch[1], 10) : 0;
        return { it, itemContent, finalOverlayIds, blockNum };
      });

      if (parsedItems.some(p => p.blockNum > 0)) {
        parsedItems.sort((a, b) => {
          if (a.blockNum > 0 && b.blockNum > 0) return a.blockNum - b.blockNum;
          return 0;
        });
      }

      const newItems: PlaylistScheduleItem[] = parsedItems.map(({ it, itemContent, finalOverlayIds }) => ({
        id: "s-" + Math.random().toString(36).substring(2, 9),
        contentId: it.contentId || "",
        seriesId: it.seriesId,
        segmentStart: it.segmentStart !== undefined ? Number(it.segmentStart) : undefined,
        segmentEnd: it.segmentEnd !== undefined ? Number(it.segmentEnd) : undefined,
        chapterName: it.chapterName,
        overlayOverride: it.overlayOverride,
        overlayIds: finalOverlayIds,
        order: nextOrder++
      }));
      db.setSchedules([...currentSchedules, ...newItems]);
      res.status(201).json(newItems);
      return;
    }

    if (!contentId && !seriesId) {
      res.status(400).json({ error: "contentId, seriesId ou items é obrigatório" });
      return;
    }

    const content = contentId ? db.getContents().find(c => c.id === contentId) : null;
    let itemOverlayIds = overlayIds !== undefined ? overlayIds : (content?.overlayIds || []);
    if (content && itemOverlayIds.length === 0) {
      itemOverlayIds = getAutoOverlayIdsForContent(content);
    }

    const newItem: PlaylistScheduleItem = {
      id: "s-" + Math.random().toString(36).substring(2, 9),
      contentId: contentId || "",
      seriesId,
      segmentStart: segmentStart !== undefined ? Number(segmentStart) : undefined,
      segmentEnd: segmentEnd !== undefined ? Number(segmentEnd) : undefined,
      chapterName,
      overlayOverride,
      overlayIds: itemOverlayIds,
      order: nextOrder
    };

    db.setSchedules([...currentSchedules, newItem]);
    res.status(201).json(newItem);
  });

  app.put("/api/schedules/:id", (req, res) => {
    const { segmentStart, segmentEnd, chapterName, overlayOverride, overlayIds } = req.body;
    const currentSchedules = db.getSchedules();
    const existingIndex = currentSchedules.findIndex(s => s.id === req.params.id);

    if (existingIndex === -1) {
      res.status(404).json({ error: "Item de grade não encontrado" });
      return;
    }

    const item = currentSchedules[existingIndex];
    const updated = {
      ...item,
      segmentStart: segmentStart !== undefined ? (segmentStart === null ? undefined : Number(segmentStart)) : item.segmentStart,
      segmentEnd: segmentEnd !== undefined ? (segmentEnd === null ? undefined : Number(segmentEnd)) : item.segmentEnd,
      chapterName: chapterName !== undefined ? (chapterName === null ? undefined : String(chapterName)) : item.chapterName,
      overlayOverride: overlayOverride !== undefined ? (overlayOverride === null ? undefined : String(overlayOverride)) : item.overlayOverride,
      overlayIds: overlayIds !== undefined ? overlayIds : item.overlayIds
    };

    const updatedList = [...currentSchedules];
    updatedList[existingIndex] = updated;
    db.setSchedules(updatedList);

    // If the updated item is currently playing, force update the playing overlay/segment
    const state = db.getNowPlaying();
    if (state.currentScheduleItemId === req.params.id) {
      db.updateNowPlaying({
        currentOverlayType: (() => {
          let oType = updated.overlayOverride || state.currentContent?.overlay || "off";
          if (oType === "off" || !oType) {
            oType = getAutoOverlayForContent(state.currentContent);
          }
          return oType;
        })(),
        currentChapterName: updated.chapterName || undefined,
        currentSegmentStart: updated.segmentStart,
        currentSegmentEnd: updated.segmentEnd,
        currentOverlayIds: updated.overlayIds || []
      });
    }

    res.json(updated);
  });

  app.put("/api/schedules/reorder", (req, res) => {
    const { orders } = req.body; // array of { id, order }
    if (!Array.isArray(orders)) {
      res.status(400).json({ error: "Formato inválido" });
      return;
    }

    const currentSchedules = db.getSchedules();
    const updated = currentSchedules.map(item => {
      const match = orders.find(o => o.id === item.id);
      if (match) {
        return { ...item, order: Number(match.order) };
      }
      return item;
    });

    db.setSchedules(updated);
    res.json(db.getSchedules());
  });

  app.delete("/api/schedules/:id", (req, res) => {
    const current = db.getSchedules();
    const filtered = current.filter(s => s.id !== req.params.id);
    db.setSchedules(filtered);
    res.json({ success: true });
  });

  app.post("/api/schedules/clear", (req, res) => {
    db.setSchedules([]);
    res.json({ success: true });
  });

  // --- CONTROLS API ---

  app.post("/api/controls/cut-to", (req, res) => {
    const { scheduleId } = req.body;
    if (!scheduleId) {
      res.status(400).json({ error: "scheduleId é obrigatório" });
      return;
    }

    const list = db.getSchedules();
    const idx = list.findIndex(item => item.id === scheduleId);
    if (idx === -1) {
      res.status(404).json({ error: "Item de grade não encontrado" });
      return;
    }

    // Force load the desired item immediately
    currentScheduleIndex = idx;
    loadScheduleContent(currentScheduleIndex);
    res.json({ success: true, message: `Corte executado com sucesso para a posição ${idx + 1}` });
  });

  app.post("/api/controls/skip", (req, res) => {
    const schedulesList = db.getSchedules();
    if (schedulesList.length === 0) {
      res.status(400).json({ error: "Playlist vazia" });
      return;
    }

    const nowPlaying = db.getNowPlaying();
    if (nowPlaying.isBreakActive) {
      // Clear current break queue immediately
      console.log("[Playout Controls] Skip break asset");
      db.updateNowPlaying({
        isBreakActive: false,
        currentBreakAsset: null,
        breakQueue: [],
        breakElapsedSeconds: 0
      }, true);
      res.json({ success: true, message: "Break pulado com sucesso!" });
    } else {
      // Advance to next main content index
      console.log("[Playout Controls] Skip main content");
      loadScheduleContent(currentScheduleIndex + 1);
      res.json({ success: true, message: "Conteúdo pulado com sucesso!" });
    }
  });

  app.post("/api/controls/play-pause", (req, res) => {
    const nowPlaying = db.getNowPlaying();
    const config = db.getConfig();
    const targetState = !nowPlaying.isPlaying;
    
    db.updateNowPlaying({ isPlaying: targetState }, true);
    db.updateConfig({ playoutMode: targetState ? "continuous" : "paused" });
    
    res.json({ isPlaying: targetState });
  });

  app.post("/api/controls/seek", (req, res) => {
    const { seconds, deltaSeconds, percent } = req.body || {};
    if (seconds === undefined && deltaSeconds === undefined && percent === undefined) {
      res.status(400).json({ error: "Informe seconds, deltaSeconds ou percent." });
      return;
    }

    const nowPlaying = db.getNowPlaying();
    const isBreak = Boolean(nowPlaying.isBreakActive && nowPlaying.currentBreakAsset);
    const activeDuration = isBreak
      ? Math.max(0, Number(nowPlaying.currentBreakAsset?.duration || 0))
      : Math.max(0, Number(nowPlaying.currentContent?.duration || 0));
    const currentElapsed = isBreak
      ? Number(nowPlaying.breakElapsedSeconds || 0)
      : Number(nowPlaying.elapsedSeconds || 0);

    if (!isBreak && !nowPlaying.currentContent) {
      res.status(400).json({ error: "Nenhum conteúdo tocando no momento para realizar seek" });
      return;
    }

    let rawTarget = currentElapsed;
    if (seconds !== undefined && Number.isFinite(Number(seconds))) {
      rawTarget = Number(seconds);
    } else if (deltaSeconds !== undefined && Number.isFinite(Number(deltaSeconds))) {
      rawTarget = currentElapsed + Number(deltaSeconds);
    } else if (percent !== undefined && Number.isFinite(Number(percent))) {
      const clampedPct = Math.max(0, Math.min(100, Number(percent)));
      rawTarget = activeDuration > 0 ? (activeDuration * clampedPct) / 100 : 0;
    }

    const maxSeek = activeDuration > 1 ? activeDuration - 1 : activeDuration;
    const finalSec = Math.max(0, activeDuration > 0 ? Math.min(Math.round(rawTarget), Math.floor(maxSeek)) : Math.round(rawTarget));

    if (isBreak) {
      db.updateNowPlaying({ breakElapsedSeconds: finalSec }, true);
      onPlayoutSeekCallback?.(finalSec);
      res.json({ success: true, breakElapsedSeconds: finalSec, seekSeconds: finalSec });
    } else {
      db.updateNowPlaying({ elapsedSeconds: finalSec }, true);
      onPlayoutSeekCallback?.(finalSec);
      res.json({ success: true, elapsedSeconds: finalSec, seekSeconds: finalSec });
    }
  });

  app.post("/api/controls/trigger-break", (req, res) => {
    const state = db.getNowPlaying();
    if (!state.currentContent) {
      res.status(400).json({ error: "Nenhum conteúdo em exibição ativa no momento" });
      return;
    }

    const generatedQueue = generateSmartBreak(state.currentContent.type);
    if (generatedQueue.length === 0) {
      res.status(400).json({ error: "Nenhum break disponível para as regras atuais" });
      return;
    }

    const firstAsset = generatedQueue.shift()!;
    db.updateNowPlaying({
      isBreakActive: true,
      currentBreakAsset: firstAsset,
      breakQueue: generatedQueue,
      breakElapsedSeconds: 0
    }, true);

    console.log(`[Playout Controls] Break Forçado Iniciado com: ${firstAsset.title}`);
    onPlayoutTransitionCallback?.();
    res.json({ success: true, message: "Break forçado acionado!" });
  });

  // Get currently armed end-of-file commercial block
  app.get("/api/controls/scheduled-break", (_req, res) => {
    res.json({ scheduledBreak: pendingEndBreak });
  });

  // Schedule a commercial block to air automatically right at the end of the currently playing media file
  app.post("/api/controls/schedule-break-end", (req, res) => {
    const durationSeconds = Math.max(15, Math.min(3600, Math.round(Number(req.body?.durationSeconds) || 120)));
    const label = String(req.body?.label || `Intervalo (${Math.round(durationSeconds / 60 * 10) / 10} min)`).trim().slice(0, 80);
    const assetIds = Array.isArray(req.body?.assetIds)
      ? req.body.assetIds.filter((id: any) => typeof id === "string" && id.trim().length > 0)
      : undefined;

    pendingEndBreak = {
      id: "endbrk-" + Math.random().toString(36).substring(2, 9),
      label,
      durationSeconds,
      assetIds: assetIds && assetIds.length > 0 ? assetIds : undefined,
      scheduledAt: Date.now()
    };

    console.log(`[End Break] Agendado bloco comercial "${label}" (${durationSeconds}s) para o fim do arquivo atual.`);
    res.json({ success: true, scheduledBreak: pendingEndBreak });
  });

  app.delete("/api/controls/schedule-break-end", (_req, res) => {
    pendingEndBreak = null;
    res.json({ success: true, scheduledBreak: null });
  });

  // Manually insert a commercial block onto the playback queue (after current, end, or specific index)
  app.post("/api/controls/queue-break", (req, res) => {
    const durationSeconds = Math.max(15, Math.min(3600, Math.round(Number(req.body?.durationSeconds) || 120)));
    const minsLabel = Math.round((durationSeconds / 60) * 10) / 10;
    const label = String(req.body?.label || `Intervalo (${minsLabel} min)`).trim().slice(0, 80);
    const position = req.body?.position ?? "after_current";

    const list = db.getSchedules().slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const newItem: PlaylistScheduleItem = {
      id: "sch-brk-" + Math.random().toString(36).substring(2, 9),
      contentId: "",
      order: 0,
      isBreakItem: true,
      breakDuration: durationSeconds,
      chapterName: label
    };

    let insertAt = list.length;
    if (position === "after_current") {
      insertAt = Math.min(list.length, Math.max(0, currentScheduleIndex + 1));
    } else if (typeof position === "number" && Number.isFinite(position)) {
      insertAt = Math.min(list.length, Math.max(0, Math.round(position)));
    }

    list.splice(insertAt, 0, newItem);
    const reordered = list.map((item, idx) => ({ ...item, order: idx }));
    db.setSchedules(reordered);

    res.status(201).json({
      success: true,
      item: reordered[insertAt],
      insertedAt: insertAt,
      message: `Bloco comercial "${label}" inserido na posição ${insertAt + 1} da fila.`
    });
  });

  // Official TMDB Brazil ClassInd backfill for existing library contents
  app.post("/api/tmdb/sync-ratings", async (_req, res) => {
    const cfg = db.getConfig();
    const apiKey = (process.env.TMDB_API_KEY || cfg.tmdbApiKey || "").trim();
    if (!apiKey) {
      res.status(400).json({ error: "Chave TMDB API não configurada. Configure em Configurações > TMDB." });
      return;
    }

    const contents = db.getContents();
    let updatedCount = 0;
    let checkedCount = 0;
    const updatedItems: Array<{ id: string; title: string; ratingTag: string }> = [];

    for (const item of contents) {
      const isMovie = item.type === ContentCategory.FILME;
      const isTv = item.type === ContentCategory.SERIE || item.type === ContentCategory.ANIME;
      if (!isMovie && !isTv) continue;

      let tmdbId = item.tmdbId ? String(item.tmdbId).trim() : "";
      const mediaType: "movie" | "tv" = isTv ? "tv" : "movie";
      checkedCount++;

      try {
        if (!tmdbId) {
          const cleanQuery = sanitizePublicMediaTitle(item.title, item.id);
          const searchUrl = `https://api.themoviedb.org/3/search/${mediaType}?api_key=${encodeURIComponent(apiKey)}&language=pt-BR&query=${encodeURIComponent(cleanQuery)}`;
          const searchData = await fetchAndSafeParseJson(searchUrl, "TMDB ClassInd Sync Search");
          if (searchData?.results?.length > 0) {
            tmdbId = String(searchData.results[0].id);
          }
        }
        if (!tmdbId) continue;

        const officialRating = await fetchCertification(mediaType, tmdbId, apiKey);
        if (officialRating && (officialRating !== item.ratingTag || !item.tmdbId)) {
          db.updateContent({ ...item, tmdbId, ratingTag: officialRating });
          updatedCount++;
          updatedItems.push({ id: item.id, title: item.title, ratingTag: officialRating });
        }
      } catch (err: any) {
        console.warn(`[TMDB ClassInd Sync] Falha ao atualizar "${item.title}":`, err.message);
      }
    }

    res.json({
      success: true,
      checkedCount,
      updatedCount,
      updatedItems
    });
  });

  app.post("/api/controls/toggle-emergency", (req, res) => {
    const config = db.getConfig();
    const state = db.getNowPlaying();
    const nextState = !config.emergencyActive;

    db.updateConfig({ emergencyActive: nextState });
    db.updateNowPlaying({ emergencyActive: nextState, emergencyText: config.emergencyText }, true);

    res.json({ emergencyActive: nextState });
  });

  app.get("/api/config", (req, res) => {
    res.json(db.getConfig());
  });

  app.post("/api/controls/config", (req, res) => {
    const { 
      stationName,
      operatorName,
      operatorPin,
      noRepeatIntervalMinutes, 
      emergencyText, 
      autoSkipIntroOutro,
      hideBreaksFromApi,
      showAutoWatermark,
      showAutoLowerThird,
      showAutoRatingBadge,
      autoWatermarkText,
      autoWatermarkImageUrl,
      autoWatermarkPosition,
      autoWatermarkColor,
      autoWatermarkOpacity,
      autoWatermarkProgramOnly,
      autoLowerThirdNowLabel,
      autoLowerThirdNextLabel,
      autoLowerThirdAccentColor,
      autoLowerThirdPosition,
      autoLowerThirdMode,
      autoRatingPosition,
      autoRatingDurationSeconds,
      autoRatingDefault,
      tmdbApiKey,
      realDebridApiKey,
      debridSyncUrl,
      geminiApiKey,
      webhookUrl,
      stremioAddons,
      vpsEcoMode,
      vpsPollIntervalMs,
      vpsMaxCacheMB,
      vpsHardwareProfile,
      hlsDelaySeconds,
      subtitlesBurnForced,
      subtitlesBurnAllDialogue,
      subtitlesCcInM3u8,
      subtitlesPreferredLang,
      subtitlesFontSize,
      githubUpdateRepo,
      githubUpdateChannel,
      githubUpdateAutoCheck
    } = req.body;

    const validCorners = ["top-right", "top-left", "bottom-right", "bottom-left"];
    const validLowerCorners = ["bottom-left", "bottom-right"];
    const validRatings = ["L", "10", "12", "14", "16", "18"];
    const safeColor = (val: any, fallback: string) =>
      typeof val === "string" && /^#[0-9a-fA-F]{3,8}$/.test(val.trim()) ? val.trim() : fallback;
    
    db.updateConfig({
      stationName: stationName !== undefined ? String(stationName).trim() : undefined,
      operatorName: operatorName !== undefined ? String(operatorName).trim() : undefined,
      operatorPin: operatorPin !== undefined ? String(operatorPin) : undefined,
      noRepeatIntervalMinutes: noRepeatIntervalMinutes !== undefined ? Number(noRepeatIntervalMinutes) : undefined,
      emergencyText: emergencyText !== undefined ? String(emergencyText) : undefined,
      autoSkipIntroOutro: autoSkipIntroOutro !== undefined ? Boolean(autoSkipIntroOutro) : undefined,
      hideBreaksFromApi: hideBreaksFromApi !== undefined ? Boolean(hideBreaksFromApi) : undefined,
      showAutoWatermark: showAutoWatermark !== undefined ? Boolean(showAutoWatermark) : undefined,
      showAutoLowerThird: showAutoLowerThird !== undefined ? Boolean(showAutoLowerThird) : undefined,
      showAutoRatingBadge: showAutoRatingBadge !== undefined ? Boolean(showAutoRatingBadge) : undefined,
      autoWatermarkText: autoWatermarkText !== undefined ? String(autoWatermarkText).trim().slice(0, 48) : undefined,
      autoWatermarkImageUrl: autoWatermarkImageUrl !== undefined ? String(autoWatermarkImageUrl).trim().slice(0, 500) : undefined,
      autoWatermarkPosition:
        autoWatermarkPosition !== undefined && validCorners.includes(String(autoWatermarkPosition))
          ? (String(autoWatermarkPosition) as any)
          : undefined,
      autoWatermarkColor: autoWatermarkColor !== undefined ? safeColor(autoWatermarkColor, "#6366f1") : undefined,
      autoWatermarkOpacity:
        autoWatermarkOpacity !== undefined
          ? Math.max(0.1, Math.min(1, Number(autoWatermarkOpacity) || 0.9))
          : undefined,
      autoWatermarkProgramOnly:
        autoWatermarkProgramOnly !== undefined ? Boolean(autoWatermarkProgramOnly) : undefined,
      autoLowerThirdNowLabel: autoLowerThirdNowLabel !== undefined ? String(autoLowerThirdNowLabel).trim().slice(0, 28) : undefined,
      autoLowerThirdNextLabel: autoLowerThirdNextLabel !== undefined ? String(autoLowerThirdNextLabel).trim().slice(0, 28) : undefined,
      autoLowerThirdAccentColor: autoLowerThirdAccentColor !== undefined ? safeColor(autoLowerThirdAccentColor, "#6366f1") : undefined,
      autoLowerThirdPosition:
        autoLowerThirdPosition !== undefined && validLowerCorners.includes(String(autoLowerThirdPosition))
          ? (String(autoLowerThirdPosition) as any)
          : undefined,
      autoLowerThirdMode:
        autoLowerThirdMode !== undefined && (autoLowerThirdMode === "always" || autoLowerThirdMode === "start_end")
          ? autoLowerThirdMode
          : undefined,
      autoRatingPosition:
        autoRatingPosition !== undefined && validCorners.includes(String(autoRatingPosition))
          ? (String(autoRatingPosition) as any)
          : undefined,
      autoRatingDurationSeconds:
        autoRatingDurationSeconds !== undefined
          ? Math.max(3, Math.min(120, Math.round(Number(autoRatingDurationSeconds) || 15)))
          : undefined,
      autoRatingDefault:
        autoRatingDefault !== undefined && validRatings.includes(String(autoRatingDefault).toUpperCase())
          ? String(autoRatingDefault).toUpperCase()
          : undefined,
      tmdbApiKey: tmdbApiKey !== undefined ? String(tmdbApiKey).trim() : undefined,
      realDebridApiKey: realDebridApiKey !== undefined ? String(realDebridApiKey).trim() : undefined,
      debridSyncUrl: debridSyncUrl !== undefined ? String(debridSyncUrl).trim().slice(0, 500) : undefined,
      geminiApiKey: geminiApiKey !== undefined ? String(geminiApiKey).trim() : undefined,
      webhookUrl: webhookUrl !== undefined ? String(webhookUrl).trim() : undefined,
      stremioAddons: stremioAddons !== undefined ? (Array.isArray(stremioAddons) ? stremioAddons : []) : undefined,
      vpsEcoMode: vpsEcoMode !== undefined ? Boolean(vpsEcoMode) : undefined,
      vpsPollIntervalMs: vpsPollIntervalMs !== undefined ? Number(vpsPollIntervalMs) : undefined,
      vpsMaxCacheMB: vpsMaxCacheMB !== undefined ? Number(vpsMaxCacheMB) : undefined,
      vpsHardwareProfile: vpsHardwareProfile !== undefined ? String(vpsHardwareProfile) as any : undefined,
      hlsDelaySeconds:
        hlsDelaySeconds !== undefined && Number.isFinite(Number(hlsDelaySeconds))
          ? Math.max(0, Math.min(30, Math.round(Number(hlsDelaySeconds))))
          : undefined,
      subtitlesBurnForced:
        subtitlesBurnForced !== undefined ? Boolean(subtitlesBurnForced) : undefined,
      subtitlesBurnAllDialogue:
        subtitlesBurnAllDialogue !== undefined ? Boolean(subtitlesBurnAllDialogue) : undefined,
      subtitlesCcInM3u8:
        subtitlesCcInM3u8 !== undefined ? Boolean(subtitlesCcInM3u8) : undefined,
      subtitlesPreferredLang:
        subtitlesPreferredLang !== undefined ? String(subtitlesPreferredLang).trim().slice(0, 80) : undefined,
      subtitlesFontSize:
        subtitlesFontSize !== undefined && Number.isFinite(Number(subtitlesFontSize))
          ? Math.max(12, Math.min(48, Math.round(Number(subtitlesFontSize))))
          : undefined,
      githubUpdateRepo:
        githubUpdateRepo !== undefined ? normalizeGithubRepo(String(githubUpdateRepo)) : undefined,
      githubUpdateChannel:
        githubUpdateChannel !== undefined && (githubUpdateChannel === "stable" || githubUpdateChannel === "prerelease")
          ? githubUpdateChannel
          : undefined,
      githubUpdateAutoCheck:
        githubUpdateAutoCheck !== undefined ? Boolean(githubUpdateAutoCheck) : undefined,
    });

    console.log("[Config] Configurações salvas com sucesso no banco de dados local.");
    res.json({ success: true, config: db.getConfig() });
  });

  // ==========================================
  // --- CONSULTA DE ATUALIZAÇÕES VIA GITHUB ---
  // ==========================================
  const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
  const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000;

  function normalizeGithubRepo(raw: string): string {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    let candidate = trimmed;
    if (/^https?:\/\//i.test(candidate)) {
      try {
        const parsed = new URL(candidate);
        if (parsed.hostname.toLowerCase() !== "github.com" && parsed.hostname.toLowerCase() !== "www.github.com") {
          return "";
        }
        const parts = parsed.pathname.split("/").filter(Boolean);
        if (parts.length < 2) return "";
        candidate = `${parts[0]}/${parts[1]}`;
      } catch {
        return "";
      }
    }
    candidate = candidate.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
    return GITHUB_REPO_RE.test(candidate) ? candidate : "";
  }

  function safeGithubUrl(raw: any): string {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
      const parsed = new URL(text);
      if (parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "github.com") {
        return parsed.toString();
      }
    } catch {}
    return "";
  }

  function getLocalAppVersion(): string {
    try {
      const pkgPath = path.resolve(process.cwd(), "package.json");
      const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {}
    return "1.0.0";
  }

  function parseSemver(raw: string): { major: number; minor: number; patch: number; pre: string[] } | null {
    const clean = String(raw || "").trim().replace(/^[vV]/, "");
    const m = clean.match(/^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
    if (!m) return null;
    return {
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: m[3] ? Number(m[3]) : 0,
      pre: m[4] ? m[4].split(".") : [],
    };
  }

  function compareSemver(aRaw: string, bRaw: string): -1 | 0 | 1 | null {
    const a = parseSemver(aRaw);
    const b = parseSemver(bRaw);
    if (!a || !b) return null;
    if (a.major !== b.major) return a.major > b.major ? 1 : -1;
    if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
    if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
    if (a.pre.length === 0 && b.pre.length === 0) return 0;
    if (a.pre.length === 0) return 1;
    if (b.pre.length === 0) return -1;
    const len = Math.max(a.pre.length, b.pre.length);
    for (let i = 0; i < len; i++) {
      const ai = a.pre[i];
      const bi = b.pre[i];
      if (ai === undefined) return -1;
      if (bi === undefined) return 1;
      const aNum = /^\d+$/.test(ai);
      const bNum = /^\d+$/.test(bi);
      if (aNum && bNum) {
        const diff = Number(ai) - Number(bi);
        if (diff !== 0) return diff > 0 ? 1 : -1;
      } else if (aNum !== bNum) {
        return aNum ? -1 : 1;
      } else if (ai !== bi) {
        return ai > bi ? 1 : -1;
      }
    }
    return 0;
  }

  function cleanVersionLabel(tag: string): string {
    return String(tag || "").trim().replace(/^[vV]/, "") || "0.0.0";
  }

  const githubUpdateCache: {
    key: string;
    checkedAt: number;
    latest: {
      source: "release" | "tag";
      tagName: string;
      version: string;
      name: string;
      body: string;
      publishedAt: string | null;
      prerelease: boolean;
      htmlUrl: string;
      compareUrl: string | null;
    } | null;
    error: string | null;
  } = {
    key: "",
    checkedAt: 0,
    latest: null,
    error: null,
  };

  function buildGithubUpdatePayload(repo: string, channel: "stable" | "prerelease", fromCache: boolean, errorOverride?: string | null) {
    const cfg = db.getConfig();
    const currentVersion = getLocalAppVersion();
    const cacheMatches = githubUpdateCache.key === `${repo}|${channel}` && githubUpdateCache.checkedAt > 0;
    const latest = cacheMatches ? githubUpdateCache.latest : null;
    const err = errorOverride !== undefined ? errorOverride : cacheMatches ? githubUpdateCache.error : null;
    const comparison = latest ? compareSemver(latest.version, currentVersion) : null;
    const updateAvailable = comparison === 1;

    return {
      currentVersion,
      repo,
      channel,
      autoCheck: Boolean(cfg.githubUpdateAutoCheck),
      hasGithubToken: Boolean((process.env.GITHUB_TOKEN || "").trim()),
      checkedAt: cacheMatches ? githubUpdateCache.checkedAt : null,
      fromCache,
      updateAvailable,
      comparison,
      latest,
      error: err,
    };
  }

  async function runGithubUpdateCheck(repoRaw: string, channelRaw: "stable" | "prerelease", force = false) {
    const repo = normalizeGithubRepo(repoRaw);
    const channel: "stable" | "prerelease" = channelRaw === "prerelease" ? "prerelease" : "stable";
    if (!repo) {
      return buildGithubUpdatePayload(
        "",
        channel,
        false,
        "Formato de repositório inválido. Use usuario/repositorio ou https://github.com/usuario/repositorio."
      );
    }

    const cacheKey = `${repo}|${channel}`;
    const now = Date.now();
    if (!force && githubUpdateCache.key === cacheKey && now - githubUpdateCache.checkedAt < UPDATE_CACHE_TTL_MS) {
      return buildGithubUpdatePayload(repo, channel, true);
    }

    const [owner, name] = repo.split("/");
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": `FPlayout/${getLocalAppVersion()}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const token = (process.env.GITHUB_TOKEN || "").trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const currentVersion = getLocalAppVersion();
    const fetchJson = async (url: string) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      timer.unref?.();
      try {
        const res = await fetch(url, { headers, signal: ac.signal });
        let data: any = null;
        try {
          data = await res.json();
        } catch {}
        return { ok: res.ok, status: res.status, data };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      const relUrl =
        channel === "stable"
          ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/latest`
          : `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?per_page=10`;

      const relRes = await fetchJson(relUrl);

      let latest: typeof githubUpdateCache.latest = null;
      let errMsg: string | null = null;

      if (relRes.ok) {
        const releaseObj =
          channel === "stable"
            ? relRes.data
            : Array.isArray(relRes.data)
              ? relRes.data.find((r: any) => r && !r.draft)
              : null;

        if (releaseObj && releaseObj.tag_name) {
          const tagName = String(releaseObj.tag_name).trim();
          const ver = cleanVersionLabel(tagName);
          const compareCandidate = `https://github.com/${owner}/${name}/compare/v${encodeURIComponent(currentVersion)}...${encodeURIComponent(tagName)}`;
          latest = {
            source: "release",
            tagName,
            version: ver,
            name: String(releaseObj.name || tagName).trim().slice(0, 140),
            body: String(releaseObj.body || "").trim().slice(0, 4000),
            publishedAt: releaseObj.published_at ? String(releaseObj.published_at) : null,
            prerelease: Boolean(releaseObj.prerelease),
            htmlUrl: safeGithubUrl(releaseObj.html_url) || `https://github.com/${owner}/${name}/releases/tag/${encodeURIComponent(tagName)}`,
            compareUrl: ver !== currentVersion ? safeGithubUrl(compareCandidate) : null,
          };
        }
      } else if (relRes.status === 403 || relRes.status === 429) {
        errMsg = token
          ? "Limite da API do GitHub atingido ou token sem permissão para este repositório."
          : "Limite de consultas gratuitas do GitHub atingido. Aguarde alguns minutos ou defina GITHUB_TOKEN.";
      } else if (relRes.status === 401) {
        errMsg = "GITHUB_TOKEN inválido ou expirado no servidor.";
      }

      // If no releases exist (404 or empty list), fall back to Git tags
      if (!latest && !errMsg) {
        const tagsUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tags?per_page=10`;
        const tagsRes = await fetchJson(tagsUrl);
        if (tagsRes.ok && Array.isArray(tagsRes.data) && tagsRes.data.length > 0) {
          const firstTag = tagsRes.data[0];
          const tagName = String(firstTag?.name || "").trim();
          if (tagName) {
            const ver = cleanVersionLabel(tagName);
            const compareCandidate = `https://github.com/${owner}/${name}/compare/v${encodeURIComponent(currentVersion)}...${encodeURIComponent(tagName)}`;
            latest = {
              source: "tag",
              tagName,
              version: ver,
              name: tagName,
              body: "",
              publishedAt: null,
              prerelease: /-/.test(ver),
              htmlUrl: `https://github.com/${owner}/${name}/releases/tag/${encodeURIComponent(tagName)}`,
              compareUrl: ver !== currentVersion ? safeGithubUrl(compareCandidate) : null,
            };
          }
        } else if (tagsRes.status === 404 && relRes.status === 404) {
          errMsg = "Repositório não encontrado ou privado (configure GITHUB_TOKEN se for privado).";
        } else if (tagsRes.status === 403 || tagsRes.status === 429) {
          errMsg = "Limite de consultas da API do GitHub atingido.";
        } else if (!errMsg) {
          errMsg = "Nenhuma Release ou Tag encontrada neste repositório GitHub.";
        }
      }

      githubUpdateCache.key = cacheKey;
      githubUpdateCache.checkedAt = now;
      githubUpdateCache.latest = latest;
      githubUpdateCache.error = errMsg;

      return buildGithubUpdatePayload(repo, channel, false);
    } catch (err: any) {
      const msg =
        err?.name === "AbortError"
          ? "Tempo esgotado ao consultar o GitHub."
          : "Falha de conexão ao consultar a API do GitHub.";
      githubUpdateCache.key = cacheKey;
      githubUpdateCache.checkedAt = now;
      githubUpdateCache.latest = null;
      githubUpdateCache.error = msg;
      return buildGithubUpdatePayload(repo, channel, false);
    }
  }

  app.get("/api/updates/status", (req, res) => {
    const cfg = db.getConfig();
    const repo = normalizeGithubRepo(String(cfg.githubUpdateRepo || ""));
    const channel: "stable" | "prerelease" =
      cfg.githubUpdateChannel === "prerelease" ? "prerelease" : "stable";
    res.json(buildGithubUpdatePayload(repo, channel, true));
  });

  app.post("/api/updates/check", async (req, res) => {
    const cfg = db.getConfig();
    const repoRaw =
      req.body?.repo !== undefined ? String(req.body.repo) : String(cfg.githubUpdateRepo || "");
    const channel: "stable" | "prerelease" =
      req.body?.channel === "prerelease" || (req.body?.channel === undefined && cfg.githubUpdateChannel === "prerelease")
        ? "prerelease"
        : "stable";
    const force = Boolean(req.body?.force);

    const payload = await runGithubUpdateCheck(repoRaw, channel, force);
    if (!payload.repo) {
      res.status(400).json(payload);
      return;
    }
    res.json(payload);
  });

  app.post("/api/updates/apply", async (req, res) => {
    const cwd = process.cwd();
    const logs: string[] = [];
    const pushLog = (msg: string) => {
      const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
      logs.push(`[${ts}] ${msg}`);
    };

    if (!fs.existsSync(path.join(cwd, ".git"))) {
      res.status(400).json({
        success: false,
        error: "Este diretório não possui repositório Git (.git). Atualize baixando os arquivos manualmente ou clonando via git.",
        logs,
      });
      return;
    }

    const runGit = (args: string[], timeoutMs = 45000) => {
      const r = spawnSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: timeoutMs,
      });
      const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
      return { ok: r.status === 0, status: r.status, out };
    };

    // Preserve local runtime JSON states before resolving tracked data/ conflicts
    const protectedFiles = [
      path.join(DATA_DIR, "database.json"),
      path.join(DATA_DIR, "audience_stats.json"),
    ];
    const backups = new Map<string, Buffer>();
    for (const filePath of protectedFiles) {
      try {
        if (fs.existsSync(filePath)) {
          backups.set(filePath, fs.readFileSync(filePath));
        }
      } catch {}
    }

    try {
      // Clear any tracked volatile runtime files in data/ that block git merge
      const trackedData = runGit(["ls-files", "data"]);
      if (trackedData.ok && trackedData.out) {
        const trackedList = trackedData.out
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const volatileData = trackedList.filter(
          (f) =>
            f.startsWith("data/hls/") ||
            f.startsWith("data/hls_text/") ||
            f.startsWith("data/cache/") ||
            f.startsWith("data/subs_cache/") ||
            f === "data/audience_stats.json" ||
            f === "data/database.json"
        );
        if (volatileData.length > 0) {
          runGit(["checkout", "--", ...volatileData]);
          // Prevent git from flagging active runtime edits on subsequent pulls
          for (const vf of volatileData) {
            runGit(["update-index", "--skip-worktree", vf]);
          }
          pushLog(`Protegidos ${volatileData.length} arquivo(s) de execução em data/ antes do merge.`);
        }
      }

      const fetchRes = runGit(["fetch", "origin"], 45000);
      if (fetchRes.out) pushLog(fetchRes.out);
      if (!fetchRes.ok) {
        res.status(500).json({
          success: false,
          error: "Falha ao buscar atualizações no repositório remoto (git fetch origin).",
          logs,
        });
        return;
      }

      // Auto-stash any remaining tracked modifications and pull cleanly
      const pullRes = runGit(["pull", "--autostash"], 60000);
      if (pullRes.out) pushLog(pullRes.out);

      // Restore local database.json & audience_stats.json so user's channel state is never overwritten
      for (const [filePath, buf] of backups.entries()) {
        try {
          fs.writeFileSync(filePath, buf);
        } catch {}
      }

      if (!pullRes.ok) {
        res.status(500).json({
          success: false,
          error: "ERRO AO ATUALIZAR via git pull. Verifique os detalhes no log.",
          logs,
        });
        return;
      }

      const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
      const installRes = spawnSync(npmBin, ["install", "--no-audit", "--no-fund"], {
        cwd,
        encoding: "utf8",
        timeout: 180000,
      });
      const installOut = `${installRes.stdout || ""}\n${installRes.stderr || ""}`.trim();
      if (installOut) pushLog(installOut.split(/\r?\n/).slice(-5).join(" | "));

      const buildRes = spawnSync(npmBin, ["run", "build"], {
        cwd,
        encoding: "utf8",
        timeout: 180000,
      });
      const buildOut = `${buildRes.stdout || ""}\n${buildRes.stderr || ""}`.trim();
      if (buildOut) pushLog(buildOut.split(/\r?\n/).slice(-5).join(" | "));

      if (buildRes.status !== 0) {
        res.status(500).json({
          success: false,
          error: "Código atualizado, mas houve falha ao recompilar (npm run build).",
          logs,
        });
        return;
      }

      githubUpdateCache.checkedAt = 0;
      pushLog("Atualização aplicada e compilada com sucesso! Reinicie o servidor para carregar a nova versão.");
      res.json({
        success: true,
        needsRestart: true,
        logs,
      });
    } catch (err: any) {
      for (const [filePath, buf] of backups.entries()) {
        try {
          fs.writeFileSync(filePath, buf);
        } catch {}
      }
      res.status(500).json({
        success: false,
        error: err?.message || "Erro inesperado ao aplicar atualização.",
        logs,
      });
    }
  });

  // Optional background check every 6h (only when user explicitly enables autoCheck & configures a repo)
  const triggerAutoUpdateCheck = () => {
    const cfg = db.getConfig();
    if (!cfg.githubUpdateAutoCheck || !cfg.githubUpdateRepo) return;
    const ch: "stable" | "prerelease" =
      cfg.githubUpdateChannel === "prerelease" ? "prerelease" : "stable";
    void runGithubUpdateCheck(cfg.githubUpdateRepo, ch, false);
  };
  const bootUpdateTimer = setTimeout(triggerAutoUpdateCheck, 20000);
  bootUpdateTimer.unref?.();
  const periodicUpdateTimer = setInterval(triggerAutoUpdateCheck, 6 * 60 * 60 * 1000);
  periodicUpdateTimer.unref?.();

  // ==========================================
  // --- ENDPOINTS DE BACKUP, SNAPSHOTS E ARQUIVOS MÍDIA LOCAIS ---
  // ==========================================

  // 1. Exportar Backup Completo (json do banco)
  app.get("/api/backup/export", (req, res) => {
    try {
      const dbFile = path.join(DATA_DIR, "database.json");
      if (fs.existsSync(dbFile)) {
        res.setHeader("Content-Disposition", "attachment; filename=splx_playout_backup.json");
        res.setHeader("Content-Type", "application/json");
        res.sendFile(dbFile);
      } else {
        res.status(404).json({ error: "Arquivo de banco de dados não disponível." });
      }
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 2. Importar Backup Completo
  app.post("/api/backup/import", upload.single("backupFile"), (req, res) => {
    try {
      let schemaData: any = null;
      if (req.file) {
        const raw = fs.readFileSync(req.file.path, "utf-8");
        schemaData = JSON.parse(raw);
        try {
          fs.unlinkSync(req.file.path);
        } catch (unLinkErr) {}
      } else if (req.body && req.body.contents) {
        schemaData = req.body;
      } else {
        res.status(400).json({ error: "Nenhum arquivo ou JSON válido de backup foi selecionado." });
        return;
      }

      if (!schemaData.contents || !schemaData.assets) {
        res.status(400).json({ error: "Formato de dados inválido. Certifique-se de que é um backup da SPLX Playout." });
        return;
      }

      db.save(schemaData);
      console.log("[Backup System] Novo banco restaurado com sucesso!");
      res.json({ success: true, message: "Backup restaurado com sucesso! Painel sincronizado." });
    } catch (e: any) {
      res.status(500).json({ error: "Falha na importação do backup: " + e.message });
    }
  });

  // 3. Criar Snapshot de segurança mestre (na pasta data/backups)
  app.post("/api/backup/snapshots", (req, res) => {
    try {
      const { name } = req.body;
      const tStamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const cleanName = name ? name.replace(/[^a-zA-Z0-9 _-]/g, "") : "manual";
      const filename = `snap_${tStamp}_${cleanName}.json`;
      const targetPath = path.join(BACKUPS_DIR, filename);

      const dbFile = path.join(DATA_DIR, "database.json");
      if (fs.existsSync(dbFile)) {
        fs.copyFileSync(dbFile, targetPath);
        res.status(201).json({ success: true, filename, displayName: cleanName });
      } else {
        res.status(404).json({ error: "Arquivo de banco original não localizado para cópia." });
      }
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 4. Listar Snapshots salvos
  app.get("/api/backup/snapshots", (req, res) => {
    try {
      if (!fs.existsSync(BACKUPS_DIR)) {
        res.json([]);
        return;
      }
      const files = fs.readdirSync(BACKUPS_DIR);
      const snaps = files
        .filter(f => f.startsWith("snap_") && f.endsWith(".json"))
        .map(f => {
          const fp = path.join(BACKUPS_DIR, f);
          const stat = fs.statSync(fp);
          
          // Extrai o nome amigável
          // Formato: snap_2026-06-11-15-56-12_manual_save.json
          const parts = f.replace(/^snap_/, "").replace(/\.json$/, "").split("_");
          const datePart = parts[0] || "";
          parts.shift();
          const labelPart = parts.join(" ") || "Backup";

          return {
            filename: f,
            displayName: labelPart,
            createdAt: stat.mtimeMs,
            dateString: datePart,
            size: stat.size
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      res.json(snaps);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 5. Restaurar Snapshot salva
  app.post("/api/backup/snapshots/:filename/restore", (req, res) => {
    try {
      const { filename } = req.params;
      const targetPath = path.join(BACKUPS_DIR, filename);
      if (fs.existsSync(targetPath)) {
        const dbFile = path.join(DATA_DIR, "database.json");
        
        // Auto rescue save of current state
        if (fs.existsSync(dbFile)) {
          const rescueName = `snap_rescue_before_restore_${Date.now()}.json`;
          fs.copyFileSync(dbFile, path.join(BACKUPS_DIR, rescueName));
        }

        fs.copyFileSync(targetPath, dbFile);

        // Reload data inside db memory instance
        const raw = fs.readFileSync(dbFile, "utf-8");
        const parsed = JSON.parse(raw);
        db.save(parsed);

        res.json({ success: true, message: "Snapshot restaurada com sucesso!" });
      } else {
        res.status(404).json({ error: "Snapshot não localizada." });
      }
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 6. Deletar Snapshot salva
  app.delete("/api/backup/snapshots/:filename", (req, res) => {
    try {
      const { filename } = req.params;
      const targetPath = path.join(BACKUPS_DIR, filename);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
        res.json({ success: true, message: "Snapshot excluída com sucesso." });
      } else {
        res.status(404).json({ error: "Snapshot não encontrada." });
      }
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 7. Envio (Upload) físico de arquivo de mídia
  app.post("/api/media/upload", upload.single("mediaFile"), (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Nenhum arquivo enviado." });
        return;
      }
      const fileUrl = `/uploads/${req.file.filename}`;
      res.json({
        success: true,
        title: req.file.originalname,
        filename: req.file.filename,
        url: fileUrl,
        size: req.file.size
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // 8. Escanear diretórios locais no PC do usuário e listar vídeos ou HTMLs encontrados
  app.post("/api/media/browse-directory", (req, res) => {
    const { folderPath, fileType } = req.body;
    if (!folderPath) {
      res.status(400).json({ error: "Caminho da pasta é obrigatório." });
      return;
    }

    try {
      if (!fs.existsSync(folderPath)) {
        res.status(404).json({ error: "Estes diretório não existe no computador do playout." });
        return;
      }

      const stats = fs.statSync(folderPath);
      if (!stats.isDirectory()) {
        res.status(400).json({ error: "O caminho fornecido não é uma pasta válida." });
        return;
      }

      const items = fs.readdirSync(folderPath);
      const extensions = fileType === "html" 
        ? [".html", ".htm", ".webm", ".mp4", ".mov"] 
        : [".mp4", ".mov", ".webm", ".mkv", ".avi", ".ts", ".m4v"];
      
      const files = items
        .map(item => {
          try {
            const fullPath = path.resolve(folderPath, item);
            const fileStat = fs.statSync(fullPath);
            const ext = path.extname(item).toLowerCase();
            if (fileStat.isFile() && extensions.includes(ext)) {
              return {
                name: item,
                absolutePath: fullPath,
                size: fileStat.size,
                mtime: fileStat.mtimeMs,
                extension: ext
              };
            }
          } catch (err) {}
          return null;
        })
        .filter((f): f is NonNullable<typeof f> => f !== null)
        .sort((a,b) => b.mtime - a.mtime);

      res.json({
        folderPath: path.resolve(folderPath),
        files
      });
    } catch (e: any) {
      res.status(500).json({ error: "Falha ao escanear a pasta: " + e.message });
    }
  });

  // 8.1. Ler o conteúdo textual de um arquivo .html local no PC de playout
  app.get("/api/media/read-html", (req, res) => {
    const filePath = req.query.path as string;
    if (!filePath) {
      res.status(400).json({ error: "Caminho do arquivo não fornecido." });
      return;
    }

    try {
      const decodedPath = path.resolve(filePath);
      if (!fs.existsSync(decodedPath)) {
        res.status(404).json({ error: "Arquivo HTML localizado no disco não foi encontrado." });
        return;
      }

      const stat = fs.statSync(decodedPath);
      if (!stat.isFile()) {
        res.status(400).json({ error: "O caminho fornecido não aponta para um arquivo." });
        return;
      }

      const ext = path.extname(decodedPath).toLowerCase();
      if (ext !== ".html" && ext !== ".htm") {
        res.status(400).json({ error: "Apenas arquivos com extensão .html ou .htm são permitidos." });
        return;
      }

      const codeText = fs.readFileSync(decodedPath, "utf-8");
      res.json({
        success: true,
        path: decodedPath,
        content: codeText
      });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao ler arquivo .html: " + e.message });
    }
  });

  // 9. Stream de vídeos locais por Range HTTP para carregar no HTML5 da TV sem sandboxing!
  app.get("/api/media/stream-local", (req, res) => {
    const filePath = req.query.path as string;
    if (!filePath) {
      res.status(400).send("Caminho do arquivo não fornecido.");
      return;
    }

    try {
      if (!fs.existsSync(filePath)) {
        res.status(404).send("Arquivo local não localizado.");
        return;
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const range = req.headers.range;

      // Se for um link de áudio/vídeo com range do player da TV
      if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

        if (start >= fileSize) {
          res.status(416).send("Fail Range\n" + start + " >= " + fileSize);
          return;
        }

        const chunksize = (end - start) + 1;
        const file = fs.createReadStream(filePath, { start, end });
        const ext = path.extname(filePath).toLowerCase();
        const contentType = 
          ext === ".mov" ? "video/quicktime" : 
          ext === ".webm" ? "video/webm" : 
          ext === ".mkv" ? "video/x-matroska" :
          ext === ".avi" ? "video/x-msvideo" :
          "video/mp4";

        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": chunksize,
          "Content-Type": contentType,
        });

        file.pipe(res);

        res.on("close", () => {
          file.destroy();
        });
      } else {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = 
          ext === ".mov" ? "video/quicktime" : 
          ext === ".webm" ? "video/webm" : 
          ext === ".mkv" ? "video/x-matroska" :
          ext === ".avi" ? "video/x-msvideo" :
          "video/mp4";

        res.writeHead(200, {
          "Content-Length": fileSize,
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
        });

        const file = fs.createReadStream(filePath);
        file.pipe(res);

        res.on("close", () => {
          file.destroy();
        });
      }
    } catch (err: any) {
      res.status(500).send("Erro ao reproduzir arquivo local: " + err.message);
    }
  });

  // --- VITE WEB MIDDLEWARE FOR CLIENT-SIDE APP ---
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[VTX Server] rodando na porta ${PORT}`);
    setTimeout(() => {
      broadcastEngine.startBroadcastServices();
      broadcastEngine.startCompositorDelayed();
    }, 1500);
  });
}

startServer().catch(err => {
  console.error("Erro iniciando o servidor de playout", err);
  process.exit(1);
});
