/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn } from "child_process";

export interface ScoredBreakCandidate {
  time: number; // timestamp in seconds
  confidence: "high" | "medium";
  score: number; // 0-100
  reason: string;
}

export interface FfmpegDetectionResult {
  success: boolean;
  duration: number; // in seconds
  breaks: number[]; // timestamps in seconds for ad breaks
  breakCandidates?: ScoredBreakCandidate[];
  highConfidenceBreaks?: number[];
  mediumConfidenceBreaks?: number[];
  intro: {
    start?: number;
    end?: number;
    duration?: number;
    confidence: "high" | "medium" | "low" | "none";
    method?: string;
  };
  outro: {
    start?: number;
    end?: number;
    duration?: number;
    confidence: "high" | "medium" | "low" | "none";
    method?: string;
  };
  chaptersFound: number;
  chapters?: Array<{ title: string; start: number; end: number }>;
  blackFramesCount: number;
  silenceIntervalsCount: number;
  detectionDetails: string[];
}

export interface FfmpegDetectOptions {
  mode?: "full" | "breaks" | "intro" | "outro";
  mediaKind?: "movie" | "series";
  minBreakDistanceSeconds?: number;
  blackDurationMin?: number; // default 0.08
  blackPixelTh?: number;     // default 0.10
  silenceDb?: number;        // default -35
  silenceDuration?: number;  // default 0.20
  timeoutMs?: number;        // default 180000 (3 min)
  signal?: AbortSignal;
}

/**
 * Executes ffprobe to read duration, streams, and embedded chapters.
 */
export async function probeMediaInfo(mediaPathOrUrl: string): Promise<{
  duration: number;
  hasAudio: boolean;
  hasVideo: boolean;
  chapters: Array<{ title: string; start: number; end: number }>;
}> {
  return new Promise((resolve) => {
    const args = [
      "-v", "quiet",
      "-print_format", "json",
      "-show_format",
      "-show_streams",
      "-show_chapters",
      mediaPathOrUrl
    ];

    const proc = spawn("ffprobe", args);
    let stdoutData = "";

    proc.stdout.on("data", (chunk) => {
      stdoutData += chunk.toString();
    });

    proc.on("close", () => {
      try {
        const json = JSON.parse(stdoutData || "{}");
        const duration = parseFloat(json.format?.duration || "0") || 0;
        const streams = Array.isArray(json.streams) ? json.streams : [];
        const hasAudio = streams.some((s: any) => s.codec_type === "audio");
        const hasVideo = streams.some((s: any) => s.codec_type === "video");

        const chapters: Array<{ title: string; start: number; end: number }> = [];
        if (Array.isArray(json.chapters)) {
          for (const ch of json.chapters) {
            const start = parseFloat(ch.start_time || "0");
            const end = parseFloat(ch.end_time || "0");
            const title = String(ch.tags?.title || ch.tags?.TITLE || "").trim();
            chapters.push({ title, start, end });
          }
        }

        resolve({ duration, hasAudio, hasVideo, chapters });
      } catch (e) {
        resolve({ duration: 0, hasAudio: false, hasVideo: false, chapters: [] });
      }
    });

    proc.on("error", () => {
      resolve({ duration: 0, hasAudio: false, hasVideo: false, chapters: [] });
    });
  });
}

/**
 * Main restructured FFmpeg analysis engine:
 * 1. Checks embedded chapters for opening/intro, ending/credits, and break markers.
 * 2. Runs blackdetect and silencedetect filters across the video.
 * 3. Pinpoints exact commercial breaks, series intro/vinhetas, and end credits.
 */
export async function runFfmpegDetection(
  mediaPathOrUrl: string,
  options: FfmpegDetectOptions = {}
): Promise<FfmpegDetectionResult> {
  const {
    mediaKind,
    minBreakDistanceSeconds,
    blackDurationMin = 0.08,
    blackPixelTh = 0.10,
    silenceDb = -35,
    silenceDuration = 0.20,
    timeoutMs = 180000,
    signal
  } = options;

  const logs: string[] = [];
  logs.push(`[FFmpeg Engine] Iniciando análise de: ${mediaPathOrUrl}`);

  // 1. Probe basic media metadata and chapters
  const probe = await probeMediaInfo(mediaPathOrUrl);
  logs.push(`[FFmpeg Probe] Duração: ${probe.duration.toFixed(1)}s, Capítulos encontrados: ${probe.chapters.length}`);

  let introStart: number | undefined;
  let introEnd: number | undefined;
  let introConfidence: "high" | "medium" | "low" | "none" = "none";
  let introMethod = "";

  let outroStart: number | undefined;
  let outroEnd: number | undefined;
  let outroConfidence: "high" | "medium" | "low" | "none" = "none";
  let outroMethod = "";

  const chapterBreaks: number[] = [];

  // 2. Scan chapter titles for known broadcast markers
  if (probe.chapters.length > 0) {
    for (let i = 0; i < probe.chapters.length; i++) {
      const ch = probe.chapters[i];
      const titleLower = ch.title.toLowerCase();

      // Check for Intro / Opening keywords
      if (
        titleLower.includes("intro") ||
        titleLower.includes("opening") ||
        titleLower.includes("op") ||
        titleLower.includes("abertura") ||
        titleLower.includes("vinheta")
      ) {
        introStart = Math.round(ch.start);
        introEnd = Math.round(ch.end);
        introConfidence = "high";
        introMethod = `Capítulo embutido: "${ch.title}"`;
        logs.push(`[FFmpeg Chapters] Vinheta de abertura encontrada no capítulo "${ch.title}" (${introStart}s - ${introEnd}s)`);
      }

      // Check for Outro / Credits keywords
      if (
        titleLower.includes("credits") ||
        titleLower.includes("outro") ||
        titleLower.includes("ending") ||
        titleLower.includes("ed") ||
        titleLower.includes("encerramento") ||
        titleLower.includes("créditos")
      ) {
        outroStart = Math.round(ch.start);
        outroEnd = Math.round(ch.end || probe.duration);
        outroConfidence = "high";
        outroMethod = `Capítulo embutido: "${ch.title}"`;
        logs.push(`[FFmpeg Chapters] Créditos de encerramento encontrados no capítulo "${ch.title}" (${outroStart}s - ${outroEnd}s)`);
      }

      // Check for explicit commercial break markers in chapters
      if (
        titleLower.includes("break") ||
        titleLower.includes("intervalo") ||
        titleLower.includes("commercial") ||
        titleLower.includes("bloco") ||
        titleLower.includes("part") ||
        titleLower.includes("act")
      ) {
        if (ch.start > 15 && ch.start < (probe.duration - 30)) {
          chapterBreaks.push(Math.round(ch.start));
        }
      }
    }
  }

  // 3. Run FFmpeg blackdetect + silencedetect filter passes
  interface BlackInterval {
    start: number;
    end: number;
    duration: number;
  }
  interface SilenceInterval {
    start: number;
    end: number;
    duration: number;
  }

  const blackIntervals: BlackInterval[] = [];
  const silenceIntervals: SilenceInterval[] = [];
  const sceneChanges: number[] = [];

  const runSignalScan = async (): Promise<void> => {
    return new Promise((resolve) => {
      // Build filter chain
      const vfFilters = [
        `blackdetect=d=${blackDurationMin}:pix_th=${blackPixelTh}:pic_th=0.98`,
        `scdet=threshold=12`
      ].join(",");

      const afFilters = `silencedetect=noise=${silenceDb}dB:d=${silenceDuration}`;

      const args = [
        "-skip_frame", "nokey",
        "-i", mediaPathOrUrl,
        "-vf", vfFilters,
        "-af", afFilters,
        "-f", "null",
        "-max_muxing_queue_size", "2048",
        "-"
      ];

      const proc = spawn("ffmpeg", args);
      let stderrAccumulator = "";

      const abortHandler = () => {
        try {
          proc.kill("SIGKILL");
        } catch (_) {}
        logs.push("[FFmpeg Filter] Scan cancelado pelo operador.");
        resolve();
      };
      if (signal) {
        if (signal.aborted) {
          abortHandler();
          return;
        }
        signal.addEventListener("abort", abortHandler, { once: true });
      }

      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch (_) {}
        logs.push("[FFmpeg Filter] Scan atingiu limite de tempo configurado.");
        resolve();
      }, timeoutMs);

      let currentSilenceStart: number | null = null;

      proc.stderr.on("data", (chunk) => {
        const text = chunk.toString();
        stderrAccumulator += text;

        const lines = stderrAccumulator.split("\n");
        stderrAccumulator = lines.pop() || ""; // retain last unfinished line

        for (const line of lines) {
          // Parse blackdetect
          // black_start:123.456 black_end:124.567 black_duration:1.111
          if (line.includes("black_start:")) {
            const bStartMatch = line.match(/black_start:([\d\.]+)/);
            const bEndMatch = line.match(/black_end:([\d\.]+)/);
            const bDurMatch = line.match(/black_duration:([\d\.]+)/);
            if (bStartMatch && bEndMatch) {
              const start = parseFloat(bStartMatch[1]);
              const end = parseFloat(bEndMatch[1]);
              const duration = bDurMatch ? parseFloat(bDurMatch[1]) : (end - start);
              blackIntervals.push({ start, end, duration });
            }
          }

          // Parse silencedetect
          // [silencedetect @ ...] silence_start: 123.456
          // [silencedetect @ ...] silence_end: 125.678 | silence_duration: 2.222
          if (line.includes("silence_start:")) {
            const sStartMatch = line.match(/silence_start:([\s\d\.\-]+)/);
            if (sStartMatch) {
              currentSilenceStart = parseFloat(sStartMatch[1].trim());
            }
          }
          if (line.includes("silence_end:")) {
            const sEndMatch = line.match(/silence_end:([\s\d\.\-]+)/);
            const sDurMatch = line.match(/silence_duration:([\s\d\.\-]+)/);
            if (sEndMatch) {
              const end = parseFloat(sEndMatch[1].trim());
              const start = currentSilenceStart !== null ? currentSilenceStart : (end - (sDurMatch ? parseFloat(sDurMatch[1].trim()) : 0.5));
              const duration = sDurMatch ? parseFloat(sDurMatch[1].trim()) : (end - start);
              silenceIntervals.push({ start, end, duration });
              currentSilenceStart = null;
            }
          }

          // Parse scene change
          if (line.includes("lavfi.scd.time:")) {
            const scdMatch = line.match(/lavfi\.scd\.time:([\d\.]+)/);
            if (scdMatch) {
              sceneChanges.push(parseFloat(scdMatch[1]));
            }
          }
        }
      });

      proc.on("close", () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", abortHandler);
        resolve();
      });

      proc.on("error", (err) => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", abortHandler);
        logs.push(`[FFmpeg Filter Error] ${err.message}`);
        resolve();
      });
    });
  };

  // Run the filter scanner
  try {
    await runSignalScan();
  } catch (err: any) {
    logs.push(`[FFmpeg Error] Falha no scan de sinal: ${err.message}`);
  }

  logs.push(`[FFmpeg Results] Detectados ${blackIntervals.length} intervalos de tela preta e ${silenceIntervals.length} momentos de silêncio.`);

  const videoDuration = probe.duration || (blackIntervals.length > 0 ? blackIntervals[blackIntervals.length - 1].end : 0);

  // 4. Hybrid Break Scoring (Chapters + Black Frames + Silence) with Movie vs. Series pacing
  const isMovie = mediaKind ? mediaKind === "movie" : videoDuration >= 3300;
  const effectiveMinGap =
    minBreakDistanceSeconds !== undefined && minBreakDistanceSeconds > 0
      ? minBreakDistanceSeconds
      : isMovie
        ? 720 // 12 min spacing for movies
        : 300; // 5 min spacing for series

  const safeStartSec = isMovie
    ? Math.max(180, videoDuration * 0.08)
    : Math.max(90, introEnd !== undefined ? introEnd + 20 : 90);
  const safeEndSec = isMovie
    ? Math.max(safeStartSec + 60, videoDuration - Math.max(180, videoDuration * 0.08))
    : Math.max(
        safeStartSec + 60,
        outroStart !== undefined ? outroStart - 15 : videoDuration - 90
      );

  const rawScored: ScoredBreakCandidate[] = [];

  // Chapter break markers (boosted to high when confirmed by black fade or silence)
  for (const cb of chapterBreaks) {
    if (cb < safeStartSec || (videoDuration > 240 && cb > safeEndSec)) continue;
    const nearBlack = blackIntervals.some((b) => Math.abs(b.start - cb) <= 3.5);
    const nearSilence = silenceIntervals.some((s) => Math.abs(s.start - cb) <= 3.5 || (cb >= s.start - 1 && cb <= s.end + 1));
    if (nearBlack && nearSilence) {
      rawScored.push({ time: cb, confidence: "high", score: 98, reason: "Capítulo + tela preta + silêncio" });
    } else if (nearBlack || nearSilence) {
      rawScored.push({
        time: cb,
        confidence: "high",
        score: 90,
        reason: nearBlack ? "Capítulo + tela preta" : "Capítulo + silêncio"
      });
    } else {
      rawScored.push({ time: cb, confidence: "medium", score: 65, reason: "Marcador de capítulo" });
    }
  }

  // Black frame fades correlated with audio silence
  for (const blk of blackIntervals) {
    if (blk.start < safeStartSec || (videoDuration > 240 && blk.start > safeEndSec)) {
      continue;
    }
    const hasSilence = silenceIntervals.some(
      (sil) => Math.abs(sil.start - blk.start) <= 2.0 || (blk.start >= sil.start - 0.5 && blk.start <= sil.end + 0.5)
    );
    const t = Math.round(blk.start);
    if (hasSilence && blk.duration >= 0.25) {
      rawScored.push({ time: t, confidence: "high", score: 92, reason: "Tela preta + silêncio" });
    } else if (hasSilence && blk.duration >= 0.12) {
      rawScored.push({ time: t, confidence: "high", score: 82, reason: "Fade curto + silêncio" });
    } else if (!hasSilence && blk.duration >= 0.45) {
      rawScored.push({ time: t, confidence: "medium", score: 55, reason: "Tela preta longa" });
    }
  }

  // Sort by timestamp and cluster within effectiveMinGap keeping the highest-scoring candidate per window
  rawScored.sort((a, b) => a.time - b.time);
  const clustered: ScoredBreakCandidate[] = [];
  for (const cand of rawScored) {
    const last = clustered[clustered.length - 1];
    if (!last || cand.time - last.time >= effectiveMinGap) {
      clustered.push(cand);
    } else if (cand.score > last.score) {
      clustered[clustered.length - 1] = cand;
    }
  }

  const highConfidenceBreaks = clustered.filter((c) => c.confidence === "high").map((c) => c.time);
  const mediumConfidenceBreaks = clustered.filter((c) => c.confidence === "medium").map((c) => c.time);
  const finalBreaks = highConfidenceBreaks.length > 0 ? highConfidenceBreaks : clustered.map((c) => c.time);

  // 5. Detect Series Intro / Vinheta de Abertura (if not found in chapters)
  if (introConfidence !== "high") {
    const introWindowBlacks = blackIntervals.filter(b => b.start >= 20 && b.start <= 360);
    
    if (introWindowBlacks.length >= 2) {
      for (let i = 0; i < introWindowBlacks.length - 1; i++) {
        const b1 = introWindowBlacks[i];
        const b2 = introWindowBlacks[i + 1];
        const diff = b2.start - b1.start;
        if (diff >= 30 && diff <= 110) {
          introStart = Math.round(b1.end || b1.start);
          introEnd = Math.round(b2.start);
          introConfidence = "high";
          introMethod = `Detecção de transição por tela preta e áudio (${Math.round(diff)}s)`;
          logs.push(`[FFmpeg Intro] Vinheta detectada entre ${introStart}s e ${introEnd}s (Duração: ${diff.toFixed(1)}s)`);
          break;
        }
      }
    }

    if (introConfidence === "none" && introWindowBlacks.length === 1) {
      const b = introWindowBlacks[0];
      introStart = Math.round(b.end || b.start);
      introEnd = introStart + 60;
      introConfidence = "medium";
      introMethod = `Ponto de transição do cold open detectado em ${introStart}s`;
    }
  }

  // 6. Detect Créditos de Encerramento (Outro) (if not found in chapters)
  if (outroConfidence !== "high" && videoDuration > 120) {
    const outroWindowStart = Math.max(videoDuration * 0.82, videoDuration - 360);
    const endBlacks = blackIntervals.filter(b => b.start >= outroWindowStart && b.start <= (videoDuration - 10));

    if (endBlacks.length > 0) {
      const cutToCredits = endBlacks[0];
      outroStart = Math.round(cutToCredits.start);
      outroEnd = Math.round(videoDuration);
      outroConfidence = "high";
      outroMethod = `Fade para preto de encerramento detectado em ${outroStart}s`;
      logs.push(`[FFmpeg Outro] Créditos de encerramento detectados em ${outroStart}s até o final (${outroEnd}s)`);
    } else {
      const endSilences = silenceIntervals.filter(s => s.start >= outroWindowStart && s.start <= (videoDuration - 15));
      if (endSilences.length > 0) {
        outroStart = Math.round(endSilences[0].start);
        outroEnd = Math.round(videoDuration);
        outroConfidence = "medium";
        outroMethod = `Corte de áudio/silêncio de encerramento em ${outroStart}s`;
      }
    }
  }

  logs.push(
    `[FFmpeg Hybrid] ${isMovie ? "Filme" : "Série"} · ${highConfidenceBreaks.length} corte(s) de alta confiança · ${mediumConfidenceBreaks.length} sugestão(ões) de média confiança.`
  );

  return {
    success: true,
    duration: videoDuration,
    breaks: finalBreaks,
    breakCandidates: clustered,
    highConfidenceBreaks,
    mediumConfidenceBreaks,
    intro: {
      start: introStart,
      end: introEnd,
      duration: (introStart !== undefined && introEnd !== undefined) ? (introEnd - introStart) : undefined,
      confidence: introConfidence,
      method: introMethod
    },
    outro: {
      start: outroStart,
      end: outroEnd,
      duration: (outroStart !== undefined && outroEnd !== undefined) ? (outroEnd - outroStart) : undefined,
      confidence: outroConfidence,
      method: outroMethod
    },
    chaptersFound: probe.chapters.length,
    chapters: probe.chapters,
    blackFramesCount: blackIntervals.length,
    silenceIntervalsCount: silenceIntervals.length,
    detectionDetails: logs
  };
}
