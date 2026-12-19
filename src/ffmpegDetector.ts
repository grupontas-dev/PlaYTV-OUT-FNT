/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { spawn } from "child_process";

export interface FfmpegDetectionResult {
  success: boolean;
  duration: number; // in seconds
  breaks: number[]; // timestamps in seconds for ad breaks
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
  minBreakDistanceSeconds?: number;
  blackDurationMin?: number; // default 0.08
  blackPixelTh?: number;     // default 0.10
  silenceDb?: number;        // default -35
  silenceDuration?: number;  // default 0.20
  timeoutMs?: number;        // default 180000 (3 min)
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
    minBreakDistanceSeconds = 180, // minimum 3 min between commercial breaks
    blackDurationMin = 0.08,
    blackPixelTh = 0.10,
    silenceDb = -35,
    silenceDuration = 0.20,
    timeoutMs = 180000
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
        resolve();
      });

      proc.on("error", (err) => {
        clearTimeout(timer);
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

  // 4. Correlate Black Frames + Silence for Commercial Breaks
  const candidateBreaks: number[] = [];

  for (const blk of blackIntervals) {
    // Avoid breaks in the initial teaser (first 90s) and final credits (last 90s)
    if (blk.start < 90 || (videoDuration > 180 && blk.start > (videoDuration - 90))) {
      continue;
    }

    // Check if there is audio silence nearby (within 2 seconds)
    const hasSilence = silenceIntervals.some(
      sil => Math.abs(sil.start - blk.start) < 2.0 || (blk.start >= sil.start && blk.start <= sil.end)
    );

    if (hasSilence || blk.duration >= 0.25) {
      candidateBreaks.push(Math.round(blk.start));
    }
  }

  // Also include chapter breaks if found
  for (const cb of chapterBreaks) {
    candidateBreaks.push(cb);
  }

  // Sort and remove duplicates
  candidateBreaks.sort((a, b) => a - b);
  const uniqueCandidateBreaks = Array.from(new Set(candidateBreaks));

  // Filter breaks with minimum spacing distance (e.g. at least 180s / 3 min apart)
  const finalBreaks: number[] = [];
  for (const b of uniqueCandidateBreaks) {
    if (finalBreaks.length === 0) {
      finalBreaks.push(b);
    } else {
      const prev = finalBreaks[finalBreaks.length - 1];
      if (b - prev >= minBreakDistanceSeconds) {
        finalBreaks.push(b);
      }
    }
  }

  // 5. Detect Series Intro / Vinheta de Abertura (if not found in chapters)
  if (introConfidence !== "high") {
    // Look in the first 0..420 seconds (first 7 minutes)
    // Typical series has Cold Open / Teaser (30s to 3m), followed by a 30s-90s Intro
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
      introEnd = introStart + 60; // 60s standard default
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

  return {
    success: true,
    duration: videoDuration,
    breaks: finalBreaks,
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
