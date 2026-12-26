/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import { Check, Cpu, Download, FileCode, RefreshCw, RotateCcw, Save, Sliders, Terminal, X } from "lucide-react";
import type {
  EncoderConfigSnapshot,
  EncoderHardwareId,
  EncoderHardwareOption,
} from "../types.js";

interface HardwareApiResponse {
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  options: EncoderHardwareOption[];
  current: EncoderConfigSnapshot;
  generation: number;
  lastRestartDurationMs: number;
  lastRestartAt: number | null;
}

interface EngineStatusPayload {
  requested: "auto" | "liquidsoap" | "python" | "node";
  active: "liquidsoap" | "python" | "node";
  effectiveLabel: string;
  liquidsoapAvailable: boolean;
  liquidsoapVersion: string | null;
  liquidsoapRunning: boolean;
  liquidsoapControlPort: number;
  liquidsoapHarborPort: number;
  liquidsoapNormalizeAudio?: boolean;
  liquidsoapTargetLufs?: number;
  liquidsoapSegmentDuration?: number;
  liquidsoapSegments?: number;
  liquidsoapUseOverlay?: boolean;
  liquidsoapUseCustomScript?: boolean;
  liquidsoapScriptPath: string;
  liquidsoapTelnetConnected: boolean;
  liquidsoapInstallHint: string;
  liquidsoapLastError: string | null;
  pythonAvailable: boolean;
  pythonVersion: string | null;
  pythonRunning: boolean;
  pythonMasterRunning: boolean;
  feederMode: "slate" | "copy" | "transcode" | "obs";
  overlayUpdates: number;
  overlayFilePath: string;
}

export interface EncoderSettingsPanelProps {
  compact?: boolean;
  onApplied?: (payload: {
    restartedInMs: number;
    generation: number;
    encoder: EncoderConfigSnapshot;
  }) => void;
}

const PRESET_LABELS: Array<{
  id: EncoderConfigSnapshot["preset"];
  label: string;
  dims: string;
}> = [
  { id: "360p", label: "360p", dims: "640x360" },
  { id: "480p", label: "480p", dims: "854x480" },
  { id: "720p", label: "720p", dims: "1280x720" },
  { id: "1080p", label: "1080p", dims: "1920x1080" },
  { id: "custom", label: "Personalizada", dims: "Manual" },
];

const BITRATE_STEPS = [2500, 4000, 6000, 8000, 10000, 12000];
const SPEED_PRESETS: Array<{
  id: EncoderConfigSnapshot["speedPreset"];
  label: string;
}> = [
  { id: "ultrafast", label: "Ultrafast" },
  { id: "veryfast", label: "Veryfast" },
  { id: "fast", label: "Fast" },
  { id: "medium", label: "Medium" },
];

export default function EncoderSettingsPanel({
  compact = false,
  onApplied,
}: EncoderSettingsPanelProps) {
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);
  const [ffmpegVersion, setFfmpegVersion] = useState("");
  const [options, setOptions] = useState<EncoderHardwareOption[]>([]);
  const [generation, setGeneration] = useState<number>(1);
  const [activeCodec, setActiveCodec] = useState<string>("libx264");

  const [preset, setPreset] = useState<EncoderConfigSnapshot["preset"]>("720p");
  const [width, setWidth] = useState<number>(1280);
  const [height, setHeight] = useState<number>(720);
  const [bitrateKbps, setBitrateKbps] = useState<number>(4200);
  const [fps, setFps] = useState<24 | 30 | 60>(30);
  const [audioKbps, setAudioKbps] = useState<128 | 192 | 256>(192);
  const [keyintSeconds, setKeyintSeconds] = useState<1 | 2 | 3 | 4>(2);
  const [hardware, setHardware] = useState<EncoderHardwareId>("auto");
  const [speedPreset, setSpeedPreset] =
    useState<EncoderConfigSnapshot["speedPreset"]>("ultrafast");
  const [renderBufferSeconds, setRenderBufferSeconds] = useState<number>(2);
  const [hlsDelaySeconds, setHlsDelaySeconds] = useState<number>(0);

  const [loading, setLoading] = useState(true);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Liquidsoap / Python Central Controller state
  const [engineStatus, setEngineStatus] = useState<EngineStatusPayload | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<"auto" | "liquidsoap" | "python" | "node">("auto");
  const [controlPort, setControlPort] = useState<number>(1234);
  const [harborPort, setHarborPort] = useState<number>(8085);
  const [liqNormalizeAudio, setLiqNormalizeAudio] = useState<boolean>(true);
  const [liqTargetLufs, setLiqTargetLufs] = useState<number>(-16);
  const [liqSegmentDuration, setLiqSegmentDuration] = useState<number>(2);
  const [liqSegments, setLiqSegments] = useState<number>(70);
  const [liqUseOverlay, setLiqUseOverlay] = useState<boolean>(true);
  const [liqIsCustom, setLiqIsCustom] = useState<boolean>(false);
  const [liqScriptPath, setLiqScriptPath] = useState<string>("");
  const [showLiqConfig, setShowLiqConfig] = useState<boolean>(false);
  const [savingLiqConfig, setSavingLiqConfig] = useState<boolean>(false);
  const [savingScript, setSavingScript] = useState<boolean>(false);
  const [scriptNotice, setScriptNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [switchingEngine, setSwitchingEngine] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [liqScript, setLiqScript] = useState<string>("");
  const [loadingScript, setLoadingScript] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [engineLogs, setEngineLogs] = useState<string[]>([]);

  const applySnapshot = (data: HardwareApiResponse) => {
    setFfmpegAvailable(data.ffmpegAvailable);
    setFfmpegVersion(data.ffmpegVersion || "");
    setOptions(Array.isArray(data.options) ? data.options : []);
    setGeneration(data.generation || 1);
    if (data.current) {
      setPreset(data.current.preset);
      setWidth(data.current.width);
      setHeight(data.current.height);
      setBitrateKbps(data.current.bitrateKbps);
      setFps(data.current.fps);
      setAudioKbps(data.current.audioKbps);
      setKeyintSeconds(data.current.keyintSeconds);
      setHardware(data.current.hardware);
      setActiveCodec(data.current.activeCodec);
      setSpeedPreset(data.current.speedPreset);
      if (typeof data.current.renderBufferSeconds === "number") {
        setRenderBufferSeconds(data.current.renderBufferSeconds);
      }
      if (typeof data.current.hlsDelaySeconds === "number") {
        setHlsDelaySeconds(Math.max(0, data.current.hlsDelaySeconds));
      }
    }
  };

  const fetchHardware = async (forceRefresh = false) => {
    if (forceRefresh) setDetecting(true);
    else setLoading(true);
    try {
      const res = await fetch(
        `/api/live/encoder/hardware${forceRefresh ? "?refresh=true" : ""}`
      );
      if (res.ok) {
        const data: HardwareApiResponse = await res.json();
        applySnapshot(data);
      }
    } catch {
      setFeedback({
        type: "error",
        text: "Não foi possível carregar as placas e codecs do FFmpeg.",
      });
    } finally {
      setLoading(false);
      setDetecting(false);
    }
  };

  const fetchEngineStatus = async () => {
    try {
      const res = await fetch("/api/live/engine/status");
      if (res.ok) {
        const json = await res.json();
        if (json.engine) {
          setEngineStatus(json.engine);
          setSelectedEngine(json.engine.requested || "auto");
          if (typeof json.engine.liquidsoapControlPort === "number") {
            setControlPort(json.engine.liquidsoapControlPort);
          }
          if (typeof json.engine.liquidsoapHarborPort === "number") {
            setHarborPort(json.engine.liquidsoapHarborPort);
          }
          if (typeof json.engine.liquidsoapNormalizeAudio === "boolean") {
            setLiqNormalizeAudio(json.engine.liquidsoapNormalizeAudio);
          }
          if (typeof json.engine.liquidsoapTargetLufs === "number") {
            setLiqTargetLufs(json.engine.liquidsoapTargetLufs);
          }
          if (typeof json.engine.liquidsoapSegmentDuration === "number") {
            setLiqSegmentDuration(json.engine.liquidsoapSegmentDuration);
          }
          if (typeof json.engine.liquidsoapSegments === "number") {
            setLiqSegments(json.engine.liquidsoapSegments);
          }
          if (typeof json.engine.liquidsoapUseOverlay === "boolean") {
            setLiqUseOverlay(json.engine.liquidsoapUseOverlay);
          }
          setLiqIsCustom(Boolean(json.engine.liquidsoapUseCustomScript));
          setLiqScriptPath(json.engine.liquidsoapScriptPath || "");
        }
        if (Array.isArray(json.logs)) {
          setEngineLogs(json.logs);
        }
      }
    } catch {
      // ignore
    }
  };

  const fetchEngineLogs = async () => {
    try {
      const res = await fetch("/api/live/engine/logs");
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.logs)) setEngineLogs(json.logs);
      }
    } catch {
      // ignore
    }
  };

  const handleApplyEngine = async (nextEngine: "auto" | "liquidsoap" | "python" | "node", portOverride?: number) => {
    setSwitchingEngine(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/engine/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          engine: nextEngine,
          liquidsoapControlPort: portOverride ?? controlPort,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "error", text: json.error || "Falha ao trocar motor de transmissão." });
        return;
      }
      if (json.engine) {
        setEngineStatus(json.engine);
        setSelectedEngine(json.engine.requested || nextEngine);
      }
      if (typeof json.generation === "number") setGeneration(json.generation);
      setFeedback({
        type: "success",
        text: `Controlador ativo: ${json.engine?.effectiveLabel || nextEngine} · Reiniciado em ${json.restartedInMs ?? 0} ms`,
      });
      onApplied?.({
        restartedInMs: Number(json.restartedInMs || 0),
        generation: Number(json.generation || generation),
        encoder: json.encoder,
      });
    } catch {
      setFeedback({ type: "error", text: "Erro de rede ao alternar o motor." });
    } finally {
      setSwitchingEngine(false);
    }
  };

  const handleReloadEngine = async () => {
    setSwitchingEngine(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/liquidsoap/reload", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        if (json.engine) setEngineStatus(json.engine);
        if (typeof json.generation === "number") setGeneration(json.generation);
        setFeedback({
          type: "success",
          text: `Motor recarregado (${json.engine?.effectiveLabel || "ativo"}) em ${json.restartedInMs ?? 0} ms.`,
        });
      }
    } finally {
      setSwitchingEngine(false);
    }
  };

  const handleOpenScriptModal = async () => {
    setShowScriptModal(true);
    setLoadingScript(true);
    setScriptNotice(null);
    try {
      const res = await fetch("/api/live/liquidsoap/script");
      if (res.ok) {
        const json = await res.json();
        setLiqScript(json.script || "");
        setLiqIsCustom(Boolean(json.isCustom));
        setLiqScriptPath(json.path || "");
      }
    } finally {
      setLoadingScript(false);
    }
  };

  const handleSaveLiqConfig = async (reload = false) => {
    setSavingLiqConfig(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/liquidsoap/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          controlPort,
          harborPort,
          normalizeAudio: liqNormalizeAudio,
          targetLufs: liqTargetLufs,
          segmentDuration: liqSegmentDuration,
          segments: liqSegments,
          useOverlay: liqUseOverlay,
          reload,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ type: "error", text: json.error || "Falha ao salvar configurações do Liquidsoap." });
        return;
      }
      if (json.engine) setEngineStatus(json.engine);
      setFeedback({
        type: "success",
        text: "Configurações do Liquidsoap salvas e script automático atualizado.",
      });
    } catch {
      setFeedback({ type: "error", text: "Erro de rede ao salvar configurações do Liquidsoap." });
    } finally {
      setSavingLiqConfig(false);
    }
  };

  const handleSaveCustomScript = async (reload = false) => {
    setSavingScript(true);
    setScriptNotice(null);
    try {
      const res = await fetch("/api/live/liquidsoap/script", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script: liqScript, reload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setScriptNotice({ type: "error", text: json.error || "Falha ao salvar arquivo .liq." });
        return;
      }
      setLiqIsCustom(true);
      setLiqScriptPath(json.path || liqScriptPath);
      if (json.engine) setEngineStatus(json.engine);
      setScriptNotice({
        type: "success",
        text: reload
          ? "Script .liq salvo e motor recarregado."
          : "Script personalizado fplayout_custom.liq salvo com sucesso.",
      });
    } catch {
      setScriptNotice({ type: "error", text: "Erro de rede ao salvar o script .liq." });
    } finally {
      setSavingScript(false);
    }
  };

  const handleResetScript = async () => {
    setSavingScript(true);
    setScriptNotice(null);
    try {
      const res = await fetch("/api/live/liquidsoap/script/reset", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setScriptNotice({ type: "error", text: json.error || "Falha ao restaurar script automático." });
        return;
      }
      setLiqScript(json.script || "");
      setLiqIsCustom(false);
      setLiqScriptPath(json.path || "");
      if (json.engine) setEngineStatus(json.engine);
      setScriptNotice({
        type: "success",
        text: "Script restaurado para o modo gerado automaticamente.",
      });
    } finally {
      setSavingScript(false);
    }
  };

  useEffect(() => {
    fetchHardware(false);
    fetchEngineStatus();
  }, []);

  const handlePresetChange = (nextPreset: EncoderConfigSnapshot["preset"]) => {
    setPreset(nextPreset);
    if (nextPreset === "360p") {
      setWidth(640);
      setHeight(360);
    } else if (nextPreset === "480p") {
      setWidth(854);
      setHeight(480);
    } else if (nextPreset === "720p") {
      setWidth(1280);
      setHeight(720);
    } else if (nextPreset === "1080p") {
      setWidth(1920);
      setHeight(1080);
    }
  };

  const handleSaveAndRestart = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/encoder/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preset,
          width: preset === "custom" ? width : undefined,
          height: preset === "custom" ? height : undefined,
          bitrateKbps,
          fps,
          audioKbps,
          keyintSeconds,
          hardware,
          speedPreset,
          renderBufferSeconds,
          hlsDelaySeconds: Math.max(0, hlsDelaySeconds),
          active: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: json.error || "Falha ao aplicar configuração do codificador.",
        });
        return;
      }

      if (json.encoder) {
        setPreset(json.encoder.preset);
        setWidth(json.encoder.width);
        setHeight(json.encoder.height);
        setBitrateKbps(json.encoder.bitrateKbps);
        setFps(json.encoder.fps);
        setAudioKbps(json.encoder.audioKbps);
        setKeyintSeconds(json.encoder.keyintSeconds);
        setHardware(json.encoder.hardware);
        setActiveCodec(json.encoder.activeCodec);
        setSpeedPreset(json.encoder.speedPreset);
        if (typeof json.encoder.renderBufferSeconds === "number") {
          setRenderBufferSeconds(json.encoder.renderBufferSeconds);
        }
        if (typeof json.encoder.hlsDelaySeconds === "number") {
          setHlsDelaySeconds(Math.max(0, json.encoder.hlsDelaySeconds));
        }
      }
      if (typeof json.generation === "number") {
        setGeneration(json.generation);
      }

      setFeedback({
        type: "success",
        text: `Sinal reiniciado em ${json.restartedInMs ?? 0} ms · Geração #${
          json.generation ?? generation
        } (${json.encoder?.activeCodec || activeCodec})`,
      });
      onApplied?.({
        restartedInMs: Number(json.restartedInMs || 0),
        generation: Number(json.generation || generation),
        encoder: json.encoder,
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Erro de rede ao salvar e reiniciar o codificador.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleQuickRestart = async () => {
    setRestarting(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/encoder/restart", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: json.error || "Falha ao reiniciar sinal.",
        });
        return;
      }
      if (typeof json.generation === "number") setGeneration(json.generation);
      setFeedback({
        type: "success",
        text: `Sinal reiniciado em ${json.restartedInMs ?? 0} ms · Geração #${
          json.generation ?? generation
        }`,
      });
      onApplied?.({
        restartedInMs: Number(json.restartedInMs || 0),
        generation: Number(json.generation || generation),
        encoder: json.encoder,
      });
    } finally {
      setRestarting(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 flex items-center gap-3 text-xs text-slate-400">
        <RefreshCw className="w-4 h-4 animate-spin text-slate-400" />
        <span>Verificando placas de vídeo e parâmetros do FFmpeg...</span>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSaveAndRestart}
      className={`bg-[#13161B] border border-[#252A33] rounded-xl ${
        compact ? "p-4 space-y-4" : "p-6 space-y-5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252A33] pb-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sliders className="w-4 h-4 text-rose-500 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">
              Codificador FFmpeg e Aceleração de Vídeo
            </h3>
            <p className="text-xs text-slate-400 tabular-nums mt-0.5 truncate">
              {ffmpegAvailable
                ? `${width}x${height} · ${fps} fps · ${bitrateKbps} kbps · ${activeCodec} · Geração #${generation}`
                : "FFmpeg não encontrado no sistema"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => fetchHardware(true)}
            disabled={detecting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Cpu className={`w-3.5 h-3.5 ${detecting ? "animate-spin" : ""}`} />
            <span>{detecting ? "Detectando..." : "Detectar hardware"}</span>
          </button>
          <button
            type="button"
            onClick={handleQuickRestart}
            disabled={restarting || !ffmpegAvailable}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${restarting ? "animate-spin" : ""}`} />
            <span>Reiniciar sinal</span>
          </button>
        </div>
      </div>

      {ffmpegVersion && !compact && (
        <div className="text-xs text-slate-400 font-mono truncate">
          {ffmpegVersion}
        </div>
      )}

      {/* Controlador Central: Liquidsoap / Python + FFmpeg / Legado Node */}
      <div className="rounded-xl bg-[#0D0F12] border border-[#252A33] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-slate-100">
              Motor de Transmissão (Controlador Central)
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {engineStatus
                ? `Em uso: ${engineStatus.effectiveLabel} · Overlays HTML queimados via RAM (${engineStatus.overlayFilePath})`
                : "Carregando status do controlador..."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleOpenScriptModal}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-[11px] font-medium cursor-pointer"
            >
              <FileCode className="w-3.5 h-3.5 text-sky-400" />
              <span>Ver script .liq</span>
            </button>
            <a
              href="/api/live/liquidsoap/script/download"
              download="fplayout.liq"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-[11px] font-medium"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Baixar .liq</span>
            </a>
            <button
              type="button"
              onClick={() => {
                const next = !showLogs;
                setShowLogs(next);
                if (next) fetchEngineLogs();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-[11px] font-medium cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 text-slate-400" />
              <span>Logs</span>
            </button>
            <button
              type="button"
              onClick={handleReloadEngine}
              disabled={switchingEngine}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${switchingEngine ? "animate-spin" : ""}`} />
              <span>Recarregar</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(
            [
              { id: "auto", label: "Automático", desc: "Liquidsoap → Python → Node" },
              {
                id: "liquidsoap",
                label: "Liquidsoap",
                desc: engineStatus?.liquidsoapAvailable
                  ? `v${engineStatus.liquidsoapVersion || "ok"}`
                  : "Não instalado",
              },
              {
                id: "python",
                label: "Python + FFmpeg",
                desc: engineStatus?.pythonAvailable
                  ? `Python ${engineStatus.pythonVersion || "3"}`
                  : "Indisponível",
              },
              { id: "node", label: "Legado Node.js", desc: "Fallback interno" },
            ] as const
          ).map((opt) => {
            const active = selectedEngine === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={switchingEngine}
                onClick={() => handleApplyEngine(opt.id)}
                className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-60 ${
                  active
                    ? "bg-[#1B1F26] border-sky-500 text-slate-100"
                    : "bg-[#13161B] border-[#252A33] text-slate-400 hover:text-slate-200"
                }`}
              >
                <div className="text-xs font-semibold">{opt.label}</div>
                <div className="text-[11px] font-mono text-slate-500 truncate">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        {engineStatus && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                {engineStatus.liquidsoapAvailable
                  ? `Liquidsoap detectado (${engineStatus.liquidsoapVersion}) · Telnet 127.0.0.1:${controlPort}`
                  : engineStatus.liquidsoapInstallHint}
                {liqIsCustom && (
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/50 text-amber-300 font-mono text-[10px]">
                    .liq personalizado
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setShowLiqConfig((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-[11px] font-medium cursor-pointer"
              >
                <Sliders className="w-3 h-3 text-sky-400" />
                <span>{showLiqConfig ? "Ocultar config Liquidsoap" : "Editar config Liquidsoap"}</span>
              </button>
            </div>

            {showLiqConfig && (
              <div className="rounded-lg bg-[#13161B] border border-[#252A33] p-3 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px]">
                  <div>
                    <label className="block text-slate-400 mb-1">Porta Telnet</label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={controlPort}
                      onChange={(e) => setControlPort(Math.max(1024, Math.min(65535, Number(e.target.value) || 1234)))}
                      className="w-full px-2 py-1.5 rounded bg-[#0D0F12] border border-[#252A33] font-mono text-slate-200 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Porta Harbor</label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={harborPort}
                      onChange={(e) => setHarborPort(Math.max(1024, Math.min(65535, Number(e.target.value) || 8085)))}
                      className="w-full px-2 py-1.5 rounded bg-[#0D0F12] border border-[#252A33] font-mono text-slate-200 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Duração seg. (s)</label>
                    <input
                      type="number"
                      min={1}
                      max={6}
                      step={0.5}
                      value={liqSegmentDuration}
                      onChange={(e) => setLiqSegmentDuration(Math.max(1, Math.min(6, Number(e.target.value) || 2)))}
                      className="w-full px-2 py-1.5 rounded bg-[#0D0F12] border border-[#252A33] font-mono text-slate-200 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Qtd. segmentos</label>
                    <input
                      type="number"
                      min={20}
                      max={180}
                      value={liqSegments}
                      onChange={(e) => setLiqSegments(Math.max(20, Math.min(180, Number(e.target.value) || 70)))}
                      className="w-full px-2 py-1.5 rounded bg-[#0D0F12] border border-[#252A33] font-mono text-slate-200 tabular-nums"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={liqNormalizeAudio}
                      onChange={(e) => setLiqNormalizeAudio(e.target.checked)}
                      className="accent-sky-500"
                    />
                    <span>Normalizar áudio (EBU R128)</span>
                  </label>
                  {liqNormalizeAudio && (
                    <div className="inline-flex items-center gap-1.5">
                      <span className="text-slate-400">Alvo LUFS:</span>
                      <input
                        type="number"
                        min={-30}
                        max={-6}
                        step={0.5}
                        value={liqTargetLufs}
                        onChange={(e) => setLiqTargetLufs(Math.max(-30, Math.min(-6, Number(e.target.value) || -16)))}
                        className="w-16 px-2 py-1 rounded bg-[#0D0F12] border border-[#252A33] font-mono text-slate-200 tabular-nums"
                      />
                    </div>
                  )}
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={liqUseOverlay}
                      onChange={(e) => setLiqUseOverlay(e.target.checked)}
                      className="accent-sky-500"
                    />
                    <span>Queimar overlay HTML via RAM</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#252A33]">
                  <span className="text-[11px] text-slate-500 font-mono">
                    Buffer HLS: ~{Math.round(liqSegments * liqSegmentDuration)}s ({liqSegments} x {liqSegmentDuration}s)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={savingLiqConfig}
                      onClick={() => handleSaveLiqConfig(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{savingLiqConfig ? "Salvando..." : "Salvar config Liquidsoap"}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {showLogs && (
          <div className="rounded-lg bg-[#080A0D] border border-[#252A33] p-2.5 max-h-40 overflow-y-auto font-mono text-[11px] text-slate-300 space-y-1">
            {engineLogs.length === 0 ? (
              <div className="text-slate-500">Sem logs recentes do motor.</div>
            ) : (
              engineLogs.slice(-20).map((line, idx) => (
                <div key={idx} className="break-all">
                  {line}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Modal inline para edição direta do script fplayout.liq */}
      {showScriptModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#252A33]">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-100">
                    Editor Liquidsoap (.liq)
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                      liqIsCustom
                        ? "bg-amber-950/60 border-amber-700/60 text-amber-300"
                        : "bg-sky-950/60 border-sky-700/60 text-sky-300"
                    }`}
                  >
                    {liqIsCustom ? "Personalizado" : "Automático"}
                  </span>
                </div>
                {liqScriptPath && (
                  <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                    {liqScriptPath}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="/api/live/liquidsoap/script/download"
                  download="fplayout.liq"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#252A33] text-slate-200 text-xs"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Baixar .liq</span>
                </a>
                <button
                  type="button"
                  disabled={savingScript}
                  onClick={handleResetScript}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#252A33] text-slate-200 text-xs cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restaurar auto</span>
                </button>
                <button
                  type="button"
                  disabled={savingScript || loadingScript}
                  onClick={() => handleSaveCustomScript(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingScript ? "Salvando..." : "Salvar .liq"}</span>
                </button>
                <button
                  type="button"
                  disabled={savingScript || loadingScript}
                  onClick={() => handleSaveCustomScript(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${savingScript ? "animate-spin" : ""}`} />
                  <span>Salvar e recarregar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowScriptModal(false)}
                  className="p-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            {scriptNotice && (
              <div
                className={`px-4 py-2 text-xs border-b border-[#252A33] ${
                  scriptNotice.type === "error"
                    ? "bg-rose-950/50 text-rose-200"
                    : "bg-emerald-950/40 text-emerald-200"
                }`}
              >
                {scriptNotice.text}
              </div>
            )}
            <div className="p-3 flex-1 bg-[#080A0D] flex flex-col min-h-[380px]">
              {loadingScript ? (
                <div className="text-xs text-slate-400 p-2">Carregando fplayout.liq...</div>
              ) : (
                <textarea
                  value={liqScript}
                  onChange={(e) => setLiqScript(e.target.value)}
                  spellCheck={false}
                  className="w-full flex-1 min-h-[360px] p-3 rounded-lg bg-[#0B0E13] border border-[#252A33] text-[12px] leading-relaxed font-mono text-slate-200 focus:outline-none focus:border-sky-500 resize-none"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Resolution & Dimensions */}
      <div className="space-y-2">
        <label className="block text-xs font-medium text-slate-300">
          Resolução de saída (.m3u8)
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {PRESET_LABELS.map((item) => {
            const active = preset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handlePresetChange(item.id)}
                className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  active
                    ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                    : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                }`}
              >
                <div className="text-xs font-semibold whitespace-nowrap">
                  {item.label}
                </div>
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {item.id === "custom" ? `${width}x${height}` : item.dims}
                </div>
              </button>
            );
          })}
        </div>

        {preset === "custom" && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Largura (px)
              </label>
              <input
                type="number"
                min={320}
                max={3840}
                step={2}
                value={width}
                onChange={(e) => setWidth(Number(e.target.value) || 1280)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs font-mono text-slate-100 tabular-nums focus:outline-none focus:border-rose-500"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Altura (px)
              </label>
              <input
                type="number"
                min={240}
                max={2160}
                step={2}
                value={height}
                onChange={(e) => setHeight(Number(e.target.value) || 720)}
                className="w-full px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs font-mono text-slate-100 tabular-nums focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>
        )}
      </div>

      {/* Bitrate + FPS + Audio + Keyint */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-300">
              Bitrate de vídeo (kbps)
            </label>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {(bitrateKbps / 1000).toFixed(1)} Mbps
            </span>
          </div>
          <input
            type="number"
            min={1000}
            max={25000}
            step={250}
            value={bitrateKbps}
            onChange={(e) =>
              setBitrateKbps(
                Math.max(1000, Math.min(25000, Number(e.target.value) || 8000))
              )
            }
            className="w-full px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs font-mono text-slate-100 tabular-nums focus:outline-none focus:border-rose-500"
          />
          <div className="flex flex-wrap gap-1.5">
            {BITRATE_STEPS.map((kbps) => (
              <button
                key={kbps}
                type="button"
                onClick={() => setBitrateKbps(kbps)}
                className={`px-2 py-1 rounded-md text-[11px] font-mono tabular-nums cursor-pointer border ${
                  bitrateKbps === kbps
                    ? "bg-rose-600/20 border-rose-500 text-rose-200"
                    : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                }`}
              >
                {kbps}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">FPS</label>
            <div className="flex flex-col gap-1">
              {([24, 30, 60] as const).map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFps(val)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums border cursor-pointer ${
                    fps === val
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {val} fps
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">Áudio</label>
            <div className="flex flex-col gap-1">
              {([128, 192, 256] as const).map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setAudioKbps(val)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums border cursor-pointer ${
                    audioKbps === val
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {val} kbps
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              Keyframe
            </label>
            <div className="flex flex-col gap-1">
              {([1, 2, 3, 4] as const).map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setKeyintSeconds(val)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums border cursor-pointer ${
                    keyintSeconds === val
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {val}s
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Render -> Transmission Buffer */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-slate-300">
            Buffer entre Render e Transmissão
          </label>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {renderBufferSeconds === 0 ? "Desativado (tempo real)" : `${renderBufferSeconds}s de folga`}
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {[0, 2, 4, 6, 8, 12].map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setRenderBufferSeconds(sec)}
              className={`px-2 py-1.5 rounded-lg text-xs font-mono tabular-nums border cursor-pointer ${
                renderBufferSeconds === sec
                  ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                  : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
              }`}
            >
              {sec === 0 ? "Off" : `${sec}s`}
            </button>
          ))}
        </div>
      </div>

      {/* Player Entry Delay (default 0s, larger buffer directly inside .m3u8) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-slate-300">
            Delay de Entrada no Player (.m3u8)
          </label>
          <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
            {hlsDelaySeconds === 0
              ? "Sem delay (buffer direto de 120s no .m3u8)"
              : `${hlsDelaySeconds}s atrás da transmissão`}
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1.5">
          {[0, 3, 6, 10, 15, 30].map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setHlsDelaySeconds(sec)}
              className={`px-2 py-1.5 rounded-lg text-xs font-mono tabular-nums border cursor-pointer ${
                hlsDelaySeconds === sec
                  ? "bg-[#1B1F26] border-emerald-500 text-slate-100"
                  : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
              }`}
            >
              {sec === 0 ? "0s" : `${sec}s`}
            </button>
          ))}
        </div>
      </div>

      {/* Hardware GPU Selector + Speed Preset */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-slate-300">
            Placa de vídeo / Codificador FFmpeg
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-400">Velocidade:</span>
            {SPEED_PRESETS.map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => setSpeedPreset(sp.id)}
                className={`px-2 py-1 rounded-md text-[11px] border cursor-pointer ${
                  speedPreset === sp.id
                    ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                    : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                }`}
              >
                {sp.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {options.map((opt) => {
            const selected = hardware === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setHardware(opt.id)}
                className={`px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                  selected
                    ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                    : opt.available
                      ? "bg-[#0D0F12] border-[#252A33] text-slate-300 hover:border-slate-600"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-500"
                }`}
                title={opt.reason || opt.label}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{opt.label}</span>
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">
                    {opt.codec}
                  </span>
                </div>
                <div className="text-[11px] mt-1 truncate text-slate-400">
                  {opt.available
                    ? "Disponível neste servidor"
                    : opt.reason || "Hardware indisponível"}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-3 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
            feedback.type === "success"
              ? "bg-emerald-950/40 border-emerald-700/60 text-emerald-200"
              : "bg-rose-950/40 border-rose-700/60 text-rose-200"
          }`}
        >
          {feedback.type === "success" && <Check className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-3 pt-1">
        <button
          type="submit"
          disabled={saving || !ffmpegAvailable}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          {saving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Check className="w-3.5 h-3.5" />
          )}
          <span>
            {saving
              ? "Reiniciando sinal..."
              : "Salvar e reiniciar sinal rapidamente"}
          </span>
        </button>
      </div>
    </form>
  );
}
