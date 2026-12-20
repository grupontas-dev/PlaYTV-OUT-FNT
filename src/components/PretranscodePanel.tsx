/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useCallback } from "react";
import {
  Check,
  Cpu,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { CacheGuardianStatus, Content, PretranscodeJob } from "../types.js";

function formatMB(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatEta(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || seconds < 0) return "—";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export default function PretranscodePanel() {
  const [guardian, setGuardian] = useState<CacheGuardianStatus | null>(null);
  const [jobs, setJobs] = useState<PretranscodeJob[]>([]);
  const [contents, setContents] = useState<Content[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [preset, setPreset] = useState<"480p" | "720p" | "1080p">("720p");
  const [statusMsg, setStatusMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busyCleanScope, setBusyCleanScope] = useState<string | null>(null);
  const [enqueuing, setEnqueuing] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [hRes, jRes, cRes] = await Promise.all([
        fetch("/api/vps/health"),
        fetch("/api/pretranscode/jobs"),
        fetch("/api/contents"),
      ]);
      if (hRes.ok) {
        const hData = await hRes.json();
        setGuardian(hData.guardian || null);
      }
      if (jRes.ok) {
        const jData = await jRes.json();
        setJobs(Array.isArray(jData.jobs) ? jData.jobs : []);
      }
      if (cRes.ok) {
        const cData = await cRes.json();
        setContents(Array.isArray(cData) ? cData : []);
      }
    } catch {
      // silent retry on next tick
    }
  }, []);

  useEffect(() => {
    loadAll();
    const timer = setInterval(loadAll, 3000);
    return () => clearInterval(timer);
  }, [loadAll]);

  const handleCleanArea = async (scope: "all" | "video" | "subs" | "hls" | "pretranscoded") => {
    setBusyCleanScope(scope);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/vps/clean", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, force: scope !== "all" }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        if (json.guardian) setGuardian(json.guardian);
        setStatusMsg({ type: "ok", text: json.message || "Limpeza segura concluída." });
      } else {
        setStatusMsg({ type: "err", text: json.error || "Falha ao limpar cache." });
      }
    } catch {
      setStatusMsg({ type: "err", text: "Erro de conexão ao limpar cache." });
    } finally {
      setBusyCleanScope(null);
    }
  };

  const handleEnqueue = async () => {
    if (selectedIds.length === 0) return;
    setEnqueuing(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/pretranscode/enqueue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentIds: selectedIds, preset }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setSelectedIds([]);
        const msg =
          json.queuedCount > 0
            ? `${json.queuedCount} vídeo(s) adicionado(s) à fila de pré-otimização (${preset}).`
            : json.skipped?.[0]?.reason || "Nenhum arquivo elegível.";
        setStatusMsg({ type: json.queuedCount > 0 ? "ok" : "err", text: msg });
        loadAll();
      } else {
        setStatusMsg({ type: "err", text: json.error || "Falha ao enfileirar vídeos." });
      }
    } catch {
      setStatusMsg({ type: "err", text: "Erro de rede ao enfileirar." });
    } finally {
      setEnqueuing(false);
    }
  };

  const handleCancelJob = async (id: string) => {
    await fetch(`/api/pretranscode/jobs/${id}/cancel`, { method: "POST" });
    loadAll();
  };

  const handleDeleteJob = async (id: string) => {
    await fetch(`/api/pretranscode/jobs/${id}`, { method: "DELETE" });
    loadAll();
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const localContents = contents.filter(
    (c) =>
      c.url &&
      (c.url.includes("/uploads/") ||
        c.url.includes("/api/media/stream-local") ||
        !/^https?:\/\//i.test(c.url))
  );

  const areas = guardian
    ? [
        { key: "video" as const, data: guardian.areas.videoCache, limitMB: guardian.limits.vpsMaxCacheMB },
        { key: "subs" as const, data: guardian.areas.subsCache, limitMB: guardian.limits.vpsMaxSubsCacheMB },
        { key: "pretranscoded" as const, data: guardian.areas.pretranscoded, limitMB: guardian.limits.vpsMaxPretranscodeMB },
        { key: "hls" as const, data: guardian.areas.hlsLive, limitMB: 256 },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Cache Guardian Area Breakdown */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252A33] pb-3">
          <div className="flex items-center gap-2.5">
            <HardDrive className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Guardião de Disco e Cache Protegido
              </h4>
              <p className="text-xs text-slate-400 tabular-nums">
                {guardian?.lastCleanAt
                  ? `Última limpeza: ${new Date(guardian.lastCleanAt).toLocaleTimeString("pt-BR")} · ${guardian.lastDeletedCount} arq. · ${guardian.lastFreedMB} MB liberados`
                  : "Protege automaticamente a mídia no ar, a próxima da fila e downloads ativos."}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handleCleanArea("all")}
            disabled={busyCleanScope !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#252A33] text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
          >
            {busyCleanScope === "all" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span>Executar limpeza segura</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {areas.map((area) => {
            const pct = Math.min(100, Math.round((area.data.sizeMB / Math.max(1, area.limitMB)) * 100));
            const barColor =
              pct >= 90 ? "bg-rose-500" : pct >= 70 ? "bg-amber-500" : "bg-emerald-500";
            return (
              <div
                key={area.key}
                className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-200 truncate">{area.data.label}</span>
                  <button
                    type="button"
                    onClick={() => handleCleanArea(area.key)}
                    disabled={busyCleanScope !== null}
                    className="p-1 rounded text-slate-500 hover:text-rose-400 cursor-pointer disabled:opacity-40"
                    title={`Limpar ${area.data.label}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-baseline justify-between font-mono tabular-nums">
                  <span className="text-sm font-semibold text-slate-100">{formatMB(area.data.sizeMB)}</span>
                  <span className="text-[11px] text-slate-500">/ {formatMB(area.limitMB)}</span>
                </div>
                <div className="w-full h-1.5 bg-[#1B1F26] rounded-full overflow-hidden">
                  <div className={`h-full transition-all duration-300 ${barColor}`} style={{ width: `${pct}%` }} />
                </div>
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {area.data.fileCount} arquivo(s)
                </div>
              </div>
            );
          })}
        </div>

        {statusMsg && (
          <div
            className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 ${
              statusMsg.type === "ok"
                ? "bg-emerald-950/40 border-emerald-700/50 text-emerald-200"
                : "bg-rose-950/40 border-rose-700/50 text-rose-200"
            }`}
          >
            {statusMsg.type === "ok" ? (
              <Check className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <X className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}
      </div>

      {/* Pre-transcoder Queue */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252A33] pb-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Pré-Transcodificador para VPS Fraca
              </h4>
              <p className="text-xs text-slate-400">
                Converte vídeos pesados (H.264 CFR + AAC normalizado) fora do horário de pico para reduzir CPU ao vivo.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as "480p" | "720p" | "1080p")}
              className="px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs font-mono text-slate-200 focus:outline-none focus:border-rose-500"
            >
              <option value="480p">480p (1.2 Mbps)</option>
              <option value="720p">720p (2.6 Mbps)</option>
              <option value="1080p">1080p (4.5 Mbps)</option>
            </select>
            <button
              type="button"
              onClick={handleEnqueue}
              disabled={enqueuing || selectedIds.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              {enqueuing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>Otimizar ({selectedIds.length})</span>
            </button>
            <button
              type="button"
              onClick={loadAll}
              className="p-1.5 rounded-lg bg-[#1B1F26] border border-[#252A33] text-slate-400 hover:text-slate-100 cursor-pointer"
              title="Atualizar fila"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Local video selector */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-300">
            Vídeos locais elegíveis ({localContents.length})
          </div>
          {localContents.length === 0 ? (
            <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg px-4 py-6 text-center text-xs text-slate-400">
              Nenhum vídeo local encontrado na biblioteca. Envie arquivos na aba Arquivos para pré-otimizá-los.
            </div>
          ) : (
            <div className="max-h-44 overflow-y-auto bg-[#0D0F12] border border-[#252A33] rounded-lg divide-y divide-[#252A33]">
              {localContents.map((c) => {
                const checked = selectedIds.includes(c.id);
                const doneJob = jobs.find((j) => j.contentId === c.id && j.status === "done");
                return (
                  <label
                    key={c.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-[#13161B] cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(c.id)}
                        className="accent-rose-500 rounded cursor-pointer"
                      />
                      <span className="text-slate-200 truncate">{c.title}</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 shrink-0 tabular-nums">
                      {doneJob ? `Pronto (${doneJob.preset})` : c.type}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Jobs table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">
              Fila de otimização ({jobs.length})
            </span>
          </div>
          {jobs.length === 0 ? (
            <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg px-4 py-4 text-center text-xs text-slate-500">
              Nenhuma tarefa de pré-transcodificação registrada ainda.
            </div>
          ) : (
            <div className="overflow-x-auto bg-[#0D0F12] border border-[#252A33] rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#252A33] text-[11px] text-slate-400">
                  <tr>
                    <th className="py-2 px-3 font-medium">Título</th>
                    <th className="py-2 px-3 font-medium">Perfil</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 px-3 font-medium text-right">Progresso / ETA</th>
                    <th className="py-2 px-3 font-medium text-right">Tamanho</th>
                    <th className="py-2 px-3 font-medium text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252A33]">
                  {jobs.map((job) => {
                    const savedPct =
                      job.originalBytes && job.outputBytes && job.originalBytes > 0
                        ? Math.round((1 - job.outputBytes / job.originalBytes) * 100)
                        : null;
                    const statusColor =
                      job.status === "done"
                        ? "text-emerald-400"
                        : job.status === "running"
                          ? "text-amber-400"
                          : job.status === "error"
                            ? "text-rose-400"
                            : "text-slate-400";
                    return (
                      <tr key={job.id} className="hover:bg-[#13161B]">
                        <td className="py-2 px-3 text-slate-200 max-w-[220px] truncate" title={job.title}>
                          {job.title}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-400 whitespace-nowrap">{job.preset}</td>
                        <td className={`py-2 px-3 font-medium whitespace-nowrap ${statusColor}`}>
                          {job.status === "done"
                            ? "Otimizado"
                            : job.status === "running"
                              ? `Convertendo ${job.speed || ""}`
                              : job.status === "queued"
                                ? "Na fila"
                                : job.status === "cancelled"
                                  ? "Cancelado"
                                  : "Erro"}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {job.status === "running" ? (
                            <div className="inline-flex items-center gap-2">
                              <div className="w-16 h-1.5 bg-[#1B1F26] rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-amber-500 transition-all"
                                  style={{ width: `${job.progress}%` }}
                                />
                              </div>
                              <span>{job.progress}%</span>
                              <span className="text-slate-500">{formatEta(job.etaSeconds)}</span>
                            </div>
                          ) : job.status === "done" ? (
                            "100%"
                          ) : (
                            `${job.progress}%`
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {job.outputBytes ? (
                            <span>
                              {formatMB(job.outputBytes / 1024 / 1024)}
                              {savedPct !== null && savedPct > 0 && (
                                <span className="text-emerald-400 ml-1">(-{savedPct}%)</span>
                              )}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {job.status === "running" || job.status === "queued" ? (
                            <button
                              type="button"
                              onClick={() => handleCancelJob(job.id)}
                              className="text-amber-400 hover:text-amber-300 cursor-pointer text-[11px] font-medium"
                            >
                              Cancelar
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleDeleteJob(job.id)}
                              className="text-slate-500 hover:text-rose-400 cursor-pointer"
                              title="Remover registro e arquivo otimizado"
                            >
                              <Trash2 className="w-3.5 h-3.5 inline" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
