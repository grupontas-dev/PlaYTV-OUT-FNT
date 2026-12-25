/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useCallback, useMemo, lazy } from "react";
import {
  Search,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  X,
  Loader2,
  LayoutGrid,
  List,
  Film,
  FolderOpen,
  DownloadCloud,
  RotateCcw,
  ListPlus,
  Pencil,
  Trash2,
  FolderKanban,
} from "lucide-react";
import type { Content, NormalizedEntry, NormalizerStatus, PlayoutConfig } from "../../types.js";
import ClassIndBadge from "./ClassIndBadge.js";

const FileExplorer = lazy(() => import("../FileExplorer.js"));
const TmdbCatalog = lazy(() => import("../TmdbCatalog.js"));

interface VtxLibraryViewProps {
  contents: Content[];
  config: PlayoutConfig | null;
  onRefresh: () => void;
}

type LibSubTab = "catalog" | "files" | "tmdb";
type NormFilter = "all" | "done" | "pending" | "no_art" | "no_duration";
type SortKey = "title-asc" | "title-desc" | "duration-desc" | "recent" | "status";

const CATEGORY_ORDER = ["Filme", "Série", "Anime", "Música", "Programa", "Institucional"];
const RATING_OPTIONS = ["L", "10", "12", "14", "16", "18"];

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

function isLocalMedia(url?: string): boolean {
  return (
    !url ||
    !/^https?:\/\//i.test(url) ||
    url.includes("/uploads/") ||
    url.includes("stream-local")
  );
}

interface MediaArtProps {
  src?: string;
  title: string;
}

function MediaArt({ src, title }: MediaArtProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div className="w-full h-full vtx-art-fallback flex flex-col items-center justify-center gap-1.5 px-3 text-center">
        <Film className="w-5 h-5 text-slate-500" />
        <span className="text-[10px] text-slate-400 line-clamp-1 max-w-[90%]">{title}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={title}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover"
    />
  );
}

export default function VtxLibraryView({ contents, config, onRefresh }: VtxLibraryViewProps) {
  const [subTab, setSubTab] = useState<LibSubTab>("catalog");
  const [search, setSearch] = useState("");
  const [filterNorm, setFilterNorm] = useState<NormFilter>("all");
  const [filterType, setFilterType] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("title-asc");
  const [groupByCategory, setGroupByCategory] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [normStatus, setNormStatus] = useState<NormalizerStatus>({
    running: false,
    currentId: null,
    queueLength: 0,
    entries: [],
  });
  const [explorerFolder, setExplorerFolder] = useState<string | undefined>(undefined);
  const [toastMsg, setToastMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  // Quick edit modal state
  const [editingItem, setEditingItem] = useState<Content | null>(null);
  const [editForm, setEditForm] = useState({ title: "", type: "Filme", ratingTag: "L", duration: 0 });
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const notify = (text: string, tone: "ok" | "err" = "ok") => {
    setToastMsg({ text, tone });
    setTimeout(() => setToastMsg((prev) => (prev?.text === text ? null : prev)), 3000);
  };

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
    const t = setInterval(
      fetchNormStatus,
      normStatus.running || normStatus.queueLength > 0 ? 1500 : 5000
    );
    return () => clearInterval(t);
  }, [fetchNormStatus, normStatus.running, normStatus.queueLength]);

  const entryMap = useMemo(
    () => new Map<string, NormalizedEntry>(normStatus.entries.map((e) => [e.contentId, e])),
    [normStatus.entries]
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of contents) {
      const key = String(c.type || "Outro").trim() || "Outro";
      map.set(key, (map.get(key) || 0) + 1);
    }
    const ordered = CATEGORY_ORDER.filter((t) => map.has(t));
    for (const t of map.keys()) {
      if (!ordered.includes(t)) ordered.push(t);
    }
    return ordered.map((name) => ({ name, count: map.get(name) || 0 }));
  }, [contents]);

  const enqueueNormalize = async (contentId: string) => {
    const res = await fetch("/api/normalize/enqueue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentId,
        targetHeight: config?.webTvHeight || 720,
        targetFps: config?.webTvFps || 30,
      }),
    });
    if (res.ok) {
      notify("Enviado para normalização em segundo plano.");
    } else {
      const err = await res.json().catch(() => ({}));
      notify(err?.error || "Não foi possível normalizar esta mídia.", "err");
    }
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
    let added = 0;
    for (const c of contents) {
      const entry = entryMap.get(c.id);
      if ((!entry || entry.status === "error") && isLocalMedia(c.url)) {
        await fetch("/api/normalize/enqueue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contentId: c.id,
            targetHeight: config?.webTvHeight || 720,
            targetFps: config?.webTvFps || 30,
          }),
        });
        added++;
      }
    }
    if (added > 0) notify(`${added} mídia(s) adicionada(s) à fila.`);
    fetchNormStatus();
  };

  const addToQueue = async (item: Content) => {
    const res = await fetch("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentId: item.id }),
    });
    if (res.ok) {
      notify(`"${item.title}" adicionada à fila imediata.`);
      onRefresh();
    } else {
      notify("Falha ao enviar para a fila.", "err");
    }
  };

  const openEdit = (item: Content) => {
    setEditingItem(item);
    setEditForm({
      title: item.title || "",
      type: String(item.type || "Filme"),
      ratingTag: item.ratingTag || "L",
      duration: Number(item.duration) || 0,
    });
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editForm.title.trim()) return;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/contents/${editingItem.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editForm.title.trim(),
          type: editForm.type,
          ratingTag: editForm.ratingTag,
          duration: Math.max(0, Number(editForm.duration) || 0),
        }),
      });
      if (res.ok) {
        notify("Metadados atualizados.");
        setEditingItem(null);
        onRefresh();
      } else {
        notify("Erro ao salvar metadados.", "err");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmDelete = async (id: string) => {
    const res = await fetch(`/api/contents/${id}`, { method: "DELETE" });
    setDeletingId(null);
    if (res.ok) {
      notify("Mídia removida do catálogo.");
      onRefresh();
    } else {
      notify("Erro ao remover mídia.", "err");
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = contents.filter((c) => {
      if (
        q &&
        !c.title.toLowerCase().includes(q) &&
        !String(c.type || "").toLowerCase().includes(q)
      ) {
        return false;
      }
      if (filterType !== "ALL" && String(c.type || "Outro").trim() !== filterType) {
        return false;
      }
      const entry = entryMap.get(c.id);
      if (filterNorm === "done") return entry?.status === "done";
      if (filterNorm === "pending") return entry?.status !== "done";
      if (filterNorm === "no_art") return !c.backdropUrl && !c.posterUrl;
      if (filterNorm === "no_duration") return !c.duration || c.duration <= 0;
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "title-desc") return b.title.localeCompare(a.title, "pt-BR");
      if (sortBy === "duration-desc") return (Number(b.duration) || 0) - (Number(a.duration) || 0);
      if (sortBy === "recent") return Number((b as any).createdAt || 0) - Number((a as any).createdAt || 0);
      if (sortBy === "status") {
        const order = (id: string) => {
          const s = entryMap.get(id)?.status;
          return s === "running" ? 0 : s === "queued" ? 1 : s === "error" ? 2 : s === "done" ? 4 : 3;
        };
        return order(a.id) - order(b.id);
      }
      return a.title.localeCompare(b.title, "pt-BR");
    });

    return list;
  }, [contents, search, filterType, filterNorm, sortBy, entryMap]);

  const groupedEntries = useMemo(() => {
    if (!groupByCategory) return [{ category: "", items: filtered }];
    const map = new Map<string, Content[]>();
    for (const item of filtered) {
      const cat = String(item.type || "Outro").trim() || "Outro";
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(item);
    }
    const keys = [...map.keys()].sort((a, b) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, "pt-BR");
    });
    return keys.map((category) => ({ category, items: map.get(category)! }));
  }, [filtered, groupByCategory]);

  const normalizedCount = contents.filter((c) => entryMap.get(c.id)?.status === "done").length;
  const localPendingCount = contents.filter((c) => {
    const e = entryMap.get(c.id);
    return isLocalMedia(c.url) && (!e || e.status === "error");
  }).length;
  const totalDuration = useMemo(
    () => contents.reduce((acc, c) => acc + (Number(c.duration) || 0), 0),
    [contents]
  );

  const renderCard = (item: Content) => {
    const entry = entryMap.get(item.id);
    const isLocal = isLocalMedia(item.url);
    const artSrc = item.backdropUrl || item.posterUrl;
    const isRunning = entry?.status === "running";
    const isQueued = entry?.status === "queued";
    const isDone = entry?.status === "done";
    const isError = entry?.status === "error";

    return (
      <article
        key={item.id}
        className="vtx-panel rounded-lg overflow-hidden flex flex-col hover:border-[#2E3647] transition-colors"
      >
        <div className="relative aspect-video overflow-hidden bg-[#090B0E]">
          <MediaArt src={artSrc} title={item.title} />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25 pointer-events-none"
          />
          <div className="absolute top-2 left-2">
            <ClassIndBadge rating={item.ratingTag} />
          </div>
          {isRunning && (
            <div className="absolute bottom-2 left-2 inline-flex items-center gap-1 text-[11px] font-mono text-amber-300">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span className="tabular-nums">{entry.progress}%</span>
            </div>
          )}
          {isDone && (
            <div className="absolute bottom-2 left-2 inline-flex items-center gap-1 text-[11px] text-emerald-300">
              <CheckCircle2 className="w-3 h-3" />
              <span>{entry.height}p{entry.fps}</span>
            </div>
          )}
          {isError && (
            <div className="absolute bottom-2 left-2 inline-flex items-center gap-1 text-[11px] text-rose-300">
              <AlertCircle className="w-3 h-3" />
              <span>Erro</span>
            </div>
          )}
          <span className="absolute bottom-2 right-2 text-[11px] font-mono text-white/90 tabular-nums">
            {item.duration > 0 ? formatDuration(item.duration) : "—"}
          </span>
          {isRunning && (
            <div className="absolute left-0 right-0 bottom-0 h-1 bg-black/70">
              <div
                className="h-full bg-amber-400"
                style={{ width: `${Math.max(4, Math.min(100, entry.progress || 0))}%` }}
              />
            </div>
          )}
        </div>

        <div className="p-3 flex flex-col flex-1 gap-2.5">
          <div className="min-w-0">
            <h3 className="text-xs font-medium text-slate-100 truncate" title={item.title}>
              {item.title}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5 truncate">
              {item.type || "Outro"} ·{" "}
              {isDone
                ? "Normalizado"
                : isRunning
                  ? "Processando"
                  : isQueued
                    ? "Na fila"
                    : isError
                      ? "Falha"
                      : isLocal
                        ? "Original"
                        : "Remoto"}
            </p>
          </div>

          <div className="mt-auto pt-2 border-t border-[#202530] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => addToQueue(item)}
                title="Enviar para a fila imediata"
                className="p-1.5 rounded hover:bg-[#1C212C] text-slate-400 hover:text-emerald-400 cursor-pointer"
              >
                <ListPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => openEdit(item)}
                title="Editar título, categoria e ClassInd"
                className="p-1.5 rounded hover:bg-[#1C212C] text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              {deletingId === item.id ? (
                <button
                  type="button"
                  onClick={() => confirmDelete(item.id)}
                  className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-medium cursor-pointer"
                >
                  Confirmar
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setDeletingId(item.id)}
                  title="Remover do catálogo"
                  className="p-1.5 rounded hover:bg-[#1C212C] text-slate-400 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {isRunning || isQueued ? (
              <button
                type="button"
                onClick={() => cancelNormalize(item.id)}
                className="text-[11px] text-slate-400 hover:text-rose-400 cursor-pointer whitespace-nowrap"
              >
                Cancelar
              </button>
            ) : isLocal ? (
              <button
                type="button"
                onClick={() => enqueueNormalize(item.id)}
                className={`inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                  isDone ? "text-slate-400 hover:text-white" : "text-rose-400 hover:text-rose-300"
                }`}
              >
                {isDone ? <RotateCcw className="w-3 h-3" /> : <Sparkles className="w-3 h-3" />}
                <span>{isDone ? "Refazer" : "Normalizar"}</span>
              </button>
            ) : (
              <span className="text-[11px] text-slate-600">Link</span>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#202530]">
        <div className="flex items-center gap-6 overflow-x-auto">
          {(
            [
              { id: "catalog", label: "Catálogo", icon: Film },
              { id: "files", label: "Explorador", icon: FolderOpen },
              { id: "tmdb", label: "TMDB", icon: DownloadCloud },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`relative pb-3 text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active ? "text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className={`w-4 h-4 ${active ? "text-rose-400" : "text-slate-500"}`} />
                <span>{tab.label}</span>
                {active && (
                  <span aria-hidden="true" className="absolute left-0 right-0 bottom-0 h-[2px] bg-rose-600" />
                )}
              </button>
            );
          })}
        </div>

        <div className="pb-2.5 flex items-center gap-3 text-xs text-slate-400 font-mono tabular-nums">
          <span>{contents.length} itens</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span>{normalizedCount} normalizados</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span>{formatDuration(totalDuration)}</span>
          {normStatus.running && (
            <>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="text-amber-400 inline-flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin" />
                Fila {normStatus.queueLength + 1}
              </span>
            </>
          )}
        </div>
      </div>

      {toastMsg && (
        <div
          className={`px-3.5 py-2 rounded-lg border text-xs flex items-center gap-2 ${
            toastMsg.tone === "err"
              ? "border-rose-500/40 bg-rose-950/25 text-rose-300"
              : "border-emerald-500/35 bg-emerald-950/25 text-emerald-300"
          }`}
        >
          {toastMsg.tone === "err" ? <AlertCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          <span>{toastMsg.text}</span>
        </div>
      )}

      {subTab === "catalog" && (
        <div className="space-y-4">
          {/* Organization Bar: Search + Status + Sort + Group + Batch Normalize */}
          <div className="vtx-panel rounded-xl p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por título ou categoria..."
                  className="w-full pl-9 pr-8 py-1.5 text-xs rounded-md vtx-input placeholder:text-slate-500"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                value={filterNorm}
                onChange={(e) => setFilterNorm(e.target.value as NormFilter)}
                className="px-2.5 py-1.5 text-xs rounded-md vtx-input"
              >
                <option value="all">Todos os status</option>
                <option value="done">Normalizados</option>
                <option value="pending">Pendentes</option>
                <option value="no_art">Sem capa</option>
                <option value="no_duration">Sem duração</option>
              </select>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="px-2.5 py-1.5 text-xs rounded-md vtx-input"
              >
                <option value="title-asc">Nome (A–Z)</option>
                <option value="title-desc">Nome (Z–A)</option>
                <option value="recent">Mais recentes</option>
                <option value="duration-desc">Maior duração</option>
                <option value="status">Status de preparo</option>
              </select>

              <button
                type="button"
                onClick={() => setGroupByCategory((g) => !g)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer whitespace-nowrap transition-colors ${
                  groupByCategory
                    ? "border-rose-500/50 bg-rose-600/15 text-rose-200"
                    : "border-[#252B38] bg-[#0D1016] text-slate-300 hover:text-white"
                }`}
                title="Agrupar mídias por categoria"
              >
                <FolderKanban className="w-3.5 h-3.5" />
                <span>Agrupar</span>
              </button>

              <div className="inline-flex items-center p-0.5 rounded-md bg-[#0D1016] border border-[#252B38]">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  title="Grade"
                  className={`p-1.5 rounded cursor-pointer ${
                    viewMode === "grid" ? "bg-[#202530] text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  title="Lista"
                  className={`p-1.5 rounded cursor-pointer ${
                    viewMode === "list" ? "bg-[#202530] text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                disabled={localPendingCount === 0}
                onClick={enqueueAllPending}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-45 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{localPendingCount > 0 ? `Normalizar (${localPendingCount})` : "Em dia"}</span>
              </button>
            </div>

            {/* Category filter strip with live counts */}
            {categoryCounts.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-[#202530]">
                <button
                  type="button"
                  onClick={() => setFilterType("ALL")}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer ${
                    filterType === "ALL"
                      ? "bg-[#232936] text-white font-medium"
                      : "text-slate-400 hover:text-slate-200 hover:bg-[#171B23]"
                  }`}
                >
                  Todas <span className="font-mono text-[10px] text-slate-500 ml-1">{contents.length}</span>
                </button>
                {categoryCounts.map((cat) => (
                  <button
                    key={cat.name}
                    type="button"
                    onClick={() => setFilterType(cat.name)}
                    className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer ${
                      filterType === cat.name
                        ? "bg-[#232936] text-white font-medium"
                        : "text-slate-400 hover:text-slate-200 hover:bg-[#171B23]"
                    }`}
                  >
                    {cat.name} <span className="font-mono text-[10px] text-slate-500 ml-1">{cat.count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Empty State */}
          {filtered.length === 0 ? (
            <div className="vtx-panel rounded-xl py-14 px-6 text-center space-y-3">
              <Film className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="space-y-1">
                <h3 className="text-sm font-medium text-slate-200">Nenhuma mídia encontrada</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Ajuste os filtros ou organize seus arquivos locais na aba Explorador.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSubTab("files")}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md bg-[#171B23] hover:bg-[#1F2532] border border-[#252B38] text-xs font-medium text-slate-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                <span>Abrir Explorador</span>
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              {groupedEntries.map((group) => (
                <section key={group.category || "all"} className="space-y-3">
                  {group.category && (
                    <div className="flex items-center justify-between border-b border-[#202530] pb-1.5">
                      <h3 className="text-xs font-semibold text-slate-200 uppercase tracking-wide">
                        {group.category}
                      </h3>
                      <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {group.items.length} {group.items.length === 1 ? "item" : "itens"}
                      </span>
                    </div>
                  )}

                  {viewMode === "grid" ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                      {group.items.map(renderCard)}
                    </div>
                  ) : (
                    <div className="vtx-panel rounded-xl overflow-hidden">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-[#202530] bg-[#0E1117] text-[11px] font-medium text-slate-400">
                              <th className="py-2.5 px-4">Mídia</th>
                              <th className="py-2.5 px-3">Categoria</th>
                              <th className="py-2.5 px-3">Selo</th>
                              <th className="py-2.5 px-3 text-right">Duração</th>
                              <th className="py-2.5 px-3">Status</th>
                              <th className="py-2.5 px-4 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1D222D] text-xs">
                            {group.items.map((item) => {
                              const entry = entryMap.get(item.id);
                              const isLocal = isLocalMedia(item.url);
                              const artSrc = item.backdropUrl || item.posterUrl;
                              return (
                                <tr key={item.id} className="hover:bg-[#161A22] transition-colors">
                                  <td className="py-2 px-4">
                                    <div className="flex items-center gap-3 min-w-[200px] max-w-md">
                                      <div className="w-14 aspect-video rounded overflow-hidden bg-[#090B0E] border border-[#202530] shrink-0">
                                        <MediaArt src={artSrc} title={item.title} />
                                      </div>
                                      <span className="font-medium text-slate-100 truncate">{item.title}</span>
                                    </div>
                                  </td>
                                  <td className="py-2 px-3 text-slate-400 whitespace-nowrap">{item.type}</td>
                                  <td className="py-2 px-3 whitespace-nowrap">
                                    <ClassIndBadge rating={item.ratingTag} />
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                                    {item.duration > 0 ? formatDuration(item.duration) : "—"}
                                  </td>
                                  <td className="py-2 px-3 whitespace-nowrap">
                                    {entry?.status === "done" && (
                                      <span className="inline-flex items-center gap-1 text-emerald-400">
                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                        {entry.height}p{entry.fps}
                                      </span>
                                    )}
                                    {entry?.status === "running" && (
                                      <span className="inline-flex items-center gap-1.5 text-amber-400 font-mono">
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        {entry.progress}%
                                      </span>
                                    )}
                                    {entry?.status === "queued" && <span className="text-slate-400">Na fila</span>}
                                    {entry?.status === "error" && (
                                      <span className="inline-flex items-center gap-1 text-rose-400" title={entry.error || ""}>
                                        <AlertCircle className="w-3.5 h-3.5" />
                                        Erro
                                      </span>
                                    )}
                                    {!entry && (
                                      <span className="text-slate-500">{isLocal ? "Original" : "Remoto"}</span>
                                    )}
                                  </td>
                                  <td className="py-2 px-4 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => addToQueue(item)}
                                        title="Enviar para fila"
                                        className="p-1 rounded hover:bg-[#202530] text-slate-400 hover:text-emerald-400 cursor-pointer"
                                      >
                                        <ListPlus className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openEdit(item)}
                                        title="Editar"
                                        className="p-1 rounded hover:bg-[#202530] text-slate-400 hover:text-white cursor-pointer"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                      {isLocal && entry?.status !== "running" && entry?.status !== "queued" && (
                                        <button
                                          type="button"
                                          onClick={() => enqueueNormalize(item.id)}
                                          className="text-rose-400 hover:text-rose-300 font-medium px-1.5 cursor-pointer"
                                        >
                                          {entry?.status === "done" ? "Refazer" : "Normalizar"}
                                        </button>
                                      )}
                                      {deletingId === item.id ? (
                                        <button
                                          type="button"
                                          onClick={() => confirmDelete(item.id)}
                                          className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] cursor-pointer"
                                        >
                                          Confirmar
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setDeletingId(item.id)}
                                          title="Excluir"
                                          className="p-1 rounded hover:bg-[#202530] text-slate-400 hover:text-rose-400 cursor-pointer"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}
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

      {/* Quick Metadata Edit Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={saveEdit}
            className="w-full max-w-md vtx-panel-elevated rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Editar mídia</h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Título</label>
                <input
                  type="text"
                  required
                  value={editForm.title}
                  onChange={(e) => setEditForm((p) => ({ ...p, title: e.target.value }))}
                  className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Categoria</label>
                  <select
                    value={editForm.type}
                    onChange={(e) => setEditForm((p) => ({ ...p, type: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-md vtx-input"
                  >
                    {CATEGORY_ORDER.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Classificação (ClassInd)</label>
                  <select
                    value={editForm.ratingTag}
                    onChange={(e) => setEditForm((p) => ({ ...p, ratingTag: e.target.value }))}
                    className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                  >
                    {RATING_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Duração (segundos)</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.duration}
                  onChange={(e) => setEditForm((p) => ({ ...p, duration: Number(e.target.value) }))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md vtx-input"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="px-3 py-1.5 rounded-md border border-[#252B38] text-xs text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {savingEdit ? "Salvando..." : "Salvar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
