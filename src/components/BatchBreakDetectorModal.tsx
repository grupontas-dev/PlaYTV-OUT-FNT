/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import { X, Scissors, Play, Square, Check, Loader2, AlertCircle } from "lucide-react";

interface BatchBreakCandidate {
  time: number;
  confidence: "high" | "medium";
  score: number;
  reason: string;
}

interface BatchBreakItemResult {
  key: string;
  kind: "content" | "episode";
  mediaKind: "movie" | "series";
  contentId?: string;
  seriesId?: string;
  episodeId?: string;
  title: string;
  status: "pending" | "processing" | "saved" | "suggested" | "empty" | "error" | "skipped";
  highBreaks: number[];
  mediumCandidates: BatchBreakCandidate[];
  suggestionsApplied?: boolean;
  error?: string;
  durationSeconds?: number;
  analyzedAt?: number;
}

interface BatchBreakStatus {
  running: boolean;
  cancelled: boolean;
  scope: string;
  skipExisting: boolean;
  total: number;
  processed: number;
  savedCount: number;
  suggestedCount: number;
  emptyCount: number;
  errorCount: number;
  currentTitle: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  items: BatchBreakItemResult[];
}

interface BatchBreakDetectorModalProps {
  onClose: () => void;
  onUpdated?: () => void;
}

function formatTs(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function BatchBreakDetectorModal({ onClose, onUpdated }: BatchBreakDetectorModalProps) {
  const [scope, setScope] = useState<"only_missing" | "movies" | "series" | "all">("only_missing");
  const [skipExisting, setSkipExisting] = useState(true);
  const [status, setStatus] = useState<BatchBreakStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; type: "info" | "error" } | null>(null);

  const fetchStatus = async () => {
    try {
      const res = await fetch("/api/breaks/batch/status");
      if (res.ok) {
        const data: BatchBreakStatus = await res.json();
        setStatus(data);
      }
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    fetchStatus();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchStatus();
    }, 1800);
    return () => clearInterval(timer);
  }, []);

  const handleStart = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/breaks/batch/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, skipExisting }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ text: json.error || "Não foi possível iniciar a fila.", type: "error" });
      } else {
        setStatus(json.status || null);
        if (json.message) setNotice({ text: json.message, type: "info" });
      }
    } catch {
      setNotice({ text: "Erro ao comunicar com o servidor.", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/breaks/batch/cancel", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus(json.status || null);
        setNotice({ text: "Cancelamento solicitado.", type: "info" });
      }
    } catch {
      setNotice({ text: "Erro ao cancelar a fila.", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyOne = async (key: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/breaks/batch/apply/${encodeURIComponent(key)}`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus(json.status || null);
        setNotice({ text: "Sugestões aplicadas ao arquivo.", type: "info" });
        onUpdated?.();
      } else {
        setNotice({ text: json.error || "Falha ao aplicar sugestões.", type: "error" });
      }
    } catch {
      setNotice({ text: "Erro ao aplicar sugestões.", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyAll = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/breaks/batch/apply-all", { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus(json.status || null);
        setNotice({ text: `${json.appliedCount || 0} arquivo(s) atualizado(s) com sugestões.`, type: "info" });
        onUpdated?.();
      } else {
        setNotice({ text: json.error || "Falha ao aplicar sugestões.", type: "error" });
      }
    } catch {
      setNotice({ text: "Erro ao aplicar sugestões.", type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const isRunning = Boolean(status?.running);
  const progressPct =
    status && status.total > 0 ? Math.min(100, Math.round((status.processed / status.total) * 100)) : 0;
  const pendingSuggestions = (status?.items || []).filter(
    (item) => item.mediumCandidates.length > 0 && !item.suggestionsApplied
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#252A33] bg-[#0D0F13]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Scissors className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-100 truncate">
                Detector em Lote de Pontos de Intervalo
              </h3>
              <p className="text-[11px] text-slate-400">
                Análise híbrida (capítulos + tela preta + silêncio) · Alta confiança salva automaticamente
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
            title="Fechar (a fila continua no servidor)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {notice && (
            <div
              className={`px-3.5 py-2 rounded-lg border text-xs ${
                notice.type === "error"
                  ? "bg-rose-950/40 border-rose-700/50 text-rose-200"
                  : "bg-indigo-950/40 border-indigo-700/50 text-indigo-200"
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* Queue Controls */}
          <div className="bg-[#0D0F13] border border-[#252A33] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="text-[11px] text-slate-400 block mb-1">Escopo da análise</span>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as any)}
                    disabled={isRunning}
                    className="bg-[#13161B] border border-[#252A33] rounded-lg px-3 py-2 text-xs text-slate-100 outline-none disabled:opacity-50"
                  >
                    <option value="only_missing">Somente sem intervalos</option>
                    <option value="movies">Todos os filmes</option>
                    <option value="series">Todas as séries</option>
                    <option value="all">Biblioteca completa</option>
                  </select>
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-slate-300 pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipExisting}
                    onChange={(e) => setSkipExisting(e.target.checked)}
                    disabled={isRunning}
                    className="w-4 h-4 accent-indigo-600 rounded"
                  />
                  <span>Pular itens com intervalos já definidos</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                {pendingSuggestions.length > 0 && !isRunning && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleApplyAll}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Aplicar sugestões ({pendingSuggestions.length})</span>
                  </button>
                )}

                {isRunning ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Cancelar Fila</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleStart}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    <span>Iniciar Fila</span>
                  </button>
                )}
              </div>
            </div>

            {status && status.total > 0 && (
              <div className="space-y-2 pt-2 border-t border-[#252A33]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-200 font-medium tabular-nums">
                    {isRunning ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                        <span>
                          {status.processed} / {status.total} analisados · {status.currentTitle || "Preparando..."}
                        </span>
                      </span>
                    ) : status.cancelled ? (
                      `Fila cancelada em ${status.processed} / ${status.total}`
                    ) : (
                      `Concluído: ${status.processed} / ${status.total} arquivos`
                    )}
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">{progressPct}%</span>
                </div>

                <div className="h-1.5 bg-[#1B1F26] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      status.cancelled ? "bg-amber-500" : isRunning ? "bg-indigo-500" : "bg-emerald-500"
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>

                <div className="text-[11px] text-slate-400 tabular-nums">
                  {status.savedCount} salvos automaticamente · {status.suggestedCount} com sugestão · {status.emptyCount} sem ponto claro · {status.errorCount} falha(s)
                </div>
              </div>
            )}
          </div>

          {/* Results Table */}
          <div className="bg-[#0D0F13] border border-[#252A33] rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#252A33] text-xs font-medium text-slate-300">
              Itens da Fila
            </div>
            {!status || status.items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                Selecione o escopo acima e clique em Iniciar Fila para analisar seus filmes e séries um por vez.
              </div>
            ) : (
              <div className="divide-y divide-[#252A33] max-h-[340px] overflow-y-auto">
                {status.items.map((item) => {
                  const hasPendingSuggestion =
                    item.mediumCandidates.length > 0 && !item.suggestionsApplied;
                  return (
                    <div
                      key={item.key}
                      className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-slate-100 font-medium truncate" title={item.title}>
                            {item.title}
                          </span>
                          <span className="text-[11px] text-slate-500 shrink-0">
                            {item.mediaKind === "movie" ? "Filme" : "Série"}
                          </span>
                        </div>

                        <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                          {item.status === "pending" && "Aguardando na fila"}
                          {item.status === "processing" && "Analisando capítulos, tela preta e silêncio..."}
                          {item.status === "saved" &&
                            `Salvos (alta confiança): ${item.highBreaks.map(formatTs).join(", ")}`}
                          {item.status === "suggested" &&
                            `Sugestões (média confiança): ${item.mediumCandidates
                              .map((c) => `${formatTs(c.time)} (${c.reason})`)
                              .join(" · ")}`}
                          {item.status === "empty" && "Nenhum ponto de intervalo claro encontrado"}
                          {item.status === "skipped" && "Ignorado (já possui intervalos)"}
                          {item.status === "error" && (
                            <span className="text-rose-400 inline-flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              <span>{item.error || "Erro ao analisar"}</span>
                            </span>
                          )}
                          {item.suggestionsApplied && (
                            <span className="text-emerald-400 ml-2">· Sugestões aplicadas</span>
                          )}
                        </div>
                      </div>

                      {hasPendingSuggestion && !isRunning && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleApplyOne(item.key)}
                          className="px-2.5 py-1 rounded-md bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 text-[11px] font-medium cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          Aplicar
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
