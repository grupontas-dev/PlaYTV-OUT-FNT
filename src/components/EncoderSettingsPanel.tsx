/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import { Check, Cpu, RefreshCw, RotateCcw, Sliders } from "lucide-react";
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
  const [bitrateKbps, setBitrateKbps] = useState<number>(8000);
  const [fps, setFps] = useState<24 | 30 | 60>(60);
  const [audioKbps, setAudioKbps] = useState<128 | 192 | 256>(192);
  const [keyintSeconds, setKeyintSeconds] = useState<1 | 2 | 3 | 4>(2);
  const [hardware, setHardware] = useState<EncoderHardwareId>("auto");
  const [speedPreset, setSpeedPreset] =
    useState<EncoderConfigSnapshot["speedPreset"]>("ultrafast");
  const [audioNormMode, setAudioNormMode] =
    useState<NonNullable<EncoderConfigSnapshot["audioNormMode"]>>("dynaudnorm");
  const [hlsAbrEnabled, setHlsAbrEnabled] = useState<boolean>(false);
  const [hlsAbrProfile, setHlsAbrProfile] =
    useState<NonNullable<EncoderConfigSnapshot["hlsAbrProfile"]>>("720_480");
  const [abrFallbackActive, setAbrFallbackActive] = useState<boolean>(false);

  const [loading, setLoading] = useState(true);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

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
      if (data.current.audioNormMode) setAudioNormMode(data.current.audioNormMode);
      if (data.current.hlsAbrEnabled !== undefined) setHlsAbrEnabled(Boolean(data.current.hlsAbrEnabled));
      if (data.current.hlsAbrProfile) setHlsAbrProfile(data.current.hlsAbrProfile);
      setAbrFallbackActive(Boolean(data.current.abrFallbackActive));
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

  useEffect(() => {
    fetchHardware(false);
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
          audioNormMode,
          hlsAbrEnabled,
          hlsAbrProfile,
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
        if (json.encoder.audioNormMode) setAudioNormMode(json.encoder.audioNormMode);
        if (json.encoder.hlsAbrEnabled !== undefined) setHlsAbrEnabled(Boolean(json.encoder.hlsAbrEnabled));
        if (json.encoder.hlsAbrProfile) setHlsAbrProfile(json.encoder.hlsAbrProfile);
        setAbrFallbackActive(Boolean(json.encoder.abrFallbackActive));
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

      {/* Broadcast Audio Normalization (LUFS) & ABR Multi-Quality HLS */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-[#252A33]">
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">
            Normalização de Áudio TV (LUFS)
          </label>
          <select
            value={audioNormMode}
            onChange={(e) =>
              setAudioNormMode(
                e.target.value as NonNullable<EncoderConfigSnapshot["audioNormMode"]>
              )
            }
            className="w-full px-3 py-2 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs text-slate-100 focus:outline-none focus:border-rose-500"
          >
            <option value="dynaudnorm">Modo Leve VPS (Dinâmico · &lt;3% CPU)</option>
            <option value="loudnorm_tv">Padrão TV Broadcast (-16 LUFS · -1.5 dBTP)</option>
            <option value="loudnorm_loud">Alto Impacto Web (-14 LUFS · -1.5 dBTP)</option>
            <option value="off">Desligado (Áudio Original)</option>
          </select>
          <p className="text-[11px] text-slate-500">
            Evita saltos bruscos de volume entre filmes, séries e comerciais.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="hls-abr-toggle"
              className="text-xs font-medium text-slate-300 cursor-pointer"
            >
              HLS Adaptativo Multi-Qualidade (ABR)
            </label>
            <input
              id="hls-abr-toggle"
              type="checkbox"
              checked={hlsAbrEnabled}
              onChange={(e) => setHlsAbrEnabled(e.target.checked)}
              className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
            />
          </div>

          {hlsAbrEnabled ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setHlsAbrProfile("720_480")}
                  className={`px-2.5 py-2 rounded-lg border text-left text-xs cursor-pointer ${
                    hlsAbrProfile === "720_480"
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <div className="font-semibold font-mono">720p + 480p</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">~4.3 Mbps total</div>
                </button>
                <button
                  type="button"
                  onClick={() => setHlsAbrProfile("1080_720_480")}
                  className={`px-2.5 py-2 rounded-lg border text-left text-xs cursor-pointer ${
                    hlsAbrProfile === "1080_720_480"
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <div className="font-semibold font-mono">1080p + 720p + 480p</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">~9.0 Mbps total</div>
                </button>
              </div>
              {abrFallbackActive && (
                <p className="text-[11px] text-amber-400">
                  Recuo automático ativo: CPU abaixo de 0.92x, servindo qualidade única para evitar travamentos.
                </p>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">
              Desativado (qualidade única). Ative apenas em VPS com folga de CPU/GPU; legendas CC permanecem em todas as qualidades.
            </p>
          )}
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
