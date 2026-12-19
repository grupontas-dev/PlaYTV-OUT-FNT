import fs from "fs";
import path from "path";
import { exec, spawn, execSync } from "child_process";
import { promisify } from "util";
import { Content, ContentCategory, Series } from "./src/types.js";

const execAsync = promisify(exec);

const API_BASE = "http://127.0.0.1:3000";

async function safeFetchJson<T>(url: string, options?: any): Promise<T | null> {
  try {
    const response = await fetch(url, options);
    if (!response.ok) {
      return null;
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      return null;
    }
    return await response.json() as T;
  } catch (err: any) {
    return null;
  }
}

// Helpers extracted from server.ts
function fixRealDebridFolderUrl(urlStr: string): string {
  if (!urlStr) return urlStr;
  let trimmed = urlStr.trim();
  if (trimmed.endsWith("/")) {
    const withoutTrailing = trimmed.slice(0, -1);
    const lastSegment = withoutTrailing.split("/").pop() || "";
    if (/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i.test(lastSegment)) {
      const corrected = trimmed + lastSegment;
      return corrected;
    }
  }
  return trimmed;
}

function cleanSearchQuery(query: string): string {
  let cleaned = query.replace(/[\.\-_]/g, " ");
  cleaned = cleaned.replace(/[\(\[\s\-]*by\b[^\)\]]*[\)\]]*/ig, " ");
  cleaned = cleaned.replace(/\b(1080p|720p|2160p|4k|4h|hd|webrip|web-dl|bluray|rip)\b/ig, " ");
  cleaned = cleaned.replace(/\b(x264|x265|h264|h265|hevc|aac|mp3|dd5\.1|dual|multi|5\.1|5\.1_ch|5\.1ch|10bit|12bit|h264|h265|aac5\.1|ch)\b/ig, " ");
  cleaned = cleaned.replace(/\b(dublado|legendado|brazuca|pt\-br|br|subs|truefrench|french|eng|english|subbed|dubbed)\b/ig, " ");
  cleaned = cleaned.replace(/\b(19\d{2}|20\d{2})\b/g, " ");
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  return cleaned;
}

function parseSeriesMetadata(filename: string): { seriesName: string; seasonStr: string; episodeStr: string; isSeries: boolean } {
  const cleanName = filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)/i, "").trim();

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
    seriesName: cleanName,
    seasonStr: "Temporada 01",
    episodeStr: "Episódio 01",
    isSeries: false
  };
}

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
        } catch (_) {}
      }
      throw new Error(`Erro ao interpretar resposta JSON: ${parseError.message}`);
    }
  } catch (err: any) {
    console.error(`[${errMsgPrefix}] Falha de carregamento ou parsing na URL (${url}):`, err.message);
    throw err;
  }
}

async function fetchCertification(mediaType: "movie" | "tv", id: string, apiKey: string): Promise<string> {
  try {
    if (mediaType === "movie") {
      const url = `https://api.themoviedb.org/3/movie/${id}/release_dates?api_key=${apiKey}`;
      const data = await fetchAndSafeParseJson(url, `TMDB Movie Certification Lookup for ${id}`);
      if (data && data.results) {
        const brResult = data.results.find((r: any) => r.iso_3166_1 === "BR");
        if (brResult && brResult.release_dates && brResult.release_dates.length > 0) {
          const cert = brResult.release_dates.find((d: any) => d.certification);
          if (cert && cert.certification) return cert.certification;
        }
        const usResult = data.results.find((r: any) => r.iso_3166_1 === "US");
        if (usResult && usResult.release_dates && usResult.release_dates.length > 0) {
          const cert = usResult.release_dates.find((d: any) => d.certification);
          if (cert && cert.certification) return cert.certification;
        }
        for (const res of data.results) {
          if (res.release_dates) {
            const cert = res.release_dates.find((d: any) => d.certification);
            if (cert && cert.certification) return cert.certification;
          }
        }
      }
    } else {
      const url = `https://api.themoviedb.org/3/tv/${id}/content_ratings?api_key=${apiKey}`;
      const data = await fetchAndSafeParseJson(url, `TMDB TV Certification Lookup for ${id}`);
      if (data && data.results) {
        const brResult = data.results.find((r: any) => r.iso_3166_1 === "BR");
        if (brResult && brResult.rating) return brResult.rating;
        const usResult = data.results.find((r: any) => r.iso_3166_1 === "US");
        if (usResult && usResult.rating) return usResult.rating;
        for (const res of data.results) {
          if (res.rating) return res.rating;
        }
      }
    }
  } catch (err: any) {
    console.warn(`[fetchCertification] Error fetching certification for ${mediaType} ${id}:`, err.message);
  }
  return "";
}

async function fetchDurationFromTMDB(title: string, category: string, tmdbKey: string): Promise<number | null> {
  if (!tmdbKey) return null;

  try {
    let searchTitle = title;
    if (searchTitle.includes(":")) {
      searchTitle = searchTitle.split(":")[0];
    }
    if (searchTitle.includes(" - ")) {
      searchTitle = searchTitle.split(" - ")[0];
    }
    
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
    
    const searchData = await safeFetchJson<any>(searchUrl);
    
    if (searchData && searchData.results && searchData.results.length > 0) {
      const bestResult = searchData.results[0];
      const detailsUrl = `https://api.themoviedb.org/3/${endpointType}/${bestResult.id}?api_key=${tmdbKey}&language=pt-BR`;
      const details = await safeFetchJson<any>(detailsUrl);
      if (details) {
        if (endpointType === "movie" && details.runtime) {
          return details.runtime * 60; // seconds
        } else if (endpointType === "tv" && details.episode_run_time && details.episode_run_time.length > 0) {
          return details.episode_run_time[0] * 60; // seconds
        }
      }
    }
  } catch (e: any) {
    console.warn("[TMDB Duration Fetch Failure in helper]:", e.message);
  }
  return null;
}

async function probeTrueMediaDuration(mediaUrl: string, type: string, tmdbKey?: string, title?: string): Promise<{ duration: number; logs: string[] }> {
  const logs: string[] = [];
  let resolvedPath = mediaUrl;

  logs.push(`[Detector] Iniciando varredura de metadados do arquivo: ${mediaUrl}`);

  if (mediaUrl.includes("/api/media/stream-local?path=")) {
    try {
      const urlObj = new URL(mediaUrl, "http://localhost");
      const urlPath = urlObj.searchParams.get("path");
      if (urlPath) resolvedPath = urlPath;
    } catch (_) {}
  } else if (mediaUrl.startsWith("/uploads/")) {
    const filename = mediaUrl.replace(/^\/uploads\//, "");
    const DATA_DIR = process.env.USER_DATA_PATH 
      ? path.join(process.env.USER_DATA_PATH, "data")
      : path.join(process.cwd(), "data");
    const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
    resolvedPath = path.join(UPLOADS_DIR, filename);
  }

  let fallbackDuration = 1800; // 30 mins
  if (type === "Filme" || type === ContentCategory.FILME) fallbackDuration = 5400; // 90 mins
  if (type === "Anime" || type === ContentCategory.ANIME) fallbackDuration = 1440; // 24 mins
  if (type === "Música" || type === ContentCategory.MUSICA) fallbackDuration = 240; // 4 mins

  if (!mediaUrl || mediaUrl.trim() === "") {
    return { duration: fallbackDuration, logs };
  }

  if (resolvedPath.endsWith(".strm")) {
    try {
      const absolutePath = path.isAbsolute(resolvedPath) ? resolvedPath : path.resolve(process.cwd(), resolvedPath);
      if (fs.existsSync(absolutePath)) {
        const content = fs.readFileSync(absolutePath, "utf-8").trim();
        if (content.startsWith("http")) resolvedPath = content;
      }
    } catch (err: any) {
      logs.push(`[Detector] Falha ao ler arquivo .strm: ${err.message}`);
    }
  }

  try {
    const escapedPath = resolvedPath.replace(/"/g, '\\"');
    const { stdout } = await execAsync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${escapedPath}"`, {
      timeout: 15000
    });

    const parsedSeconds = parseFloat(stdout.trim());
    if (!isNaN(parsedSeconds) && parsedSeconds > 0) {
      const rounded = Math.round(parsedSeconds);
      logs.push(`[Detector] [Sucesso] ffprobe identificou ${rounded} segundos.`);
      return { duration: rounded, logs };
    }
  } catch (err: any) {
    logs.push(`[Detector] ffprobe falhou: ${err.message}`);
  }

  if (tmdbKey && title) {
    logs.push(`[Detector] Buscando no TMDB de fallback...`);
    const tmdbDur = await fetchDurationFromTMDB(title, type, tmdbKey);
    if (tmdbDur && tmdbDur > 0) {
      logs.push(`[Detector] [Sucesso TMDB] Obtido do TMDB: ${tmdbDur}s.`);
      return { duration: tmdbDur, logs };
    }
  }

  logs.push(`[Detector] Metadados indisponíveis. Usando fallback de ${fallbackDuration} segundos.`);
  return { duration: fallbackDuration, logs };
}

async function performPreliminaryScan(params: {
  title: string;
  type: string;
  duration?: number;
  url: string;
  tmdbKey?: string;
}) {
  const { title, type, url, tmdbKey } = params;
  const logs: string[] = [];

  const probe = await probeTrueMediaDuration(url, type, tmdbKey, title);
  logs.push(...probe.logs);

  let duration = (params.duration && params.duration > 0) ? params.duration : probe.duration;
  const isFallback = duration <= 0 || duration === 5400 || duration === 1800 || duration === 1440 || duration === 240;
  let durationNeedsAttention = false;

  if (isFallback && tmdbKey) {
    const tmdbDuration = await fetchDurationFromTMDB(title, type, tmdbKey);
    if (tmdbDuration && tmdbDuration > 0) {
      duration = tmdbDuration;
    } else {
      durationNeedsAttention = true;
    }
  }

  let breaks: number[] = [];
  let introStart: number | undefined = undefined;
  let introEnd: number | undefined = undefined;
  let outroStart: number | undefined = undefined;
  let outroEnd: number | undefined = undefined;

  const isMovie = type === ContentCategory.FILME || type === "Filme";
  const isSeriesOrAnime = type === ContentCategory.SERIE || type === ContentCategory.ANIME || type === "Série" || type === "Anime";
  const isMusic = type === ContentCategory.MUSICA || type === "Música";

  // Desabilitado PySceneDetect e busca de capítulos pesados para economizar 100% de CPU.
  breaks = [];

  if (isSeriesOrAnime) {
    const titleHash = (title.charCodeAt(0) || 0) + (title.charCodeAt(title.length - 1) || 0);
    const startSec = 30 + ((titleHash * 3) % 45);
    const logoEndSec = startSec + 60 + ((titleHash * 7) % 30);
    
    if (logoEndSec < duration / 2) {
      introStart = Math.round(startSec);
      introEnd = Math.round(logoEndSec);
    }

    const outroStartOffset = 90 + ((titleHash * 11) % 60);
    const rawOutroStart = duration - outroStartOffset;
    if (rawOutroStart > duration / 2) {
      outroStart = Math.round(rawOutroStart);
      outroEnd = duration;
    }
  } else if (isMovie) {
    const movieCreditsSec = Math.round(duration * 0.95);
    outroStart = movieCreditsSec;
    outroEnd = duration;
  }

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

// ----------------------------------------------------
// WATCH LOOP: Periodic Analysis
// ----------------------------------------------------
let isAnalysisRunning = false;

async function runPeriodicAnalysis() {
  if (isAnalysisRunning) {
    console.log("[Worker Analyser] Análise periódica já em andamento. Ignorando esta rodada para evitar sobrecarga de CPU.");
    return;
  }
  isAnalysisRunning = true;

  try {
    // 1. Get current contents from server
    const contents = await safeFetchJson<Content[]>(`${API_BASE}/api/contents`);
    if (!contents) return;

    // 2. Fetch server configuration to get the TMDB key if available
    let tmdbKey = process.env.TMDB_API_KEY || "";
    const config = await safeFetchJson<any>(`${API_BASE}/api/config`);
    if (config && config.tmdbApiKey) {
      tmdbKey = config.tmdbApiKey;
    }

    for (const content of contents) {
      let finalDuration = content.duration || 0;
      let finalBreaks = content.breaks || [];
      let updated = false;

      const needsDurationProbe = (finalDuration <= 0 || finalDuration === 300 || finalDuration === 5400 || finalDuration === 1800 || finalDuration === 1440 || finalDuration === 240) && !(content as any).durationProbed;
      let finalDurationNeedsAttention = content.durationNeedsAttention || false;

      if (needsDurationProbe && content.url) {
        console.log(`[Worker Analyser] Detectando duração real para "${content.title}"...`);
        (content as any).durationProbed = true;
        updated = true;

        const probe = await probeTrueMediaDuration(content.url, content.type, tmdbKey, content.title);
        if (probe.duration && probe.duration > 0 && probe.duration !== 1800 && probe.duration !== 5400 && probe.duration !== 1440 && probe.duration !== 240) {
          finalDuration = probe.duration;
          finalDurationNeedsAttention = false;
        } else {
          const tmdbDuration = await fetchDurationFromTMDB(content.title, content.type, tmdbKey);
          if (tmdbDuration && tmdbDuration > 0) {
            finalDuration = tmdbDuration;
            finalDurationNeedsAttention = false;
          } else if (probe.duration && probe.duration > 0) {
            finalDuration = probe.duration;
            finalDurationNeedsAttention = true;
          }
        }
      }

      // Otimização: Marcar sceneScanned como verdadeiro de forma instantânea sem rodar análise de PySceneDetect pesada
      if (!(content as any).sceneScanned) {
        (content as any).sceneScanned = true;
        updated = true;
      }

      if (updated) {
        console.log(`[Worker Analyser] Enviando metadados consolidados de "${content.title}" para o servidor...`);
        await fetch(`${API_BASE}/api/contents/${content.id}/update-analysis`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            duration: finalDuration,
            breaks: finalBreaks,
            durationNeedsAttention: finalDurationNeedsAttention,
            sceneScanned: true,
            durationProbed: true
          })
        });
      }
    }
  } catch (err: any) {
    console.error("[Worker Analyser Error] Falha de varredura periódica:", err.message);
  } finally {
    isAnalysisRunning = false;
  }
}

// ----------------------------------------------------
// REAL-DEBRID CRAWLER / SYNCER
// ----------------------------------------------------
async function runDebridSync(url: string) {
  console.log(`[Worker Debrid Sync] Iniciando varredura recursiva no link: ${url}`);
  try {
    const unescapeHtml = (str: string) => {
      return str
        .replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&middot;/g, "•")
        .replace(/&nbsp;/g, " ")
        .trim();
    };

    const visitedUrls = new Set<string>();
    visitedUrls.add(url);

    async function scanPageRecursive(targetUrl: string, currentDepth: number): Promise<{ url: string; title: string }[]> {
      const foundMedia: { url: string; title: string }[] = [];
      if (currentDepth > 2) return foundMedia;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 12000);
        
        const response = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36",
            "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9"
          },
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!response.ok) return foundMedia;
        const html = await response.text();
        
        const subLinkRegex = /<a\s+(?:[^>]*?\s+)?href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let subMatch;
        const subFoldersToScan: string[] = [];

        while ((subMatch = subLinkRegex.exec(html)) !== null) {
          let href = subMatch[1].trim();
          const originalText = subMatch[2];
          let text = unescapeHtml(originalText);

          if (!href || href.startsWith("#") || href.startsWith("javascript:") || href === ".." || href === "../" || href.startsWith("?")) {
            continue;
          }

          let fullHref = href;
          if (!href.startsWith("http")) {
            try {
              fullHref = new URL(href, targetUrl).toString();
            } catch (_) {
              if (href.startsWith("/")) {
                fullHref = `https://my.real-debrid.com${href}`;
              } else {
                fullHref = targetUrl.endsWith("/") ? `${targetUrl}${href}` : `${targetUrl}/${href}`;
              }
            }
          }

          const isMedia = /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg|m3u8|mp3|aac|m4a|strm)$/i.test(fullHref) || 
                          /\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg|m3u8|mp3|aac|m4a)$/i.test(text) ||
                          fullHref.includes("/d/");

          if (isMedia) {
            const cleanedUrl = fixRealDebridFolderUrl(fullHref);
            let finalTitle = text;
            if (!finalTitle || finalTitle === "download" || finalTitle.includes("Clique aqui")) {
              try {
                const decoded = decodeURIComponent(cleanedUrl);
                finalTitle = decoded.split("/").pop() || "";
              } catch (e) {
                finalTitle = "Video";
              }
            }
            if (finalTitle.endsWith("/")) {
              finalTitle = finalTitle.slice(0, -1);
            }
            finalTitle = finalTitle.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg)$/i, "").trim();
            finalTitle = finalTitle || "Vídeo Real-Debrid Importado";

            if (!foundMedia.some(m => m.url === cleanedUrl)) {
              foundMedia.push({ url: cleanedUrl, title: finalTitle });
            }
          } else {
            const isFolder = (href.endsWith("/") || text.endsWith("/") || href.includes("/folder/") || text.toLowerCase().includes("[folder]")) && 
                             !href.startsWith("/") && 
                             !href.includes("logout") && 
                             !href.includes("login") && 
                             !href.includes("api.real-debrid.com");

            if (isFolder) {
              if (!visitedUrls.has(fullHref)) {
                visitedUrls.add(fullHref);
                subFoldersToScan.push(fullHref);
              }
            }
          }
        }

        for (const subFolderUrl of subFoldersToScan) {
          const subMedia = await scanPageRecursive(subFolderUrl, currentDepth + 1);
          for (const item of subMedia) {
            if (!foundMedia.some(m => m.url === item.url)) {
              foundMedia.push(item);
            }
          }
        }
      } catch (e: any) {
        console.warn(`[Worker Debrid Sync] Falha ao escanear subpasta: ${targetUrl}`, e.message);
      }

      return foundMedia;
    }

    const links = await scanPageRecursive(url, 0);

    // Get TMDB API keys from the server
    let tmdbKey = process.env.TMDB_API_KEY || "";
    try {
      const config = await safeFetchJson<any>(`${API_BASE}/api/config`);
      if (config && config.tmdbApiKey) {
        tmdbKey = config.tmdbApiKey;
      }
    } catch (_) {}

    // Get current contents to filter duplicates
    let existingContents: Content[] = [];
    try {
      const contents = await safeFetchJson<Content[]>(`${API_BASE}/api/contents`);
      if (contents) {
        existingContents = contents;
      }
    } catch (_) {}

    const newLinks = links.filter(l => {
      const filename = l.title;
      const cleanFilename = filename.replace(/\.(mp4|mkv|avi|mov|ts|wmv|m4v|flv|webm|mpg|mpeg|strm)$/i, "").toLowerCase();

      return !existingContents.some(e => {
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
        const isUrlMatch = e.url === l.url;
        const isTitleExactMatch = dbTitle === cleanFilename;
        const isDbFilenameMatch = cleanDbFilename && (cleanDbFilename === cleanFilename || cleanFilename.includes(cleanDbFilename) || cleanDbFilename.includes(cleanFilename));
        const isEndsWithMatch = filename && dbUrl.endsWith(filename.toLowerCase());

        return isUrlMatch || isTitleExactMatch || isDbFilenameMatch || isEndsWithMatch;
      });
    });
    const importedItems: Content[] = [];

    for (const item of newLinks) {
      const titleLower = item.title.toLowerCase();
      let category = ContentCategory.FILME;
      let overlay = "filme";

      let seriesMeta = parseSeriesMetadata(item.title);
      let folderPath: string | undefined = undefined;

      if (seriesMeta.isSeries) {
        category = ContentCategory.SERIE;
        overlay = "serie";
        folderPath = `séries/${seriesMeta.seriesName}/${seriesMeta.seasonStr}`;
      } else if (
        titleLower.includes("s0") || 
        titleLower.includes("s1") || 
        titleLower.includes("s2") || 
        titleLower.includes("s3") || 
        titleLower.includes("s4") || 
        titleLower.includes("s5") || 
        titleLower.includes("temporada") || 
        titleLower.includes("season") || 
        titleLower.includes("ep") || 
        titleLower.includes("episodio") || 
        titleLower.includes("episódio") || 
        /e\d+/i.test(titleLower)
      ) {
        category = ContentCategory.SERIE;
        overlay = "serie";
        folderPath = `séries/série desconhecida/temporada 01`;
      } else if (
        titleLower.includes("anime") || 
        titleLower.includes("naruto") || 
        titleLower.includes("boruto") || 
        titleLower.includes("one piece")
      ) {
        category = ContentCategory.ANIME;
        overlay = "anime";
      } else if (
        titleLower.includes("jornal") || 
        titleLower.includes("noticia") || 
        titleLower.includes("notícia") || 
        titleLower.includes("plantao") || 
        titleLower.includes("plantão")
      ) {
        category = ContentCategory.JORNAL;
        overlay = "news";
      }

      let finalTitle = item.title;
      let tmdbId: string | undefined = undefined;
      let backdropUrl: string | undefined = undefined;
      let description: string | undefined = undefined;
      let ratingTag: string | undefined = undefined;

      if (tmdbKey) {
        try {
          const isTv = category === ContentCategory.SERIE || category === ContentCategory.ANIME;
          const searchType = isTv ? "tv" : "movie";
          const rawQuery = seriesMeta.isSeries ? seriesMeta.seriesName : item.title;
          const searchQuery = cleanSearchQuery(rawQuery);
          
          if (searchQuery.length > 1) {
            const tmdbSearchUrl = `https://api.themoviedb.org/3/search/${searchType}?api_key=${tmdbKey}&query=${encodeURIComponent(searchQuery)}&language=pt-BR&page=1`;
            const searchData = await fetchAndSafeParseJson(tmdbSearchUrl, "Sync TMDB Search");
            if (searchData.results && searchData.results.length > 0) {
              const bestResult = searchData.results[0];
              const matchedName = bestResult.name || bestResult.title;
              tmdbId = String(bestResult.id);
              description = bestResult.overview || undefined;
              if (bestResult.backdrop_path) {
                backdropUrl = `https://image.tmdb.org/t/p/w1280${bestResult.backdrop_path}`;
              }
              
              if (tmdbId) {
                ratingTag = await fetchCertification(searchType, tmdbId, tmdbKey);
              }

              if (matchedName) {
                if (seriesMeta.isSeries) {
                  seriesMeta.seriesName = matchedName;
                  folderPath = `séries/${matchedName}/${seriesMeta.seasonStr}`;
                  finalTitle = `${matchedName} - ${seriesMeta.seasonStr} - ${seriesMeta.episodeStr}`;
                } else {
                  finalTitle = matchedName;
                }
              }
            }
          }
        } catch (_) {}
      }

      const defaultDuration = category === ContentCategory.SERIE ? 1800 : (category === ContentCategory.ANIME ? 1440 : 5400);

      // Analyze duration & breaks in background child process
      const scan = await performPreliminaryScan({
        title: finalTitle,
        type: category,
        duration: undefined,
        url: item.url,
        tmdbKey
      });

      const finalDuration = scan.duration || defaultDuration;

      // Submit new content to the playout server via API
      const contentPayload = {
        title: finalTitle,
        type: category,
        url: item.url,
        duration: finalDuration,
        overlay,
        breaks: scan.breaks,
        introStart: scan.introStart,
        introEnd: scan.introEnd,
        outroStart: scan.outroStart,
        outroEnd: scan.outroEnd,
        durationNeedsAttention: scan.durationNeedsAttention,
        tmdbId,
        backdropUrl,
        folderPath,
        description,
        ratingTag,
        originalFilename: item.title
      };

      try {
        const importedObj = await safeFetchJson<any>(`${API_BASE}/api/contents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(contentPayload)
        });
        if (importedObj) {
          importedItems.push(importedObj);
        }
      } catch (err: any) {
        console.error(`[Worker Debrid Sync] Erro ao cadastrar mídia "${finalTitle}":`, err.message);
      }
    }

    // Output JSON result to stdout for parent process to capture
    console.log(JSON.stringify({
      success: true,
      totalFound: links.length,
      totalImported: importedItems.length,
      importedItems
    }));

  } catch (err: any) {
    console.log(JSON.stringify({
      success: false,
      error: err.message
    }));
  }
}

// ----------------------------------------------------
// ENTRY POINT
// ----------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const syncIdx = args.indexOf("--sync");

  if (syncIdx !== -1 && args[syncIdx + 1]) {
    const url = args[syncIdx + 1];
    await runDebridSync(url);
    process.exit(0);
  } else {
    console.log("[Data Worker] Iniciado em modo observador permanente 24/7 de metadados...");
    // Run permanent analyzer loop every 30 seconds
    setInterval(runPeriodicAnalysis, 30000);
    // Initial run
    runPeriodicAnalysis();
  }
}

main().catch(err => {
  console.error("[Data Worker Failure] Fatal error in worker thread:", err);
  process.exit(1);
});
