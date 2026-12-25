/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState } from "react";
import {
  SkipForward,
  Play,
  Pause,
  Copy,
  Check,
  Volume2,
  VolumeX,
  Radio,
  AlertTriangle,
  RefreshCw,
  SlidersHorizontal,
  ExternalLink,
  Film,
  RotateCcw,
  Rewind,
  FastForward,
  Coffee,
  ShieldAlert,
} from "lucide-react";
import LiveHlsPlayer, { type LiveHlsPlayerHandle } from "../LiveHlsPlayer.js";
import type { Content, NowPlayingState, PlayoutConfig, PlaylistScheduleItem, Series } from "../../types.js";

export interface LiveStatusPayload {
  gstreamerAvailable?: boolean;
  gstreamerVersion?: string;
  gstreamer?: {
    available?: boolean;
    version?: string;
    recommendedEncoder?: string;
    missingRequired?: string[];
    note?: string;
  };
  worker?: {
    mode?: "all" | "control" | "worker";
    workerId?: string;
    tokenConfigured?: boolean;
    mediamtxUrl?: string;
    obsTransport?: "rtmp_mediamtx" | "srt";
  };
  ffmpegAvailable?: boolean;
  ffmpegVersion?: string;
  generation: number;
  encoder?: {
    preset?: string;
    width?: number;
    height?: number;
    bitrateKbps?: number;
    fps?: number;
    audioKbps?: number;
    keyintSeconds?: number;
    activeCodec?: string;
    speedPreset?: string;
    outputMode?: "multi_ts" | "hls_only";
    hlsSegmentSeconds?: number;
    hlsListSize?: number;
    ringBufferMb?: number;
    overlayCompositorEnabled?: boolean;
    overlayCaptureFps?: number;
    overlayCaptureWidth?: number;
    cpuThreads?: number;
    renderBufferSeconds?: number;
  };
  signalGenerator?: {
    active?: boolean;
    activeLayer?: "offline" | "media" | "obs_live";
    clockTicks?: number;
    droppedTicks?: number;
    masterCodec?: string;
  };
  broadcast?: {
    active?: boolean;
    programMode?: "auto" | "playout" | "obs_live";
    activeSource?: "playout" | "obs_live";
    width?: number;
    height?: number;
    hlsReady?: boolean;
    uptimeSeconds?: number;
    currentTitle?: string;
    fps?: string;
    bitrate?: string;
    speed?: string;
    activeCodec?: string;
    lastError?: string | null;
  };
  ingest?: {
    connected?: boolean;
    listening?: boolean;
    bitrateKbps?: number;
  };
  compositor?: {
    active?: boolean;
    actualFps?: number;
    targetFps?: number;
    width?: number;
    height?: number;
    frameBytes?: number;
    captureMode?: string;
    lastError?: string | null;
  };
  hub?: {
    active?: boolean;
    clients?: number;
    inputBitrateKbps?: number;
    ringBufferUsedBytes?: number;
    ringBufferCapBytes?: number;
    ringBufferMb?: number;
    hlsRemuxRunning?: boolean;
    hlsSegmentSeconds?: number;
    rtmpRelayRunning?: boolean;
    srtRunning?: boolean;
    udpRunning?: boolean;
  };
  srt?: {
    active?: boolean;
    running?: boolean;
    mode?: "caller" | "listener";
    uri?: string;
    uriMasked?: string;
    latencyMs?: number;
    lastError?: string | null;
  };
  udp?: {
    active?: boolean;
    running?: boolean;
    host?: string;
    port?: number;
    ttl?: number;
    lastError?: string | null;
  };
  normalizer?: {
    running?: boolean;
    queueLength?: number;
  };
  liveAlertText?: string;
  urls?: {
    hlsUrl?: string;
    mpegtsUrl?: string;
    epgUrl?: string;
    epgJsonUrl?: string;
    livePage?: string;
  };
}

interface VtxMonitorViewProps {
  nowPlaying: NowPlayingState | null;
  config: PlayoutConfig | null;
  liveStatus: LiveStatusPayload | null;
  schedules: (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[];
  onRefresh: () => void;
  onNavigateSettings: () => void;
  onNavigateObs: () => void;
}

function formatTimecode(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h, m, r].map((n) => String(n).padStart(2, "0")).join(":");
}

function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export default function VtxMonitorView({
  nowPlaying,
  config,
  liveStatus,
  schedules,
  onRefresh,
  onNavigateSettings,
  onNavigateObs,
}: VtxMonitorViewProps) {
  const playerRef = useRef<LiveHlsPlayerHandle | null>(null);
  const [muted, setMuted] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [alertInput, setAlertInput] = useState("");
  const [showAlertBox, setShowAlertBox] = useState(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const mpegtsUrl = liveStatus?.urls?.mpegtsUrl || `${origin}/live/stream.ts`;
  const hlsUrl = liveStatus?.urls?.hlsUrl || `${origin}/live/hls/stream.m3u8`;
  const epgUrl = liveStatus?.urls?.epgUrl || `${origin}/epg.xml`;
  const gstreamerMissing = liveStatus?.gstreamerAvailable === false;
  const hlsWindow = liveStatus?.encoder?.hlsListSize || 10;

  const broadcastActive = Boolean(liveStatus?.broadcast?.active);
  const hlsReady = Boolean(liveStatus?.broadcast?.hlsReady);
  const speedNum = parseFloat(String(liveStatus?.broadcast?.speed || "0").replace("x", "")) || 0;
  const speedTone = !broadcastActive
    ? "text-slate-400"
    : speedNum >= 0.96
      ? "text-emerald-400"
      : speedNum >= 0.8
        ? "text-amber-400"
        : "text-rose-400";

  const showFeedback = (text: string, tone: "ok" | "err" = "ok") => {
    setFeedback({ text, tone });
    setTimeout(() => setFeedback((prev) => (prev?.text === text ? null : prev)), 3200);
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {}
  };

  const runAction = async (
    key: string,
    url: string,
    init: RequestInit = { method: "POST" },
    successLabel?: string
  ) => {
    setBusyAction(key);
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showFeedback(err?.error || "Falha ao executar comando.", "err");
      } else if (successLabel) {
        showFeedback(successLabel, "ok");
      }
      onRefresh();
    } catch {
      showFeedback("Sem resposta do servidor.", "err");
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePlay = () => runAction("play", "/api/controls/play-pause");

  const handleSkipNext = () => runAction("next", "/api/controls/skip", { method: "POST" }, "Avançado para o próximo item.");

  const handleSeekDelta = (deltaSeconds: number) =>
    runAction(
      `seek:${deltaSeconds}`,
      "/api/controls/seek",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deltaSeconds }),
      },
      deltaSeconds > 0 ? `+${deltaSeconds}s aplicados.` : `${deltaSeconds}s aplicados.`
    );

  const handleTriggerBreak = () =>
    runAction("break", "/api/controls/trigger-break", { method: "POST" }, "Intervalo acionado.");

  const handleToggleEmergency = () =>
    runAction(
      "emergency",
      "/api/controls/toggle-emergency",
      { method: "POST" },
      config?.emergencyActive ? "Modo emergência desativado." : "Modo emergência ativado."
    );

  const handleRestartEncoder = () =>
    runAction("restart", "/api/live/encoder/restart", { method: "POST" }, "Encoder reiniciado.");

  const handleSwitchMode = (mode: "auto" | "playout" | "obs_live") =>
    runAction(`mode:${mode}`, "/api/live/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });

  const handleToggleConfigFlag = (patch: Partial<PlayoutConfig>, key: string) =>
    runAction(key, "/api/controls/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });

  const handleSendAlert = (e: React.FormEvent) => {
    e.preventDefault();
    const message = alertInput.trim();
    if (!message) return;
    void runAction(
      "alert",
      "/api/live/alert",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      },
      "Aviso exibido na tela."
    ).then(() => {
      setAlertInput("");
      setShowAlertBox(false);
    });
  };

  const handleClearAlert = () =>
    runAction("alert-clear", "/api/live/alert", { method: "DELETE" }, "Aviso removido.");

  const currentItem = nowPlaying?.isBreakActive ? nowPlaying.currentBreakAsset : nowPlaying?.currentContent;
  const elapsed = nowPlaying?.isBreakActive ? nowPlaying.breakElapsedSeconds : nowPlaying?.elapsedSeconds || 0;
  const duration = currentItem?.duration || 0;
  const progressPct = duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0;

  const activeLayer = liveStatus?.signalGenerator?.activeLayer || "offline";
  const layerLabel =
    activeLayer === "obs_live" ? "OBS ao vivo" : activeLayer === "media" ? "Playout" : "Último frame";
  const ringUsedBytes = liveStatus?.hub?.ringBufferUsedBytes || 0;
  const ringUsedMb = (ringUsedBytes / (1024 * 1024)).toFixed(1);
  const ringCapMb = liveStatus?.hub?.ringBufferMb || liveStatus?.encoder?.ringBufferMb || 8;
  const outputLabel =
    liveStatus?.encoder?.outputMode === "hls_only" ? "HLS direto" : "Multi-protocolo TS";

  const compActive = Boolean(liveStatus?.compositor?.active);
  const compBytes = liveStatus?.compositor?.frameBytes || 0;
  const compFps = liveStatus?.compositor?.actualFps ?? 0;
  const compStatusText = !compActive
    ? "Desligado"
    : compBytes <= 68
      ? "Aguardando frame"
      : `${Math.round(compBytes / 1024)} KB · ${compFps} fps`;
  const compStatusTone = !compActive
    ? "text-slate-500"
    : compBytes <= 68
      ? "text-amber-400"
      : "text-emerald-400";

  const currentArt =
    (nowPlaying?.isBreakActive
      ? undefined
      : nowPlaying?.currentContent?.backdropUrl || nowPlaying?.currentContent?.posterUrl) ||
    undefined;

  const upNextItems = schedules
    .filter((s) => s.content && s.content.id !== nowPlaying?.currentContent?.id)
    .slice(0, 4);

  return (
    <div className="space-y-5">
      {gstreamerMissing && (
        <div className="px-4 py-3 rounded-xl border border-amber-500/35 bg-amber-950/20 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 text-amber-200 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              <strong>GStreamer 1.0 ausente neste ambiente.</strong> O feed ao vivo, HLS rolante, SRT e UDP operam no
              container Docker com GStreamer; biblioteca FFmpeg, Timeline 24/7, TMDb e EPG XMLTV seguem ativos aqui.
            </span>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="px-2.5 py-1 rounded-md border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 shrink-0 cursor-pointer"
          >
            Ver diagnóstico
          </button>
        </div>
      )}

      {/* Primary Monitor Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Dominant 16:9 Monitor */}
        <div className="xl:col-span-8 space-y-3">
          <div className="relative rounded-xl overflow-hidden vtx-monitor-frame">
            <LiveHlsPlayer
              ref={playerRef}
              generation={liveStatus?.generation || 1}
              hlsReady={hlsReady}
              broadcastActive={broadcastActive}
              muted={muted}
              onMutedChange={setMuted}
              lastError={liveStatus?.broadcast?.lastError || null}
              minimal
              hideControls
              aspectVideo
            />
          </div>

          {/* Slim Monitor Transport & Output Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-slate-400 font-mono tabular-nums">
              <span className={broadcastActive ? "text-emerald-400" : "text-slate-500"}>
                {broadcastActive ? "Sinal ativo" : "Parado"}
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>{layerLabel}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>
                {liveStatus?.broadcast?.width || 1280}×{liveStatus?.broadcast?.height || 720}
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>{outputLabel}</span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#202530] bg-[#12151B] hover:bg-[#191E27] text-xs text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                {muted ? <VolumeX className="w-3.5 h-3.5 text-slate-400" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-400" />}
                <span>{muted ? "Mudo" : "Som"}</span>
              </button>
              <button
                type="button"
                onClick={() => playerRef.current?.reloadStream()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#202530] bg-[#12151B] hover:bg-[#191E27] text-xs text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                title="Sincronizar na borda ao vivo"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                <span>Sincronizar</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleRestartEncoder}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#202530] bg-[#12151B] hover:bg-[#191E27] text-xs text-slate-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                title="Reiniciar worker GStreamer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                <span>Reiniciar</span>
              </button>
              <a
                href="/live"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#202530] bg-[#12151B] hover:bg-[#191E27] text-xs text-slate-200 transition-colors whitespace-nowrap"
              >
                <span>Camada HTML</span>
                <ExternalLink className="w-3 h-3 text-slate-400" />
              </a>
            </div>
          </div>

          {/* Direct Signal & EPG URLs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="vtx-panel rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200 truncate">
                  MPEG-TS <span className="text-emerald-400 font-normal">· VLC</span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{mpegtsUrl}</div>
              </div>
              <button
                type="button"
                onClick={() => copyText("ts", mpegtsUrl)}
                className="px-2 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#202530] text-xs text-slate-100 inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap transition-colors"
              >
                {copiedKey === "ts" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="vtx-panel rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200 truncate">
                  HLS rolante <span className="text-slate-400 font-normal">· {hlsWindow} seg.</span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{hlsUrl}</div>
              </div>
              <button
                type="button"
                onClick={() => copyText("hls", hlsUrl)}
                className="px-2 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#202530] text-xs text-slate-100 inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap transition-colors"
              >
                {copiedKey === "hls" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="vtx-panel rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200 truncate">
                  EPG XMLTV <span className="text-slate-400 font-normal">· Guia 24/7</span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{epgUrl}</div>
              </div>
              <button
                type="button"
                onClick={() => copyText("epg", epgUrl)}
                className="px-2 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#202530] text-xs text-slate-100 inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap transition-colors"
              >
                {copiedKey === "epg" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>

        {/* Clean Minimalist Control Rail */}
        <aside className="xl:col-span-4 vtx-panel rounded-xl divide-y divide-[#202530]">
          {/* Real Telemetry Readouts */}
          <div className="p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-white">Desempenho do sinal</h2>
              <button
                type="button"
                onClick={onNavigateSettings}
                className="inline-flex items-center gap-1 text-xs text-rose-400 hover:text-rose-300 cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Ajustar</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 font-mono tabular-nums text-sm">
              <div>
                <div className="text-[11px] font-sans text-slate-400">Velocidade</div>
                <div className={`text-lg font-semibold ${speedTone}`}>
                  {liveStatus?.broadcast?.speed || "0x"}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-sans text-slate-400">Quadros / s</div>
                <div className="text-lg font-semibold text-white">
                  {liveStatus?.broadcast?.fps || "0"} fps
                </div>
              </div>
              <div>
                <div className="text-[11px] font-sans text-slate-400">Taxa real</div>
                <div className="text-xs font-medium text-slate-200 mt-0.5">
                  {liveStatus?.hub?.inputBitrateKbps
                    ? `${liveStatus.hub.inputBitrateKbps} kbps`
                    : liveStatus?.broadcast?.bitrate || "0"}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-sans text-slate-400">Clientes TS</div>
                <div className="text-xs font-medium text-slate-200 mt-0.5">
                  {liveStatus?.hub?.clients ?? 0} conectados
                </div>
              </div>
              <div>
                <div className="text-[11px] font-sans text-slate-400">Anel RAM</div>
                <div className="text-xs font-medium text-slate-200 mt-0.5">
                  {ringUsedMb} / {ringCapMb} MB
                </div>
              </div>
              <div>
                <div className="text-[11px] font-sans text-slate-400">Descartados / No ar</div>
                <div className="text-xs font-medium text-slate-200 mt-0.5">
                  {liveStatus?.signalGenerator?.droppedTicks ?? 0} · {formatUptime(liveStatus?.broadcast?.uptimeSeconds || 0)}
                </div>
              </div>
            </div>

            {/* Compact MCR Worker & Active Outputs */}
            <div className="mt-3 pt-3 border-t border-[#202530] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
              <span className="text-slate-400 truncate">
                Worker:{" "}
                <strong className={liveStatus?.gstreamerAvailable ? "text-emerald-400" : "text-amber-400"}>
                  {liveStatus?.worker?.workerId || "vtx-edge"}
                </strong>{" "}
                ({liveStatus?.worker?.mode || "all"})
              </span>
              <span className="text-slate-500">
                {[
                  liveStatus?.hub?.active ? "TS" : null,
                  liveStatus?.hub?.hlsRemuxRunning ? "HLS" : null,
                  liveStatus?.hub?.srtRunning || liveStatus?.srt?.active ? "SRT" : null,
                  liveStatus?.hub?.udpRunning || liveStatus?.udp?.active ? "UDP" : null,
                  liveStatus?.hub?.rtmpRelayRunning ? "RTMP" : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Sem saída ativa"}
              </span>
            </div>
          </div>

          {/* Transport & Advanced Live Controls */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Controle ao vivo</h2>
              {feedback && (
                <span className={`text-[11px] ${feedback.tone === "err" ? "text-rose-400" : "text-emerald-400"}`}>
                  {feedback.text}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleTogglePlay}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs font-medium text-slate-100 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {nowPlaying?.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{nowPlaying?.isPlaying ? "Pausar" : "Retomar"}</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleSkipNext}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs font-medium text-slate-100 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>Próximo</span>
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleSeekDelta(-30)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-md border border-[#202530] hover:bg-[#191E27] text-[11px] font-mono text-slate-300 cursor-pointer disabled:opacity-45"
                title="Voltar 30 segundos"
              >
                <Rewind className="w-3 h-3" />
                <span>30s</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleSeekDelta(30)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-md border border-[#202530] hover:bg-[#191E27] text-[11px] font-mono text-slate-300 cursor-pointer disabled:opacity-45"
                title="Avançar 30 segundos"
              >
                <FastForward className="w-3 h-3" />
                <span>30s</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleTriggerBreak}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-md border border-[#202530] hover:bg-[#191E27] text-[11px] text-slate-300 cursor-pointer disabled:opacity-45"
                title="Disparar intervalo comercial"
              >
                <Coffee className="w-3 h-3" />
                <span>Break</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleToggleEmergency}
                className={`inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-md border text-[11px] cursor-pointer disabled:opacity-45 transition-colors ${
                  config?.emergencyActive
                    ? "bg-rose-600/20 border-rose-500/50 text-rose-300"
                    : "border-[#202530] hover:border-rose-500/40 text-slate-300 hover:text-rose-300"
                }`}
                title="Ativar ou desativar tela de emergência"
              >
                <ShieldAlert className="w-3 h-3" />
                <span>SOS</span>
              </button>
            </div>

            {/* Source Switcher */}
            <div className="flex items-center gap-1 p-1 bg-[#0B0D11] rounded-md border border-[#202530]">
              {(
                [
                  { id: "auto", label: "Auto" },
                  { id: "playout", label: "Playout" },
                  { id: "obs_live", label: "OBS" },
                ] as const
              ).map((opt) => {
                const active = (liveStatus?.broadcast?.programMode || "auto") === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSwitchMode(opt.id)}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                      active ? "bg-rose-600 text-white" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>
                Entrada OBS:{" "}
                <strong className={liveStatus?.ingest?.connected ? "text-emerald-400" : "text-slate-300"}>
                  {liveStatus?.ingest?.connected ? "Conectado" : liveStatus?.ingest?.listening ? "Aguardando" : "Desligada"}
                </strong>
              </span>
              <button
                type="button"
                onClick={onNavigateObs}
                className="text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Abrir OBS</span>
              </button>
            </div>
          </div>

          {/* Quick Overlay Layer Toggles */}
          <div className="p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Camadas na tela</h2>
              <span className={`text-[11px] font-mono tabular-nums ${compStatusTone}`}>
                {compStatusText}
              </span>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() =>
                  handleToggleConfigFlag({ showAutoWatermark: config?.showAutoWatermark === false }, "wm")
                }
                className="w-full flex items-center justify-between px-3 py-1.5 rounded-md border border-[#202530] hover:bg-[#171B23] text-xs transition-colors cursor-pointer"
              >
                <span className="text-slate-200">Logo VTX (marca d’água)</span>
                <span className={config?.showAutoWatermark !== false ? "text-emerald-400" : "text-slate-500"}>
                  {config?.showAutoWatermark !== false ? "Visível" : "Oculta"}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleToggleConfigFlag({ showAutoLowerThird: config?.showAutoLowerThird === false }, "lt")
                }
                className="w-full flex items-center justify-between px-3 py-1.5 rounded-md border border-[#202530] hover:bg-[#171B23] text-xs transition-colors cursor-pointer"
              >
                <span className="text-slate-200">Lower Third (No Ar / A Seguir)</span>
                <span className={config?.showAutoLowerThird !== false ? "text-emerald-400" : "text-slate-500"}>
                  {config?.showAutoLowerThird !== false ? "Visível" : "Oculto"}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleToggleConfigFlag({ showAutoRatingBadge: config?.showAutoRatingBadge === false }, "rating")
                }
                className="w-full flex items-center justify-between px-3 py-1.5 rounded-md border border-[#202530] hover:bg-[#171B23] text-xs transition-colors cursor-pointer"
              >
                <span className="text-slate-200">Selo ClassInd quadrado</span>
                <span className={config?.showAutoRatingBadge !== false ? "text-emerald-400" : "text-slate-500"}>
                  {config?.showAutoRatingBadge !== false ? "Visível" : "Oculto"}
                </span>
              </button>
            </div>
          </div>

          {/* Emergency Alert */}
          <div className="p-4 space-y-2">
            {liveStatus?.liveAlertText ? (
              <div className="flex items-center justify-between gap-2 text-xs text-amber-300">
                <span className="truncate">Aviso: {liveStatus.liveAlertText}</span>
                <button
                  type="button"
                  onClick={handleClearAlert}
                  className="text-slate-300 hover:text-white underline shrink-0 cursor-pointer"
                >
                  Limpar
                </button>
              </div>
            ) : !showAlertBox ? (
              <button
                type="button"
                onClick={() => setShowAlertBox(true)}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-[#202530] hover:border-amber-500/50 text-xs text-slate-300 hover:text-amber-300 transition-colors cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Enviar aviso na tela</span>
              </button>
            ) : (
              <form onSubmit={handleSendAlert} className="space-y-2">
                <input
                  type="text"
                  value={alertInput}
                  onChange={(e) => setAlertInput(e.target.value)}
                  placeholder="Mensagem urgente..."
                  className="w-full px-3 py-1.5 text-xs rounded-md vtx-input placeholder:text-slate-500"
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                  >
                    Exibir
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAlertBox(false)}
                    className="px-3 py-1.5 rounded-md border border-[#252B38] text-xs text-slate-300 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            )}
          </div>
        </aside>
      </div>

      {/* Now / Next Program Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 vtx-panel rounded-xl p-4 flex items-center gap-4">
          <div className="w-24 aspect-video rounded-md overflow-hidden bg-[#090B0E] border border-[#202530] shrink-0 flex items-center justify-center">
            {currentArt ? (
              <img
                src={currentArt}
                alt={currentItem?.title || "Em exibição"}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <Film className="w-5 h-5 text-slate-500" />
            )}
          </div>
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Agora na VTX</span>
              <span className="font-mono tabular-nums">
                {formatTimecode(elapsed)} / {formatTimecode(duration)}
              </span>
            </div>
            <div className="text-sm font-medium text-white truncate">
              {currentItem?.title || "Aguardando mídia na fila"}
            </div>
            <div className="h-1 bg-[#1D222D] rounded-full overflow-hidden">
              <div
                className="h-full bg-rose-600 transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 vtx-panel rounded-xl p-4 space-y-2">
          <div className="text-xs font-medium text-slate-400">A seguir na programação</div>
          {upNextItems.length === 0 ? (
            <div className="text-xs text-slate-500 py-1">Nenhum item adicional na fila imediata.</div>
          ) : (
            <div className="space-y-1.5">
              {upNextItems.map((item, idx) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 text-xs text-slate-200"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-slate-500 font-mono w-4 shrink-0">{idx + 1}.</span>
                    <span className="truncate">{item.content?.title}</span>
                  </div>
                  <span className="font-mono text-slate-400 tabular-nums shrink-0">
                    {formatTimecode(item.content?.duration || 0)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
