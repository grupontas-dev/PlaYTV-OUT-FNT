#!/usr/bin/env python3
"""
FPlayout Python Media & Signal Analyzer
Combines FFprobe + FFmpeg (EBU R128, blackdetect, silencedetect, integrity check, live HLS inspection).
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from typing import Any, Dict, List, Optional


def parse_fps(rate_str: str) -> Optional[float]:
    if not rate_str or rate_str == "0/0":
        return None
    if "/" in rate_str:
        parts = rate_str.split("/", 1)
        try:
            num = float(parts[0])
            den = float(parts[1])
            if den > 0:
                return round(num / den, 3)
        except Exception:
            return None
    try:
        val = float(rate_str)
        return round(val, 3) if val > 0 else None
    except Exception:
        return None


def get_tool_version(cmd_name: str) -> Optional[str]:
    path = shutil.which(cmd_name)
    if not path:
        return None
    try:
        res = subprocess.run(
            [path, "-version"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=5,
        )
        first_line = (res.stdout or res.stderr or "").strip().splitlines()[0]
        return first_line[:160]
    except Exception:
        return path


def cmd_env() -> Dict[str, Any]:
    ffmpeg_ver = get_tool_version("ffmpeg")
    ffprobe_ver = get_tool_version("ffprobe")
    return {
        "available": True,
        "pythonVersion": sys.version.split()[0],
        "ffmpegAvailable": bool(ffmpeg_ver),
        "ffmpegVersion": ffmpeg_ver or "",
        "ffprobeAvailable": bool(ffprobe_ver),
        "ffprobeVersion": ffprobe_ver or "",
    }


def probe_media(target: str) -> Dict[str, Any]:
    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
        target,
    ]
    res = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=35,
    )
    if res.returncode != 0 and not res.stdout.strip():
        raise RuntimeError((res.stderr or "ffprobe failed").strip()[:240])
    return json.loads(res.stdout or "{}")


def analyze_file(target: str, quick: bool = False) -> Dict[str, Any]:
    t0 = time.time()
    is_remote = target.startswith("http://") or target.startswith("https://")

    probe = probe_media(target)
    fmt = probe.get("format", {}) or {}
    streams = probe.get("streams", []) or []
    chapters = probe.get("chapters", []) or []

    duration = float(fmt.get("duration") or 0.0)
    bitrate_bps = int(float(fmt.get("bit_rate") or 0)) if fmt.get("bit_rate") else None
    size_bytes = int(float(fmt.get("size") or 0)) if fmt.get("size") else None
    if size_bytes is None and not is_remote and os.path.exists(target):
        try:
            size_bytes = os.path.getsize(target)
        except Exception:
            size_bytes = None

    video_streams = [s for s in streams if s.get("codec_type") == "video"]
    audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
    sub_streams = [s for s in streams if s.get("codec_type") == "subtitle"]

    v0 = video_streams[0] if video_streams else None
    a0 = audio_streams[0] if audio_streams else None

    width = int(v0.get("width") or 0) if v0 else None
    height = int(v0.get("height") or 0) if v0 else None
    fps = parse_fps(str(v0.get("avg_frame_rate") or v0.get("r_frame_rate") or "")) if v0 else None

    subtitle_langs: List[str] = []
    for sub in sub_streams:
        lang = str((sub.get("tags") or {}).get("language") or "und").strip()
        if lang and lang not in subtitle_langs:
            subtitle_langs.append(lang)

    # Extract chapter cues if embedded
    intro_start: Optional[int] = None
    intro_end: Optional[int] = None
    outro_start: Optional[int] = None
    outro_end: Optional[int] = None
    chapter_breaks: List[int] = []

    for ch in chapters:
        ch_title = str((ch.get("tags") or {}).get("title") or (ch.get("tags") or {}).get("TITLE") or "").lower()
        start_t = float(ch.get("start_time") or 0.0)
        end_t = float(ch.get("end_time") or 0.0)
        if any(k in ch_title for k in ["intro", "opening", "abertura", "vinheta"]):
            intro_start = round(start_t)
            intro_end = round(end_t)
        elif any(k in ch_title for k in ["credits", "outro", "ending", "encerramento", "créditos"]):
            outro_start = round(start_t)
            outro_end = round(end_t or duration)
        elif any(k in ch_title for k in ["break", "intervalo", "commercial", "bloco", "part", "act"]):
            if start_t > 20 and (duration == 0 or start_t < (duration - 30)):
                chapter_breaks.append(round(start_t))

    # Build FFmpeg single-pass EBU R128 + blackdetect + silencedetect scan
    ff_cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-v", "info"]
    if quick or is_remote:
        scan_cap = "180" if is_remote else "300"
        ff_cmd.extend(["-t", scan_cap])
    ff_cmd.extend(["-i", target])

    if v0:
        ff_cmd.extend(["-map", "0:v:0", "-vf", "blackdetect=d=0.15:pix_th=0.10:pic_th=0.98"])
    else:
        ff_cmd.extend(["-vn"])

    if a0:
        ff_cmd.extend(["-map", "0:a:0", "-af", "ebur128=peak=true,silencedetect=noise=-38dB:d=0.60"])
    else:
        ff_cmd.extend(["-an"])

    ff_cmd.extend(["-f", "null", "-"])

    black_intervals: List[Dict[str, float]] = []
    silence_intervals: List[Dict[str, float]] = []
    integrated_lufs: Optional[float] = None
    loudness_range_lu: Optional[float] = None
    true_peak_dbtp: Optional[float] = None
    decode_errors = 0
    error_samples: List[str] = []

    curr_silence_start: Optional[float] = None
    in_ebur_summary = False

    timeout_sec = 90 if (quick or is_remote) else 240
    try:
        proc = subprocess.run(
            ff_cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout_sec,
        )
        stderr_lines = (proc.stderr or "").splitlines()
    except subprocess.TimeoutExpired:
        stderr_lines = []
        decode_errors += 1
        error_samples.append("Tempo limite excedido ao escanear fluxo completo.")

    for line in stderr_lines:
        stripped = line.strip()
        if "black_start:" in line:
            m_s = re.search(r"black_start:([\d\.]+)", line)
            m_e = re.search(r"black_end:([\d\.]+)", line)
            if m_s and m_e:
                black_intervals.append({"start": float(m_s.group(1)), "end": float(m_e.group(1))})
        elif "silence_start:" in line:
            m_s = re.search(r"silence_start:([\s\d\.\-]+)", line)
            if m_s:
                try:
                    curr_silence_start = float(m_s.group(1).strip())
                except Exception:
                    curr_silence_start = None
        elif "silence_end:" in line:
            m_e = re.search(r"silence_end:([\s\d\.\-]+)", line)
            if m_e:
                try:
                    end_v = float(m_e.group(1).strip())
                    start_v = curr_silence_start if curr_silence_start is not None else max(0.0, end_v - 0.6)
                    silence_intervals.append({"start": start_v, "end": end_v})
                except Exception:
                    pass
                curr_silence_start = None

        if "[Parsed_ebur128" in line and "Summary:" in line:
            in_ebur_summary = True
            continue
        if in_ebur_summary:
            m_i = re.match(r"^\s*I:\s*([-\d\.]+)\s*LUFS", stripped)
            if m_i:
                integrated_lufs = float(m_i.group(1))
                continue
            m_lra = re.match(r"^\s*LRA:\s*([-\d\.]+)\s*LU", stripped)
            if m_lra:
                loudness_range_lu = float(m_lra.group(1))
                continue
            m_pk = re.match(r"^\s*Peak:\s*([-\d\.]+)\s*dBFS", stripped)
            if m_pk:
                true_peak_dbtp = float(m_pk.group(1))
                continue

        if re.search(r"\b(corrupt|invalid|error while decoding|non-monotonous DTS|missing picture|concealing)\b", line, re.I):
            decode_errors += 1
            if len(error_samples) < 5:
                error_samples.append(stripped[:160])

    # Breaks & intro/outro heuristics
    cand_breaks: List[int] = []
    for blk in black_intervals:
        if blk["start"] < 90 or (duration > 180 and blk["start"] > (duration - 90)):
            continue
        has_sil = any(abs(s["start"] - blk["start"]) < 2.2 for s in silence_intervals)
        if has_sil or (blk["end"] - blk["start"] >= 0.35):
            cand_breaks.append(round(blk["start"]))
    cand_breaks.extend(chapter_breaks)
    cand_breaks = sorted(list(set(cand_breaks)))

    filtered_breaks: List[int] = []
    for b in cand_breaks:
        if not filtered_breaks or (b - filtered_breaks[-1] >= 180):
            filtered_breaks.append(b)

    if intro_start is None:
        intro_blacks = [b for b in black_intervals if 20 <= b["start"] <= 360]
        for i in range(len(intro_blacks) - 1):
            diff = intro_blacks[i + 1]["start"] - intro_blacks[i]["start"]
            if 30 <= diff <= 110:
                intro_start = round(intro_blacks[i]["end"])
                intro_end = round(intro_blacks[i + 1]["start"])
                break

    if outro_start is None and duration > 120:
        win_start = max(duration * 0.82, duration - 360)
        end_blacks = [b for b in black_intervals if win_start <= b["start"] <= (duration - 10)]
        if end_blacks:
            outro_start = round(end_blacks[0]["start"])
            outro_end = round(duration)

    # Loudness & integrity verdicts
    recommended_gain_db: Optional[float] = None
    ebu_compliant = False
    if integrated_lufs is not None:
        raw_gain = round(-23.0 - integrated_lufs, 2)
        recommended_gain_db = max(-12.0, min(12.0, raw_gain))
        peak_ok = true_peak_dbtp is None or true_peak_dbtp <= -1.0
        ebu_compliant = (-25.0 <= integrated_lufs <= -16.0) and peak_ok

    notes: List[str] = []
    if not v0:
        notes.append("Nenhuma faixa de vídeo detectada")
    if not a0:
        notes.append("Mídia sem trilha de áudio")
    if decode_errors > 0:
        notes.append(f"{decode_errors} ocorrência(s) de erro de decodificação/PTS")
    if len(black_intervals) >= 6:
        notes.append(f"{len(black_intervals)} transições/quadros pretos detectados")
    if len(silence_intervals) >= 6:
        notes.append(f"{len(silence_intervals)} trechos de silêncio detectados")
    if integrated_lufs is not None:
        if integrated_lufs < -28.0:
            notes.append(f"Áudio baixo ({integrated_lufs:.1f} LUFS); ganho sugerido +{abs(recommended_gain_db or 0):.1f} dB")
        elif integrated_lufs > -13.0:
            notes.append(f"Áudio alto ({integrated_lufs:.1f} LUFS); atenuar {recommended_gain_db:.1f} dB")
        elif true_peak_dbtp is not None and true_peak_dbtp > -0.8:
            notes.append(f"True Peak próximo de 0 dBFS ({true_peak_dbtp:.1f} dBTP)")

    if not v0 and not a0:
        integrity_status = "error"
    elif decode_errors > 2 or not v0:
        integrity_status = "error"
    elif decode_errors > 0 or not a0 or (integrated_lufs is not None and not ebu_compliant):
        integrity_status = "warning"
    else:
        integrity_status = "ok"

    return {
        "target": target,
        "analyzedAt": int(time.time() * 1000),
        "analysisDurationMs": round((time.time() - t0) * 1000),
        "quickScan": bool(quick or is_remote),
        "formatName": str(fmt.get("format_name") or ""),
        "durationSeconds": round(duration, 2),
        "sizeBytes": size_bytes,
        "bitrateKbps": round(bitrate_bps / 1000) if bitrate_bps else None,
        "videoCodec": str(v0.get("codec_name") or "") if v0 else None,
        "pixelFormat": str(v0.get("pix_fmt") or "") if v0 else None,
        "width": width,
        "height": height,
        "fps": fps,
        "audioCodec": str(a0.get("codec_name") or "") if a0 else None,
        "audioSampleRate": int(a0.get("sample_rate") or 0) if a0 and a0.get("sample_rate") else None,
        "audioChannels": int(a0.get("channels") or 0) if a0 and a0.get("channels") else None,
        "audioStreamsCount": len(audio_streams),
        "subtitleStreamsCount": len(sub_streams),
        "subtitleLanguages": subtitle_langs,
        "integratedLufs": round(integrated_lufs, 2) if integrated_lufs is not None else None,
        "loudnessRangeLu": round(loudness_range_lu, 2) if loudness_range_lu is not None else None,
        "truePeakDbtp": round(true_peak_dbtp, 2) if true_peak_dbtp is not None else None,
        "ebuR128Compliant": ebu_compliant,
        "recommendedGainDb": recommended_gain_db,
        "blackFrameCount": len(black_intervals),
        "silenceCount": len(silence_intervals),
        "decodeErrors": decode_errors,
        "errorSamples": error_samples,
        "integrityStatus": integrity_status,
        "notes": notes,
        "breaks": filtered_breaks,
        "introStart": intro_start,
        "introEnd": intro_end,
        "outroStart": outro_start,
        "outroEnd": outro_end,
    }


def analyze_live(m3u8_url: str) -> Dict[str, Any]:
    t0 = time.time()
    req = urllib.request.Request(m3u8_url, headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=8) as resp:
        manifest_text = resp.read().decode("utf-8", errors="replace")

    lines = [ln.strip() for ln in manifest_text.splitlines() if ln.strip()]
    extinf_durations: List[float] = []
    start_offset: Optional[float] = None
    target_duration: Optional[int] = None
    media_sequence: Optional[int] = None
    variant_url: Optional[str] = None

    for idx, ln in enumerate(lines):
        if ln.startswith("#EXT-X-START:"):
            m = re.search(r"TIME-OFFSET=([-\d\.]+)", ln)
            if m:
                start_offset = float(m.group(1))
        elif ln.startswith("#EXT-X-TARGETDURATION:"):
            try:
                target_duration = int(float(ln.split(":", 1)[1]))
            except Exception:
                pass
        elif ln.startswith("#EXT-X-MEDIA-SEQUENCE:"):
            try:
                media_sequence = int(float(ln.split(":", 1)[1]))
            except Exception:
                pass
        elif ln.startswith("#EXTINF:"):
            m = re.search(r"^#EXTINF:([\d\.]+)", ln)
            if m:
                extinf_durations.append(float(m.group(1)))
        elif ln.startswith("#EXT-X-STREAM-INF:") and idx + 1 < len(lines):
            nxt = lines[idx + 1]
            if not nxt.startswith("#"):
                variant_url = urllib.parse.urljoin(m3u8_url, nxt)

    if variant_url and not extinf_durations:
        v_req = urllib.request.Request(variant_url, headers={"Cache-Control": "no-cache"})
        with urllib.request.urlopen(v_req, timeout=8) as v_resp:
            v_text = v_resp.read().decode("utf-8", errors="replace")
        for ln in [x.strip() for x in v_text.splitlines() if x.strip()]:
            if ln.startswith("#EXT-X-START:") and start_offset is None:
                m = re.search(r"TIME-OFFSET=([-\d\.]+)", ln)
                if m:
                    start_offset = float(m.group(1))
            elif ln.startswith("#EXT-X-TARGETDURATION:") and target_duration is None:
                try:
                    target_duration = int(float(ln.split(":", 1)[1]))
                except Exception:
                    pass
            elif ln.startswith("#EXT-X-MEDIA-SEQUENCE:") and media_sequence is None:
                try:
                    media_sequence = int(float(ln.split(":", 1)[1]))
                except Exception:
                    pass
            elif ln.startswith("#EXTINF:"):
                m = re.search(r"^#EXTINF:([\d\.]+)", ln)
                if m:
                    extinf_durations.append(float(m.group(1)))

    probe_streams: Dict[str, Any] = {}
    try:
        pr = subprocess.run(
            [
                "ffprobe",
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_streams",
                m3u8_url,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=12,
        )
        p_json = json.loads(pr.stdout or "{}")
        for s in p_json.get("streams", []) or []:
            if s.get("codec_type") == "video" and "videoCodec" not in probe_streams:
                probe_streams["videoCodec"] = s.get("codec_name")
                probe_streams["width"] = s.get("width")
                probe_streams["height"] = s.get("height")
                probe_streams["fps"] = parse_fps(str(s.get("avg_frame_rate") or s.get("r_frame_rate") or ""))
            elif s.get("codec_type") == "audio" and "audioCodec" not in probe_streams:
                probe_streams["audioCodec"] = s.get("codec_name")
                probe_streams["audioSampleRate"] = int(s.get("sample_rate") or 0) if s.get("sample_rate") else None
    except Exception:
        pass

    buffer_window_sec = round(sum(extinf_durations), 2)
    return {
        "url": m3u8_url,
        "checkedAt": int(time.time() * 1000),
        "analysisDurationMs": round((time.time() - t0) * 1000),
        "segmentCount": len(extinf_durations),
        "targetDurationSeconds": target_duration,
        "mediaSequence": media_sequence,
        "bufferWindowSeconds": buffer_window_sec,
        "startTimeOffsetSeconds": start_offset,
        "delay15sReady": buffer_window_sec >= 15.0 and (start_offset is not None and start_offset <= -15.0),
        **probe_streams,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="FPlayout Python Media & Signal Analyzer")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("env", help="Verify Python, FFmpeg and FFprobe environment")

    p_file = sub.add_parser("file", help="Analyze media file or URL")
    p_file.add_argument("target", help="Local path or HTTP URL")
    p_file.add_argument("--quick", action="store_true", help="Cap remote/long file scan")

    p_live = sub.add_parser("live", help="Inspect live HLS .m3u8 stream")
    p_live.add_argument("url", help="Live .m3u8 URL")

    args = parser.parse_args()
    try:
        if args.command == "env":
            out = cmd_env()
        elif args.command == "file":
            out = analyze_file(args.target, quick=args.quick)
        elif args.command == "live":
            out = analyze_live(args.url)
        else:
            out = {"error": "Unknown command"}
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
