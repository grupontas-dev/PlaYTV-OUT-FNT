/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Play,
  Pause,
  SkipForward,
  RotateCcw,
  RotateCw,
  Copy,
  Check,
  Radio,
  Square,
  AlertOctagon,
  ExternalLink,
  Tv,
  Zap,
  Sliders,
  History,
  Eye,
  EyeOff,
  RefreshCw,
  RadioReceiver
} from "lucide-react";
import {
  NowPlayingState,
  PlayoutLog,
  Content,
  PlaylistScheduleItem,
  Series,
  EncoderConfigSnapshot,
  EncoderHardwareOption
} from "../types.js";
import LiveHlsPlayer, { LiveHlsPlayerHandle } from "./LiveHlsPlayer.js";
import EncoderSettingsPanel from "./EncoderSettingsPanel.js";

interface DvrMarker {
  id: string;
  kind: "program" | "break" | "obs_live";
  title: string;
  timestamp: number;
  isoDate: string;
  durationSeconds?: number;
}

interface BurnedOverlaySummary {
  id: string;
  name: string;
  kind: "lottie" | "media" | "video";
  trigger: string;
}

interface CalloutOverlaySummary {
  id: string;
  name: string;
  kind: "lottie" | "media";
  trigger: string;
  baked: boolean;
  durationSeconds: number;
  triggered: boolean;
}

interface LiveStatusResponse {
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  generation?: number;
  lastRestartDurationMs?: number;
  lastRestartAt?: number | null;
  encoder?: EncoderConfigSnapshot;
  hardwareOptions?: EncoderHardwareOption[];
  overlaysBurnedIn?: boolean;
  bitrateKbps?: number;
  fpsTarget?: 24 | 30 | 60;
  compositor?: {
    available: boolean;
    active: boolean;
    mode: "chromium" | "fallback";
    width: number;
    height: number;
    targetFps: number;
    actualFps: number;
    frameBytes: number;
    lastError: string | null;
  };
  burnedOverlays?: BurnedOverlaySummary[];
  calloutOverlays?: CalloutOverlaySummary[];
  dvrWindowSeconds?: number;
  dvrMarkers?: DvrMarker[];
  broadcast: {
    active: boolean;
    programMode?: "auto" | "playout" | "obs_live";
    activeSource?: "playout" | "obs_live";
    preset: "360p" | "480p" | "720p" | "1080p" | "custom";
    width?: number;
    height?: number;
    hlsReady: boolean;
    startedAt: number | null;
    uptimeSeconds: number;
    currentTitle: string;
    fps: string;
    bitrate: string;
    speed: string;
    activeCodec?: string;
    lastError: string | null;
  };
  ingest?: {
    enabled: boolean;
    listening: boolean;
    port: number;
    serverUrl: string;
    streamKey: string;
    autoTakeover: boolean;
    connected: boolean;
    connectedAt: number | null;
    uptimeSeconds: number;
    bitrateKbps: number;
    lastError: string | null;
  };
  audience?: {
    liveViewers: number;
    hlsViewers: number;
    tsViewers: number;
    peakViewers: number;
  };
  rtmp: {
    active: boolean;
    destinationMasked: string;
    preset: "480p" | "720p" | "1080p";
    startedAt: number | null;
    uptimeSeconds: number;
    currentTitle: string;
    fps: string;
    bitrate: string;
    speed: string;
    lastError: string | null;
  };
  hlsDelaySeconds?: number;
  signalGenerator?: {
    active: boolean;
    width: number;
    height: number;
    fps: number;
    activeLayer: "offline" | "media" | "obs_live";
    clockTicks: number;
    offlineCuts: number;
    droppedTicks: number;
    mediaBufferFrames: number;
    mediaBufferCapacity: number;
    standbyReady: boolean;
    masterCodec: string;
    slateReady: boolean;
  };
  subtitles?: {
    burnLabel: string | null;
    ccLabel: string | null;
    hasCc: boolean;
  };
  liveAlertText: string;
  urls: {
    hlsUrl: string;
    livePage: string;
  };
}

interface DashboardProps {
  nowPlaying: NowPlayingState | null;
  onRefresh: () => void;
  logs: PlayoutLog[];
  downloads?: any;
  contents?: Content[];
  schedules?: (PlaylistScheduleItem & {
    content: Content | null;
    series?: Series | null;
  })[];
  onNavigate?: (tab: "ibope" | "files" | "schedule" | "ads" | "settings") => void;
}

function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function Dashboard({
  nowPlaying,
  onRefresh,
  schedules = [],
  onNavigate
}: DashboardProps) {
  const [liveStatus, setLiveStatus] = useState<LiveStatusResponse | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Monitor state (genuine synchronized FFmpeg .m3u8 live signal)
  const [isMuted, setIsMuted] = useState(true);
  const [showEncoderPanel, setShowEncoderPanel] = useState(false);
  const hlsPlayerRef = useRef<LiveHlsPlayerHandle | null>(null);

  // External RTMP relay form
  const [rtmpUrl, setRtmpUrl] = useState("");
  const [rtmpPreset, setRtmpPreset] = useState<"480p" | "720p" | "1080p">("1080p");
  const [rtmpError, setRtmpError] = useState<string | null>(null);

  // OBS RTMP Ingest UI state
  const [showStreamKey, setShowStreamKey] = useState(false);

  // Precision seek controls
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [jumpInput, setJumpInput] = useState("");

  // Alert banner form
  const [alertInput, setAlertInput] = useState("");

  // Armed end-of-file commercial block
  const [scheduledBreak, setScheduledBreak] = useState<{
    id: string;
    label: string;
    durationSeconds: number;
    scheduledAt: number;
  } | null>(null);
  const [showEndBreakMenu, setShowEndBreakMenu] = useState(false);

  const showNotice = (text: string, type: "success" | "error" = "success") => {
    setActionNotice({ text, type });
    setTimeout(() => setActionNotice(null), 4000);
  };

  const fetchLiveStatus = async () => {
    try {
      const [res, brkRes] = await Promise.all([
        fetch("/api/live/status"),
        fetch("/api/controls/scheduled-break")
      ]);
      if (res.ok) {
        const data: LiveStatusResponse = await res.json();
        setLiveStatus(data);
      }
      if (brkRes.ok) {
        const bData = await brkRes.json();
        setScheduledBreak(bData.scheduledBreak || null);
      }
    } catch {
      // ignore transient errors
    }
  };

  const handleScheduleEndBreak = async (mins: number) => {
    setBusyAction("endbreak");
    try {
      const res = await fetch("/api/controls/schedule-break-end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationSeconds: Math.round(mins * 60),
          label: `Intervalo (${mins} min)`
        })
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setScheduledBreak(json.scheduledBreak || null);
        setShowEndBreakMenu(false);
        showNotice(`Bloco de ${mins} min agendado para entrar ao fim do arquivo atual.`);
      } else {
        showNotice(json.error || "Não foi possível agendar o intervalo.", "error");
      }
    } catch {
      showNotice("Erro ao agendar intervalo no fim do arquivo.", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelEndBreak = async () => {
    setBusyAction("endbreak");
    try {
      const res = await fetch("/api/controls/schedule-break-end", { method: "DELETE" });
      if (res.ok) {
        setScheduledBreak(null);
        showNotice("Agendamento de intervalo no fim cancelado.");
      }
    } catch {
      showNotice("Erro ao cancelar agendamento.", "error");
    } finally {
      setBusyAction(null);
    }
  };

  useEffect(() => {
    fetchLiveStatus();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchLiveStatus();
    }, 2500);
    return () => clearInterval(timer);
  }, []);

  const isBreakActive = Boolean(nowPlaying?.isBreakActive);
  const activeItem = isBreakActive
    ? nowPlaying?.currentBreakAsset
    : nowPlaying?.currentContent;
  const elapsedSeconds = isBreakActive
    ? nowPlaying?.breakElapsedSeconds || 0
    : nowPlaying?.elapsedSeconds || 0;
  const totalDuration = activeItem?.duration || 0;
  const isPlaying = Boolean(nowPlaying?.isPlaying);
  const emergencyActive = Boolean(nowPlaying?.emergencyActive);

  const broadcastActive = Boolean(liveStatus?.broadcast.active);
  const hlsAvailable = Boolean(liveStatus?.broadcast.hlsReady);
  const isObsOnAir =
    liveStatus?.broadcast.activeSource === "obs_live" && Boolean(liveStatus?.ingest?.connected);
  const streamGeneration = Number(liveStatus?.generation || 1);
  const dvrMarkers = liveStatus?.dvrMarkers || [];

  const jumpToDvrMarker = (marker: DvrMarker) => {
    hlsPlayerRef.current?.jumpToTimestamp(marker.timestamp);
  };

  const runControl = async (key: string, url: string, body?: any) => {
    setBusyAction(key);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showNotice(json.error || "Não foi possível executar o comando.", "error");
      }
      onRefresh();
      fetchLiveStatus();
    } catch {
      showNotice("Erro ao comunicar com o servidor.", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSeek = async (seconds: number) => {
    const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration - 1, seconds) : seconds);
    await runControl("seek", "/api/controls/seek", { seconds: Math.round(clamped) });
  };

  const handleSeekDelta = async (deltaSeconds: number) => {
    await runControl("seek", "/api/controls/seek", { deltaSeconds });
  };

  const parseTimestampInput = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) return Math.max(0, parseInt(trimmed, 10));
    const parts = trimmed.split(":").map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1]);
    if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
    return null;
  };

  const handleJumpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = parseTimestampInput(jumpInput);
    if (target === null) {
      showNotice("Use o formato HH:MM:SS, MM:SS ou segundos.", "error");
      return;
    }
    setJumpInput("");
    await handleSeek(target);
  };

  const contentMarkers = (() => {
    if (isBreakActive || !nowPlaying?.currentContent) return [];
    const c = nowPlaying.currentContent;
    const list: Array<{ label: string; seconds: number; kind: "start" | "intro" | "break" | "outro" }> = [];
    if (totalDuration > 0) list.push({ label: "Início", seconds: 0, kind: "start" });
    if (typeof c.introEnd === "number" && c.introEnd > 5 && c.introEnd < totalDuration) {
      list.push({ label: "Fim abertura", seconds: Math.round(c.introEnd), kind: "intro" });
    }
    if (Array.isArray(c.breaks)) {
      c.breaks
        .filter((b) => Number.isFinite(b) && b > 0 && (totalDuration <= 0 || b < totalDuration))
        .slice(0, 8)
        .forEach((b, idx) => {
          list.push({ label: `Int. ${idx + 1}`, seconds: Math.round(b), kind: "break" });
        });
    }
    if (typeof c.outroStart === "number" && c.outroStart > 10 && c.outroStart < totalDuration) {
      list.push({ label: "Créditos", seconds: Math.round(c.outroStart), kind: "outro" });
    }
    return list;
  })();

  const handleStartExternalRtmp = async (e: React.FormEvent) => {
    e.preventDefault();
    setRtmpError(null);
    const trimmed = rtmpUrl.trim();
    if (!trimmed && !liveStatus?.rtmp.destinationMasked) {
      setRtmpError("Informe a URL RTMP de destino.");
      return;
    }
    setBusyAction("rtmp-start");
    try {
      const res = await fetch("/api/live/rtmp/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rtmpUrl: trimmed || undefined, preset: rtmpPreset })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setRtmpError(json.error || "Não foi possível iniciar a retransmissão.");
      else {
        setRtmpUrl("");
        showNotice("Retransmissão RTMP iniciada.");
      }
      fetchLiveStatus();
    } catch {
      setRtmpError("Erro ao conectar com o servidor.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = alertInput.trim();
    if (!msg) return;
    setBusyAction("alert-send");
    try {
      const res = await fetch("/api/live/alert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg })
      });
      if (res.ok) {
        setAlertInput("");
        fetchLiveStatus();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAlert = async () => {
    setBusyAction("alert-clear");
    try {
      await fetch("/api/live/alert", { method: "DELETE" });
      fetchLiveStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const copyText = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    });
  };

  const fallbackOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const urls = liveStatus?.urls || {
    hlsUrl: `${fallbackOrigin}/live/hls/stream.m3u8`,
    livePage: `${fallbackOrigin}/live`
  };

  const upcomingRows = useMemo(() => {
    const currentId = nowPlaying?.currentScheduleItemId;
    const currentIndex = schedules.findIndex((s) => s.id === currentId);
    const ordered =
      currentIndex >= 0
        ? schedules.slice(currentIndex + 1, currentIndex + 6)
        : schedules.slice(0, 5);
    let offset = Math.max(0, totalDuration - elapsedSeconds);
    return ordered.map((item) => {
      const title = item.isBreakItem
        ? "Intervalo comercial"
        : item.series?.title || item.content?.title || item.chapterName || "Sem título";
      const dur = item.isBreakItem ? item.breakDuration || 60 : item.content?.duration || 0;
      const eta = new Date(Date.now() + offset * 1000).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit"
      });
      offset += dur;
      return { id: item.id, title, eta, duration: formatTime(dur) };
    });
  }, [schedules, nowPlaying?.currentScheduleItemId, totalDuration, elapsedSeconds]);

  const progressPct =
    totalDuration > 0 ? Math.min(100, (elapsedSeconds / totalDuration) * 100) : 0;

  return (
    <div className="space-y-6">
      {actionNotice && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs font-medium ${
            actionNotice.type === "error"
              ? "bg-rose-950/50 border-rose-700/60 text-rose-200"
              : "bg-emerald-950/50 border-emerald-700/60 text-emerald-200"
          }`}
        >
          {actionNotice.text}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN */}
        <div className="xl:col-span-7 space-y-5 min-w-0">
          {/* Genuine Live .m3u8 Monitor */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#252A33] gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Tv className={`w-4 h-4 shrink-0 ${isObsOnAir ? "text-sky-400" : "text-slate-400"}`} />
                <span className="text-sm font-medium text-slate-100 truncate">
                  {isObsOnAir ? "OBS Studio ao vivo" : activeItem?.title || "Monitor da Web TV"}
                </span>
              </div>
              <div className="text-xs font-mono text-slate-400 tabular-nums shrink-0 whitespace-nowrap">
                {hlsAvailable
                  ? `Ao vivo (.m3u8) · ${liveStatus?.encoder?.width || 1280}x${liveStatus?.encoder?.height || 720} · ${liveStatus?.encoder?.fps || 60} fps`
                  : liveStatus?.broadcast.active
                    ? "Sincronizando .m3u8"
                    : "Sinal parado"}
              </div>
            </div>

            <LiveHlsPlayer
              ref={hlsPlayerRef}
              generation={streamGeneration}
              hlsReady={hlsAvailable}
              broadcastActive={broadcastActive}
              muted={isMuted}
              onMutedChange={setIsMuted}
              hasCc={Boolean(liveStatus?.subtitles?.hasCc)}
              ccLabel={liveStatus?.subtitles?.ccLabel || null}
              lastError={liveStatus?.broadcast.lastError}
              streamInfoText={
                hlsAvailable
                  ? `${liveStatus?.encoder?.width || 1280}x${liveStatus?.encoder?.height || 720} · ${
                      liveStatus?.encoder?.fps || 60
                    } fps · ${liveStatus?.encoder?.bitrateKbps || 8000} kbps · ${
                      liveStatus?.encoder?.activeCodec || "libx264"
                    }`
                  : undefined
              }
            />

            {/* Interactive Timeline Scrubber */}
            <div className="px-4 pt-3 pb-1 bg-[#0D0F12]/80 border-t border-[#252A33]/70 space-y-2">
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono text-slate-300 tabular-nums w-16 shrink-0">
                  {formatTime(scrubValue !== null ? scrubValue : elapsedSeconds)}
                </span>
                <div className="relative flex-1 flex items-center">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(totalDuration || 1))}
                    value={Math.min(
                      Math.max(0, Math.floor(scrubValue !== null ? scrubValue : elapsedSeconds)),
                      Math.max(1, Math.floor(totalDuration || 1))
                    )}
                    disabled={!activeItem || totalDuration <= 0 || isObsOnAir || busyAction === "seek"}
                    onChange={(e) => setScrubValue(Number(e.target.value))}
                    onMouseUp={() => {
                      if (scrubValue !== null) {
                        const target = scrubValue;
                        setScrubValue(null);
                        void handleSeek(target);
                      }
                    }}
                    onTouchEnd={() => {
                      if (scrubValue !== null) {
                        const target = scrubValue;
                        setScrubValue(null);
                        void handleSeek(target);
                      }
                    }}
                    onKeyUp={() => {
                      if (scrubValue !== null) {
                        const target = scrubValue;
                        setScrubValue(null);
                        void handleSeek(target);
                      }
                    }}
                    aria-label="Posição da mídia"
                    className="w-full h-1.5 bg-[#252A33] rounded-full appearance-none cursor-pointer accent-rose-500 disabled:opacity-40 disabled:cursor-not-allowed"
                  />
                </div>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums w-16 text-right shrink-0">
                  {formatTime(totalDuration)}
                </span>
              </div>

              {/* Exact timestamp & quick relative jumps */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { label: "-5m", delta: -300 },
                    { label: "-1m", delta: -60 },
                    { label: "-30s", delta: -30 },
                    { label: "-10s", delta: -10 },
                    { label: "+10s", delta: 10 },
                    { label: "+30s", delta: 30 },
                    { label: "+1m", delta: 60 },
                    { label: "+5m", delta: 300 },
                  ].map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      disabled={busyAction !== null || !activeItem || isObsOnAir}
                      onClick={() => handleSeekDelta(btn.delta)}
                      className="px-2 py-1 rounded bg-[#1B1F26] hover:bg-[#252A33] text-slate-300 hover:text-white text-[11px] font-mono tabular-nums cursor-pointer disabled:opacity-40"
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleJumpSubmit} className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="text"
                    value={jumpInput}
                    onChange={(e) => setJumpInput(e.target.value)}
                    disabled={!activeItem || isObsOnAir}
                    placeholder="HH:MM:SS"
                    className="w-24 px-2 py-1 rounded bg-[#13161B] border border-[#252A33] text-[11px] font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-rose-500 disabled:opacity-40"
                  />
                  <button
                    type="submit"
                    disabled={!activeItem || isObsOnAir || !jumpInput.trim() || busyAction === "seek"}
                    className="px-2.5 py-1 rounded bg-rose-600/80 hover:bg-rose-600 text-white text-[11px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    Ir
                  </button>
                </form>
              </div>

              {contentMarkers.length > 0 && !isObsOnAir && (
                <div className="flex flex-wrap items-center gap-1.5 pb-1">
                  {contentMarkers.map((mk) => (
                    <button
                      key={`${mk.kind}-${mk.seconds}`}
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleSeek(mk.seconds)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono border cursor-pointer disabled:opacity-40 ${
                        mk.kind === "break"
                          ? "bg-amber-950/30 border-amber-500/40 text-amber-300 hover:border-amber-400"
                          : mk.kind === "intro" || mk.kind === "outro"
                            ? "bg-sky-950/30 border-sky-500/40 text-sky-300 hover:border-sky-400"
                            : "bg-[#1B1F26] border-[#252A33] text-slate-300 hover:border-slate-500"
                      }`}
                      title={`Pular para ${formatTime(mk.seconds)}`}
                    >
                      {mk.label} · {formatTime(mk.seconds)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 pt-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className="font-medium text-slate-200">
                  {isObsOnAir
                    ? "Camada ativa: OBS Studio ao vivo"
                    : liveStatus?.signalGenerator?.activeLayer === "offline"
                      ? "Camada ativa: Fora do Ar (corte seco)"
                      : isBreakActive
                        ? "Camada ativa: Intervalo comercial"
                        : "Camada ativa: Mídia contínua"}
                  {liveStatus?.overlaysBurnedIn ? " · Overlay ao vivo" : ""}
                </span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500">
                  {isObsOnAir
                    ? `OBS no ar há ${formatTime(liveStatus?.ingest?.uptimeSeconds || 0)}`
                    : liveStatus?.signalGenerator?.active
                      ? `Buffer ${liveStatus.signalGenerator.mediaBufferFrames}/${liveStatus.signalGenerator.mediaBufferCapacity}q${liveStatus.signalGenerator.standbyReady ? " · Próx. pronto" : ""}`
                      : `${formatTime(elapsedSeconds)} / ${formatTime(totalDuration)}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => runControl("playpause", "/api/controls/play-pause")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isPlaying ? "Pausar" : "Retomar"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => runControl("skip", "/api/controls/skip")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>Pular</span>
                </button>
                <button
                  type="button"
                  onClick={() => runControl("break", "/api/controls/trigger-break")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Intervalo</span>
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      scheduledBreak ? handleCancelEndBreak() : setShowEndBreakMenu((v) => !v)
                    }
                    disabled={busyAction !== null}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
                      scheduledBreak
                        ? "bg-amber-600/20 border border-amber-500/60 text-amber-200 hover:bg-amber-600/30"
                        : "bg-[#1B1F26] hover:bg-[#252A33] text-amber-300"
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>
                      {scheduledBreak
                        ? `Fim: ${Math.round(scheduledBreak.durationSeconds / 60 * 10) / 10}m (Cancelar)`
                        : "Agendar no fim"}
                    </span>
                  </button>
                  {showEndBreakMenu && !scheduledBreak && (
                    <div className="absolute left-0 bottom-full mb-2 z-30 bg-[#13161B] border border-[#252A33] rounded-lg shadow-xl p-2 flex items-center gap-1.5 whitespace-nowrap">
                      {[1, 2, 3, 5].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => handleScheduleEndBreak(m)}
                          className="px-2.5 py-1 rounded bg-[#1B1F26] hover:bg-amber-600 text-slate-100 text-[11px] font-mono cursor-pointer"
                        >
                          {m} min
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => runControl("emergency", "/api/controls/toggle-emergency")}
                  disabled={busyAction !== null}
                  className={`ml-auto inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
                    emergencyActive
                      ? "bg-rose-600 hover:bg-rose-500 text-white"
                      : "bg-[#1B1F26] hover:bg-[#252A33] text-rose-400"
                  }`}
                >
                  <AlertOctagon className="w-3.5 h-3.5" />
                  <span>{emergencyActive ? "Retornar ao ar" : "Fora do ar"}</span>
                </button>
              </div>
              {liveStatus?.subtitles?.burnLabel && (
                <div className="pt-2 border-t border-[#252A33]/70 text-[11px] font-mono text-emerald-400 truncate">
                  Legenda forçada: {liveStatus.subtitles.burnLabel}
                </div>
              )}
            </div>
          </section>

          {/* DVR Markers Card */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-400" />
                <h2 className="text-sm font-semibold text-slate-100">Marcadores de DVR</h2>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">
                Janela de {Math.round((liveStatus?.dvrWindowSeconds || 300) / 60)} min
              </span>
            </div>
            {dvrMarkers.length === 0 ? (
              <p className="text-xs text-slate-500">
                Os marcadores aparecem automaticamente no início de cada filme ou intervalo comercial.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {dvrMarkers.slice(0, 8).map((marker) => {
                  const timeStr = new Date(marker.timestamp).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit"
                  });
                  const label =
                    marker.kind === "break"
                      ? "Intervalo"
                      : marker.kind === "obs_live"
                        ? "OBS"
                        : "Filme";
                  return (
                    <button
                      key={marker.id}
                      type="button"
                      onClick={() => jumpToDvrMarker(marker)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] hover:border-rose-500 text-left text-xs transition-colors cursor-pointer"
                      title={`Voltar para ${timeStr} — ${marker.title}`}
                    >
                      <span className="font-mono text-slate-400 mr-1.5 tabular-nums">{timeStr}</span>
                      <span
                        className={
                          marker.kind === "break"
                            ? "text-amber-400 mr-1"
                            : marker.kind === "obs_live"
                              ? "text-sky-400 mr-1"
                              : "text-emerald-400 mr-1"
                        }
                      >
                        {label}:
                      </span>
                      <span className="text-slate-200 max-w-[160px] inline-block truncate align-bottom">
                        {marker.title}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Alert Banner */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-2.5">
            <h2 className="text-sm font-semibold text-slate-100">Aviso ao vivo na tela</h2>
            <form onSubmit={handleSendAlert} className="flex gap-2">
              <input
                type="text"
                value={alertInput}
                onChange={(e) => setAlertInput(e.target.value)}
                placeholder="Exibido instantaneamente no vídeo .m3u8"
                maxLength={120}
                className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
              />
              <button
                type="submit"
                disabled={!alertInput.trim() || busyAction === "alert-send"}
                className="px-4 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-sm font-medium cursor-pointer disabled:opacity-50"
              >
                Exibir
              </button>
              {liveStatus?.liveAlertText && (
                <button
                  type="button"
                  onClick={handleClearAlert}
                  disabled={busyAction === "alert-clear"}
                  className="px-3 py-2 rounded-lg border border-[#252A33] text-slate-400 hover:text-slate-100 text-sm font-medium cursor-pointer"
                >
                  Limpar
                </button>
              )}
            </form>
          </section>

          {/* Dynamic Callout Triggers */}
          {(liveStatus?.calloutOverlays?.length || 0) > 0 ? (
            <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-rose-400" />
                  <h2 className="text-sm font-semibold text-slate-100">Chamadas dinâmicas ao vivo</h2>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {(liveStatus?.calloutOverlays || []).map((ov) => (
                  <button
                    key={ov.id}
                    type="button"
                    disabled={busyAction === `trigger-${ov.id}`}
                    onClick={() =>
                      runControl(`trigger-${ov.id}`, `/api/custom-overlays/${ov.id}/trigger`, {
                        durationSeconds: ov.durationSeconds || 8
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
                      ov.triggered
                        ? "bg-rose-600/20 border-rose-500 text-rose-300"
                        : "bg-[#0D0F12] border-[#252A33] text-slate-200 hover:border-rose-500"
                    }`}
                    title="Dispara instantaneamente na camada de overlay sem interromper o sinal"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{ov.triggered ? `No ar: ${ov.name}` : `Disparar: ${ov.name}`}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        {/* RIGHT COLUMN */}
        <div className="xl:col-span-5 space-y-5 min-w-0">
          {/* Autonomous Web TV Output + FFmpeg Encoder Controls */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-100">
                  Gerador de Sinal HLS Contínuo
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 tabular-nums truncate">
                  {liveStatus?.broadcast.active
                    ? `${liveStatus.encoder?.width || 1920}x${liveStatus.encoder?.height || 1080} · ${
                        liveStatus.broadcast.fps
                      } fps · ${liveStatus.broadcast.bitrate} · ${
                        liveStatus.encoder?.activeCodec || "libx264"
                      } · ${liveStatus.audience?.liveViewers ?? 0} online`
                    : "Sinal parado"}
                </p>
                {liveStatus?.broadcast.active && (
                  <p className="text-[11px] text-emerald-400 mt-0.5 tabular-nums">
                    {`HLS contínuo sem cortes · Delay ${liveStatus.hlsDelaySeconds ?? 4}s · Overlay ${
                      liveStatus.compositor?.active
                        ? `${liveStatus.compositor.actualFps || 0} fps`
                        : "em espera"
                    } · #${streamGeneration}`}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowEncoderPanel((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer border whitespace-nowrap ${
                    showEncoderPanel
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-200 hover:bg-[#1B1F26]"
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>{showEncoderPanel ? "Ocultar ajustes" : "Configurar FFmpeg"}</span>
                </button>
                {liveStatus?.broadcast.active ? (
                  <button
                    type="button"
                    onClick={() => runControl("broadcast-stop", "/api/live/broadcast/stop")}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer whitespace-nowrap"
                  >
                    <Square className="w-3 h-3" />
                    <span>Parar</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => runControl("broadcast-start", "/api/live/broadcast/start", {})}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3 h-3" />
                    <span>Iniciar</span>
                  </button>
                )}
              </div>
            </div>

            {showEncoderPanel && (
              <EncoderSettingsPanel
                compact
                onApplied={() => {
                  fetchLiveStatus();
                }}
              />
            )}

            {liveStatus?.broadcast.lastError && (
              <p className="text-xs text-amber-300">{liveStatus.broadcast.lastError}</p>
            )}

            <div className="space-y-2 pt-2 border-t border-[#252A33]">
              {[
                { key: "hls", label: "Sinal único HLS (.m3u8 com overlays)", url: urls.hlsUrl, open: false },
                { key: "m3u", label: "Playlist IPTV pronta (.m3u)", url: `${window.location.origin}/api/live.m3u`, open: true },
                { key: "epg_xml", label: "Guia EPG XMLTV (/api/epg)", url: `${window.location.origin}/api/epg`, open: true },
                { key: "epg_json", label: "Guia EPG JSON (/api/epg.json)", url: `${window.location.origin}/api/epg.json`, open: true },
                { key: "live", label: "Player ao vivo (/live)", url: urls.livePage, open: true }
              ].map((link) => (
                <div
                  key={link.key}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33]"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-200">{link.label}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{link.url}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => copyText(link.key, link.url)}
                      className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
                      title="Copiar link"
                    >
                      {copiedKey === link.key ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {link.open && (
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26]"
                        title="Abrir em nova aba"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 2. OBS Studio RTMP Ingest */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <RadioReceiver className="w-4 h-4 text-sky-400 shrink-0" />
                  <h2 className="text-sm font-semibold text-slate-100">
                    Entrada ao vivo (OBS Studio RTMP)
                  </h2>
                </div>
                <p className="text-xs mt-0.5 tabular-nums">
                  {liveStatus?.ingest?.connected ? (
                    <span className="text-sky-400">
                      OBS conectado · {liveStatus.ingest.bitrateKbps} kbps ·{" "}
                      {formatTime(liveStatus.ingest.uptimeSeconds)}
                      {isObsOnAir ? " · No ar agora" : " · Em espera"}
                    </span>
                  ) : liveStatus?.ingest?.listening ? (
                    <span className="text-emerald-400">
                      Aguardando conexão do OBS na porta {liveStatus.ingest.port}
                    </span>
                  ) : liveStatus?.ingest?.enabled ? (
                    <span className="text-amber-400">Iniciando receptor RTMP...</span>
                  ) : (
                    <span className="text-slate-500">Entrada RTMP desativada</span>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {liveStatus?.ingest?.enabled && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      runControl("ingest-restart", "/api/live/ingest/config", {
                        enabled: true,
                        forceRestart: true
                      })
                    }
                    className="p-1.5 rounded-md bg-[#1B1F26] border border-[#252A33] text-slate-300 hover:text-white hover:bg-[#252A33] cursor-pointer disabled:opacity-50"
                    title="Reiniciar escuta RTMP"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    runControl("ingest-toggle", "/api/live/ingest/config", {
                      enabled: !liveStatus?.ingest?.enabled
                    })
                  }
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer border whitespace-nowrap ${
                    liveStatus?.ingest?.enabled
                      ? "bg-[#1B1F26] border-[#252A33] text-slate-200 hover:bg-[#252A33]"
                      : "bg-sky-600 border-sky-500 text-white hover:bg-sky-500"
                  }`}
                >
                  {liveStatus?.ingest?.enabled ? "Desativar" : "Ativar"}
                </button>
              </div>
            </div>

            {liveStatus?.ingest && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33]">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">Servidor RTMP (OBS → Transmissão)</div>
                    <div className="text-xs font-mono text-slate-200 truncate">
                      {liveStatus.ingest.serverUrl}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText("ingest-url", liveStatus.ingest?.serverUrl || "")}
                    className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer shrink-0"
                    title="Copiar servidor RTMP"
                  >
                    {copiedKey === "ingest-url" ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33]">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">Chave de transmissão</div>
                    <div className="text-xs font-mono text-slate-200 truncate">
                      {showStreamKey
                        ? liveStatus.ingest.streamKey
                        : "••••••••••••••••••••••••"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowStreamKey((v) => !v)}
                      className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
                      title={showStreamKey ? "Ocultar chave" : "Mostrar chave"}
                    >
                      {showStreamKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText("ingest-key", liveStatus.ingest?.streamKey || "")}
                      className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
                      title="Copiar chave"
                    >
                      {copiedKey === "ingest-key" ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("ingest-regen", "/api/live/ingest/regenerate-key")}
                      className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer disabled:opacity-50"
                      title="Gerar nova chave"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(liveStatus.ingest.autoTakeover)}
                      onChange={(e) =>
                        runControl("ingest-takeover", "/api/live/ingest/config", {
                          autoTakeover: e.target.checked
                        })
                      }
                      className="rounded border-[#252A33] bg-[#0D0F12] text-rose-600 focus:ring-0"
                    />
                    <span>Entrar no ar automaticamente ao conectar</span>
                  </label>

                  {isObsOnAir ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("mode-playout", "/api/live/mode", { mode: "playout" })}
                      className="px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer"
                    >
                      Voltar para o Playout
                    </button>
                  ) : liveStatus.ingest.connected ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("mode-obs", "/api/live/mode", { mode: "obs_live" })}
                      className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Colocar OBS no ar agora
                    </button>
                  ) : null}
                </div>

                {liveStatus.ingest.lastError && (
                  <p className="text-xs text-amber-400">{liveStatus.ingest.lastError}</p>
                )}
              </div>
            )}
          </section>

          {/* 3. External RTMP Push */}
          <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Retransmitir (RTMP externo)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {liveStatus?.rtmp.active
                  ? `Enviando para ${liveStatus.rtmp.destinationMasked} · ${liveStatus.rtmp.bitrate}`
                  : "YouTube, Twitch ou servidor RTMP externo."}
              </p>
            </div>
            {liveStatus?.rtmp.active ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-300 font-mono tabular-nums">
                  {liveStatus.rtmp.fps} fps · {formatTime(liveStatus.rtmp.uptimeSeconds)}
                </span>
                <button
                  type="button"
                  onClick={() => runControl("rtmp-stop", "/api/live/rtmp/stop")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  <span>Parar</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleStartExternalRtmp} className="space-y-2">
                <input
                  type="text"
                  value={rtmpUrl}
                  onChange={(e) => setRtmpUrl(e.target.value)}
                  placeholder={liveStatus?.rtmp.destinationMasked || "rtmp://a.rtmp.youtube.com/live2/sua-chave"}
                  className="w-full px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={rtmpPreset}
                    onChange={(e) => setRtmpPreset(e.target.value as "480p" | "720p" | "1080p")}
                    className="px-2.5 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs text-slate-200"
                  >
                    <option value="480p">480p</option>
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busyAction === "rtmp-start" || !liveStatus?.ffmpegAvailable}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Radio className="w-3.5 h-3.5" />
                    <span>Iniciar envio</span>
                  </button>
                </div>
              </form>
            )}
            {(rtmpError || liveStatus?.rtmp.lastError) && (
              <p className="text-xs text-rose-400">{rtmpError || liveStatus?.rtmp.lastError}</p>
            )}
          </section>
        </div>
      </div>

      {/* Real-time Audience (Ibope) shortcut */}
      <section className="bg-[#13161B] border border-[#252A33] rounded-xl px-4 py-3 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-100">Audiência ao vivo (Ibope)</div>
          <p className="text-xs text-slate-400 mt-0.5">
            {liveStatus?.audience?.liveViewers ?? 0} espectadores agora · histórico minuto a minuto e pico na aba dedicada.
          </p>
        </div>
        {onNavigate && (
          <button
            type="button"
            onClick={() => onNavigate("ibope")}
            className="px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3440] text-xs font-medium text-slate-200 whitespace-nowrap cursor-pointer transition-colors"
          >
            Abrir aba Ibope
          </button>
        )}
      </section>

      {/* Upcoming Queue */}
      <section className="bg-[#13161B] border border-[#252A33] rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#252A33]">
          <h2 className="text-sm font-semibold text-slate-100">Próximas exibições</h2>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate("schedule")}
              className="text-xs text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              Ver programação
            </button>
          )}
        </div>
        {upcomingRows.length === 0 ? (
          <div className="px-4 py-6 text-sm text-slate-500 text-center">
            Nenhum item na fila de exibição.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-[#252A33]">
                  <th className="px-4 py-2.5 font-medium w-24">Horário</th>
                  <th className="px-4 py-2.5 font-medium">Título</th>
                  <th className="px-4 py-2.5 font-medium w-28">Duração</th>
                  <th className="px-4 py-2.5 font-medium w-32 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252A33]">
                {upcomingRows.map((row) => (
                  <tr key={row.id} className="hover:bg-[#1B1F26]/50 transition-colors">
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-400 tabular-nums">
                      {row.eta}
                    </td>
                    <td className="px-4 py-2.5 text-slate-200 truncate max-w-md">{row.title}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-400 tabular-nums">
                      {row.duration}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          runControl(`cut-${row.id}`, "/api/controls/cut-to", {
                            scheduleId: row.id
                          })
                        }
                        disabled={busyAction !== null}
                        className="text-xs font-medium text-rose-400 hover:text-rose-300 cursor-pointer disabled:opacity-50"
                      >
                        Exibir agora
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
