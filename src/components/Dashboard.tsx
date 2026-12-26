/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  Play,
  Pause,
  SkipForward,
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
  RadioReceiver,
  ArrowUp,
  ArrowDown,
  Trash2,
  Activity,
  Volume2,
  ShieldCheck,
  AlertTriangle,
  ListVideo,
  Users,
  Clock
} from "lucide-react";
import {
  NowPlayingState,
  PlayoutLog,
  Content,
  PlaylistScheduleItem,
  Series,
  EncoderConfigSnapshot,
  EncoderHardwareOption,
  PythonMediaReport,
  PythonLiveHealthReport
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

interface CalloutOverlaySummary {
  id: string;
  name: string;
  kind: "lottie" | "media";
  trigger: string;
  baked: boolean;
  durationSeconds: number;
  triggered: boolean;
}

interface PythonEnvironmentInfo {
  available: boolean;
  pythonBin: string | null;
  pythonVersion: string | null;
  ffprobeAvailable: boolean;
  ffmpegAvailable: boolean;
  scriptPath: string;
  cachedReportsCount?: number;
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
  calloutOverlays?: CalloutOverlaySummary[];
  dvrWindowSeconds?: number;
  dvrMarkers?: DvrMarker[];
  engine?: {
    requested: "auto" | "liquidsoap" | "python" | "node";
    active: "liquidsoap" | "python" | "node";
    effectiveLabel: string;
    liquidsoapAvailable: boolean;
    liquidsoapVersion: string | null;
    pythonAvailable: boolean;
    pythonVersion: string | null;
    feederMode: "slate" | "copy" | "transcode" | "obs";
    overlayUpdates: number;
    overlayFilePath: string;
  };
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

  const [isMuted, setIsMuted] = useState(true);
  const [showEncoderPanel, setShowEncoderPanel] = useState(false);
  const hlsPlayerRef = useRef<LiveHlsPlayerHandle | null>(null);

  const [rtmpUrl, setRtmpUrl] = useState("");
  const [rtmpPreset, setRtmpPreset] = useState<"480p" | "720p" | "1080p">("720p");
  const [rtmpError, setRtmpError] = useState<string | null>(null);
  const [showStreamKey, setShowStreamKey] = useState(false);

  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [jumpInput, setJumpInput] = useState("");
  const [alertInput, setAlertInput] = useState("");

  const [scheduledBreak, setScheduledBreak] = useState<{
    id: string;
    label: string;
    durationSeconds: number;
    scheduledAt: number;
  } | null>(null);
  const [showEndBreakMenu, setShowEndBreakMenu] = useState(false);

  // Python + FFmpeg Media & Live Signal Inspector
  const [pythonEnv, setPythonEnv] = useState<PythonEnvironmentInfo | null>(null);
  const [currentReport, setCurrentReport] = useState<PythonMediaReport | null>(null);
  const [analyzingCurrent, setAnalyzingCurrent] = useState(false);
  const [liveHealth, setLiveHealth] = useState<PythonLiveHealthReport | null>(null);
  const [analyzingLive, setAnalyzingLive] = useState(false);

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

  useEffect(() => {
    fetchLiveStatus();
    fetch("/api/python/environment")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setPythonEnv(data);
      })
      .catch(() => {});

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchLiveStatus();
    }, 2500);
    return () => clearInterval(timer);
  }, []);

  const currentMediaId = nowPlaying?.currentContent?.id || null;

  useEffect(() => {
    if (!currentMediaId) {
      setCurrentReport(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/python/report/${encodeURIComponent(currentMediaId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && !data.error) {
          setCurrentReport(data as PythonMediaReport);
        } else if (!cancelled) {
          setCurrentReport(null);
        }
      })
      .catch(() => {
        if (!cancelled) setCurrentReport(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentMediaId]);

  const handleAnalyzeCurrent = async () => {
    if (!currentMediaId) return;
    setAnalyzingCurrent(true);
    try {
      const res = await fetch("/api/python/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentId: currentMediaId, force: true })
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json.error) {
        setCurrentReport(json as PythonMediaReport);
        onRefresh();
        showNotice("Análise Python (EBU R128 + Integridade) concluída.");
      } else {
        showNotice(json.error || "Falha ao analisar mídia com Python.", "error");
      }
    } catch {
      showNotice("Erro ao executar analisador Python.", "error");
    } finally {
      setAnalyzingCurrent(false);
    }
  };

  const handleAnalyzeLiveSignal = async () => {
    setAnalyzingLive(true);
    try {
      const res = await fetch("/api/python/analyze-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setLiveHealth(json as PythonLiveHealthReport);
      } else {
        showNotice(json.error || "Erro ao auditar sinal HLS.", "error");
      }
    } catch {
      showNotice("Erro ao auditar sinal HLS.", "error");
    } finally {
      setAnalyzingLive(false);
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
  const safeDelaySeconds = Math.max(
    0,
    Number(liveStatus?.hlsDelaySeconds ?? liveStatus?.encoder?.hlsDelaySeconds ?? 0)
  );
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

  const handleMoveQueueItem = async (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= schedules.length) return;
    const list = [...schedules];
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    const orders = list.map((item, idx) => ({ id: item.id, order: idx + 1 }));
    setBusyAction("reorder");
    try {
      const res = await fetch("/api/schedules/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orders })
      });
      if (!res.ok) {
        showNotice("Erro ao reordenar fila.", "error");
      }
      onRefresh();
    } catch {
      showNotice("Erro ao reordenar fila.", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveQueueItem = async (id: string) => {
    setBusyAction(`del-${id}`);
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        showNotice("Não foi possível remover item da fila.", "error");
      }
      onRefresh();
    } catch {
      showNotice("Erro ao remover item da fila.", "error");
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

  // Unified Playout Queue right below the Preview Monitor:
  // Keeps active item + upcoming items with live ETAs and exact queue index
  const queueRows = useMemo(() => {
    const currentId = nowPlaying?.currentScheduleItemId;
    const currentIndex = schedules.findIndex((s) => s.id === currentId);
    const startIdx = currentIndex >= 0 ? currentIndex : 0;
    const slice = schedules.slice(startIdx, startIdx + 12);

    let offset = Math.max(0, totalDuration - elapsedSeconds);
    return slice.map((item, relIdx) => {
      const absIndex = startIdx + relIdx;
      const isCurrent = item.id === currentId && currentIndex >= 0;
      const title = item.isBreakItem
        ? "Intervalo Comercial"
        : item.series?.title || item.content?.title || item.chapterName || "Sem título";
      const subtitle = item.isBreakItem
        ? `${item.breakDuration || 60}s de bloco`
        : item.series
          ? `${item.content?.title || "Série"}`
          : item.content?.type || item.chapterName || "Programação";
      const dur = item.isBreakItem ? item.breakDuration || 60 : item.content?.duration || 0;
      const eta = isCurrent
        ? "NO AR"
        : new Date(Date.now() + offset * 1000).toLocaleTimeString("pt-BR", {
            hour: "2-digit",
            minute: "2-digit"
          });
      if (!isCurrent) {
        offset += dur;
      }
      return {
        id: item.id,
        absIndex,
        isCurrent,
        isBreak: Boolean(item.isBreakItem),
        title,
        subtitle,
        eta,
        durationSeconds: dur,
        duration: formatTime(dur),
        ratingTag: item.content?.ratingTag
      };
    });
  }, [schedules, nowPlaying?.currentScheduleItemId, totalDuration, elapsedSeconds]);

  const progressPct =
    totalDuration > 0 ? Math.min(100, (elapsedSeconds / totalDuration) * 100) : 0;
  const remainingSeconds = Math.max(0, totalDuration - elapsedSeconds);

  return (
    <div className="space-y-4">
      {actionNotice && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs font-medium ${
            actionNotice.type === "error"
              ? "bg-rose-950/60 border-rose-700/70 text-rose-200"
              : "bg-emerald-950/60 border-emerald-700/70 text-emerald-200"
          }`}
        >
          {actionNotice.text}
        </div>
      )}

      {/* MCR Master Status Strip */}
      <div className="bg-[#12151C] border border-[#242936] rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-bold tracking-wider uppercase ${
              emergencyActive
                ? "bg-amber-600/20 text-amber-300 border border-amber-500/40"
                : isObsOnAir
                  ? "bg-sky-600/20 text-sky-300 border border-sky-500/40"
                  : broadcastActive && hlsAvailable
                    ? "bg-rose-600 text-white"
                    : "bg-[#181C25] text-slate-400 border border-[#242936]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                emergencyActive
                  ? "bg-amber-400"
                  : broadcastActive && hlsAvailable
                    ? "bg-white animate-pulse"
                    : "bg-slate-500"
              }`}
            />
            {emergencyActive
              ? "FORA DO AR"
              : isObsOnAir
                ? "PGM · OBS LIVE"
                : isBreakActive
                  ? "PGM · INTERVALO"
                  : broadcastActive && hlsAvailable
                    ? "PGM · NO AR"
                    : "EM ESPERA"}
          </span>

          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100 truncate">
              {isObsOnAir ? "OBS Studio ao Vivo" : activeItem?.title || "Nenhum programa ativo"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
          {liveStatus?.engine && (
            <span
              className={`px-2.5 py-1 rounded border flex items-center gap-1.5 ${
                liveStatus.engine.active === "liquidsoap"
                  ? "bg-sky-950/50 border-sky-700/50 text-sky-300"
                  : liveStatus.engine.active === "python"
                    ? "bg-violet-950/50 border-violet-700/50 text-violet-300"
                    : "bg-[#181C25] border-[#242936] text-slate-300"
              }`}
              title={`Controlador ativo: ${liveStatus.engine.effectiveLabel}`}
            >
              <Radio className="w-3 h-3" />
              <span>
                {liveStatus.engine.effectiveLabel}
                {liveStatus.engine.active === "python"
                  ? ` · ${
                      liveStatus.engine.feederMode === "copy"
                        ? "COPY"
                        : liveStatus.engine.feederMode === "transcode"
                          ? "NORM"
                          : "SLATE"
                    }`
                  : ""}
              </span>
            </span>
          )}
          <span className="px-2.5 py-1 rounded bg-[#181C25] border border-[#242936] text-slate-200">
            {liveStatus?.encoder?.width || 1280}x{liveStatus?.encoder?.height || 720} ·{" "}
            {liveStatus?.broadcast.fps || liveStatus?.encoder?.fps || 30}fps ·{" "}
            {liveStatus?.broadcast.bitrate || `${liveStatus?.encoder?.bitrateKbps || 4200}kbps`}
            {liveStatus?.broadcast.speed && liveStatus.broadcast.speed !== "0x"
              ? ` · ${liveStatus.broadcast.speed}`
              : ""}
          </span>
          <span className="px-2.5 py-1 rounded bg-emerald-950/40 border border-emerald-700/40 text-emerald-300 flex items-center gap-1.5">
            <Clock className="w-3 h-3" />
            <span>
              {safeDelaySeconds > 0
                ? `Delay ${safeDelaySeconds}s`
                : `Buffer .m3u8 ${liveStatus?.dvrWindowSeconds || 120}s`}
            </span>
          </span>
          <button
            type="button"
            onClick={() => onNavigate?.("ibope")}
            className="px-2.5 py-1 rounded bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Users className="w-3 h-3 text-indigo-400" />
            <span>{liveStatus?.audience?.liveViewers ?? 0} online</span>
          </button>
          <a
            href={urls.livePage}
            target="_blank"
            rel="noopener noreferrer"
            className="px-2.5 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-300 flex items-center gap-1.5"
          >
            <ExternalLink className="w-3 h-3" />
            <span>Player /live</span>
          </a>
        </div>
      </div>

      {/* Main Two-Column Playout Console */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (8 cols): Preview Monitor -> Queue IMMEDIATELY BELOW -> DVR/Alerts */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {/* 1. PGM Preview Monitor + Transport Controls */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 bg-[#0A0C10] border-b border-[#242936] gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Tv className={`w-4 h-4 shrink-0 ${isObsOnAir ? "text-sky-400" : "text-rose-500"}`} />
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-200 truncate">
                  Monitor PGM · {isObsOnAir ? "OBS Studio" : activeItem?.title || "Sinal Web TV"}
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                {hlsAvailable
                  ? `Falta ${formatTime(remainingSeconds)} · ${liveStatus?.encoder?.activeCodec || "libx264"}`
                  : liveStatus?.broadcast.active
                    ? "Sincronizando .m3u8..."
                    : "Sinal parado"}
              </div>
            </div>

            <LiveHlsPlayer
              ref={hlsPlayerRef}
              generation={streamGeneration}
              hlsReady={hlsAvailable}
              broadcastActive={broadcastActive}
              hlsDelaySeconds={safeDelaySeconds}
              muted={isMuted}
              onMutedChange={setIsMuted}
              hasCc={Boolean(liveStatus?.subtitles?.hasCc)}
              ccLabel={liveStatus?.subtitles?.ccLabel || null}
              lastError={liveStatus?.broadcast.lastError}
              streamInfoText={
                hlsAvailable
                  ? `${liveStatus?.encoder?.width || 1280}x${liveStatus?.encoder?.height || 720} · ${
                      liveStatus?.encoder?.fps || 30
                    } fps · ${liveStatus?.encoder?.bitrateKbps || 4200} kbps`
                  : undefined
              }
            />

            {/* Precision Timeline Scrubber */}
            <div className="px-4 pt-3 pb-2 bg-[#0A0C10] border-t border-[#242936] space-y-2">
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono text-slate-200 tabular-nums w-16 shrink-0">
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
                    className="w-full h-1.5 bg-[#242936] rounded-full appearance-none cursor-pointer accent-rose-500 disabled:opacity-40 disabled:cursor-not-allowed"
                  />
                </div>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums w-16 text-right shrink-0">
                  {formatTime(totalDuration)}
                </span>
              </div>

              {/* Relative Seek & Exact Timecode */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { label: "-5m", delta: -300 },
                    { label: "-1m", delta: -60 },
                    { label: "-30s", delta: -30 },
                    { label: "-10s", delta: -10 },
                    { label: "+10s", delta: 10 },
                    { label: "+30s", delta: 30 },
                    { label: "+1m", delta: 60 },
                    { label: "+5m", delta: 300 }
                  ].map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      disabled={busyAction !== null || !activeItem || isObsOnAir}
                      onClick={() => handleSeekDelta(btn.delta)}
                      className="px-2 py-1 rounded bg-[#181C25] hover:bg-[#242936] text-slate-300 hover:text-white text-[11px] font-mono tabular-nums cursor-pointer disabled:opacity-40"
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
                    className="w-24 px-2 py-1 rounded bg-[#12151C] border border-[#242936] text-[11px] font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-rose-500 disabled:opacity-40"
                  />
                  <button
                    type="submit"
                    disabled={!activeItem || isObsOnAir || !jumpInput.trim() || busyAction === "seek"}
                    className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    Ir
                  </button>
                </form>
              </div>

              {contentMarkers.length > 0 && !isObsOnAir && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                            : "bg-[#181C25] border-[#242936] text-slate-300 hover:border-slate-500"
                      }`}
                    >
                      {mk.label} · {formatTime(mk.seconds)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Transport Deck */}
            <div className="p-3.5 bg-[#12151C] border-t border-[#242936] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className="font-medium text-slate-200">
                  {isObsOnAir
                    ? "Fonte: OBS Studio ao vivo"
                    : liveStatus?.signalGenerator?.activeLayer === "offline"
                      ? "Fonte: Fora do Ar (corte seco)"
                      : isBreakActive
                        ? "Fonte: Intervalo Comercial"
                        : "Fonte: Motor FFmpeg Contínuo"}
                  {liveStatus?.overlaysBurnedIn ? " · Overlay 30fps" : ""}
                </span>
                <span className="font-mono tabular-nums text-[11px] text-slate-400">
                  {isObsOnAir
                    ? `OBS conectado há ${formatTime(liveStatus?.ingest?.uptimeSeconds || 0)}`
                    : liveStatus?.signalGenerator?.active
                      ? `Frame Queue ${liveStatus.signalGenerator.mediaBufferFrames}/${liveStatus.signalGenerator.mediaBufferCapacity}${
                          liveStatus.signalGenerator.standbyReady ? " · Standby OK" : ""
                        }`
                      : `${formatTime(elapsedSeconds)} / ${formatTime(totalDuration)}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => runControl("playpause", "/api/controls/play-pause")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isPlaying ? "Pausar" : "Retomar"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => runControl("skip", "/api/controls/skip")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>Pular Próximo</span>
                </button>
                <button
                  type="button"
                  onClick={() => runControl("break", "/api/controls/trigger-break")}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-amber-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Disparar Intervalo</span>
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      scheduledBreak ? handleCancelEndBreak() : setShowEndBreakMenu((v) => !v)
                    }
                    disabled={busyAction !== null}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 border ${
                      scheduledBreak
                        ? "bg-amber-600/20 border-amber-500/60 text-amber-200 hover:bg-amber-600/30"
                        : "bg-[#181C25] hover:bg-[#242936] border-[#242936] text-amber-300"
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>
                      {scheduledBreak
                        ? `Fim: ${Math.round((scheduledBreak.durationSeconds / 60) * 10) / 10}m (Cancelar)`
                        : "Agendar Int. Fim"}
                    </span>
                  </button>
                  {showEndBreakMenu && !scheduledBreak && (
                    <div className="absolute left-0 bottom-full mb-2 z-30 bg-[#12151C] border border-[#242936] rounded-lg shadow-xl p-2 flex items-center gap-1.5 whitespace-nowrap">
                      {[1, 2, 3, 5].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => handleScheduleEndBreak(m)}
                          className="px-2.5 py-1 rounded bg-[#181C25] hover:bg-amber-600 text-slate-100 text-[11px] font-mono cursor-pointer"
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
                  className={`ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 border ${
                    emergencyActive
                      ? "bg-rose-600 border-rose-500 hover:bg-rose-500 text-white"
                      : "bg-[#181C25] border-[#242936] hover:bg-[#242936] text-rose-400"
                  }`}
                >
                  <AlertOctagon className="w-3.5 h-3.5" />
                  <span>{emergencyActive ? "Retornar ao ar" : "Fora do ar"}</span>
                </button>
              </div>
              {liveStatus?.subtitles?.burnLabel && (
                <div className="pt-1.5 border-t border-[#242936] text-[11px] font-mono text-emerald-400 truncate">
                  Legenda queimada no vídeo: {liveStatus.subtitles.burnLabel}
                </div>
              )}
            </div>
          </section>

          {/* 2. ACTIVE PLAYOUT QUEUE IMMEDIATELY BELOW PREVIEW */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between px-4 py-2.5 bg-[#0A0C10] border-b border-[#242936] gap-2">
              <div className="flex items-center gap-2">
                <ListVideo className="w-4 h-4 text-indigo-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                  Lista de Exibição ({schedules.length} itens na fila)
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {onNavigate && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigate("files")}
                      className="px-2.5 py-1 rounded bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-[11px] font-medium text-slate-300 hover:text-white cursor-pointer"
                    >
                      Explorar Mídias
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate("schedule")}
                      className="px-2.5 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-[11px] font-medium text-indigo-300 cursor-pointer"
                    >
                      Abrir Fila / Arrastar & Soltar
                    </button>
                  </>
                )}
              </div>
            </div>

            {queueRows.length === 0 ? (
              <div className="px-4 py-8 text-center space-y-2">
                <p className="text-xs text-slate-400">Nenhum item na fila de exibição.</p>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate("schedule")}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium cursor-pointer"
                  >
                    Montar Fila na Grade
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#181C25] z-10 border-b border-[#242936]">
                    <tr className="text-left text-[11px] text-slate-400 uppercase tracking-wider">
                      <th className="px-3 py-2 w-12 font-semibold">#</th>
                      <th className="px-3 py-2 w-20 font-semibold">Horário</th>
                      <th className="px-3 py-2 font-semibold">Programa / Bloco</th>
                      <th className="px-3 py-2 w-20 font-semibold">Duração</th>
                      <th className="px-3 py-2 w-40 text-right font-semibold">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#242936]/70">
                    {queueRows.map((row) => (
                      <tr
                        key={row.id}
                        className={`transition-colors ${
                          row.isCurrent
                            ? "bg-rose-950/25 border-l-2 border-l-rose-500"
                            : "hover:bg-[#181C25]/70"
                        }`}
                      >
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500 tabular-nums">
                          {String(row.absIndex + 1).padStart(2, "0")}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums">
                          {row.isCurrent ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              NO AR
                            </span>
                          ) : (
                            <span className="text-slate-300">{row.eta}</span>
                          )}
                        </td>
                        <td className="px-3 py-2 min-w-[200px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`font-medium truncate max-w-[280px] ${
                                row.isBreak
                                  ? "text-amber-300"
                                  : row.isCurrent
                                    ? "text-white"
                                    : "text-slate-200"
                              }`}
                            >
                              {row.title}
                            </span>
                            {row.ratingTag && (
                              <span className="px-1.5 py-0.5 rounded bg-[#181C25] border border-[#242936] text-[10px] font-mono text-slate-300 shrink-0">
                                {row.ratingTag}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">{row.subtitle}</div>
                          {row.isCurrent && totalDuration > 0 && (
                            <div className="mt-1 h-1 w-full max-w-[260px] bg-[#242936] rounded-full overflow-hidden">
                              <div
                                className="h-full bg-rose-500 transition-all duration-500"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-300 tabular-nums">
                          {row.duration}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            {!row.isCurrent && (
                              <button
                                type="button"
                                onClick={() =>
                                  runControl(`cut-${row.id}`, "/api/controls/cut-to", {
                                    scheduleId: row.id
                                  })
                                }
                                disabled={busyAction !== null}
                                className="px-2 py-1 rounded bg-rose-600/20 hover:bg-rose-600 border border-rose-500/40 text-rose-300 hover:text-white text-[11px] font-medium cursor-pointer disabled:opacity-40"
                                title="Cortar para este item agora"
                              >
                                No Ar
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleMoveQueueItem(row.absIndex, row.absIndex - 1)}
                              disabled={busyAction !== null || row.absIndex === 0}
                              className="p-1 rounded bg-[#181C25] hover:bg-[#242936] text-slate-300 hover:text-white cursor-pointer disabled:opacity-30"
                              title="Subir na fila"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveQueueItem(row.absIndex, row.absIndex + 1)}
                              disabled={busyAction !== null || row.absIndex >= schedules.length - 1}
                              className="p-1 rounded bg-[#181C25] hover:bg-[#242936] text-slate-300 hover:text-white cursor-pointer disabled:opacity-30"
                              title="Descer na fila"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            {!row.isCurrent && (
                              <button
                                type="button"
                                onClick={() => handleRemoveQueueItem(row.id)}
                                disabled={busyAction !== null}
                                className="p-1 rounded bg-[#181C25] hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 cursor-pointer disabled:opacity-30"
                                title="Remover da fila"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 3. DVR Markers + Alert Banner + Callout Triggers */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-400" />
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                    Marcadores de DVR
                  </h2>
                </div>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {Math.round((liveStatus?.dvrWindowSeconds || 75) / 60)} min
                </span>
              </div>
              {dvrMarkers.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Os marcadores aparecem no início de cada programa ou intervalo.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {dvrMarkers.slice(0, 6).map((marker) => {
                    const timeStr = new Date(marker.timestamp).toLocaleTimeString("pt-BR", {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit"
                    });
                    return (
                      <button
                        key={marker.id}
                        type="button"
                        onClick={() => jumpToDvrMarker(marker)}
                        className="px-2 py-1 rounded bg-[#0A0C10] border border-[#242936] hover:border-rose-500 text-left text-[11px] cursor-pointer"
                      >
                        <span className="font-mono text-slate-400 mr-1.5">{timeStr}</span>
                        <span className="text-slate-200 truncate max-w-[130px] inline-block align-bottom">
                          {marker.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                Aviso ao Vivo na Tela
              </h2>
              <form onSubmit={handleSendAlert} className="flex gap-2">
                <input
                  type="text"
                  value={alertInput}
                  onChange={(e) => setAlertInput(e.target.value)}
                  placeholder="Exibido no vídeo .m3u8"
                  maxLength={120}
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936] text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                />
                <button
                  type="submit"
                  disabled={!alertInput.trim() || busyAction === "alert-send"}
                  className="px-3 py-1.5 rounded-lg bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-100 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  Exibir
                </button>
                {liveStatus?.liveAlertText && (
                  <button
                    type="button"
                    onClick={handleClearAlert}
                    disabled={busyAction === "alert-clear"}
                    className="px-2.5 py-1.5 rounded-lg border border-[#242936] text-slate-400 hover:text-slate-100 text-xs font-medium cursor-pointer"
                  >
                    Limpar
                  </button>
                )}
              </form>
            </section>
          </div>

          {(liveStatus?.calloutOverlays?.length || 0) > 0 && (
            <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-2.5">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-rose-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                  Chamadas Dinâmicas ao Vivo
                </h2>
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
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer disabled:opacity-50 ${
                      ov.triggered
                        ? "bg-rose-600/20 border-rose-500 text-rose-300"
                        : "bg-[#0A0C10] border-[#242936] text-slate-200 hover:border-rose-500"
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{ov.triggered ? `No ar: ${ov.name}` : `Disparar: ${ov.name}`}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* RIGHT COLUMN (4 cols): HLS Distribution, Python + FFmpeg Inspector, OBS RTMP, External Push */}
        <div className="xl:col-span-4 space-y-4 min-w-0">
          {/* 1. HLS Output + Encoder Settings */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                  Motor FFmpeg Leve · Saída HLS
                </h2>
                <p className="text-xs text-slate-400 mt-1 tabular-nums truncate">
                  {liveStatus?.broadcast.active
                    ? `${liveStatus.encoder?.width || 1280}x${liveStatus.encoder?.height || 720} · ${
                        liveStatus.broadcast.fps
                      }fps · ${liveStatus.broadcast.bitrate} · #${streamGeneration}`
                    : "Sinal parado"}
                </p>
                {liveStatus?.broadcast.active && (
                  <p className="text-[11px] text-emerald-400 mt-0.5 tabular-nums">
                    Delay de entrada: {safeDelaySeconds}s · Overlay{" "}
                    {liveStatus.compositor?.active
                      ? `${liveStatus.compositor.actualFps || 30} fps`
                      : "em espera"}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowEncoderPanel((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium cursor-pointer border whitespace-nowrap ${
                    showEncoderPanel
                      ? "bg-[#181C25] border-rose-500 text-slate-100"
                      : "bg-[#0A0C10] border-[#242936] text-slate-200 hover:bg-[#181C25]"
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>{showEncoderPanel ? "Ocultar" : "Encoder"}</span>
                </button>
                {liveStatus?.broadcast.active ? (
                  <button
                    type="button"
                    onClick={() => runControl("broadcast-stop", "/api/live/broadcast/stop")}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-100 text-xs font-medium cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    <span>Parar</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => runControl("broadcast-start", "/api/live/broadcast/start", {})}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer"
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

            <div className="space-y-1.5 pt-2 border-t border-[#242936]">
              {[
                { key: "hls", label: "Sinal HLS (.m3u8 com delay >=15s)", url: urls.hlsUrl, open: false },
                { key: "m3u", label: "Playlist IPTV (.m3u)", url: `${fallbackOrigin}/api/live.m3u`, open: true },
                { key: "epg_xml", label: "Guia EPG XMLTV (/api/epg)", url: `${fallbackOrigin}/api/epg`, open: true },
                { key: "live", label: "Player Público (/live)", url: urls.livePage, open: true }
              ].map((link) => (
                <div
                  key={link.key}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936]"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-200">{link.label}</div>
                    <div className="text-[10px] font-mono text-slate-500 truncate">{link.url}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => copyText(link.key, link.url)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-[#181C25] cursor-pointer"
                      title="Copiar link"
                    >
                      {copiedKey === link.key ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {link.open && (
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-[#181C25]"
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

          {/* 2. Python + FFmpeg Media & Signal Telemetry */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-400 shrink-0" />
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                    Inspetor Python · EBU R128 & Sinal
                  </h2>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5 font-mono">
                  {pythonEnv?.available
                    ? `${pythonEnv.pythonVersion || "Python 3"} · ${
                        pythonEnv.ffprobeAvailable ? "ffprobe OK" : "sem ffprobe"
                      }`
                    : "Verificando ambiente Python..."}
                </p>
              </div>
              <button
                type="button"
                disabled={analyzingCurrent || !currentMediaId || !pythonEnv?.available}
                onClick={handleAnalyzeCurrent}
                className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-[11px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                {analyzingCurrent ? "Analisando..." : "Analisar Atual"}
              </button>
            </div>

            {currentReport ? (
              <div className="p-3 rounded-lg bg-[#0A0C10] border border-[#242936] space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-200 truncate">
                    {nowPlaying?.currentContent?.title}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold uppercase shrink-0 ${
                      currentReport.integrity.status === "ok"
                        ? "bg-emerald-950/60 text-emerald-300 border border-emerald-700/40"
                        : currentReport.integrity.status === "warning"
                          ? "bg-amber-950/60 text-amber-300 border border-amber-700/40"
                          : "bg-rose-950/60 text-rose-300 border border-rose-700/40"
                    }`}
                  >
                    {currentReport.integrity.status === "ok" ? (
                      <ShieldCheck className="w-3 h-3" />
                    ) : (
                      <AlertTriangle className="w-3 h-3" />
                    )}
                    {currentReport.integrity.status}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="p-2 rounded bg-[#12151C] border border-[#242936]">
                    <div className="text-[10px] text-slate-500 flex items-center gap-1">
                      <Volume2 className="w-3 h-3" /> LUFS
                    </div>
                    <div className="text-slate-100 mt-0.5">
                      {currentReport.loudness.integratedLufs !== null
                        ? `${currentReport.loudness.integratedLufs} LUFS`
                        : "N/A"}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#12151C] border border-[#242936]">
                    <div className="text-[10px] text-slate-500">True Peak</div>
                    <div className="text-slate-100 mt-0.5">
                      {currentReport.loudness.truePeakDbtp !== null
                        ? `${currentReport.loudness.truePeakDbtp} dBTP`
                        : "N/A"}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#12151C] border border-[#242936]">
                    <div className="text-[10px] text-slate-500">Codec / FPS</div>
                    <div className="text-slate-100 mt-0.5 truncate">
                      {currentReport.media.videoCodec || "?"} · {currentReport.media.fps || 30}
                    </div>
                  </div>
                </div>

                {currentReport.integrity.notes?.length > 0 && (
                  <div className="text-[11px] text-slate-400">
                    {currentReport.integrity.notes.slice(0, 2).join(" · ")}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-2.5 rounded-lg bg-[#0A0C10] border border-[#242936] text-[11px] text-slate-400">
                {currentMediaId
                  ? "Clique em \"Analisar Atual\" para medir LUFS EBU R128, codecs e integridade via Python."
                  : "Nenhuma mídia principal em execução no momento."}
              </div>
            )}

            <div className="pt-2 border-t border-[#242936] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-slate-300">
                  Auditoria do Sinal HLS Ao Vivo
                </span>
                <button
                  type="button"
                  disabled={analyzingLive || !hlsAvailable || !pythonEnv?.available}
                  onClick={handleAnalyzeLiveSignal}
                  className="px-2.5 py-1 rounded bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-[11px] text-slate-200 cursor-pointer disabled:opacity-40"
                >
                  {analyzingLive ? "Verificando..." : "Auditar .m3u8"}
                </button>
              </div>
              {liveHealth && (
                <div className="p-2.5 rounded-lg bg-[#0A0C10] border border-[#242936] text-[11px] font-mono space-y-1 tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className={liveHealth.status === "ok" ? "text-emerald-400" : "text-amber-300"}>
                      Sinal {liveHealth.status.toUpperCase()}
                    </span>
                    <span className="text-slate-400">
                      {liveHealth.width || 1280}x{liveHealth.height || 720} · {liveHealth.fps || 30}fps
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Buffer Playlist: {liveHealth.segmentCount ?? 0} segs (~
                    {liveHealth.bufferedSeconds ?? 0}s) · Áudio:{" "}
                    {liveHealth.hasAudio ? "Sim" : "Não"}
                  </div>
                  {liveHealth.notes && <div className="text-slate-500">{liveHealth.notes}</div>}
                </div>
              )}
            </div>
          </section>

          {/* 3. OBS Studio RTMP Ingest */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <RadioReceiver className="w-4 h-4 text-sky-400 shrink-0" />
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                    Entrada OBS Studio (RTMP)
                  </h2>
                </div>
                <p className="text-xs mt-0.5 tabular-nums">
                  {liveStatus?.ingest?.connected ? (
                    <span className="text-sky-400">
                      Conectado · {liveStatus.ingest.bitrateKbps} kbps ·{" "}
                      {formatTime(liveStatus.ingest.uptimeSeconds)}
                    </span>
                  ) : liveStatus?.ingest?.listening ? (
                    <span className="text-emerald-400">
                      Aguardando OBS na porta {liveStatus.ingest.port}
                    </span>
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
                    className="p-1.5 rounded-md bg-[#181C25] border border-[#242936] text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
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
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer border whitespace-nowrap ${
                    liveStatus?.ingest?.enabled
                      ? "bg-[#181C25] border-[#242936] text-slate-200 hover:bg-[#242936]"
                      : "bg-sky-600 border-sky-500 text-white hover:bg-sky-500"
                  }`}
                >
                  {liveStatus?.ingest?.enabled ? "Desativar" : "Ativar"}
                </button>
              </div>
            </div>

            {liveStatus?.ingest && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936]">
                  <div className="min-w-0">
                    <div className="text-[10px] text-slate-500">Servidor RTMP</div>
                    <div className="text-[11px] font-mono text-slate-200 truncate">
                      {liveStatus.ingest.serverUrl}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText("ingest-url", liveStatus.ingest?.serverUrl || "")}
                    className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
                  >
                    {copiedKey === "ingest-url" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936]">
                  <div className="min-w-0">
                    <div className="text-[10px] text-slate-500">Chave de transmissão</div>
                    <div className="text-[11px] font-mono text-slate-200 truncate">
                      {showStreamKey ? liveStatus.ingest.streamKey : "••••••••••••••••••••"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowStreamKey((v) => !v)}
                      className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer"
                    >
                      {showStreamKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText("ingest-key", liveStatus.ingest?.streamKey || "")}
                      className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer"
                    >
                      {copiedKey === "ingest-key" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("ingest-regen", "/api/live/ingest/regenerate-key")}
                      className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer disabled:opacity-50"
                      title="Gerar nova chave"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(liveStatus.ingest.autoTakeover)}
                      onChange={(e) =>
                        runControl("ingest-takeover", "/api/live/ingest/config", {
                          autoTakeover: e.target.checked
                        })
                      }
                      className="rounded border-[#242936] bg-[#0A0C10] text-rose-600 focus:ring-0"
                    />
                    <span>Entrar ao ar automaticamente</span>
                  </label>

                  {isObsOnAir ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("mode-playout", "/api/live/mode", { mode: "playout" })}
                      className="px-2.5 py-1 rounded bg-[#181C25] hover:bg-[#242936] border border-[#242936] text-slate-100 text-[11px] font-medium cursor-pointer"
                    >
                      Voltar Playout
                    </button>
                  ) : liveStatus.ingest.connected ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runControl("mode-obs", "/api/live/mode", { mode: "obs_live" })}
                      className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium cursor-pointer"
                    >
                      Cortar p/ OBS
                    </button>
                  ) : null}
                </div>
              </div>
            )}
          </section>

          {/* 4. External RTMP Push */}
          <section className="bg-[#12151C] border border-[#242936] rounded-xl p-4 space-y-2.5">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                Retransmitir (RTMP Externo)
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {liveStatus?.rtmp.active
                  ? `Enviando para ${liveStatus.rtmp.destinationMasked} · ${liveStatus.rtmp.bitrate}`
                  : "YouTube, Twitch ou servidor RTMP."}
              </p>
            </div>
            {liveStatus?.rtmp.active ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-300 font-mono tabular-nums">
                  {liveStatus.rtmp.fps} fps · {formatTime(liveStatus.rtmp.uptimeSeconds)}
                </span>
                <button
                  type="button"
                  onClick={() => runControl("rtmp-stop", "/api/live/rtmp/stop")}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#181C25] hover:bg-[#242936] text-slate-100 text-xs font-medium cursor-pointer"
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
                  placeholder={liveStatus?.rtmp.destinationMasked || "rtmp://a.rtmp.youtube.com/live2/..."}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936] text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={rtmpPreset}
                    onChange={(e) => setRtmpPreset(e.target.value as "480p" | "720p" | "1080p")}
                    className="px-2 py-1.5 rounded-lg bg-[#0A0C10] border border-[#242936] text-xs text-slate-200"
                  >
                    <option value="480p">480p</option>
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busyAction === "rtmp-start" || !liveStatus?.ffmpegAvailable}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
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
    </div>
  );
}
