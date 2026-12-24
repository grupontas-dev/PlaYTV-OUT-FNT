/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawnSync, spawn } from "child_process";

export type SubtitleTrackRole = "forced_signs" | "cc" | "dialogue";

export interface SubtitleTrackInfo {
  id: string;
  source: "embedded" | "sidecar" | "external";
  streamIndex?: number;
  subIndex?: number;
  codec: string;
  language?: string;
  title?: string;
  isBitmap: boolean;
  role: SubtitleTrackRole;
  isForced: boolean;
  isCc: boolean;
  filePath?: string;
  label: string;
}

export interface MediaSubtitleReport {
  input: string;
  tracks: SubtitleTrackInfo[];
  probedAt: number;
}

export interface SubtitleSelectionOptions {
  mode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
  burnForced?: boolean;
  burnAllDialogue?: boolean;
  ccInM3u8?: boolean;
  preferredLang?: string;
  externalBurnUrl?: string;
  externalCcUrl?: string;
}

export interface SubtitleTargets {
  burnTrack: SubtitleTrackInfo | null;
  ccTrack: SubtitleTrackInfo | null;
}

export interface PreparedBurnSubtitle {
  kind: "text" | "bitmap";
  filePath?: string;
  isAss?: boolean;
  subIndex?: number;
  label: string;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

const BITMAP_CODECS = new Set([
  "hdmv_pgs_subtitle",
  "dvd_subtitle",
  "dvb_subtitle",
  "xsub",
  "pgssub",
  "dvdsub",
  "dvbsub",
]);

const CC_ONLY_CODECS = new Set(["eia_608", "cea_708", "cc_dec"]);

const SUBTITLE_EXTS = new Set([".ass", ".ssa", ".srt", ".vtt"]);

const probeCache = new Map<string, MediaSubtitleReport>();
const cuesCache = new Map<string, SubtitleCue[]>();
const mpegTsPtsCache = new Map<string, number>();

export function isBitmapSubtitleCodec(codec: string): boolean {
  return BITMAP_CODECS.has((codec || "").toLowerCase());
}

function classifyTrackRole(
  codec: string,
  title: string,
  disposition: Record<string, any> | undefined,
  sidecarSuffix?: string
): { role: SubtitleTrackRole; isForced: boolean; isCc: boolean } {
  const codecLower = (codec || "").toLowerCase();
  const textHint = `${title || ""} ${sidecarSuffix || ""}`.toLowerCase();

  const forcedByDisposition = Number(disposition?.forced || 0) === 1;
  const forcedByHint =
    /(^|[\s._(\[-])(forced|forçad[ao]s?|forcad[ao]s?|songs?|músicas?|musicas?|signs?|placas?|letras|karaoke|kanji|opening|ending|op\/ed|inserts?|músicas?\s*e\s*placas|songs?\s*&\s*signs?)([\s._)\]-]|$)/i.test(
      textHint
    );

  // Check forced/songs BEFORE CC so music/forced tracks labeled with SDH/CC flags still burn on screen
  if (forcedByDisposition || forcedByHint) {
    return { role: "forced_signs", isForced: true, isCc: false };
  }

  const isCc =
    CC_ONLY_CODECS.has(codecLower) ||
    Number(disposition?.hearing_impaired || 0) === 1 ||
    Number(disposition?.captions || 0) === 1 ||
    /(^|[\s._(\[-])(cc|sdh|closed\s*captions?|hearing\s*impaired|deficientes?|audiodescri|legenda\s*oculta)([\s._)\]-]|$)/i.test(
      textHint
    );

  if (isCc) {
    return { role: "cc", isForced: false, isCc: true };
  }

  return { role: "dialogue", isForced: false, isCc: false };
}

function computeLangScore(lang: string | undefined, preferredRaw: string): number {
  const l = (lang || "").trim().toLowerCase();
  const prefs = (preferredRaw || "por,pt,pob,pt-br")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (l) {
    const exactIdx = prefs.indexOf(l);
    if (exactIdx !== -1) return 1000 - exactIdx * 20;
    const prefixIdx = prefs.findIndex((p) => l.startsWith(p) || p.startsWith(l));
    if (prefixIdx !== -1) return 900 - prefixIdx * 20;
  }
  if (!l || l === "und") return 200;
  if (l === "eng" || l === "en") return 150;
  return 50;
}

function scanLocalSidecars(videoPath: string): SubtitleTrackInfo[] {
  const tracks: SubtitleTrackInfo[] = [];
  try {
    const dir = path.dirname(videoPath);
    const base = path.basename(videoPath, path.extname(videoPath)).toLowerCase();
    if (!fs.existsSync(dir)) return tracks;
    const entries = fs.readdirSync(dir);

    for (const entry of entries) {
      const ext = path.extname(entry).toLowerCase();
      if (!SUBTITLE_EXTS.has(ext)) continue;
      const entryLower = entry.toLowerCase();
      if (!entryLower.startsWith(base)) continue;

      const suffix = entry.slice(base.length, entry.length - ext.length);
      const { role, isForced, isCc } = classifyTrackRole(ext.slice(1), "", undefined, suffix);

      let lang: string | undefined;
      const langMatch = suffix.match(/(?:^|[._\s-])(pt-br|pob|por|pt|eng|en|spa|es|jpn|ja)(?:[._\s-]|$)/i);
      if (langMatch) lang = langMatch[1].toLowerCase();

      const fullPath = path.join(dir, entry);
      tracks.push({
        id: `sidecar:${entry}`,
        source: "sidecar",
        codec: ext.slice(1),
        language: lang,
        title: entry,
        isBitmap: false,
        role,
        isForced,
        isCc,
        filePath: fullPath,
        label: `${entry} (${isCc ? "CC" : isForced ? "Forçada/Música" : "Diálogo"})`,
      });
    }
  } catch {
    // ignore fs permission errors
  }
  return tracks;
}

export function inspectMediaSubtitles(
  inputPath: string,
  isLocal: boolean,
  forceRefresh = false
): MediaSubtitleReport {
  if (!inputPath) {
    return { input: "", tracks: [], probedAt: Date.now() };
  }

  const cached = probeCache.get(inputPath);
  if (!forceRefresh && cached && Date.now() - cached.probedAt < 30 * 60 * 1000) {
    return cached;
  }

  const tracks: SubtitleTrackInfo[] = [];

  if (isLocal) {
    tracks.push(...scanLocalSidecars(inputPath));
  }

  try {
    const args = [
      "-v",
      "error",
      ...(isLocal ? [] : ["-rw_timeout", "5000000"]),
      "-select_streams",
      "s",
      "-show_entries",
      "stream=index,codec_name:stream_tags=language,title:stream_disposition=forced,hearing_impaired,captions,default",
      "-of",
      "json",
      inputPath,
    ];
    const res = spawnSync("ffprobe", args, {
      encoding: "utf8",
      timeout: isLocal ? 4500 : 7500,
    });
    if (res.status === 0 && res.stdout) {
      const parsed = JSON.parse(res.stdout);
      const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
      streams.forEach((st: any, subIdx: number) => {
        const codec = String(st?.codec_name || "subrip").toLowerCase();
        const tags = st?.tags || {};
        const lang = typeof tags.language === "string" ? tags.language : undefined;
        const title = typeof tags.title === "string" ? tags.title : undefined;
        const disp = st?.disposition || {};
        const { role, isForced, isCc } = classifyTrackRole(codec, title || "", disp);
        const isBitmap = isBitmapSubtitleCodec(codec);
        const roleLabel = isCc ? "CC/SDH" : isForced ? "Forçada/Música" : "Diálogo";
        tracks.push({
          id: `emb:${subIdx}`,
          source: "embedded",
          streamIndex: typeof st?.index === "number" ? st.index : undefined,
          subIndex: subIdx,
          codec,
          language: lang,
          title,
          isBitmap,
          role,
          isForced,
          isCc,
          label: `#${subIdx} [${(lang || "und").toUpperCase()}] ${title || codec} (${roleLabel})`,
        });
      });
    }
  } catch {
    // ignore ffprobe errors on unreachable streams
  }

  const report: MediaSubtitleReport = {
    input: inputPath,
    tracks,
    probedAt: Date.now(),
  };

  if (probeCache.size > 200) {
    const firstKey = probeCache.keys().next().value;
    if (firstKey) probeCache.delete(firstKey);
  }
  probeCache.set(inputPath, report);
  return report;
}

export async function inspectMediaSubtitlesAsync(
  inputPath: string,
  isLocal: boolean
): Promise<MediaSubtitleReport> {
  if (!inputPath) {
    return { input: "", tracks: [], probedAt: Date.now() };
  }
  const cached = probeCache.get(inputPath);
  if (cached && Date.now() - cached.probedAt < 30 * 60 * 1000) {
    return cached;
  }

  const tracks: SubtitleTrackInfo[] = [];
  if (isLocal) {
    tracks.push(...scanLocalSidecars(inputPath));
  }

  const args = [
    "-v",
    "error",
    ...(isLocal ? [] : ["-rw_timeout", "5000000"]),
    "-select_streams",
    "s",
    "-show_entries",
    "stream=index,codec_name:stream_tags=language,title:stream_disposition=forced,hearing_impaired,captions,default",
    "-of",
    "json",
    inputPath,
  ];

  await new Promise<void>((resolve) => {
    let stdout = "";
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const proc = spawn("ffprobe", args, { stdio: ["ignore", "pipe", "ignore"] });
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
        done();
      }, isLocal ? 4500 : 7500);
      timer.unref?.();
      proc.stdout?.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      proc.on("close", () => {
        clearTimeout(timer);
        try {
          if (stdout) {
            const parsed = JSON.parse(stdout);
            const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
            streams.forEach((st: any, subIdx: number) => {
              const codec = String(st?.codec_name || "subrip").toLowerCase();
              const tags = st?.tags || {};
              const lang = typeof tags.language === "string" ? tags.language : undefined;
              const title = typeof tags.title === "string" ? tags.title : undefined;
              const disp = st?.disposition || {};
              const { role, isForced, isCc } = classifyTrackRole(codec, title || "", disp);
              const isBitmap = isBitmapSubtitleCodec(codec);
              const roleLabel = isCc ? "CC/SDH" : isForced ? "Forçada/Música" : "Diálogo";
              tracks.push({
                id: `emb:${subIdx}`,
                source: "embedded",
                streamIndex: typeof st?.index === "number" ? st.index : undefined,
                subIndex: subIdx,
                codec,
                language: lang,
                title,
                isBitmap,
                role,
                isForced,
                isCc,
                label: `#${subIdx} [${(lang || "und").toUpperCase()}] ${title || codec} (${roleLabel})`,
              });
            });
          }
        } catch {}
        done();
      });
      proc.on("error", () => {
        clearTimeout(timer);
        done();
      });
    } catch {
      done();
    }
  });

  const report: MediaSubtitleReport = {
    input: inputPath,
    tracks,
    probedAt: Date.now(),
  };
  if (probeCache.size > 200) {
    const firstKey = probeCache.keys().next().value;
    if (firstKey) probeCache.delete(firstKey);
  }
  probeCache.set(inputPath, report);
  return report;
}

export function pickSubtitleTargets(
  report: MediaSubtitleReport,
  options: SubtitleSelectionOptions
): SubtitleTargets {
  const mode = options.mode || "auto";
  if (mode === "off") {
    return { burnTrack: null, ccTrack: null };
  }

  const burnForced = options.burnForced !== false;
  const burnAllDialogue = Boolean(options.burnAllDialogue);
  const ccInM3u8 = options.ccInM3u8 !== false;
  const prefLang = options.preferredLang || "por,pt,pob,pt-br";

  const scoreForBurn = (t: SubtitleTrackInfo): number => {
    let score = computeLangScore(t.language, prefLang);
    if (t.role === "forced_signs") score += 2000;
    if (t.source === "sidecar") score += 120;
    if (t.codec === "ass" || t.codec === "ssa") score += 80; // preserves song/sign styling
    if (!t.isBitmap) score += 40;
    return score;
  };

  let burnTrack: SubtitleTrackInfo | null = null;
  if (mode !== "cc_only") {
    if (options.externalBurnUrl && options.externalBurnUrl.trim()) {
      const url = options.externalBurnUrl.trim();
      const ext = path.extname(url.split("?")[0]).toLowerCase() || ".ass";
      burnTrack = {
        id: `ext-burn:${url}`,
        source: "external",
        codec: ext.slice(1) || "ass",
        isBitmap: false,
        role: "forced_signs",
        isForced: true,
        isCc: false,
        filePath: url,
        label: "Legenda externa (tela)",
      };
    } else {
      const shouldBurnAll = mode === "burn_all" || (mode === "auto" && burnAllDialogue);
      const shouldBurnForced = mode === "burn_forced" || (mode === "auto" && burnForced);

      // CRITICAL RULE: Closed Captions (CC) are NEVER burned onto the screen!
      const burnCandidates = report.tracks.filter((t) => {
        if (t.role === "cc" || t.isCc) return false;
        if (shouldBurnAll) return true;
        if (shouldBurnForced) return t.role === "forced_signs";
        return false;
      });

      if (burnCandidates.length > 0) {
        burnCandidates.sort((a, b) => scoreForBurn(b) - scoreForBurn(a));
        burnTrack = burnCandidates[0];
      }
    }
  }

  let ccTrack: SubtitleTrackInfo | null = null;
  if (ccInM3u8) {
    if (options.externalCcUrl && options.externalCcUrl.trim()) {
      const url = options.externalCcUrl.trim();
      const ext = path.extname(url.split("?")[0]).toLowerCase() || ".vtt";
      ccTrack = {
        id: `ext-cc:${url}`,
        source: "external",
        codec: ext.slice(1) || "vtt",
        isBitmap: false,
        role: "cc",
        isForced: false,
        isCc: true,
        filePath: url,
        label: "Closed Captions (CC Externo)",
      };
    } else {
      // Priority 1: Explicit CC / SDH text track (never burned, always incorporated in .m3u8)
      const explicitCc = report.tracks
        .filter((t) => (t.role === "cc" || t.isCc) && !t.isBitmap)
        .sort((a, b) => computeLangScore(b.language, prefLang) - computeLangScore(a.language, prefLang));

      if (explicitCc.length > 0) {
        ccTrack = explicitCc[0];
      } else {
        // Priority 2: Full dialogue subtitle track that is NOT currently burned on screen
        const dialogueFallback = report.tracks
          .filter((t) => !t.isBitmap && t.role === "dialogue" && (!burnTrack || t.id !== burnTrack.id))
          .sort((a, b) => computeLangScore(b.language, prefLang) - computeLangScore(a.language, prefLang));

        if (dialogueFallback.length > 0) {
          ccTrack = dialogueFallback[0];
        }
      }
    }
  }

  return { burnTrack, ccTrack };
}

function getSubtitleCacheFile(subsDir: string, key: string, ext: string): string {
  if (!fs.existsSync(subsDir)) fs.mkdirSync(subsDir, { recursive: true });
  const hash = crypto.createHash("sha1").update(key).digest("hex").slice(0, 20);
  return path.join(subsDir, `${hash}${ext}`);
}

export function prepareBurnSubtitleFile(
  subsDir: string,
  mediaInput: string,
  isLocal: boolean,
  track: SubtitleTrackInfo | null,
  seekSeconds: number,
  fontSize = 22
): PreparedBurnSubtitle | null {
  if (!track) return null;

  if (track.isBitmap && track.source === "embedded" && track.subIndex !== undefined) {
    return {
      kind: "bitmap",
      subIndex: track.subIndex,
      label: track.label,
    };
  }

  const baseKey = `${mediaInput}|${track.id}|${track.filePath || ""}`;
  const isAssLike = track.codec === "ass" || track.codec === "ssa";
  const targetExt = isAssLike ? ".ass" : ".srt";
  const cachedBasePath = getSubtitleCacheFile(subsDir, baseKey, targetExt);

  if (!fs.existsSync(cachedBasePath) || fs.statSync(cachedBasePath).size < 16) {
    const tmpPath = `${cachedBasePath}.tmp${targetExt}`;
    try {
      if ((track.source === "sidecar" || track.source === "external") && track.filePath) {
        const src = track.filePath;
        const srcIsLocal = !/^https?:\/\//i.test(src);
        if (srcIsLocal && fs.existsSync(src) && path.extname(src).toLowerCase() === targetExt) {
          fs.copyFileSync(src, cachedBasePath);
        } else {
          const res = spawnSync(
            "ffmpeg",
            ["-y", "-hide_banner", "-loglevel", "error", "-i", src, "-c:s", isAssLike ? "ass" : "srt", tmpPath],
            { timeout: 12000 }
          );
          if (res.status === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 16) {
            fs.renameSync(tmpPath, cachedBasePath);
          }
        }
      } else if (track.source === "embedded" && track.subIndex !== undefined) {
        const res = spawnSync(
          "ffmpeg",
          [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            ...(isLocal ? [] : ["-rw_timeout", "8000000"]),
            "-i",
            mediaInput,
            "-map",
            `0:s:${track.subIndex}`,
            "-c:s",
            isAssLike ? "ass" : "srt",
            tmpPath,
          ],
          { timeout: isLocal ? 15000 : 25000 }
        );
        if (res.status === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 16) {
          fs.renameSync(tmpPath, cachedBasePath);
        }
      }
    } catch {
      // ignore extraction error
    } finally {
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
      }
    }
  }

  if (!fs.existsSync(cachedBasePath) || fs.statSync(cachedBasePath).size < 16) {
    return null;
  }

  let finalPath = cachedBasePath;
  if (seekSeconds > 0) {
    const shiftedPath = getSubtitleCacheFile(
      subsDir,
      `${baseKey}|seek=${Math.floor(seekSeconds)}`,
      targetExt
    );
    const tmpShifted = `${shiftedPath}.tmp${targetExt}`;
    try {
      const res = spawnSync(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          String(Math.floor(seekSeconds)),
          "-i",
          cachedBasePath,
          "-c:s",
          isAssLike ? "ass" : "srt",
          tmpShifted,
        ],
        { timeout: 6000 }
      );
      if (res.status === 0 && fs.existsSync(tmpShifted) && fs.statSync(tmpShifted).size > 8) {
        fs.renameSync(tmpShifted, shiftedPath);
        finalPath = shiftedPath;
      }
    } catch {
      // fall back to unshifted if seek yields empty
    } finally {
      if (fs.existsSync(tmpShifted)) {
        try {
          fs.unlinkSync(tmpShifted);
        } catch {}
      }
    }
  }

  return {
    kind: "text",
    filePath: finalPath,
    isAss: isAssLike,
    label: `${track.label} (${Math.max(12, Math.min(48, fontSize))}px)`,
  };
}

function parseVttTimestamp(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  const parts = clean.split(":");
  if (parts.length === 2) {
    const m = parseFloat(parts[0]);
    const s = parseFloat(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) return m * 60 + s;
  } else if (parts.length === 3) {
    const h = parseFloat(parts[0]);
    const m = parseFloat(parts[1]);
    const s = parseFloat(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  }
  return null;
}

export function parseWebVttToCues(vttText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  if (!vttText) return cues;
  const blocks = vttText.replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;
    const timingLine = lines[timingIdx];
    const [startRaw, endRest] = timingLine.split("-->");
    if (!startRaw || !endRest) continue;
    const endRaw = endRest.trim().split(/\s+/)[0];
    const startSec = parseVttTimestamp(startRaw);
    const endSec = parseVttTimestamp(endRaw);
    if (startSec === null || endSec === null || endSec <= startSec) continue;

    const body = lines
      .slice(timingIdx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!body) continue;
    cues.push({ startSec, endSec, text: body });
  }
  return cues;
}

export function extractWebVttCues(
  mediaInput: string,
  isLocal: boolean,
  track: SubtitleTrackInfo | null
): SubtitleCue[] {
  if (!track || track.isBitmap) return [];
  const cacheKey = `${mediaInput}|${track.id}|${track.filePath || ""}`;
  const cached = cuesCache.get(cacheKey);
  if (cached) return cached;

  let cues: SubtitleCue[] = [];
  try {
    if ((track.source === "sidecar" || track.source === "external") && track.filePath) {
      const src = track.filePath;
      const srcIsLocal = !/^https?:\/\//i.test(src);
      if (srcIsLocal && src.toLowerCase().endsWith(".vtt") && fs.existsSync(src)) {
        cues = parseWebVttToCues(fs.readFileSync(src, "utf8"));
      } else {
        const res = spawnSync(
          "ffmpeg",
          ["-v", "error", "-i", src, "-f", "webvtt", "pipe:1"],
          { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024 }
        );
        if (res.status === 0 && res.stdout) {
          cues = parseWebVttToCues(res.stdout);
        }
      }
    } else if (track.source === "embedded" && track.subIndex !== undefined && mediaInput) {
      const res = spawnSync(
        "ffmpeg",
        [
          "-v",
          "error",
          ...(isLocal ? [] : ["-rw_timeout", "8000000"]),
          "-i",
          mediaInput,
          "-map",
          `0:s:${track.subIndex}`,
          "-f",
          "webvtt",
          "pipe:1",
        ],
        {
          encoding: "utf8",
          timeout: isLocal ? 12000 : 20000,
          maxBuffer: 8 * 1024 * 1024,
        }
      );
      if (res.status === 0 && res.stdout) {
        cues = parseWebVttToCues(res.stdout);
      }
    }
  } catch {
    cues = [];
  }

  if (cuesCache.size > 30) {
    const firstKey = cuesCache.keys().next().value;
    if (firstKey) cuesCache.delete(firstKey);
  }
  cuesCache.set(cacheKey, cues);
  return cues;
}

function formatVttTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const sInt = Math.floor(s);
  const ms = Math.round((s - sInt) * 1000);
  const msFix = ms >= 1000 ? 999 : ms;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sInt).padStart(2, "0")}.${String(
    msFix
  ).padStart(3, "0")}`;
}

export function buildSegmentWebVtt(
  cues: SubtitleCue[],
  segStartMediaSec: number,
  segDurationSec: number,
  mpegTsPts90kHz: number
): string {
  const lines: string[] = [
    "WEBVTT",
    `X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:${Math.max(0, Math.round(mpegTsPts90kHz))}`,
    "",
  ];

  const segEndMediaSec = segStartMediaSec + Math.max(0.2, segDurationSec);
  for (const cue of cues) {
    if (cue.endSec <= segStartMediaSec || cue.startSec >= segEndMediaSec) continue;
    const relStart = Math.max(0, cue.startSec - segStartMediaSec);
    const relEnd = Math.min(segDurationSec + 0.5, cue.endSec - segStartMediaSec);
    if (relEnd <= relStart) continue;
    lines.push(`${formatVttTime(relStart)} --> ${formatVttTime(relEnd)}`);
    lines.push(cue.text);
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Fast pure-Node MPEG-TS PES PTS scanner (<0.5ms per segment, cached in RAM).
 * Returns the first 90kHz PTS found in the .ts file.
 */
export function readFirstMpegTsPts90kHz(tsPath: string): number {
  const cached = mpegTsPtsCache.get(tsPath);
  if (cached !== undefined) return cached;

  let pts = 0;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tsPath, "r");
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);

    let offset = 0;
    while (offset < bytesRead && buf[offset] !== 0x47) offset++;

    for (; offset + 188 <= bytesRead; offset += 188) {
      if (buf[offset] !== 0x47) break;
      const pusi = (buf[offset + 1] & 0x40) !== 0;
      if (!pusi) continue;

      const afc = (buf[offset + 3] & 0x30) >> 4;
      let payloadOffset = offset + 4;
      if (afc === 2 || afc === 0) continue; // no payload
      if (afc === 3) {
        const adapLen = buf[offset + 4];
        payloadOffset = offset + 5 + adapLen;
      }
      if (payloadOffset + 14 > offset + 188) continue;

      // PES packet start code 00 00 01
      if (
        buf[payloadOffset] === 0x00 &&
        buf[payloadOffset + 1] === 0x00 &&
        buf[payloadOffset + 2] === 0x01
      ) {
        const streamId = buf[payloadOffset + 3];
        // skip non-PTS system streams (padding/private2/etc)
        if (streamId === 0xbe || streamId === 0xbf || streamId === 0xf0 || streamId === 0xf1 || streamId === 0xff) {
          continue;
        }
        const ptsDtsFlags = (buf[payloadOffset + 7] & 0xc0) >> 6;
        if (ptsDtsFlags >= 2) {
          const b0 = buf[payloadOffset + 9];
          const b1 = buf[payloadOffset + 10];
          const b2 = buf[payloadOffset + 11];
          const b3 = buf[payloadOffset + 12];
          const b4 = buf[payloadOffset + 13];
          const p32_30 = (b0 >> 1) & 0x07;
          const p29_15 = ((b1 << 7) | (b2 >> 1)) & 0x7fff;
          const p14_0 = ((b3 << 7) | (b4 >> 1)) & 0x7fff;
          pts = p32_30 * 1073741824 + p29_15 * 32768 + p14_0;
          break;
        }
      }
    }
  } catch {
    pts = 0;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }

  if (pts > 0) {
    if (mpegTsPtsCache.size > 400) {
      const firstKey = mpegTsPtsCache.keys().next().value;
      if (firstKey) mpegTsPtsCache.delete(firstKey);
    }
    mpegTsPtsCache.set(tsPath, pts);
  }
  return pts;
}
