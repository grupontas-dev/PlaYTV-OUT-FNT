import sys
import json
import subprocess
import re
import os

def probe_chapters_and_info(video_path):
    try:
        cmd = [
            "ffprobe",
            "-v", "quiet",
            "-print_format", "json",
            "-show_format",
            "-show_chapters",
            video_path
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30)
        data = json.loads(res.stdout or "{}")
        duration = float(data.get("format", {}).get("duration", 0) or 0)
        chapters = data.get("chapters", [])
        return duration, chapters
    except Exception as e:
        sys.stderr.write(f"[probe_chapters_and_info] Error: {e}\n")
        return 0.0, []

def get_ffmpeg_smart_detection(video_path):
    duration, chapters = probe_chapters_and_info(video_path)

    intro_start = None
    intro_end = None
    outro_start = None
    outro_end = None
    chapter_breaks = []

    # Check chapters first
    for ch in chapters:
        title = (ch.get("tags", {}).get("title") or ch.get("tags", {}).get("TITLE") or "").lower()
        start = float(ch.get("start_time", 0))
        end = float(ch.get("end_time", 0))

        if any(k in title for k in ["intro", "opening", "op", "abertura", "vinheta"]):
            intro_start = round(start)
            intro_end = round(end)
        elif any(k in title for k in ["credits", "outro", "ending", "ed", "encerramento", "créditos"]):
            outro_start = round(start)
            outro_end = round(end or duration)
        elif any(k in title for k in ["break", "intervalo", "commercial", "bloco", "part", "act"]):
            if start > 20 and (duration == 0 or start < (duration - 30)):
                chapter_breaks.append(round(start))

    # Signal scan via FFmpeg blackdetect + silencedetect
    cmd = [
        "ffmpeg",
        "-skip_frame", "nokey",
        "-i", video_path,
        "-vf", "blackdetect=d=0.08:pix_th=0.10:pic_th=0.98",
        "-af", "silencedetect=noise=-35dB:d=0.20",
        "-f", "null",
        "-"
    ]

    black_intervals = []
    silence_intervals = []

    try:
        proc = subprocess.Popen(cmd, stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, universal_newlines=True)
        curr_silence_start = None

        for line in proc.stderr:
            if "black_start:" in line:
                m_start = re.search(r'black_start:([\d\.]+)', line)
                m_end = re.search(r'black_end:([\d\.]+)', line)
                if m_start and m_end:
                    black_intervals.append({
                        "start": float(m_start.group(1)),
                        "end": float(m_end.group(1))
                    })
            if "silence_start:" in line:
                m_s = re.search(r'silence_start:([\s\d\.\-]+)', line)
                if m_s:
                    curr_silence_start = float(m_s.group(1).strip())
            if "silence_end:" in line:
                m_e = re.search(r'silence_end:([\s\d\.\-]+)', line)
                if m_e:
                    end_val = float(m_e.group(1).strip())
                    start_val = curr_silence_start if curr_silence_start is not None else max(0, end_val - 0.5)
                    silence_intervals.append({
                        "start": start_val,
                        "end": end_val
                    })
                    curr_silence_start = None

        proc.wait(timeout=180)
    except Exception as e:
        sys.stderr.write(f"[FFmpeg Scan Warning] {e}\n")

    # Commercial breaks: correlate black + silence
    cand_breaks = []
    for blk in black_intervals:
        if blk["start"] < 90 or (duration > 180 and blk["start"] > (duration - 90)):
            continue
        has_silence = any(abs(s["start"] - blk["start"]) < 2.0 for s in silence_intervals)
        if has_silence or (blk["end"] - blk["start"] >= 0.25):
            cand_breaks.append(round(blk["start"]))

    cand_breaks.extend(chapter_breaks)
    cand_breaks = sorted(list(set(cand_breaks)))

    # Filter by min distance (180s)
    filtered_breaks = []
    for b in cand_breaks:
        if not filtered_breaks or (b - filtered_breaks[-1] >= 180):
            filtered_breaks.append(b)

    # Intro detection
    if intro_start is None:
        intro_blacks = [b for b in black_intervals if 20 <= b["start"] <= 360]
        if len(intro_blacks) >= 2:
            for i in range(len(intro_blacks) - 1):
                diff = intro_blacks[i+1]["start"] - intro_blacks[i]["start"]
                if 30 <= diff <= 110:
                    intro_start = round(intro_blacks[i]["end"])
                    intro_end = round(intro_blacks[i+1]["start"])
                    break

    # Outro detection
    if outro_start is None and duration > 120:
        window_start = max(duration * 0.82, duration - 360)
        end_blacks = [b for b in black_intervals if window_start <= b["start"] <= (duration - 10)]
        if end_blacks:
            outro_start = round(end_blacks[0]["start"])
            outro_end = round(duration)

    return {
        "duration": duration,
        "breaks": filtered_breaks,
        "introStart": intro_start,
        "introEnd": intro_end,
        "outroStart": outro_start,
        "outroEnd": outro_end
    }

def analyze(video_path):
    try:
        result = get_ffmpeg_smart_detection(video_path)
        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({"error": str(e), "breaks": []}))
        sys.exit(1)

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No video path provided"}))
        sys.exit(1)
    analyze(sys.argv[1])
