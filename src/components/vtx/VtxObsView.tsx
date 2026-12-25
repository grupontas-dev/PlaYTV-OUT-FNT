/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from "react";
import { Copy, Check, Eye, EyeOff, RefreshCw, Radio } from "lucide-react";

interface VtxObsViewProps {
  liveStatus: any;
  onRefresh: () => void;
}

export default function VtxObsView({ liveStatus, onRefresh }: VtxObsViewProps) {
  const [showKey, setShowKey] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [rtmpOutUrl, setRtmpOutUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ingest = liveStatus?.ingest || {};
  const rtmp = liveStatus?.rtmp || {};
  const worker = liveStatus?.worker || {};
  const activeMode = liveStatus?.broadcast?.programMode || "auto";
  const transportLabel =
    worker.obsTransport === "srt" ? "SRT direto (srtserversrc)" : "MediaMTX + GStreamer (rtmpsrc)";

  const copy = async (id: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(id);
      setTimeout(() => setCopied((p) => (p === id ? null : p)), 1800);
    } catch {}
  };

  const regenerateKey = async () => {
    setSaving(true);
    try {
      await fetch("/api/live/ingest/regenerate-key", { method: "POST" });
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const toggleIngestSetting = async (patch: Record<string, any>) => {
    setSaving(true);
    try {
      await fetch("/api/live/ingest/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const switchMode = async (mode: "auto" | "playout" | "obs_live") => {
    setSaving(true);
    try {
      await fetch("/api/live/mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const startRelay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rtmpOutUrl.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/live/rtmp/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rtmpUrl: rtmpOutUrl.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setErrorMsg(err?.error || "Falha ao iniciar retransmissão RTMP.");
      }
      onRefresh();
    } catch {
      setErrorMsg("Erro de rede ao conectar ao servidor.");
    } finally {
      setSaving(false);
    }
  };

  const stopRelay = async () => {
    setSaving(true);
    try {
      await fetch("/api/live/rtmp/stop", { method: "POST" });
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {errorMsg && (
        <div className="px-4 py-2.5 rounded-lg border border-rose-500/40 bg-rose-950/30 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* OBS RTMP Ingest */}
      <section className="vtx-panel rounded-xl divide-y divide-[#202530]">
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Entrada ao vivo OBS Studio</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Transporte: <span className="font-mono text-slate-300">{transportLabel}</span>
            </p>
          </div>
          <span
            className={`text-xs font-mono tabular-nums ${
              ingest.connected ? "text-emerald-400" : ingest.listening ? "text-amber-400" : "text-slate-500"
            }`}
          >
            {ingest.connected ? `Conectado · ${ingest.bitrateKbps || 0} kbps` : ingest.listening ? "Escutando" : "Desativado"}
          </span>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">Servidor RTMP</label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={ingest.serverUrl || "rtmp://localhost:1935/live"}
                className="flex-1 px-3 py-2 text-sm font-mono vtx-input rounded-lg text-slate-200"
              />
              <button
                type="button"
                onClick={() => copy("server", ingest.serverUrl || "rtmp://localhost:1935/live")}
                className="px-3 py-2 rounded-lg border border-[#262E40] bg-[#151922] hover:bg-[#1E2433] text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copied === "server" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>Copiar</span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1.5">Chave de transmissão</label>
            <div className="flex gap-2">
              <input
                type={showKey ? "text" : "password"}
                readOnly
                value={ingest.streamKey || ""}
                className="flex-1 px-3 py-2 text-sm font-mono vtx-input rounded-lg text-slate-200"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                className="px-3 py-2 rounded-lg border border-[#262E40] bg-[#151922] hover:bg-[#1E2433] text-slate-300 cursor-pointer"
                title={showKey ? "Ocultar chave" : "Mostrar chave"}
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => copy("key", ingest.streamKey || "")}
                className="px-3 py-2 rounded-lg border border-[#262E40] bg-[#151922] hover:bg-[#1E2433] text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copied === "key" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={regenerateKey}
                className="px-3 py-2 rounded-lg border border-[#262E40] bg-[#151922] hover:bg-[#1E2433] text-slate-300 cursor-pointer"
                title="Gerar nova chave"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label className="inline-flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={ingest.autoTakeover !== false}
                onChange={(e) => toggleIngestSetting({ autoTakeover: e.target.checked })}
                className="accent-rose-600"
              />
              <span>Assumir o ar automaticamente ao conectar</span>
            </label>

            <label className="inline-flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={ingest.enabled !== false}
                onChange={(e) => toggleIngestSetting({ enabled: e.target.checked })}
                className="accent-rose-600"
              />
              <span>Porta aberta</span>
            </label>
          </div>
        </div>

        <div className="p-5 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            Modo atual: <strong className="text-slate-200">{activeMode === "obs_live" ? "OBS forçado" : activeMode === "playout" ? "Playout forçado" : "Automático"}</strong>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => switchMode("obs_live")}
              className="px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              Cortar p/ OBS
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => switchMode("playout")}
              className="px-3 py-1.5 rounded-lg border border-[#262E40] bg-[#151922] hover:bg-[#1E2433] text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              Voltar Playout
            </button>
          </div>
        </div>
      </section>

      {/* External RTMP Output Relay (Zero-Reencode from Hub) */}
      <section className="vtx-panel rounded-2xl divide-y divide-white/[0.06]">
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Saída simultânea RTMP</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Espelha o sinal direto do hub MPEG-TS em copy (zero uso extra de encoder).
            </p>
          </div>
          <span className={`text-xs font-mono ${rtmp.active ? "text-emerald-400" : "text-slate-500"}`}>
            {rtmp.active ? "Transmitindo" : "Inativo"}
          </span>
        </div>

        <form onSubmit={startRelay} className="p-5 space-y-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">
              Destino RTMP / RTMPS (YouTube, Twitch, servidor próprio)
            </label>
            <input
              type="text"
              value={rtmpOutUrl}
              onChange={(e) => setRtmpOutUrl(e.target.value)}
              placeholder="rtmp://a.rtmp.youtube.com/live2/sua-chave"
              className="w-full px-3 py-2 text-sm font-mono vtx-input rounded-lg text-slate-200 placeholder:text-slate-600"
            />
          </div>

          {ingest.lastError && (
            <div className="text-xs text-amber-300">{ingest.lastError}</div>
          )}

          {rtmp.lastError && (
            <div className="text-xs text-rose-400">{rtmp.lastError}</div>
          )}

          <div className="flex items-center gap-3">
            {rtmp.active ? (
              <button
                type="button"
                disabled={saving}
                onClick={stopRelay}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-rose-600/50 text-rose-400 hover:bg-rose-600/10 text-sm font-medium cursor-pointer"
              >
                <Radio className="w-4 h-4" />
                <span>Encerrar saída RTMP</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={saving || !rtmpOutUrl.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
              >
                <Radio className="w-4 h-4" />
                <span>Iniciar saída RTMP</span>
              </button>
            )}
          </div>
        </form>

        <div className="p-5 text-xs text-slate-500 space-y-1">
          <div>No OBS Studio, configure:</div>
          <div className="font-mono text-slate-400">Saída CBR · Keyframe 2s · Áudio 48 kHz · Perfil main/high</div>
        </div>
      </section>
      </div>
    </div>
  );
}
