#!/usr/bin/env python3
"""
FPlayout Native Python + FFmpeg MPEG-TS Playout Daemon
======================================================
Inspired by ffplayout's architecture:
- Zero raw YUV video or PCM audio frames pass through Node.js!
- One persistent Master FFmpeg encodes continuous HLS (.m3u8) with a 120s direct buffer
  and zero forced start delay.
- Input 0 of Master FFmpeg receives a continuous MPEG-TS byte stream (~1 MB/s) fed by
  native OS threads from:
    1) Active media Feeder FFmpeg (uses stream-copy when codec/res/fps already match!)
    2) Pre-rendered looped MPEG-TS offline slate (<3% CPU when standby)
    3) Preloaded next media Feeder (gapless clip switch!)
- Input 1 of Master FFmpeg receives burned-in HTML overlays read atomically from RAM disk
  (/dev/shm/fplayout_overlay.png) with strict PNG dimension validation and dirty-only reload.
- Controlled via single-line JSON commands on stdin; emits JSON events on stdout.
"""

import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple


SAMPLE_RATE = 48000
CHANNELS = 2
PNG_SIG = b"\x89PNG\r\n\x1a\n"


def emit(event: Dict[str, Any]) -> None:
    try:
        sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def log(msg: str) -> None:
    emit({"type": "log", "message": msg})


def read_png_size(data: bytes) -> Optional[Tuple[int, int]]:
    if not data or len(data) < 24 or data[:8] != PNG_SIG:
        return None
    w, h = struct.unpack(">II", data[16:24])
    if w < 16 or h < 16:
        return None
    return (w, h)


def build_blank_png(width: int, height: int) -> bytes:
    safe_w = max(16, int(width))
    safe_h = max(16, int(height))
    try:
        res = subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-hide_banner",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                f"color=c=0x00000000:s={safe_w}x{safe_h}:d=1,format=rgba",
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "png",
                "pipe:1",
            ],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=6,
        )
        if res.returncode == 0 and read_png_size(res.stdout) == (safe_w, safe_h):
            return res.stdout
    except Exception:
        pass
    return b""


def probe_media_basic(input_path: str, is_local: bool) -> Dict[str, Any]:
    """Quick ffprobe check to determine if stream-copy into MPEG-TS bus is safe."""
    info = {
        "videoCodec": None,
        "pixFmt": None,
        "width": None,
        "height": None,
        "fps": None,
        "audioCodec": None,
        "audioRate": None,
        "hasAudio": False,
    }
    if not input_path:
        return info
    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_streams",
    ]
    if not is_local and re.match(r"^https?://", input_path, re.I):
        cmd += ["-rw_timeout", "4000000"]
    cmd.append(input_path)
    try:
        res = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=6)
        if res.returncode != 0 or not res.stdout:
            return info
        data = json.loads(res.stdout.decode("utf-8", errors="replace"))
        for st in data.get("streams", []):
            ctype = st.get("codec_type")
            if ctype == "video" and not info["videoCodec"]:
                info["videoCodec"] = st.get("codec_name")
                info["pixFmt"] = st.get("pix_fmt")
                info["width"] = st.get("width")
                info["height"] = st.get("height")
                r = st.get("avg_frame_rate") or st.get("r_frame_rate") or "0/1"
                if "/" in r:
                    num, den = r.split("/", 1)
                    if float(den) > 0:
                        info["fps"] = round(float(num) / float(den), 2)
            elif ctype == "audio" and not info["hasAudio"]:
                info["hasAudio"] = True
                info["audioCodec"] = st.get("codec_name")
                try:
                    info["audioRate"] = int(st.get("sample_rate") or 0)
                except Exception:
                    info["audioRate"] = 0
    except Exception:
        pass
    return info


class PlayoutDaemon:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running = True

        # Encoder configuration
        self.width = 1280
        self.height = 720
        self.fps = 30
        self.bitrate_kbps = 4200
        self.audio_kbps = 192
        self.keyint_seconds = 2
        self.hls_list_size = 70
        self.hls_playlist_path = ""
        self.hls_segment_pattern = ""
        self.encoder_pre_args: List[str] = []
        self.encoder_args: List[str] = []
        self.encoder_post_suffix = ",format=yuv420p"
        self.codec_name = "libx264"
        self.use_overlay = True
        self.overlay_path = "/dev/shm/fplayout_overlay.png"
        self.overlay_width = 1280
        self.overlay_height = 720
        self.slate_image_path: Optional[str] = None
        self.cache_dir = os.path.join(tempfile.gettempdir(), "fplayout_py_cache")

        # Runtime state
        self.master_proc: Optional[subprocess.Popen] = None
        self.master_gen = 0
        self.active_feeder: Optional[subprocess.Popen] = None
        self.active_feeder_mode = "slate"  # "slate" | "copy" | "transcode" | "obs"
        self.active_source_key = ""
        self.active_title = "Fora do Ar"
        self.active_is_offline = True
        self.active_media_cfg: Optional[Dict[str, Any]] = None

        self.standby_cfg: Optional[Dict[str, Any]] = None
        self.slate_ts_path = ""
        self.slate_ts_bytes = b""
        self.blank_overlay_png = b""
        self.cached_overlay_png = b""
        self.cached_overlay_mtime = 0.0
        self.overlay_updates = 0

        # Telemetry
        self.stats = {
            "fps": "0",
            "bitrate": "0kbits/s",
            "speed": "0x",
            "lastError": None,
            "feederMode": "slate",
            "feederRestarts": 0,
            "overlayUpdates": 0,
            "bytesPushed": 0,
            "masterPid": None,
            "masterRunning": False,
        }

        self.feeder_thread: Optional[threading.Thread] = None
        self.overlay_thread: Optional[threading.Thread] = None
        self.stderr_thread: Optional[threading.Thread] = None
        self.status_thread = threading.Thread(target=self._status_loop, daemon=True)
        self.status_thread.start()

        self.feeder_wake = threading.Event()

    def _status_loop(self) -> None:
        while self.running:
            time.sleep(1.5)
            with self.lock:
                mp = self.master_proc
                running = mp is not None and mp.poll() is None
                payload = dict(self.stats)
                payload["masterRunning"] = running
                payload["masterPid"] = mp.pid if running and mp else None
                payload["feederMode"] = self.active_feeder_mode
                payload["overlayUpdates"] = self.overlay_updates
                payload["activeTitle"] = self.active_title
                payload["activeSourceKey"] = self.active_source_key
            emit({"type": "status", **payload})

    def _ensure_cache_dir(self) -> None:
        try:
            os.makedirs(self.cache_dir, exist_ok=True)
        except Exception:
            pass

    def _build_slate_ts(self) -> None:
        """Pre-render a lightweight 2-second looped H.264/AAC MPEG-TS offline slate."""
        self._ensure_cache_dir()
        safe_tag = "default"
        if self.slate_image_path and os.path.exists(self.slate_image_path):
            try:
                st = os.stat(self.slate_image_path)
                safe_tag = f"img_{int(st.st_mtime)}_{st.st_size}"
            except Exception:
                safe_tag = "img"
        out_path = os.path.join(
            self.cache_dir,
            f"slate_v2_{self.width}x{self.height}_{self.fps}_{safe_tag}.ts",
        )
        if not os.path.exists(out_path) or os.path.getsize(out_path) < 4096:
            cmd = [
                "ffmpeg",
                "-nostdin",
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
            ]
            if self.slate_image_path and os.path.exists(self.slate_image_path):
                cmd += ["-loop", "1", "-framerate", str(self.fps), "-i", self.slate_image_path]
            else:
                cmd += [
                    "-f",
                    "lavfi",
                    "-i",
                    f"color=c=0x0A0C10:s={self.width}x{self.height}:r={self.fps}",
                ]
            cmd += [
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=channel_layout=stereo:sample_rate={SAMPLE_RATE}",
                "-t",
                "2",
                "-vf",
                f"scale={self.width}:{self.height}:force_original_aspect_ratio=decrease:flags=lanczos,"
                f"pad={self.width}:{self.height}:(ow-iw)/2:(oh-ih)/2:color=0x0A0C10,"
                f"setsar=1,fps={self.fps},format=yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "14",
                "-tune",
                "stillimage",
                "-profile:v",
                "high",
                "-g",
                str(self.fps),
                "-keyint_min",
                str(self.fps),
                "-x264-params",
                "aq-mode=2:aq-strength=1.0:deblock=0,0",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                str(CHANNELS),
                "-mpegts_flags",
                "resend_headers",
                "-f",
                "mpegts",
                out_path,
            ]
            try:
                subprocess.run(
                    cmd,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=15,
                    check=False,
                )
            except Exception as exc:
                log(f"Aviso ao gerar slate TS: {exc}")

        if os.path.exists(out_path) and os.path.getsize(out_path) >= 1024:
            self.slate_ts_path = out_path
            try:
                with open(out_path, "rb") as f:
                    self.slate_ts_bytes = f.read()
            except Exception:
                self.slate_ts_bytes = b""

    def _stop_feeder_proc(self) -> None:
        proc = self.active_feeder
        self.active_feeder = None
        if proc is not None:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=1.5)
            except Exception:
                pass

    def _stop_master(self) -> None:
        self._stop_feeder_proc()
        proc = self.master_proc
        self.master_proc = None
        self.master_gen += 1
        if proc is not None:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=1.5)
            except Exception:
                pass

    def _refresh_overlay_cache(self) -> bytes:
        path = self.overlay_path
        if path and os.path.exists(path):
            try:
                st = os.stat(path)
                if st.st_mtime != self.cached_overlay_mtime or not self.cached_overlay_png:
                    with open(path, "rb") as f:
                        raw = f.read()
                    size = read_png_size(raw)
                    if size == (self.overlay_width, self.overlay_height):
                        self.cached_overlay_png = raw
                        self.cached_overlay_mtime = st.st_mtime
                        self.overlay_updates += 1
            except Exception:
                pass
        if self.cached_overlay_png:
            return self.cached_overlay_png
        return self.blank_overlay_png

    def _overlay_writer_loop(self, proc: subprocess.Popen, pipe_fd: int, my_gen: int, pipe_fps: int) -> None:
        interval = 1.0 / max(1, pipe_fps)
        try:
            with os.fdopen(pipe_fd, "wb", buffering=0) as out_f:
                while self.running and self.master_gen == my_gen and proc.poll() is None:
                    t0 = time.monotonic()
                    frame = self._refresh_overlay_cache()
                    if frame:
                        try:
                            out_f.write(frame)
                        except (BrokenPipeError, OSError):
                            break
                    elapsed = time.monotonic() - t0
                    sleep_s = interval - elapsed
                    if sleep_s > 0.005:
                        time.sleep(sleep_s)
        except Exception:
            pass

    def _overlay_http_server_loop(
        self, proc_ref: Dict[str, Optional[subprocess.Popen]], srv_sock: socket.socket, my_gen: int, pipe_fps: int
    ) -> None:
        """Windows-safe live overlay stream via loopback HTTP/1.0 image2pipe (no pass_fds, no tcp:// quirks)."""
        interval = 1.0 / max(1, pipe_fps)
        try:
            srv_sock.settimeout(1.0)
            while self.running and self.master_gen == my_gen:
                p = proc_ref.get("proc")
                if p is not None and p.poll() is not None:
                    break
                try:
                    conn, _ = srv_sock.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break

                try:
                    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    conn.settimeout(3.0)
                    req_buf = b""
                    while b"\r\n\r\n" not in req_buf and len(req_buf) < 8192:
                        chunk = conn.recv(1024)
                        if not chunk:
                            break
                        req_buf += chunk
                    # Use blocking writes so brief FFmpeg stalls never kill the overlay stream
                    conn.settimeout(None)
                    conn.sendall(
                        b"HTTP/1.0 200 OK\r\n"
                        b"Content-Type: image/png\r\n"
                        b"Cache-Control: no-cache, no-store\r\n"
                        b"Connection: close\r\n\r\n"
                    )
                    prime = self._refresh_overlay_cache()
                    if prime:
                        conn.sendall(prime)
                    while self.running and self.master_gen == my_gen:
                        cur_p = proc_ref.get("proc")
                        if cur_p is not None and cur_p.poll() is not None:
                            break
                        t0 = time.monotonic()
                        frame = self._refresh_overlay_cache()
                        if frame:
                            try:
                                conn.sendall(frame)
                            except (BrokenPipeError, ConnectionError, OSError):
                                break
                        elapsed = time.monotonic() - t0
                        sleep_s = interval - elapsed
                        if sleep_s > 0.005:
                            time.sleep(sleep_s)
                except Exception:
                    pass
                finally:
                    try:
                        conn.close()
                    except Exception:
                        pass
        finally:
            try:
                srv_sock.close()
            except Exception:
                pass

    def _master_stderr_loop(self, proc: subprocess.Popen, my_gen: int) -> None:
        tail: List[str] = []
        try:
            assert proc.stderr is not None
            for raw_line in iter(proc.stderr.readline, b""):
                if not self.running or self.master_gen != my_gen:
                    break
                text = raw_line.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                m_fps = re.search(r"fps=\s*([\d.]+)", text)
                m_br = re.search(r"bitrate=\s*([^\s]+)", text)
                m_sp = re.search(r"speed=\s*([^\s]+)", text)
                if m_fps or m_br or m_sp:
                    with self.lock:
                        if m_fps:
                            self.stats["fps"] = m_fps.group(1)
                        if m_br:
                            self.stats["bitrate"] = m_br.group(1)
                        if m_sp:
                            self.stats["speed"] = m_sp.group(1)
                    continue
                if "Guessed Channel Layout" in text or "not enough frames" in text:
                    continue
                tail.append(text)
                if len(tail) > 10:
                    tail.pop(0)
                if re.search(r"error|failed|cannot|invalid|unsupported", text, re.I):
                    with self.lock:
                        self.stats["lastError"] = text[:220]
        except Exception:
            pass
        code = proc.poll()
        if self.running and self.master_gen == my_gen and code is not None:
            emit(
                {
                    "type": "master_closed",
                    "code": code,
                    "stderr": " | ".join(tail[-3:])[:240],
                }
            )

    def _build_feeder_cmd(self, cfg: Dict[str, Any]) -> Tuple[List[str], str]:
        inp = str(cfg.get("input") or "")
        is_local = bool(cfg.get("isLocal", False))
        seek = max(0.0, float(cfg.get("seekSeconds") or 0.0))
        audio_idx = int(cfg.get("audioPreferredIndex") or 0)
        burn_sub = str(cfg.get("burnSubtitleFilter") or "").strip()
        aspect_parts = list(cfg.get("aspectChainParts") or [])
        has_audio = bool(cfg.get("hasAudio", True))
        audio_unknown = bool(cfg.get("audioUnknown", False))

        probe = probe_media_basic(inp, is_local) if not burn_sub else {"videoCodec": None}
        fps_match = probe.get("fps") is not None and abs(float(probe["fps"]) - self.fps) <= 0.6
        can_stream_copy = (
            not burn_sub
            and probe.get("videoCodec") == "h264"
            and probe.get("pixFmt") == "yuv420p"
            and probe.get("width") == self.width
            and probe.get("height") == self.height
            and fps_match
            and probe.get("audioCodec") == "aac"
            and probe.get("audioRate") == SAMPLE_RATE
        )

        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-nostdin",
            "-re",
            "-fflags",
            "+genpts+discardcorrupt",
        ]
        if seek > 0:
            cmd += ["-ss", f"{seek:.3f}"]
        if not is_local and re.match(r"^https?://", inp, re.I):
            cmd += ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "4"]
        cmd += ["-i", inp]

        if can_stream_copy:
            cmd += [
                "-map",
                "0:v:0",
                "-map",
                f"0:a:{audio_idx}?",
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-bsf:v",
                "h264_mp4toannexb",
                "-mpegts_flags",
                "resend_headers",
                "-f",
                "mpegts",
                "pipe:1",
            ]
            return cmd, "copy"

        vf_parts = []
        if aspect_parts:
            vf_parts.extend(aspect_parts)
        else:
            vf_parts.append(
                f"scale={self.width}:{self.height}:force_original_aspect_ratio=decrease,"
                f"pad={self.width}:{self.height}:(ow-iw)/2:(oh-ih)/2:color=0x0A0C10,setsar=1"
            )
        vf_parts.append(f"fps={self.fps}")
        if burn_sub:
            vf_parts.append(burn_sub)
        vf_parts.append("format=yuv420p")

        if has_audio or audio_unknown:
            amap = "0:a:0?" if audio_unknown else f"0:a:{audio_idx}?"
            cmd += [
                "-map",
                "0:v:0",
                "-map",
                amap,
                "-vf",
                ",".join(vf_parts),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-g",
                str(self.fps),
                "-crf",
                "16",
                "-maxrate",
                "16000k",
                "-bufsize",
                "16000k",
                "-x264-params",
                "deblock=0,0:aq-mode=1:aq-strength=0.8",
                "-c:a",
                "aac",
                "-b:a",
                f"{self.audio_kbps}k",
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                str(CHANNELS),
                "-af",
                "aresample=async=1000:first_pts=0",
                "-mpegts_flags",
                "resend_headers",
                "-f",
                "mpegts",
                "pipe:1",
            ]
        else:
            cmd += [
                "-f",
                "lavfi",
                "-i",
                f"anullsrc=channel_layout=stereo:sample_rate={SAMPLE_RATE}",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-shortest",
                "-vf",
                ",".join(vf_parts),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-g",
                str(self.fps),
                "-b:v",
                f"{min(8000, max(2500, self.bitrate_kbps + 800))}k",
                "-c:a",
                "aac",
                "-b:a",
                f"{self.audio_kbps}k",
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                str(CHANNELS),
                "-mpegts_flags",
                "resend_headers",
                "-f",
                "mpegts",
                "pipe:1",
            ]
        return cmd, "transcode"

    def _feeder_loop(self, proc: subprocess.Popen, my_gen: int) -> None:
        """Continuously feeds MPEG-TS bytes into Master FFmpeg stdin in native OS thread."""
        assert proc.stdin is not None
        master_in = proc.stdin
        chunk_size = 188 * 64  # Aligned MPEG-TS packets (~12 KB)
        slate_interval = 2.0

        while self.running and self.master_gen == my_gen and proc.poll() is None:
            with self.lock:
                offline = self.active_is_offline
                media_cfg = dict(self.active_media_cfg) if self.active_media_cfg else None
                src_key = self.active_source_key

            if offline or not media_cfg:
                self.active_feeder_mode = "slate"
                data = self.slate_ts_bytes
                if data:
                    offset = 0
                    t_start = time.monotonic()
                    while (
                        offset < len(data)
                        and self.running
                        and self.master_gen == my_gen
                        and proc.poll() is None
                        and not self.feeder_wake.is_set()
                    ):
                        piece = data[offset : offset + chunk_size]
                        try:
                            master_in.write(piece)
                            master_in.flush()
                            with self.lock:
                                self.stats["bytesPushed"] += len(piece)
                        except (BrokenPipeError, OSError):
                            return
                        offset += len(piece)
                        # Pace 2s slate smoothly over real time so CPU stays <3%
                        expected = t_start + (offset / max(1, len(data))) * slate_interval
                        wait_s = expected - time.monotonic()
                        if wait_s > 0.01:
                            self.feeder_wake.wait(timeout=wait_s)
                    self.feeder_wake.clear()
                else:
                    self.feeder_wake.wait(timeout=0.5)
                    self.feeder_wake.clear()
                continue

            # Launch active media feeder (stream-copy when compatible, else ultrafast normalize)
            self.feeder_wake.clear()
            cmd, mode = self._build_feeder_cmd(media_cfg)
            self.active_feeder_mode = mode
            log(f"Feeder iniciado ({mode}): {media_cfg.get('title', 'mídia')}")
            try:
                feeder = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                )
            except Exception as exc:
                log(f"Erro ao iniciar feeder: {exc}")
                with self.lock:
                    self.active_is_offline = True
                    self.stats["lastError"] = str(exc)[:200]
                emit({"type": "eof", "sourceKey": src_key, "code": -1, "error": str(exc)})
                continue

            self.active_feeder = feeder
            assert feeder.stdout is not None
            had_bytes = False
            interrupted = False

            while self.running and self.master_gen == my_gen and proc.poll() is None:
                if self.feeder_wake.is_set():
                    interrupted = True
                    self.feeder_wake.clear()
                    break
                buf = feeder.stdout.read(chunk_size)
                if not buf:
                    break
                had_bytes = True
                try:
                    master_in.write(buf)
                    master_in.flush()
                    with self.lock:
                        self.stats["bytesPushed"] += len(buf)
                except (BrokenPipeError, OSError):
                    interrupted = True
                    break

            try:
                feeder.kill()
            except Exception:
                pass
            code = feeder.poll()
            if self.active_feeder is feeder:
                self.active_feeder = None

            if not interrupted and self.running and self.master_gen == my_gen:
                if not had_bytes:
                    with self.lock:
                        self.stats["feederRestarts"] += 1
                with self.lock:
                    if self.standby_cfg and self.active_source_key == src_key:
                        self.active_media_cfg = self.standby_cfg
                        self.active_source_key = str(self.standby_cfg.get("sourceKey") or "")
                        self.active_title = str(self.standby_cfg.get("title") or "Programa")
                        self.standby_cfg = None
                        self.active_is_offline = False
                    elif self.active_source_key == src_key:
                        self.active_is_offline = True
                emit({"type": "eof", "sourceKey": src_key, "code": code})

    def start_master(self, cfg: Dict[str, Any]) -> None:
        with self.lock:
            self._stop_master()
            self.width = int(cfg.get("width") or 1280)
            self.height = int(cfg.get("height") or 720)
            self.fps = max(1, min(60, int(cfg.get("fps") or 30)))
            self.bitrate_kbps = int(cfg.get("bitrateKbps") or 4200)
            self.audio_kbps = int(cfg.get("audioKbps") or 192)
            self.keyint_seconds = max(1, min(4, int(cfg.get("keyintSeconds") or 2)))
            self.hls_list_size = max(45, int(cfg.get("hlsListSize") or 70))
            self.hls_playlist_path = str(cfg.get("hlsPlaylistPath") or "")
            self.hls_segment_pattern = str(cfg.get("hlsSegmentPattern") or "")
            self.encoder_pre_args = list(cfg.get("encoderPreInputArgs") or [])
            self.encoder_args = list(cfg.get("encoderArgs") or [])
            self.encoder_post_suffix = str(cfg.get("encoderPostFilterSuffix") or ",format=yuv420p")
            self.codec_name = str(cfg.get("codecName") or "libx264")
            self.use_overlay = bool(cfg.get("useOverlayPipe", True))
            self.overlay_path = str(cfg.get("overlayPath") or "/dev/shm/fplayout_overlay.png")
            self.overlay_width = int(cfg.get("overlayWidth") or self.width)
            self.overlay_height = int(cfg.get("overlayHeight") or self.height)
            self.slate_image_path = cfg.get("slateImagePath") or None
            if cfg.get("cacheDir"):
                self.cache_dir = str(cfg["cacheDir"])
            self.cached_overlay_png = b""
            self.cached_overlay_mtime = 0.0
            self.stats["lastError"] = None
            my_gen = self.master_gen

        self._build_slate_ts()
        if self.use_overlay:
            self.blank_overlay_png = build_blank_png(self.overlay_width, self.overlay_height)

        seg_time = max(2, min(4, self.keyint_seconds))
        overlay_pipe_fps = 6 if (self.codec_name == "libx264" and self.width >= 1920) else 10

        is_windows = os.name == "nt"
        read_fd = write_fd = -1
        overlay_srv_sock: Optional[socket.socket] = None
        overlay_proc_ref: Dict[str, Optional[subprocess.Popen]] = {"proc": None}
        overlay_input_url = ""
        pass_fds: Tuple[int, ...] = ()

        if self.use_overlay:
            if is_windows:
                overlay_srv_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                overlay_srv_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                overlay_srv_sock.bind(("127.0.0.1", 0))
                overlay_srv_sock.listen(4)
                overlay_port = overlay_srv_sock.getsockname()[1]
                overlay_input_url = f"http://127.0.0.1:{overlay_port}/overlay.png"
                # Start loopback HTTP server BEFORE spawning FFmpeg so there is zero connect race
                self.overlay_thread = threading.Thread(
                    target=self._overlay_http_server_loop,
                    args=(overlay_proc_ref, overlay_srv_sock, my_gen, overlay_pipe_fps),
                    daemon=True,
                )
                self.overlay_thread.start()
            else:
                read_fd, write_fd = os.pipe()
                pass_fds = (read_fd,)
                overlay_input_url = f"pipe:{read_fd}"

        args = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "warning",
            "-stats",
            "-nostdin",
            *self.encoder_pre_args,
            "-thread_queue_size",
            "512",
            "-fflags",
            "+genpts+discardcorrupt",
            "-f",
            "mpegts",
            "-i",
            "pipe:0",
        ]

        if self.use_overlay:
            args += [
                "-probesize",
                "4096" if is_windows else "32",
                "-analyzeduration",
                "0",
                "-thread_queue_size",
                "64" if is_windows else "32",
                "-f",
                "image2pipe",
                "-vcodec",
                "png",
                "-r",
                str(overlay_pipe_fps),
                "-i",
                overlay_input_url,
            ]
            needs_scale = self.overlay_width != self.width or self.overlay_height != self.height
            if needs_scale:
                chain = (
                    f"[1:v]scale={self.width}:{self.height}:flags=bilinear,format=rgba[ov];"
                    f"[0:v][ov]overlay=0:0:shortest=0:format=yuv420:eval=init{self.encoder_post_suffix}[vout]"
                )
            else:
                chain = (
                    f"[0:v][1:v]overlay=0:0:shortest=0:format=yuv420:eval=init{self.encoder_post_suffix}[vout]"
                )
            args += ["-filter_complex", chain, "-map", "[vout]", "-map", "0:a:0"]
        else:
            args += ["-map", "0:v:0", "-map", "0:a:0"]
            vf = self.encoder_post_suffix.lstrip(",")
            if vf:
                args += ["-vf", vf]

        args += [
            "-vsync",
            "cfr",
            *self.encoder_args,
            "-c:a",
            "aac",
            "-b:a",
            f"{self.audio_kbps}k",
            "-ar",
            str(SAMPLE_RATE),
            "-ac",
            str(CHANNELS),
            "-flush_packets",
            "1",
            "-f",
            "hls",
            "-hls_time",
            str(seg_time),
            "-hls_list_size",
            str(self.hls_list_size),
            "-hls_delete_threshold",
            "12",
            "-hls_flags",
            "delete_segments+independent_segments+program_date_time+omit_endlist",
            "-hls_segment_filename",
            self.hls_segment_pattern,
            self.hls_playlist_path,
        ]

        popen_kwargs: Dict[str, Any] = {
            "stdin": subprocess.PIPE,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.PIPE,
        }
        if not is_windows and pass_fds:
            popen_kwargs["pass_fds"] = pass_fds

        try:
            proc = subprocess.Popen(args, **popen_kwargs)
        except Exception as exc:
            if read_fd >= 0:
                os.close(read_fd)
            if write_fd >= 0:
                os.close(write_fd)
            if overlay_srv_sock is not None:
                try:
                    overlay_srv_sock.close()
                except Exception:
                    pass
            emit({"type": "error", "message": f"Falha ao iniciar Master FFmpeg: {exc}"})
            return

        if read_fd >= 0:
            os.close(read_fd)

        # Prime POSIX overlay pipe immediately so FFmpeg opens input without waiting
        if self.use_overlay and not is_windows and write_fd >= 0:
            prime = self._refresh_overlay_cache()
            if prime:
                try:
                    os.write(write_fd, prime)
                except Exception:
                    pass

        with self.lock:
            self.master_proc = proc
        overlay_proc_ref["proc"] = proc

        self.feeder_wake.clear()
        self.feeder_thread = threading.Thread(target=self._feeder_loop, args=(proc, my_gen), daemon=True)
        self.feeder_thread.start()

        if self.use_overlay and not is_windows and write_fd >= 0:
            self.overlay_thread = threading.Thread(
                target=self._overlay_writer_loop,
                args=(proc, write_fd, my_gen, overlay_pipe_fps),
                daemon=True,
            )
            self.overlay_thread.start()

        self.stderr_thread = threading.Thread(target=self._master_stderr_loop, args=(proc, my_gen), daemon=True)
        self.stderr_thread.start()
        log(
            f"Master FFmpeg Python iniciado ({self.width}x{self.height}@{self.fps}fps, "
            f"buffer={self.hls_list_size}x{seg_time}s, overlay={'ON' if self.use_overlay else 'OFF'})"
        )
        emit({"type": "started", "pid": proc.pid})

    def handle_command(self, cmd: Dict[str, Any]) -> None:
        action = cmd.get("cmd")
        if action == "ping":
            emit({"type": "pong", "ts": int(time.time() * 1000)})
        elif action == "configure":
            self.start_master(cmd)
        elif action == "play_media":
            with self.lock:
                self.active_media_cfg = cmd
                self.active_source_key = str(cmd.get("sourceKey") or "")
                self.active_title = str(cmd.get("title") or "Programa")
                self.active_is_offline = False
                self._stop_feeder_proc()
            self.feeder_wake.set()
        elif action == "preload_next":
            with self.lock:
                self.standby_cfg = cmd
        elif action == "clear_preload":
            with self.lock:
                self.standby_cfg = None
        elif action == "set_offline":
            with self.lock:
                self.active_is_offline = True
                self.active_media_cfg = None
                self.active_source_key = ""
                self.active_title = "Fora do Ar"
                self._stop_feeder_proc()
            self.feeder_wake.set()
        elif action == "set_overlay_path":
            with self.lock:
                if cmd.get("overlayPath"):
                    self.overlay_path = str(cmd["overlayPath"])
                if cmd.get("overlayWidth"):
                    self.overlay_width = int(cmd["overlayWidth"])
                if cmd.get("overlayHeight"):
                    self.overlay_height = int(cmd["overlayHeight"])
                self.cached_overlay_mtime = 0.0
        elif action == "stop":
            self.running = False
            with self.lock:
                self._stop_master()
            self.feeder_wake.set()

    def serve(self) -> None:
        emit({"type": "ready", "pythonVersion": sys.version.split()[0]})
        for line in sys.stdin:
            if not self.running:
                break
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
                self.handle_command(cmd)
            except Exception as exc:
                emit({"type": "error", "message": f"Comando inválido: {exc}"})
        with self.lock:
            self._stop_master()


def main() -> None:
    daemon = PlayoutDaemon()

    def _handle_term(_sig: int, _frame: Any) -> None:
        daemon.handle_command({"cmd": "stop"})
        sys.exit(0)

    signal.signal(signal.SIGTERM, _handle_term)
    signal.signal(signal.SIGINT, _handle_term)
    daemon.serve()


if __name__ == "__main__":
    main()
