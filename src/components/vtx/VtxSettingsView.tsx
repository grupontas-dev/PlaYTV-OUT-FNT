/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, lazy } from "react";
import {
  Save,
  Zap,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Cpu,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Radio,
  Tv,
  Terminal,
  RefreshCw,
} from "lucide-react";
import type { PlayoutConfig } from "../../types.js";

const OverlaysManager = lazy(() => import("../OverlaysManager.js"));
const OfflineSlateCard = lazy(() => import("../OfflineSlateCard.js"));
const GitHubUpdatesPanel = lazy(() => import("../GitHubUpdatesPanel.js"));
const CloudSyncPanel = lazy(() => import("../CloudSyncPanel.js"));
const Documentation = lazy(() => import("../Documentation.js"));

type SettingsTab = "tuning" | "outputs" | "advanced" | "overlays" | "system" | "api";

interface VtxSettingsViewProps {
  config: PlayoutConfig | null;
  liveStatus: any;
  onRefresh: () => void;
}

const PRESETS = [
  {
    id: "stable_720p30",
    label: "Estável 720p30",
    desc: "Ideal para CPU. Mantém 30 fps contínuos com overlay HTML em 30 fps e zero travamento.",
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
      hlsListSize: 10,
      ringBufferMb: 8,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 30,
      overlayCaptureWidth: 0,
    },
  },
  {
    id: "fluid_720p60",
    label: "Fluido 720p60",
    desc: "60 quadros em 720p com baixo consumo de memória e anel TS ampliado.",
    values: {
      preset: "720p",
      width: 1280,
      height: 720,
      fps: 60,
      bitrateKbps: 6000,
      speedPreset: "ultrafast",
      keyintSeconds: 2,
      outputMode: "multi_ts",
      hlsSegmentSeconds: 4,
      hlsListSize: 10,
      ringBufferMb: 12,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 30,
      overlayCaptureWidth: 960,
    },
  },
  {
    id: "full_1080p60",
    label: "Full HD 1080p60",
    desc: "Qualidade máxima (recomendado apenas com GPU ou CPU dedicada).",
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
      hlsListSize: 10,
      ringBufferMb: 16,
      overlayCompositorEnabled: true,
      overlayCaptureFps: 30,
      overlayCaptureWidth: 1280,
    },
  },
];

export default function VtxSettingsView({ config, liveStatus, onRefresh }: VtxSettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>("tuning");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [showHwDetails, setShowHwDetails] = useState(false);
  const [hwOptions, setHwOptions] = useState<any[]>([]);
  const [refreshingHw, setRefreshingHw] = useState(false);
  const [diagnostics, setDiagnostics] = useState<any>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [epgPreview, setEpgPreview] = useState<any[]>([]);
  const [loadingEpg, setLoadingEpg] = useState(false);
  const dirtyEncoderRef = useRef(false);
  const dirtyAdvRef = useRef(false);
  const dirtySrtRef = useRef(false);
  const dirtyUdpRef = useRef(false);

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
    renderBufferSeconds: enc.renderBufferSeconds ?? config?.renderBufferSeconds ?? 4,
    outputMode: enc.outputMode || config?.outputMode || "multi_ts",
    hlsSegmentSeconds: enc.hlsSegmentSeconds || config?.hlsSegmentSeconds || 4,
    hlsListSize: enc.hlsListSize || config?.hlsListSize || 10,
    ringBufferMb: enc.ringBufferMb || config?.ringBufferMb || 8,
    overlayCompositorEnabled:
      enc.overlayCompositorEnabled ?? config?.overlayCompositorEnabled ?? true,
    overlayCaptureFps: enc.overlayCaptureFps || config?.overlayCaptureFps || 30,
    overlayCaptureWidth: enc.overlayCaptureWidth ?? config?.overlayCaptureWidth ?? 0,
  });

  const [srtForm, setSrtForm] = useState({
    mode: (liveStatus?.srt?.mode || config?.srtOutputMode || "caller") as "caller" | "listener",
    uri: liveStatus?.srt?.uri || config?.srtOutputUri || "srt://127.0.0.1:8890",
    latencyMs: liveStatus?.srt?.latencyMs || config?.srtLatencyMs || 120,
  });

  const [udpForm, setUdpForm] = useState({
    host: liveStatus?.udp?.host || config?.udpMulticastHost || "239.0.0.1",
    port: liveStatus?.udp?.port || config?.udpMulticastPort || 5000,
    ttl: liveStatus?.udp?.ttl || config?.udpMulticastTtl || 4,
  });

  const [adv, setAdv] = useState({
    stationName: config?.stationName || "VTX",
    operatorName: config?.operatorName || "Operador MCR",
    noRepeatIntervalMinutes: config?.noRepeatIntervalMinutes ?? 30,
    hlsDelaySeconds: config?.hlsDelaySeconds ?? 5,
    emergencyText: config?.emergencyText || "SINAL TEMPORARIAMENTE FORA DO AR",
    autoSkipIntroOutro: Boolean(config?.autoSkipIntroOutro),
    hideBreaksFromApi: Boolean(config?.hideBreaksFromApi),
    showAutoWatermark: config?.showAutoWatermark !== false,
    autoWatermarkText: config?.autoWatermarkText || "VTX",
    autoWatermarkPosition: config?.autoWatermarkPosition || "top-right",
    autoWatermarkOpacity: config?.autoWatermarkOpacity ?? 0.9,
    autoWatermarkProgramOnly: Boolean(config?.autoWatermarkProgramOnly),
    showAutoLowerThird: config?.showAutoLowerThird !== false,
    autoLowerThirdNowLabel: config?.autoLowerThirdNowLabel || "NO AR",
    autoLowerThirdNextLabel: config?.autoLowerThirdNextLabel || "A SEGUIR",
    autoLowerThirdPosition: config?.autoLowerThirdPosition || "bottom-left",
    autoLowerThirdMode: config?.autoLowerThirdMode || "always",
    showAutoRatingBadge: config?.showAutoRatingBadge !== false,
    autoRatingPosition: config?.autoRatingPosition || "bottom-right",
    autoRatingDurationSeconds: config?.autoRatingDurationSeconds ?? 15,
    autoRatingDefault: config?.autoRatingDefault || "L",
    subtitlesBurnForced: config?.subtitlesBurnForced !== false,
    subtitlesBurnAllDialogue: Boolean(config?.subtitlesBurnAllDialogue),
    subtitlesCcInM3u8: config?.subtitlesCcInM3u8 !== false,
    subtitlesPreferredLang: config?.subtitlesPreferredLang || "por,pt,pob,pt-br",
    subtitlesFontSize: config?.subtitlesFontSize ?? 22,
  });

  const showNotice = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 3500);
  };

  // Sync encoder state only when user isn't actively editing
  useEffect(() => {
    if (!liveStatus?.encoder || dirtyEncoderRef.current) return;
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
      renderBufferSeconds: e.renderBufferSeconds ?? prev.renderBufferSeconds,
      outputMode: e.outputMode ?? prev.outputMode,
      hlsSegmentSeconds: e.hlsSegmentSeconds ?? prev.hlsSegmentSeconds,
      hlsListSize: e.hlsListSize ?? prev.hlsListSize,
      ringBufferMb: e.ringBufferMb ?? prev.ringBufferMb,
      overlayCompositorEnabled: e.overlayCompositorEnabled ?? prev.overlayCompositorEnabled,
      overlayCaptureFps: e.overlayCaptureFps ?? prev.overlayCaptureFps,
      overlayCaptureWidth: e.overlayCaptureWidth ?? prev.overlayCaptureWidth,
    }));
  }, [liveStatus?.generation]);

  useEffect(() => {
    if (!config || dirtyAdvRef.current) return;
    setAdv({
      stationName: config.stationName || "VTX",
      operatorName: config.operatorName || "Operador MCR",
      noRepeatIntervalMinutes: config.noRepeatIntervalMinutes ?? 30,
      hlsDelaySeconds: config.hlsDelaySeconds ?? 5,
      emergencyText: config.emergencyText || "SINAL TEMPORARIAMENTE FORA DO AR",
      autoSkipIntroOutro: Boolean(config.autoSkipIntroOutro),
      hideBreaksFromApi: Boolean(config.hideBreaksFromApi),
      showAutoWatermark: config.showAutoWatermark !== false,
      autoWatermarkText: config.autoWatermarkText || "VTX",
      autoWatermarkPosition: config.autoWatermarkPosition || "top-right",
      autoWatermarkOpacity: config.autoWatermarkOpacity ?? 0.9,
      autoWatermarkProgramOnly: Boolean(config.autoWatermarkProgramOnly),
      showAutoLowerThird: config.showAutoLowerThird !== false,
      autoLowerThirdNowLabel: config.autoLowerThirdNowLabel || "NO AR",
      autoLowerThirdNextLabel: config.autoLowerThirdNextLabel || "A SEGUIR",
      autoLowerThirdPosition: config.autoLowerThirdPosition || "bottom-left",
      autoLowerThirdMode: config.autoLowerThirdMode || "always",
      showAutoRatingBadge: config.showAutoRatingBadge !== false,
      autoRatingPosition: config.autoRatingPosition || "bottom-right",
      autoRatingDurationSeconds: config.autoRatingDurationSeconds ?? 15,
      autoRatingDefault: config.autoRatingDefault || "L",
      subtitlesBurnForced: config.subtitlesBurnForced !== false,
      subtitlesBurnAllDialogue: Boolean(config.subtitlesBurnAllDialogue),
      subtitlesCcInM3u8: config.subtitlesCcInM3u8 !== false,
      subtitlesPreferredLang: config.subtitlesPreferredLang || "por,pt,pob,pt-br",
      subtitlesFontSize: config.subtitlesFontSize ?? 22,
    });
  }, [config]);

  const updateForm = (patch: Partial<typeof form>) => {
    dirtyEncoderRef.current = true;
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const updateAdv = (patch: Partial<typeof adv>) => {
    dirtyAdvRef.current = true;
    setAdv((prev) => ({ ...prev, ...patch }));
  };

  const applyConfig = async (payload: Record<string, any>, label = "Ajustes aplicados ao vivo.") => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/live/encoder/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        dirtyEncoderRef.current = false;
        showNotice(
          data?.deferredToDocker
            ? "Ajustes salvos. Serão aplicados automaticamente no container Docker com GStreamer."
            : label,
          "ok"
        );
        onRefresh();
      } else {
        showNotice(data?.error || "Falha ao aplicar ajustes do encoder.", "err");
      }
    } catch {
      showNotice("Erro de comunicação ao salvar ajustes.", "err");
    } finally {
      setSaving(false);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 1800);
    } catch {}
  };

  const loadDiagnostics = async (forceRefresh = false) => {
    setLoadingDiag(true);
    try {
      const res = await fetch(`/api/live/engine/diagnostics${forceRefresh ? "?refresh=true" : ""}`);
      if (res.ok) {
        const data = await res.json();
        setDiagnostics(data);
        setHwOptions(data?.ffmpeg?.options || []);
      }
    } finally {
      setLoadingDiag(false);
    }
  };

  const loadEpgPreview = async () => {
    setLoadingEpg(true);
    try {
      const res = await fetch("/api/epg.json");
      if (res.ok) {
        const data = await res.json();
        const items = Array.isArray(data?.programmes) ? data.programmes : Array.isArray(data?.programs) ? data.programs : [];
        setEpgPreview(items.slice(0, 6));
      }
    } finally {
      setLoadingEpg(false);
    }
  };

  useEffect(() => {
    if (tab === "tuning" && !diagnostics) {
      void loadDiagnostics(false);
    }
    if (tab === "outputs" && epgPreview.length === 0) {
      void loadEpgPreview();
    }
  }, [tab]);

  useEffect(() => {
    if (config && !dirtySrtRef.current) {
      setSrtForm({
        mode: (config.srtOutputMode || liveStatus?.srt?.mode || "caller") as "caller" | "listener",
        uri: config.srtOutputUri || liveStatus?.srt?.uri || "srt://127.0.0.1:8890",
        latencyMs: config.srtLatencyMs || liveStatus?.srt?.latencyMs || 120,
      });
    }
    if (config && !dirtyUdpRef.current) {
      setUdpForm({
        host: config.udpMulticastHost || liveStatus?.udp?.host || "239.0.0.1",
        port: config.udpMulticastPort || liveStatus?.udp?.port || 5000,
        ttl: config.udpMulticastTtl || liveStatus?.udp?.ttl || 4,
      });
    }
  }, [config]);

  const handleStartSrt = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/live/srt/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(srtForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showNotice(data?.error || "Falha ao iniciar saída SRT.", "err");
      } else {
        dirtySrtRef.current = false;
        showNotice(data?.deferredToDocker ? data.message : "Saída SRT iniciada no worker GStreamer.", "ok");
        onRefresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleStopSrt = async () => {
    setSaving(true);
    try {
      await fetch("/api/live/srt/stop", { method: "POST" });
      showNotice("Saída SRT encerrada.", "ok");
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const handleStartUdp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/live/udp/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(udpForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showNotice(data?.error || "Falha ao iniciar saída UDP Multicast.", "err");
      } else {
        dirtyUdpRef.current = false;
        showNotice(data?.deferredToDocker ? data.message : "Saída UDP Multicast iniciada no worker GStreamer.", "ok");
        onRefresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleStopUdp = async () => {
    setSaving(true);
    try {
      await fetch("/api/live/udp/stop", { method: "POST" });
      showNotice("Saída UDP Multicast encerrada.", "ok");
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const saveAdvanced = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/controls/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(adv),
      });
      if (res.ok) {
        dirtyAdvRef.current = false;
        showNotice("Controles avançados salvos.", "ok");
        onRefresh();
      } else {
        const err = await res.json().catch(() => ({}));
        showNotice(err?.error || "Falha ao salvar controles avançados.", "err");
      }
    } catch {
      showNotice("Erro de rede ao salvar controles avançados.", "err");
    } finally {
      setSaving(false);
    }
  };

  const refreshHardware = async () => {
    setRefreshingHw(true);
    try {
      const res = await fetch("/api/live/encoder/hardware?refresh=true");
      if (res.ok) {
        const data = await res.json();
        setHwOptions(data.options || []);
        setShowHwDetails(true);
      }
    } finally {
      setRefreshingHw(false);
    }
  };

  const restartEncoder = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/live/encoder/restart", { method: "POST" });
      if (res.ok) {
        showNotice("Encoder reiniciado com sucesso.", "ok");
        onRefresh();
      } else {
        const err = await res.json().catch(() => ({}));
        showNotice(err?.error || "Falha ao reiniciar encoder.", "err");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-6 border-b border-[#202530] overflow-x-auto">
        {(
          [
            { id: "tuning", label: "Motor ao vivo" },
            { id: "outputs", label: "Saídas e EPG" },
            { id: "advanced", label: "Controles avançados" },
            { id: "overlays", label: "Overlays e logo VTX" },
            { id: "system", label: "Sistema" },
            { id: "api", label: "API" },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`relative pb-3 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active ? "text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {item.label}
              {active && (
                <span aria-hidden="true" className="absolute left-0 right-0 bottom-0 h-[2px] bg-rose-600" />
              )}
            </button>
          );
        })}
      </div>

      {notice && (
        <div
          className={`px-3.5 py-2 rounded-lg border text-xs flex items-center gap-2 ${
            notice.tone === "err"
              ? "border-rose-500/40 bg-rose-950/25 text-rose-300"
              : "border-emerald-500/35 bg-emerald-950/25 text-emerald-300"
          }`}
        >
          {notice.tone === "err" ? <AlertCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          <span>{notice.text}</span>
        </div>
      )}

      {tab === "tuning" && (
        <div className="space-y-5">
          {/* Quick 1-click Stability Presets */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {PRESETS.map((p) => {
              const isSelected =
                form.width === p.values.width &&
                form.height === p.values.height &&
                form.fps === p.values.fps;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    updateForm(p.values as Partial<typeof form>);
                    void applyConfig(p.values, `Perfil "${p.label}" aplicado.`);
                  }}
                  className={`text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-1 ${
                    isSelected
                      ? "bg-rose-600/10 border-rose-500/50"
                      : "vtx-panel hover:border-[#2E3647]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white">{p.label}</span>
                    <Zap className={`w-3.5 h-3.5 shrink-0 ${isSelected ? "text-rose-400" : "text-slate-500"}`} />
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{p.desc}</p>
                </button>
              );
            })}
          </div>

          {/* Encoder & Output Form */}
          <div className="vtx-panel rounded-xl divide-y divide-[#202530]">
            <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-4">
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
                    updateForm({ preset: p, width: dims[0], height: dims[1] });
                  }}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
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
                  onChange={(e) => updateForm({ fps: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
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
                  onChange={(e) => updateForm({ bitrateKbps: Number(e.target.value) })}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Preset do encoder</label>
                <select
                  value={form.speedPreset}
                  onChange={(e) => updateForm({ speedPreset: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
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
                  onChange={(e) => updateForm({ keyintSeconds: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                >
                  <option value={1}>1s</option>
                  <option value={2}>2s (padrão)</option>
                  <option value={3}>3s</option>
                  <option value={4}>4s</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Threads CPU ({form.cpuThreads === 0 ? "Auto (reserva núcleos)" : form.cpuThreads})
                </label>
                <input
                  type="range"
                  min={0}
                  max={8}
                  step={1}
                  value={form.cpuThreads}
                  onChange={(e) => updateForm({ cpuThreads: Number(e.target.value) })}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Aceleração</label>
                <select
                  value={form.hardware}
                  onChange={(e) => updateForm({ hardware: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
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
                  onChange={(e) => updateForm({ audioKbps: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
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
                  onChange={(e) => updateForm({ outputMode: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                >
                  <option value="multi_ts">Multi-protocolo (TS + HLS + RTMP)</option>
                  <option value="hls_only">Apenas HLS direto</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Segmento HLS (s)</label>
                <select
                  value={form.hlsSegmentSeconds}
                  onChange={(e) => updateForm({ hlsSegmentSeconds: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                >
                  <option value={2}>2s (baixa latência)</option>
                  <option value={4}>4s (equilibrado)</option>
                  <option value={6}>6s (estável)</option>
                  <option value={10}>10s (buffer longo)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Janela HLS rolante ({form.hlsListSize} seg.)
                </label>
                <input
                  type="range"
                  min={3}
                  max={20}
                  step={1}
                  value={form.hlsListSize}
                  onChange={(e) => updateForm({ hlsListSize: Number(e.target.value) })}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Anel MPEG-TS ({form.ringBufferMb} MB)
                </label>
                <input
                  type="range"
                  min={2}
                  max={32}
                  step={2}
                  value={form.ringBufferMb}
                  onChange={(e) => updateForm({ ringBufferMb: Number(e.target.value) })}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>
            </div>

            {/* Chromium Compositor Live Controls */}
            <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
              <label className="inline-flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.overlayCompositorEnabled)}
                  onChange={(e) => updateForm({ overlayCompositorEnabled: e.target.checked })}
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
                  max={30}
                  step={1}
                  disabled={!form.overlayCompositorEnabled}
                  value={form.overlayCaptureFps}
                  onChange={(e) => updateForm({ overlayCaptureFps: Number(e.target.value) })}
                  className="w-full accent-rose-600 disabled:opacity-40"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Largura da captura HTML</label>
                <select
                  disabled={!form.overlayCompositorEnabled}
                  value={form.overlayCaptureWidth}
                  onChange={(e) => updateForm({ overlayCaptureWidth: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input disabled:opacity-40"
                >
                  <option value={0}>Nativa ({form.width}×{form.height})</option>
                  <option value={640}>640px (ultra leve)</option>
                  <option value={960}>960px (equilibrado)</option>
                  <option value={1280}>1280px (720p)</option>
                  <option value={1920}>1920px (1080p)</option>
                </select>
              </div>
            </div>

            <div className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={refreshingHw}
                  onClick={refreshHardware}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs text-slate-200 cursor-pointer"
                >
                  <Cpu className="w-3.5 h-3.5 text-slate-400" />
                  <span>{refreshingHw ? "Verificando..." : "Detectar GPU/CPU"}</span>
                  {hwOptions.length > 0 && (showHwDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={restartEncoder}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                  <span>Reiniciar encoder</span>
                </button>
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() => void applyConfig(form)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Aplicando..." : "Aplicar ao vivo"}</span>
              </button>
            </div>

            {showHwDetails && hwOptions.length > 0 && (
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 bg-[#0D1016]">
                {hwOptions.map((opt) => (
                  <div
                    key={opt.id}
                    className="px-3 py-2 rounded-md border border-[#202530] bg-[#12151B] text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200 truncate">{opt.label}</span>
                      <span className={opt.available ? "text-emerald-400 shrink-0" : "text-slate-500 shrink-0"}>
                        {opt.available ? "OK" : "Indisp."}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 truncate">{opt.reason}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Dual Engine Diagnostics: GStreamer (Feed & Egress) + FFmpeg (Lightweight Tasks) */}
          <div className="vtx-panel rounded-xl divide-y divide-[#202530]">
            <div className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Diagnóstico duplo de motores</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  GStreamer 1.0 cuida do feed ao vivo, overlays e envio; FFmpeg cuida de probe, legendas, intervalos e normalização.
                </p>
              </div>
              <button
                type="button"
                disabled={loadingDiag}
                onClick={() => void loadDiagnostics(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs text-slate-200 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingDiag ? "animate-spin" : ""}`} />
                <span>Atualizar</span>
              </button>
            </div>

            <div className="p-5 grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* GStreamer Card */}
              <div className="p-4 rounded-lg border border-[#202530] bg-[#0D1016] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-white">GStreamer 1.0 (Feed & Envio)</div>
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {diagnostics?.gstreamer?.available
                        ? `${diagnostics.gstreamer.version} · Encoder: ${diagnostics.gstreamer.recommendedEncoder}`
                        : "Não detectado neste ambiente"}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono ${
                      diagnostics?.gstreamer?.available ? "text-emerald-400" : "text-amber-400"
                    }`}
                  >
                    {diagnostics?.gstreamer?.available ? "Ativo" : "Docker"}
                  </span>
                </div>

                {diagnostics?.gstreamer?.plugins && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[11px] font-mono">
                    {diagnostics.gstreamer.plugins
                      .filter((p: any) =>
                        [
                          "mpegtsmux",
                          "hlssink2",
                          "srtsink",
                          "udpsink",
                          "flvmux",
                          "rtmpsink",
                          "rtmpsrc",
                          "compositor",
                          "pngdec",
                          "x264enc",
                          "nvh264enc",
                          "vaapih264enc",
                          "avenc_aac",
                        ].includes(p.name)
                      )
                      .map((plugin: any) => (
                        <div
                          key={plugin.name}
                          className="flex items-center justify-between gap-1 px-2 py-1 rounded border border-[#1E2430] bg-[#12151B]"
                        >
                          <span className="truncate text-slate-300">{plugin.name}</span>
                          <span className={plugin.available ? "text-emerald-400" : "text-slate-600"}>
                            {plugin.available ? "OK" : "—"}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* FFmpeg Card + Docker Command */}
              <div className="space-y-3">
                <div className="p-4 rounded-lg border border-[#202530] bg-[#0D1016] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-white">FFmpeg / ffprobe (Tarefas Leves)</div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {diagnostics?.ffmpeg?.available
                          ? diagnostics.ffmpeg.version || "Instalado"
                          : "Indisponível"}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-mono ${
                        diagnostics?.ffmpeg?.available ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {diagnostics?.ffmpeg?.available ? "Ativo" : "Ausente"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Responsável por decoder de arquivos, leitura de metadados, legendas (.ass/WebVTT), detecção de intervalos e normalização em segundo plano.
                  </p>
                </div>

                <div className="p-4 rounded-lg border border-[#202530] bg-[#0D1016] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200">
                      <Terminal className="w-3.5 h-3.5 text-rose-400" />
                      Subir stack Docker (VTX + GStreamer + MediaMTX)
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("docker", "docker compose up -d --build")}
                      className="text-[11px] text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === "docker" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === "docker" ? "Copiado" : "Copiar"}</span>
                    </button>
                  </div>
                  <div className="px-3 py-2 rounded bg-[#090B0E] border border-[#1E2430] font-mono text-[11px] text-emerald-300 select-all">
                    docker compose up -d --build
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "outputs" && (
        <div className="space-y-5">
          {/* Rolling HLS & Direct MPEG-TS Summary */}
          <div className="vtx-panel rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-white">HLS rolante & MPEG-TS direto</div>
              <p className="text-xs text-slate-400">
                Janela fixa de <strong className="text-slate-200 font-mono">{form.hlsListSize}</strong> segmentos ({form.hlsSegmentSeconds}s cada) via{" "}
                <span className="font-mono text-slate-300">hlssink2</span> com limpeza automática em disco.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={3}
                max={20}
                value={form.hlsListSize}
                onChange={(e) => updateForm({ hlsListSize: Number(e.target.value) })}
                className="flex-1 accent-rose-600"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void applyConfig({ hlsListSize: form.hlsListSize, hlsSegmentSeconds: form.hlsSegmentSeconds }, "Janela HLS atualizada.")}
                className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer shrink-0 disabled:opacity-50"
              >
                Salvar ({form.hlsListSize})
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* SRT Output */}
            <form onSubmit={handleStartSrt} className="vtx-panel rounded-xl divide-y divide-[#202530]">
              <div className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-rose-500" />
                  <h3 className="text-sm font-semibold text-white">Saída SRT</h3>
                </div>
                <span className={`text-xs font-mono ${liveStatus?.srt?.running ? "text-emerald-400" : liveStatus?.srt?.active ? "text-amber-400" : "text-slate-500"}`}>
                  {liveStatus?.srt?.running ? "Ativo" : liveStatus?.srt?.active ? "Aguardando Docker" : "Desligado"}
                </span>
              </div>
              <div className="p-4 space-y-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">URI SRT</label>
                  <input
                    type="text"
                    value={srtForm.uri}
                    onChange={(e) => {
                      dirtySrtRef.current = true;
                      setSrtForm((p) => ({ ...p, uri: e.target.value }));
                    }}
                    placeholder="srt://destino.exemplo:8890"
                    className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">Modo</label>
                    <select
                      value={srtForm.mode}
                      onChange={(e) => {
                        dirtySrtRef.current = true;
                        setSrtForm((p) => ({ ...p, mode: e.target.value as "caller" | "listener" }));
                      }}
                      className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                    >
                      <option value="caller">Caller (enviar)</option>
                      <option value="listener">Listener (aguardar)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">Latência (ms)</label>
                    <input
                      type="number"
                      min={20}
                      max={5000}
                      value={srtForm.latencyMs}
                      onChange={(e) => {
                        dirtySrtRef.current = true;
                        setSrtForm((p) => ({ ...p, latencyMs: Number(e.target.value) }));
                      }}
                      className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                    />
                  </div>
                </div>
                {liveStatus?.srt?.lastError && (
                  <div className="text-[11px] text-amber-300">{liveStatus.srt.lastError}</div>
                )}
              </div>
              <div className="p-4 flex justify-end gap-2">
                {liveStatus?.srt?.active && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleStopSrt}
                    className="px-3 py-1.5 rounded-md border border-rose-500/40 text-rose-300 hover:bg-rose-950/30 text-xs cursor-pointer"
                  >
                    Parar SRT
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {liveStatus?.srt?.active ? "Atualizar SRT" : "Iniciar SRT"}
                </button>
              </div>
            </form>

            {/* UDP Multicast Output */}
            <form onSubmit={handleStartUdp} className="vtx-panel rounded-xl divide-y divide-[#202530]">
              <div className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Tv className="w-4 h-4 text-rose-500" />
                  <h3 className="text-sm font-semibold text-white">Saída UDP Multicast</h3>
                </div>
                <span className={`text-xs font-mono ${liveStatus?.udp?.running ? "text-emerald-400" : liveStatus?.udp?.active ? "text-amber-400" : "text-slate-500"}`}>
                  {liveStatus?.udp?.running ? "Ativo" : liveStatus?.udp?.active ? "Aguardando Docker" : "Desligado"}
                </span>
              </div>
              <div className="p-4 space-y-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">IP Multicast / Unicast</label>
                  <input
                    type="text"
                    value={udpForm.host}
                    onChange={(e) => {
                      dirtyUdpRef.current = true;
                      setUdpForm((p) => ({ ...p, host: e.target.value }));
                    }}
                    placeholder="239.0.0.1"
                    className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">Porta UDP</label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={udpForm.port}
                      onChange={(e) => {
                        dirtyUdpRef.current = true;
                        setUdpForm((p) => ({ ...p, port: Number(e.target.value) }));
                      }}
                      className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">TTL</label>
                    <input
                      type="number"
                      min={1}
                      max={64}
                      value={udpForm.ttl}
                      onChange={(e) => {
                        dirtyUdpRef.current = true;
                        setUdpForm((p) => ({ ...p, ttl: Number(e.target.value) }));
                      }}
                      className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                    />
                  </div>
                </div>
                {liveStatus?.udp?.lastError && (
                  <div className="text-[11px] text-amber-300">{liveStatus.udp.lastError}</div>
                )}
              </div>
              <div className="p-4 flex justify-end gap-2">
                {liveStatus?.udp?.active && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleStopUdp}
                    className="px-3 py-1.5 rounded-md border border-rose-500/40 text-rose-300 hover:bg-rose-950/30 text-xs cursor-pointer"
                  >
                    Parar UDP
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {liveStatus?.udp?.active ? "Atualizar UDP" : "Iniciar UDP"}
                </button>
              </div>
            </form>
          </div>

          {/* XMLTV EPG & IPTV Playlist */}
          <div className="vtx-panel rounded-xl divide-y divide-[#202530]">
            <div className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">Guia EPG XMLTV & Playlist M3U</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Compatível com Kodi, Tivimate, VLC e IPTV Smarters. Enriquecido automaticamente com capas e ClassInd do TMDb.
                </p>
              </div>
              <button
                type="button"
                disabled={loadingEpg}
                onClick={() => void loadEpgPreview()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#252B38] bg-[#171B23] hover:bg-[#1F2532] text-xs text-slate-200 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingEpg ? "animate-spin" : ""}`} />
                <span>Atualizar prévia</span>
              </button>
            </div>
            <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              {[
                { key: "xmltv", label: "EPG XMLTV", url: `${window.location.origin}/epg.xml` },
                { key: "epgjson", label: "EPG JSON", url: `${window.location.origin}/api/epg.json` },
                { key: "m3u", label: "Lista IPTV M3U", url: `${window.location.origin}/api/live.m3u` },
              ].map((item) => (
                <div
                  key={item.key}
                  className="px-3 py-2.5 rounded-lg border border-[#202530] bg-[#0D1016] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-200">{item.label}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{item.url}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(item.key, item.url)}
                    className="p-1.5 rounded border border-[#252B38] bg-[#171B23] hover:bg-[#202530] text-slate-200 shrink-0 cursor-pointer"
                  >
                    {copiedKey === item.key ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              ))}
            </div>
            <div className="p-4 space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold mb-2">
                Próximas entradas no guia
              </div>
              {epgPreview.length === 0 ? (
                <div className="text-xs text-slate-500">Nenhuma entrada programada no momento.</div>
              ) : (
                epgPreview.map((prog: any, i: number) => (
                  <div key={`${prog.start}-${i}`} className="flex items-center justify-between gap-3 text-xs py-1 border-b border-[#1A1F28] last:border-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                        {prog.start ? new Date(prog.start).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "--:--"}
                      </span>
                      <span className="text-slate-200 truncate">{prog.title}</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 shrink-0">{prog.rating || "L"}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "advanced" && (
        <div className="vtx-panel rounded-xl divide-y divide-[#202530]">
          {/* Channel Identity & Behavior */}
          <div className="p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white">Identidade do canal e operação</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Nome da emissora</label>
                <input
                  type="text"
                  value={adv.stationName}
                  onChange={(e) => updateAdv({ stationName: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Operador</label>
                <input
                  type="text"
                  value={adv.operatorName}
                  onChange={(e) => updateAdv({ operatorName: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Evitar repetição (min)</label>
                <input
                  type="number"
                  min={0}
                  max={720}
                  value={adv.noRepeatIntervalMinutes}
                  onChange={(e) => updateAdv({ noRepeatIntervalMinutes: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Atraso HLS (s)</label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={adv.hlsDelaySeconds}
                  onChange={(e) => updateAdv({ hlsDelaySeconds: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1.5">Mensagem da tela de emergência</label>
                <input
                  type="text"
                  value={adv.emergencyText}
                  onChange={(e) => updateAdv({ emergencyText: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-5 pt-1 text-xs text-slate-200">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.autoSkipIntroOutro}
                  onChange={(e) => updateAdv({ autoSkipIntroOutro: e.target.checked })}
                  className="accent-rose-600"
                />
                <span>Pular abertura / encerramento automático</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.hideBreaksFromApi}
                  onChange={(e) => updateAdv({ hideBreaksFromApi: e.target.checked })}
                  className="accent-rose-600"
                />
                <span>Ocultar intervalos da API pública</span>
              </label>
            </div>
          </div>

          {/* Automatic Overlays */}
          <div className="p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white">Overlays automáticos</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Watermark */}
              <div className="p-3.5 rounded-lg border border-[#202530] bg-[#0D1016] space-y-2.5">
                <label className="flex items-center justify-between text-xs font-medium text-slate-100 cursor-pointer">
                  <span>Marca d’água / Logo</span>
                  <input
                    type="checkbox"
                    checked={adv.showAutoWatermark}
                    onChange={(e) => updateAdv({ showAutoWatermark: e.target.checked })}
                    className="accent-rose-600"
                  />
                </label>
                <input
                  type="text"
                  value={adv.autoWatermarkText}
                  onChange={(e) => updateAdv({ autoWatermarkText: e.target.value })}
                  placeholder="Texto (ex: VTX)"
                  className="w-full px-2.5 py-1.5 text-xs rounded-md vtx-input"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={adv.autoWatermarkPosition}
                    onChange={(e) => updateAdv({ autoWatermarkPosition: e.target.value as any })}
                    className="px-2 py-1.5 text-xs rounded-md vtx-input"
                  >
                    <option value="top-right">Topo dir.</option>
                    <option value="top-left">Topo esq.</option>
                    <option value="bottom-right">Base dir.</option>
                    <option value="bottom-left">Base esq.</option>
                  </select>
                  <input
                    type="number"
                    min={0.1}
                    max={1}
                    step={0.1}
                    value={adv.autoWatermarkOpacity}
                    onChange={(e) => updateAdv({ autoWatermarkOpacity: Number(e.target.value) })}
                    className="px-2 py-1.5 text-xs font-mono rounded-md vtx-input"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adv.autoWatermarkProgramOnly}
                    onChange={(e) => updateAdv({ autoWatermarkProgramOnly: e.target.checked })}
                    className="accent-rose-600"
                  />
                  <span>Somente durante programas</span>
                </label>
              </div>

              {/* Lower Third */}
              <div className="p-3.5 rounded-lg border border-[#202530] bg-[#0D1016] space-y-2.5">
                <label className="flex items-center justify-between text-xs font-medium text-slate-100 cursor-pointer">
                  <span>Lower Third</span>
                  <input
                    type="checkbox"
                    checked={adv.showAutoLowerThird}
                    onChange={(e) => updateAdv({ showAutoLowerThird: e.target.checked })}
                    className="accent-rose-600"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={adv.autoLowerThirdNowLabel}
                    onChange={(e) => updateAdv({ autoLowerThirdNowLabel: e.target.value })}
                    placeholder="NO AR"
                    className="px-2.5 py-1.5 text-xs rounded-md vtx-input"
                  />
                  <input
                    type="text"
                    value={adv.autoLowerThirdNextLabel}
                    onChange={(e) => updateAdv({ autoLowerThirdNextLabel: e.target.value })}
                    placeholder="A SEGUIR"
                    className="px-2.5 py-1.5 text-xs rounded-md vtx-input"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={adv.autoLowerThirdPosition}
                    onChange={(e) => updateAdv({ autoLowerThirdPosition: e.target.value as any })}
                    className="px-2 py-1.5 text-xs rounded-md vtx-input"
                  >
                    <option value="bottom-left">Base esq.</option>
                    <option value="bottom-right">Base dir.</option>
                  </select>
                  <select
                    value={adv.autoLowerThirdMode}
                    onChange={(e) => updateAdv({ autoLowerThirdMode: e.target.value as any })}
                    className="px-2 py-1.5 text-xs rounded-md vtx-input"
                  >
                    <option value="always">Sempre</option>
                    <option value="start_end">Início / Fim</option>
                  </select>
                </div>
              </div>

              {/* ClassInd Rating Badge */}
              <div className="p-3.5 rounded-lg border border-[#202530] bg-[#0D1016] space-y-2.5">
                <label className="flex items-center justify-between text-xs font-medium text-slate-100 cursor-pointer">
                  <span>Selo ClassInd quadrado</span>
                  <input
                    type="checkbox"
                    checked={adv.showAutoRatingBadge}
                    onChange={(e) => updateAdv({ showAutoRatingBadge: e.target.checked })}
                    className="accent-rose-600"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={adv.autoRatingPosition}
                    onChange={(e) => updateAdv({ autoRatingPosition: e.target.value as any })}
                    className="px-2 py-1.5 text-xs rounded-md vtx-input"
                  >
                    <option value="bottom-right">Base dir.</option>
                    <option value="bottom-left">Base esq.</option>
                    <option value="top-right">Topo dir.</option>
                    <option value="top-left">Topo esq.</option>
                  </select>
                  <select
                    value={adv.autoRatingDefault}
                    onChange={(e) => updateAdv({ autoRatingDefault: e.target.value as any })}
                    className="px-2 py-1.5 text-xs font-mono rounded-md vtx-input"
                  >
                    <option value="L">L</option>
                    <option value="10">10</option>
                    <option value="12">12</option>
                    <option value="14">14</option>
                    <option value="16">16</option>
                    <option value="18">18</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Duração na tela ({adv.autoRatingDurationSeconds}s)
                  </label>
                  <input
                    type="range"
                    min={3}
                    max={120}
                    value={adv.autoRatingDurationSeconds}
                    onChange={(e) => updateAdv({ autoRatingDurationSeconds: Number(e.target.value) })}
                    className="w-full accent-rose-600"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Subtitles */}
          <div className="p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white">Legendas</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Idiomas preferidos</label>
                <input
                  type="text"
                  value={adv.subtitlesPreferredLang}
                  onChange={(e) => updateAdv({ subtitlesPreferredLang: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Tamanho da fonte ({adv.subtitlesFontSize}px)</label>
                <input
                  type="range"
                  min={14}
                  max={42}
                  value={adv.subtitlesFontSize}
                  onChange={(e) => updateAdv({ subtitlesFontSize: Number(e.target.value) })}
                  className="w-full accent-rose-600 mt-2"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-5 text-xs text-slate-200">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.subtitlesBurnForced}
                  onChange={(e) => updateAdv({ subtitlesBurnForced: e.target.checked })}
                  className="accent-rose-600"
                />
                <span>Queimar legendas forçadas</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.subtitlesBurnAllDialogue}
                  onChange={(e) => updateAdv({ subtitlesBurnAllDialogue: e.target.checked })}
                  className="accent-rose-600"
                />
                <span>Queimar todos os diálogos</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.subtitlesCcInM3u8}
                  onChange={(e) => updateAdv({ subtitlesCcInM3u8: e.target.checked })}
                  className="accent-rose-600"
                />
                <span>Closed Caption (WebVTT) no HLS</span>
              </label>
            </div>
          </div>

          <div className="p-4 flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveAdvanced()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "Salvando..." : "Salvar controles avançados"}</span>
            </button>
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
