/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useCallback, lazy } from "react";
import { Search, Sparkles, CheckCircle2, AlertCircle, X, Loader2 } from "lucide-react";
import type { Content, NormalizedEntry, NormalizerStatus, PlayoutConfig } from "../../types.js";

const FileExplorer = lazy(() => import("../FileExplorer.js"));
const TmdbCatalog = lazy(() => import("../TmdbCatalog.js"));

interface VtxLibraryViewProps {
  contents: Content[];
  config: PlayoutConfig | null;
  onRefresh: () => void;
}

type LibSubTab = "catalog" | "files" | "tmdb";

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

export default function VtxLibraryView({ contents, config, onRefresh }: VtxLibraryViewProps) {
  const [subTab, setSubTab] = useState<LibSubTab>("catalog");
  const [search, setSearch] = useState("");
  const [filterNorm, setFilterNorm] = useState<"all" | "done" | "pending">("all");
  const [normStatus, setNormStatus] = useState<NormalizerStatus>({
    running: false,
    currentId: null,
    queueLength: 0,
    entries: [],
  });
  const [explorerFolder, setExplorerFolder] = useState<string | undefined>(undefined);

  const fetchNormStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/normalize/status");
      if (res.ok) {
        setNormStatus(await res.json());
      }
    } catch {}
  }, []);

  useEffect(() => {
    fetchNormStatus();
    const t = setInterval(fetchNormStatus, normStatus.running || normStatus.queueLength > 0 ? 1500 : 5000);
    return () => clearInterval(t);
  }, [fetchNormStatus, normStatus.running, normStatus.queueLength]);

  const entryMap = new Map<string, NormalizedEntry>(normStatus.entries.map((e) => [e.contentId, e]));

  const enqueueNormalize = async (contentId: string) => {
    await fetch("/api/normalize/enqueue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentId,
        targetHeight: config?.webTvHeight || 720,
        targetFps: config?.webTvFps || 30,
      }),
    });
    fetchNormStatus();
  };

  const cancelNormalize = async (contentId: string) => {
    await fetch("/api/normalize/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentId }),
    });
    fetchNormStatus();
  };

  const enqueueAllPending = async () => {
    for (const c of contents) {
      const entry = entryMap.get(c.id);
      if (!entry || entry.status === "error") {
        if (!/^https?:\/\//i.test(c.url || "") || c.url.includes("/uploads/") || c.url.includes("stream-local")) {
          await enqueueNormalize(c.id);
        }
      }
    }
  };

  const filtered = contents.filter((c) => {
    const q = search.trim().toLowerCase();
    if (q && !c.title.toLowerCase().includes(q) && !String(c.type || "").toLowerCase().includes(q)) {
      return false;
    }
    const entry = entryMap.get(c.id);
    if (filterNorm === "done") return entry?.status === "done";
    if (filterNorm === "pending") return entry?.status !== "done";
    return true;
  });

  const normalizedCount = contents.filter((c) => entryMap.get(c.id)?.status === "done").length;

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#222732]">
        <div className="flex items-center gap-5">
          {(
            [
              { id: "catalog", label: "Catálogo e normalização" },
              { id: "files", label: "Explorador de arquivos" },
              { id: "tmdb", label: "TMDB e downloads" },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`pb-3 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap ${
                  active ? "border-rose-600 text-slate-100" : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="pb-2 text-xs text-slate-400 font-mono tabular-nums">
          {normalizedCount} / {contents.length} normalizados
          {normStatus.running && <span className="text-amber-400 ml-2">· Processando fila ({normStatus.queueLength + 1})</span>}
        </div>
      </div>

      {subTab === "catalog" && (
        <div className="space-y-4">
          {/* Search & Batch Normalize Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar vídeo ou categoria..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded-md bg-[#12151B] border border-[#222732] text-slate-100 placeholder:text-slate-500"
              />
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-md bg-[#12151B] border border-[#222732]">
                {(
                  [
                    { id: "all", label: "Todos" },
                    { id: "done", label: "Normalizados" },
                    { id: "pending", label: "Pendentes" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilterNorm(f.id)}
                    className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer whitespace-nowrap ${
                      filterNorm === f.id ? "bg-[#222732] text-slate-100" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={enqueueAllPending}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Normalizar pendentes</span>
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            A normalização roda em segundo plano com apenas 1 thread de CPU para converter arquivos locais ao padrão VTX (H.264 + AAC 48 kHz + keyframe a cada 2s), evitando travamentos no ar.
          </p>

          {/* Compact High-Density Table */}
          <div className="border border-[#222732] rounded-lg overflow-hidden bg-[#12151B]">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#222732] text-xs font-medium text-slate-400">
                    <th className="py-2.5 px-4">Título</th>
                    <th className="py-2.5 px-3">Categoria</th>
                    <th className="py-2.5 px-3 text-right">Duração</th>
                    <th className="py-2.5 px-3">Padrão VTX</th>
                    <th className="py-2.5 px-4 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222732] text-sm">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500 text-sm">
                        Nenhum conteúdo encontrado. Adicione arquivos na aba Explorador de arquivos.
                      </td>
                    </tr>
                  ) : (
                    filtered.map((item) => {
                      const entry = entryMap.get(item.id);
                      const isLocal =
                        !item.url ||
                        !/^https?:\/\//i.test(item.url) ||
                        item.url.includes("/uploads/") ||
                        item.url.includes("stream-local");
                      return (
                        <tr key={item.id} className="hover:bg-[#171B23] transition-colors">
                          <td className="py-2.5 px-4 font-medium text-slate-100 max-w-sm truncate">
                            {item.title}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-400 whitespace-nowrap">
                            {item.type}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatDuration(item.duration)}
                          </td>
                          <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                            {entry?.status === "done" && (
                              <span className="inline-flex items-center gap-1.5 text-emerald-400">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Normalizado ({entry.height}p{entry.fps})
                              </span>
                            )}
                            {entry?.status === "running" && (
                              <span className="inline-flex items-center gap-1.5 text-amber-400 font-mono tabular-nums">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                {entry.progress}%
                              </span>
                            )}
                            {entry?.status === "queued" && (
                              <span className="text-slate-400">Na fila</span>
                            )}
                            {entry?.status === "error" && (
                              <span className="inline-flex items-center gap-1.5 text-rose-400" title={entry.error || ""}>
                                <AlertCircle className="w-3.5 h-3.5" />
                                Erro
                              </span>
                            )}
                            {!entry && (
                              <span className="text-slate-500">
                                {isLocal ? "Original" : "Remoto"}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            {entry?.status === "running" || entry?.status === "queued" ? (
                              <button
                                type="button"
                                onClick={() => cancelNormalize(item.id)}
                                className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-rose-400 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                                Cancelar
                              </button>
                            ) : isLocal ? (
                              <button
                                type="button"
                                onClick={() => enqueueNormalize(item.id)}
                                className="text-xs font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                              >
                                {entry?.status === "done" ? "Refazer" : "Normalizar"}
                              </button>
                            ) : (
                              <span className="text-xs text-slate-600">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "files" && (
        <FileExplorer onRefresh={onRefresh} config={config} initialFolder={explorerFolder} />
      )}

      {subTab === "tmdb" && (
        <TmdbCatalog
          config={config}
          onRefresh={onRefresh}
          onNavigateToFiles={(folder) => {
            if (folder) setExplorerFolder(folder);
            setSubTab("files");
          }}
        />
      )}
    </div>
  );
}
