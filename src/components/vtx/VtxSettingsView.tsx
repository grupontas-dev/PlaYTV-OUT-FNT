/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, lazy } from "react";
import { Save, Zap, CheckCircle2 } from "lucide-react";
import type { PlayoutConfig } from "../../types.js";

const OverlaysManager = lazy(() => import("../OverlaysManager.js"));
const OfflineSlateCard = lazy(() => import("../OfflineSlateCard.js"));
const GitHubUpdatesPanel = lazy(() => import("../GitHubUpdatesPanel.js"));
const CloudSyncPanel = lazy(() => import("../CloudSyncPanel.js"));
const Documentation = lazy(() => import("../Documentation.js"));

type SettingsTab = "tuning" | "overlays" | "system" | "api";

interface VtxSettingsViewProps {
  config: PlayoutConfig | null;
  liveStatus: any;
  onRefresh: () => void;
}

const PRESETS = [
  {
    id: "stable_720p30",
    label: "Ultra Estável 720p30",
    desc: "Recomendado em CPU. Mantém folga acima de 1.5x–2.5x sem travar no PotPlayer.",
    values: {
      preset: "720p",
      width: 1280,
      height: 720,
      fps: 30,
      bitrateKbps: 4500,
      speedPreset: "ultrafast",
      keyintSeconds: 2,
      outputMode: "multi_ts",
      hlsSegmentSeconds: 4,
      hlsListSize: 6,
      ringBufferMb: 8,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 5,
      overlayCaptureWidth: 960,
    },
  },
  {
    id: "fluid_720p60",
    label: "HD Fluido 720p60",
    desc: "60 quadros suaves em 720p com baixo consumo e overlay econômico.",
    values: {
      preset: "720p",
      width: 1280,
      height: 720,
      fps: 60,
      bitrateKbps: 6500,
      speedPreset: "ultrafast",
      keyintSeconds: 2,
      outputMode: "multi_ts",
      hlsSegmentSeconds: 4,
      hlsListSize: 6,
      ringBufferMb: 12,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 6,
      overlayCaptureWidth: 960,
    },
  },
  {
    id: "full_1080p60",
    label: "Full HD 1080p60",
    desc: "Qualidade máxima (ideal quando houver GPU ou mais núcleos de CPU).",
    values: {
      preset: "1080p",
      width: 1920,
      height: 1080,
      fps: 60,
      bitrateKbps: 9000,
      speedPreset: "ultrafast",
      keyintSeconds: 2,
      outputMode: "multi_ts",
      hlsSegmentSeconds: 6,
      hlsListSize: 6,
      ringBufferMb: 16,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 8,
      overlayCaptureWidth: 1280,
    },
  },
];

export default function VtxSettingsView({ config, liveStatus, onRefresh }: VtxSettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>("tuning");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const enc = liveStatus?.encoder || {};
  const [form, setForm] = useState({
    preset: enc.preset || config?.webTvPreset || "720p",
    width: enc.width || config?.webTvWidth || 1280,
    height: enc.height || config?.webTvHeight || 720,
    fps: enc.fps || config?.webTvFps || 30,
    bitrateKbps: enc.bitrateKbps || config?.webTvBitrateKbps || 4500,
    audioKbps: enc.audioKbps || config?.webTvAudioKbps || 192,
    keyintSeconds: enc.keyintSeconds || config?.webTvKeyintSeconds || 2,
    hardware: enc.hardware || config?.encoderHardware || "auto",
    speedPreset: enc.speedPreset || config?.encoderPreset || "ultrafast",
    cpuThreads: enc.cpuThreads ?? config?.encoderCpuThreads ?? 0,
    outputMode: enc.outputMode || config?.outputMode || "multi_ts",
    hlsSegmentSeconds: enc.hlsSegmentSeconds || config?.hlsSegmentSeconds || 4,
    hlsListSize: enc.hlsListSize || config?.hlsListSize || 6,
    ringBufferMb: enc.ringBufferMb || config?.ringBufferMb || 8,
    overlayCompositorEnabled:
      enc.overlayCompositorEnabled ?? config?.overlayCompositorEnabled ?? true,
    overlayCaptureFps: enc.overlayCaptureFps || config?.overlayCaptureFps || 6,
    overlayCaptureWidth: enc.overlayCaptureWidth ?? config?.overlayCaptureWidth ?? 0,
  });

  useEffect(() => {
    if (!liveStatus?.encoder) return;
    const e = liveStatus.encoder;
    setForm((prev) => ({
      ...prev,
      preset: e.preset ?? prev.preset,
      width: e.width ?? prev.width,
      height: e.height ?? prev.height,
      fps: e.fps ?? prev.fps,
      bitrateKbps: e.bitrateKbps ?? prev.bitrateKbps,
      audioKbps: e.audioKbps ?? prev.audioKbps,
      keyintSeconds: e.keyintSeconds ?? prev.keyintSeconds,
      hardware: e.hardware ?? prev.hardware,
      speedPreset: e.speedPreset ?? prev.speedPreset,
      cpuThreads: e.cpuThreads ?? prev.cpuThreads,
      outputMode: e.outputMode ?? prev.outputMode,
      hlsSegmentSeconds: e.hlsSegmentSeconds ?? prev.hlsSegmentSeconds,
      hlsListSize: e.hlsListSize ?? prev.hlsListSize,
      ringBufferMb: e.ringBufferMb ?? prev.ringBufferMb,
      overlayCompositorEnabled: e.overlayCompositorEnabled ?? prev.overlayCompositorEnabled,
      overlayCaptureFps: e.overlayCaptureFps ?? prev.overlayCaptureFps,
      overlayCaptureWidth: e.overlayCaptureWidth ?? prev.overlayCaptureWidth,
    }));
  }, [liveStatus?.generation]);

  const applyConfig = async (payload: Record<string, any>, label = "Ajustes aplicados ao vivo.") => {
    setSaving(true);
    setSavedNotice(null);
    try {
      const res = await fetch("/api/live/encoder/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setSavedNotice(label);
        setTimeout(() => setSavedNotice(null), 3500);
        onRefresh();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-5 border-b border-[#222732] overflow-x-auto">
        {(
          [
            { id: "tuning", label: "Motor ao vivo" },
            { id: "overlays", label: "Overlays e logo VTX" },
            { id: "system", label: "Sistema e atualizações" },
            { id: "api", label: "API e endpoints" },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`pb-3 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap ${
                active ? "border-rose-600 text-slate-100" : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === "tuning" && (
        <div className="space-y-6">
          {/* Quick 1-click Stability Presets */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={saving}
                onClick={() => {
                  setForm((prev) => ({ ...prev, ...p.values } as typeof prev));
                  void applyConfig(p.values, `Perfil "${p.label}" aplicado.`);
                }}
                className="text-left p-4 rounded-lg border border-[#222732] bg-[#12151B] hover:border-rose-500/60 transition-colors cursor-pointer space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">{p.label}</span>
                  <Zap className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">{p.desc}</p>
              </button>
            ))}
          </div>

          {/* All Live Variables Form */}
          <div className="border border-[#222732] bg-[#12151B] rounded-lg divide-y divide-[#222732]">
            <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-5">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Resolução</label>
                <select
                  value={form.preset}
                  onChange={(e) => {
                    const p = e.target.value;
                    const map: Record<string, [number, number]> = {
                      "360p": [640, 360],
                      "480p": [854, 480],
                      "720p": [1280, 720],
                      "1080p": [1920, 1080],
                    };
                    const dims = map[p] || [form.width, form.height];
                    setForm((prev) => ({ ...prev, preset: p, width: dims[0], height: dims[1] }));
                  }}
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value="360p">360p (640×360)</option>
                  <option value="480p">480p (854×480)</option>
                  <option value="720p">720p HD (1280×720)</option>
                  <option value="1080p">1080p Full HD (1920×1080)</option>
                  <option value="custom">Personalizada</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">FPS alvo</label>
                <select
                  value={form.fps}
                  onChange={(e) => setForm((prev) => ({ ...prev, fps: Number(e.target.value) }))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value={24}>24 fps</option>
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Bitrate vídeo ({form.bitrateKbps} kbps)
                </label>
                <input
                  type="range"
                  min={1000}
                  max={16000}
                  step={500}
                  value={form.bitrateKbps}
                  onChange={(e) => setForm((prev) => ({ ...prev, bitrateKbps: Number(e.target.value) }))}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Preset do encoder</label>
                <select
                  value={form.speedPreset}
                  onChange={(e) => setForm((prev) => ({ ...prev, speedPreset: e.target.value }))}
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value="ultrafast">ultrafast (menor CPU)</option>
                  <option value="veryfast">veryfast</option>
                  <option value="fast">fast</option>
                  <option value="medium">medium (maior CPU)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Keyframe / GOP (s)</label>
                <select
                  value={form.keyintSeconds}
                  onChange={(e) => setForm((prev) => ({ ...prev, keyintSeconds: Number(e.target.value) }))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value={1}>1s</option>
                  <option value={2}>2s (padrão)</option>
                  <option value={3}>3s</option>
                  <option value={4}>4s</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Threads CPU ({form.cpuThreads === 0 ? "Auto (reserva 1 núcleo)" : form.cpuThreads})
                </label>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={1}
                  value={form.cpuThreads}
                  onChange={(e) => setForm((prev) => ({ ...prev, cpuThreads: Number(e.target.value) }))}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Aceleração</label>
                <select
                  value={form.hardware}
                  onChange={(e) => setForm((prev) => ({ ...prev, hardware: e.target.value }))}
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value="auto">Automático (GPU ou CPU)</option>
                  <option value="cpu">CPU libx264</option>
                  <option value="nvenc">NVIDIA NVENC</option>
                  <option value="qsv">Intel QSV</option>
                  <option value="vaapi">VAAPI (Linux)</option>
                  <option value="amf">AMD AMF</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Áudio AAC</label>
                <select
                  value={form.audioKbps}
                  onChange={(e) => setForm((prev) => ({ ...prev, audioKbps: Number(e.target.value) }))}
                  className="w-full px-3 py-2 text-sm font-mono rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value={128}>128 kbps</option>
                  <option value={192}>192 kbps</option>
                  <option value={256}>256 kbps</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Modo de saída</label>
                <select
                  value={form.outputMode}
                  onChange={(e) => setForm((prev) => ({ ...prev, outputMode: e.target.value }))}
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value="multi_ts">Multi-protocolo (TS + HLS + RTMP)</option>
                  <option value="hls_only">Apenas HLS direto</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Segmento HLS (s)</label>
                <select
                  value={form.hlsSegmentSeconds}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, hlsSegmentSeconds: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-sm font-mono rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100"
                >
                  <option value={2}>2s (baixa latência)</option>
                  <option value={4}>4s (equilibrado)</option>
                  <option value={6}>6s (estável)</option>
                  <option value={10}>10s (buffer longo)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Janela HLS ({form.hlsListSize} seg.)
                </label>
                <input
                  type="range"
                  min={3}
                  max={12}
                  step={1}
                  value={form.hlsListSize}
                  onChange={(e) => setForm((prev) => ({ ...prev, hlsListSize: Number(e.target.value) }))}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Anel MPEG-TS em RAM ({form.ringBufferMb} MB)
                </label>
                <input
                  type="range"
                  min={2}
                  max={32}
                  step={2}
                  value={form.ringBufferMb}
                  onChange={(e) => setForm((prev) => ({ ...prev, ringBufferMb: Number(e.target.value) }))}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>
            </div>

            {/* Chromium Compositor Live Controls */}
            <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-5 items-center">
              <label className="inline-flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.overlayCompositorEnabled)}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, overlayCompositorEnabled: e.target.checked }))
                  }
                  className="accent-rose-600"
                />
                <span>Compositor HTML / Chromium ativo</span>
              </label>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  FPS da camada HTML ({form.overlayCaptureFps} fps)
                </label>
                <input
                  type="range"
                  min={1}
                  max={15}
                  step={1}
                  disabled={!form.overlayCompositorEnabled}
                  value={form.overlayCaptureFps}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, overlayCaptureFps: Number(e.target.value) }))
                  }
                  className="w-full accent-rose-600 disabled:opacity-40"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Largura da captura HTML</label>
                <select
                  disabled={!form.overlayCompositorEnabled}
                  value={form.overlayCaptureWidth}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, overlayCaptureWidth: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-md bg-[#0B0D10] border border-[#222732] text-slate-100 disabled:opacity-40"
                >
                  <option value={0}>Auto (otimizado CPU)</option>
                  <option value={640}>640px (ultra leve)</option>
                  <option value={960}>960px (equilibrado)</option>
                  <option value={1280}>1280px (720p)</option>
                  <option value={1920}>1920px (1080p)</option>
                </select>
              </div>
            </div>

            <div className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-400 flex items-center gap-2">
                {savedNotice && (
                  <span className="inline-flex items-center gap-1.5 text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {savedNotice}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void applyConfig(form)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? "Aplicando..." : "Aplicar ao vivo"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "overlays" && (
        <div className="space-y-6">
          <OfflineSlateCard />
          <OverlaysManager onRefresh={onRefresh} />
        </div>
      )}

      {tab === "system" && (
        <div className="space-y-6">
          <CloudSyncPanel onRestored={onRefresh} />
          <GitHubUpdatesPanel onConfigSaved={onRefresh} />
        </div>
      )}

      {tab === "api" && <Documentation config={config} />}
    </div>
  );
}
