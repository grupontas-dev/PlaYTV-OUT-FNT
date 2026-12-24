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
  renderBuffer?: {
    enabled: boolean;
    targetSeconds: number;
    bufferedSeconds: number;
    bufferedBytes: number;
    queuedChunks: number;
    underruns: number;
  };
  virtualWindow?: {
    active: boolean;
    mode: string;
    bufferSeconds: number;
    standbyReady: boolean;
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
  const [rtmpPreset, setRtmpPreset] = useState<"480p" | "720p" | "1080p">("720p");
  const [rtmpError, setRtmpError] = useState<string | null>(null);

  // OBS RTMP Ingest UI state
  const [showStreamKey, setShowStreamKey] = useState(false);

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
    await runControl("seek", "/api/controls/seek", { seconds: clamped });
  };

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

            <div className="h-1 bg-[#252A33] w-full">
              <div
                className="h-full bg-rose-600 transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className="font-medium text-slate-200">
                  {isObsOnAir
                    ? "Entrada OBS Studio (RTMP) no ar"
                    : isBreakActive
                      ? "Intervalo comercial"
                      : "Playout único sincronizado"}
                  {!isObsOnAir && liveStatus?.overlaysBurnedIn ? " · Overlays integrados no vídeo" : ""}
                </span>
                <span className="font-mono tabular-nums">
                  {isObsOnAir
                    ? `No ar há ${formatTime(liveStatus?.ingest?.uptimeSeconds || 0)}`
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
                  onClick={() => handleSeek(elapsedSeconds - 10)}
                  disabled={busyAction !== null || !activeItem}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>-10s</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSeek(elapsedSeconds + 10)}
                  disabled={busyAction !== null || !activeItem}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>+10s</span>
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
              {liveStatus?.virtualWindow?.active && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#252A33]/70 text-[11px] font-mono text-slate-500">
                  <span>
                    Janela virtual ativa · Buffer {liveStatus.virtualWindow.bufferSeconds.toFixed(1)}s
                    {liveStatus.virtualWindow.standbyReady ? " · Próximo pré-carregado" : ""}
                  </span>
                  {liveStatus.subtitles?.burnLabel && (
                    <span className="text-emerald-400 truncate max-w-[260px]">
                      Legenda forçada: {liveStatus.subtitles.burnLabel}
                    </span>
                  )}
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

          {/* FFmpeg Burned-in & Dynamic Lottie Callouts */}
          {(liveStatus?.calloutOverlays?.length || 0) > 0 || (liveStatus?.burnedOverlays?.length || 0) > 0 ? (
            <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-rose-400" />
                  <h2 className="text-sm font-semibold text-slate-100">Chamadas dinâmicas e overlays FFmpeg</h2>
                </div>
                <span className="text-xs text-slate-400 tabular-nums">
                  {liveStatus?.burnedOverlays?.length || 0} queimado(s) no .m3u8
                </span>
              </div>

              {liveStatus?.burnedOverlays && liveStatus.burnedOverlays.length > 0 && (
                <div className="text-xs text-slate-300 bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-2">
                  Ativos no vídeo agora:{" "}
                  <span className="text-emerald-400 font-medium">
                    {liveStatus.burnedOverlays.map((o) => o.name).join(" · ")}
                  </span>
                </div>
              )}

              {liveStatus?.calloutOverlays && liveStatus.calloutOverlays.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {liveStatus.calloutOverlays.map((ov) => (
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
                      title={
                        ov.baked
                          ? "Dispara e queima esta chamada diretamente no sinal .m3u8"
                          : "Dispara no overlay HTML (gere o vídeo .webm no menu de overlays para queimar no FFmpeg)"
                      }
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>{ov.triggered ? `No ar: ${ov.name}` : `Disparar: ${ov.name}`}</span>
                    </button>
                  ))}
                </div>
              )}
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
                  Codificador FFmpeg e Sinal Web TV
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 tabular-nums truncate">
                  {liveStatus?.broadcast.active
                    ? `${liveStatus.encoder?.width || 1280}x${liveStatus.encoder?.height || 720} · ${
                        liveStatus.broadcast.fps
                      } fps · ${liveStatus.broadcast.bitrate} · ${
                        liveStatus.encoder?.activeCodec || "libx264"
                      } · ${liveStatus.audience?.liveViewers ?? 0} online`
                    : "Codificador parado"}
                </p>
                {liveStatus?.broadcast.active && (
                  <p className="text-[11px] text-emerald-400 mt-0.5 tabular-nums">
                    {liveStatus.compositor?.active
                      ? `Overlays HTML/Lottie (${liveStatus.compositor.actualFps || liveStatus.fpsTarget || 60}/${liveStatus.fpsTarget || 60} fps · RenderBuf ${liveStatus.renderBuffer?.enabled ? `${liveStatus.renderBuffer.bufferedSeconds}/${liveStatus.renderBuffer.targetSeconds}s` : "Off"} · HLS ${liveStatus.hlsDelaySeconds ?? 5}s · #${streamGeneration})`
                      : `Overlays integrados FFmpeg (${liveStatus.fpsTarget || 60} fps · RenderBuf ${liveStatus.renderBuffer?.enabled ? `${liveStatus.renderBuffer.bufferedSeconds}/${liveStatus.renderBuffer.targetSeconds}s` : "Off"} · HLS ${liveStatus.hlsDelaySeconds ?? 5}s · #${streamGeneration})`}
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
