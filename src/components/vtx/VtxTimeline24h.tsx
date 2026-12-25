/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from "react";
import {
  Search,
  Plus,
  Trash2,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Film,
  Sparkles,
  Clock,
  AlertTriangle,
  X,
  Check,
  Loader2,
} from "lucide-react";
import type { Content, NowPlayingState, PlaylistScheduleItem, Series } from "../../types.js";

interface VtxTimeline24hProps {
  schedules: (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[];
  contents: Content[];
  nowPlaying: NowPlayingState | null;
  onRefresh: () => void;
}

interface TmdbResult {
  id: string;
  mediaType: "movie" | "tv";
  title: string;
  overview: string;
  releaseYear: string;
  posterUrl: string;
  backdropUrl: string;
  voteAverage?: number;
}

const DAY_SECONDS = 24 * 3600;

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function formatClock(totalSecondsFromNow: number, baseMs: number): string {
  const d = new Date(baseMs + Math.max(0, totalSecondsFromNow) * 1000);
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export default function VtxTimeline24h({
  schedules,
  contents,
  nowPlaying,
  onRefresh,
}: VtxTimeline24hProps) {
  const [libraryQuery, setLibraryQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  // Drag & drop state
  const [dragContentId, setDragContentId] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  const [dropOverEmpty, setDropOverEmpty] = useState(false);

  // TMDb enrichment modal state
  const [tmdbTarget, setTmdbTarget] = useState<Content | null>(null);
  const [tmdbConfigured, setTmdbConfigured] = useState<boolean | null>(null);
  const [tmdbQuery, setTmdbQuery] = useState("");
  const [tmdbResults, setTmdbResults] = useState<TmdbResult[]>([]);
  const [tmdbLoading, setTmdbLoading] = useState(false);
  const [tmdbApplyingId, setTmdbApplyingId] = useState<string | null>(null);
  const [tmdbError, setTmdbError] = useState<string | null>(null);

  const showNotice = (text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
    setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 3200);
  };

  const validSchedules = useMemo(
    () =>
      [...schedules]
        .filter((item) => item.content)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [schedules]
  );

  const filteredContents = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return contents
      .filter((c) => {
        if (!q) return true;
        return (
          c.title.toLowerCase().includes(q) ||
          (c.type || "").toLowerCase().includes(q) ||
          (c.ratingTag || "").toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [contents, libraryQuery]);

  // Continuous HH:MM schedule calculation anchored at current playback position
  const timelineSlots = useMemo(() => {
    const baseMs = Date.now();
    let cursorSeconds = 0;
    const activeId = nowPlaying?.currentContent?.id;
    const elapsedActive = nowPlaying?.isBreakActive ? 0 : Math.max(0, nowPlaying?.elapsedSeconds || 0);

    const slots = validSchedules.map((item, idx) => {
      const dur = Math.max(0, item.content?.duration || 0);
      const isCurrent = Boolean(activeId && item.content?.id === activeId && idx === validSchedules.findIndex((s) => s.content?.id === activeId));
      const effectiveDur = isCurrent ? Math.max(0, dur - elapsedActive) : dur;
      const startOffset = cursorSeconds;
      const endOffset = startOffset + effectiveDur;
      cursorSeconds = endOffset;
      return {
        item,
        idx,
        isCurrent,
        duration: dur,
        startClock: formatClock(startOffset, baseMs),
        endClock: formatClock(endOffset, baseMs),
        shortGap: dur < 10,
      };
    });

    const totalSeconds = validSchedules.reduce((acc, s) => acc + Math.max(0, s.content?.duration || 0), 0);
    const shortCount = slots.filter((s) => s.shortGap).length;
    return {
      slots,
      totalSeconds,
      fillPct: Math.min(100, (totalSeconds / DAY_SECONDS) * 100),
      remainingSeconds: Math.max(0, DAY_SECONDS - totalSeconds),
      shortCount,
    };
  }, [validSchedules, nowPlaying?.currentContent?.id, nowPlaying?.elapsedSeconds, nowPlaying?.isBreakActive]);

  const handleAddContent = async (contentId: string) => {
    setBusyId(`add:${contentId}`);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentId }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showNotice(err?.error || "Falha ao adicionar item na timeline.", "err");
        return;
      }
      showNotice("Item adicionado à timeline 24/7.", "ok");
      onRefresh();
    } catch {
      showNotice("Erro de comunicação ao adicionar item.", "err");
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveItem = async (id: string) => {
    setBusyId(`del:${id}`);
    try {
      const res = await fetch(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        showNotice("Falha ao remover item da timeline.", "err");
        return;
      }
      onRefresh();
    } catch {
      showNotice("Erro de rede ao remover item.", "err");
    } finally {
      setBusyId(null);
    }
  };

  const persistOrder = async (nextList: typeof validSchedules) => {
    const orders = nextList.map((entry, idx) => ({ id: entry.id, order: idx }));
    setBusyId("reorder");
    try {
      const res = await fetch("/api/schedules/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orders }),
      });
      if (!res.ok) {
        showNotice("Não foi possível salvar a nova ordem.", "err");
        return;
      }
      onRefresh();
    } catch {
      showNotice("Erro de rede ao reordenar timeline.", "err");
    } finally {
      setBusyId(null);
    }
  };

  const moveItem = async (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || toIdx >= validSchedules.length) return;
    const copy = [...validSchedules];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    await persistOrder(copy);
  };

  const clearDrag = () => {
    setDragContentId(null);
    setDragIndex(null);
    setDropTargetIndex(null);
    setDropOverEmpty(false);
  };

  const handleDropOnSlot = async (targetIdx: number) => {
    if (dragContentId) {
      const contentId = dragContentId;
      clearDrag();
      await handleAddContent(contentId);
      return;
    }
    if (dragIndex !== null && dragIndex !== targetIdx) {
      const from = dragIndex;
      clearDrag();
      await moveItem(from, targetIdx);
      return;
    }
    clearDrag();
  };

  const handleDropOnZone = async () => {
    if (dragContentId) {
      const contentId = dragContentId;
      clearDrag();
      await handleAddContent(contentId);
      return;
    }
    clearDrag();
  };

  // TMDb Modal helpers
  const openTmdbModal = async (content: Content) => {
    setTmdbTarget(content);
    setTmdbQuery(content.title);
    setTmdbResults([]);
    setTmdbError(null);
    setTmdbConfigured(null);
    try {
      const res = await fetch("/api/tmdb/status");
      if (res.ok) {
        const data = await res.json();
        const isConfigured = Boolean(data?.configured);
        setTmdbConfigured(isConfigured);
        if (isConfigured && content.title.trim().length >= 2) {
          void runTmdbSearch(content.title);
        }
      } else {
        setTmdbConfigured(false);
      }
    } catch {
      setTmdbConfigured(false);
    }
  };

  const runTmdbSearch = async (queryText: string) => {
    const q = queryText.trim();
    if (q.length < 2) return;
    setTmdbLoading(true);
    setTmdbError(null);
    try {
      const res = await fetch(`/api/tmdb/search?query=${encodeURIComponent(q)}&type=multi`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTmdbError(data?.error || "Falha ao consultar o TMDb.");
        setTmdbResults([]);
        return;
      }
      setTmdbResults(Array.isArray(data?.results) ? data.results : []);
    } catch {
      setTmdbError("Erro de rede ao consultar TMDb.");
    } finally {
      setTmdbLoading(false);
    }
  };

  const applyTmdbMatch = async (match: TmdbResult) => {
    if (!tmdbTarget) return;
    setTmdbApplyingId(match.id);
    setTmdbError(null);
    try {
      const res = await fetch(`/api/contents/${encodeURIComponent(tmdbTarget.id)}/tmdb-apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbId: match.id, mediaType: match.mediaType }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTmdbError(data?.error || "Falha ao aplicar metadados.");
        return;
      }
      showNotice(`Metadados TMDb aplicados em "${tmdbTarget.title}".`, "ok");
      setTmdbTarget(null);
      onRefresh();
    } catch {
      setTmdbError("Erro de rede ao aplicar metadados.");
    } finally {
      setTmdbApplyingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* 24h Coverage Header Strip */}
      <div className="vtx-panel rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Clock className="w-4 h-4 text-rose-500 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-white">Timeline 24/7 contínua</h2>
              <p className="text-xs text-slate-400">
                Arraste mídias da biblioteca para a grade ou reordene blocos para atualizar o EPG XMLTV.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500 font-sans mr-1.5">Programado:</span>
              <span className="text-white">{formatDuration(timelineSlots.totalSeconds)}</span>
            </div>
            <div>
              <span className="text-slate-500 font-sans mr-1.5">Falta p/ 24h:</span>
              <span className={timelineSlots.remainingSeconds > 0 ? "text-amber-400" : "text-emerald-400"}>
                {timelineSlots.remainingSeconds > 0 ? formatDuration(timelineSlots.remainingSeconds) : "Coberto"}
              </span>
            </div>
            <div>
              <span className="text-slate-500 font-sans mr-1.5">Blocos:</span>
              <span className="text-slate-200">{validSchedules.length}</span>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="h-1.5 bg-[#0B0D11] border border-[#202530] rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                timelineSlots.fillPct >= 95 ? "bg-emerald-500" : "bg-rose-600"
              }`}
              style={{ width: `${timelineSlots.fillPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
            <span>{timelineSlots.fillPct.toFixed(1)}% da janela de 24h</span>
            <div className="flex items-center gap-3">
              {timelineSlots.shortCount > 0 && (
                <span className="inline-flex items-center gap-1 text-amber-400 font-sans">
                  <AlertTriangle className="w-3 h-3" />
                  <span>{timelineSlots.shortCount} bloco(s) sem duração</span>
                </span>
              )}
              {notice && (
                <span className={`font-sans ${notice.tone === "err" ? "text-rose-400" : "text-emerald-400"}`}>
                  {notice.text}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Split Workspace: Library Drawer + Timeline */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Draggable Media Library */}
        <aside className="xl:col-span-4 vtx-panel rounded-xl flex flex-col max-h-[640px]">
          <div className="p-3.5 border-b border-[#202530] space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">Biblioteca</h3>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">{contents.length} itens</span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="Buscar título, categoria..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md vtx-input placeholder:text-slate-500"
              />
            </div>
          </div>

          <div className="p-2 overflow-y-auto space-y-1.5 flex-1">
            {filteredContents.length === 0 ? (
              <div className="text-xs text-slate-500 text-center py-8">Nenhum item encontrado.</div>
            ) : (
              filteredContents.map((content) => (
                <div
                  key={content.id}
                  draggable
                  onDragStart={(e) => {
                    setDragContentId(content.id);
                    setDragIndex(null);
                    e.dataTransfer.effectAllowed = "copy";
                    e.dataTransfer.setData("text/plain", `content:${content.id}`);
                  }}
                  onDragEnd={clearDrag}
                  className="group flex items-center gap-2.5 p-2 rounded-lg border border-[#202530] bg-[#0E1117] hover:border-[#2E3647] transition-colors cursor-grab active:cursor-grabbing"
                >
                  <div className="w-12 aspect-video rounded overflow-hidden bg-[#090B0E] border border-[#202530] shrink-0 flex items-center justify-center">
                    {content.backdropUrl || content.posterUrl ? (
                      <img
                        src={content.backdropUrl || content.posterUrl}
                        alt={content.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Film className="w-3.5 h-3.5 text-slate-600" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-200 truncate">{content.title}</div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums flex items-center gap-1.5 mt-0.5">
                      <span>{formatDuration(content.duration)}</span>
                      {content.ratingTag && (
                        <>
                          <span>·</span>
                          <span>{content.ratingTag}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void openTmdbModal(content)}
                      className="p-1.5 rounded hover:bg-[#1E2430] text-slate-400 hover:text-amber-300 cursor-pointer transition-colors"
                      title="Buscar capa e sinopse no TMDb"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyId === `add:${content.id}`}
                      onClick={() => void handleAddContent(content.id)}
                      className="p-1.5 rounded bg-[#171B23] hover:bg-rose-600 text-slate-200 hover:text-white border border-[#252B38] hover:border-rose-500 cursor-pointer transition-colors disabled:opacity-50"
                      title="Adicionar ao final da timeline"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* Continuous Drop Timeline */}
        <section
          className={`xl:col-span-8 vtx-panel rounded-xl flex flex-col min-h-[420px] max-h-[640px] transition-colors ${
            dropOverEmpty ? "border-rose-500/70" : ""
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!dropOverEmpty) setDropOverEmpty(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDropOverEmpty(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (dropTargetIndex === null) void handleDropOnZone();
          }}
        >
          <div className="px-4 py-3 border-b border-[#202530] flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
              Sequência no ar & próximos blocos
            </h3>
            <span className="text-[11px] text-slate-500">
              {busyId === "reorder" ? "Salvando ordem..." : "Sincronizado com /epg.xml"}
            </span>
          </div>

          <div className="p-3 overflow-y-auto space-y-2 flex-1">
            {timelineSlots.slots.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-center border border-dashed border-[#2A3140] rounded-lg text-slate-500 px-6">
                <Film className="w-7 h-7 mb-2 text-slate-600" />
                <p className="text-xs text-slate-300 font-medium">Timeline vazia</p>
                <p className="text-xs text-slate-500 mt-1">
                  Arraste itens da biblioteca à esquerda ou clique em + para montar a programação 24/7.
                </p>
              </div>
            ) : (
              timelineSlots.slots.map(({ item, idx, isCurrent, duration, startClock, endClock, shortGap }) => {
                const content = item.content!;
                const isDropHere = dropTargetIndex === idx;
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      setDragIndex(idx);
                      setDragContentId(null);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", `slot:${idx}`);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (dropTargetIndex !== idx) setDropTargetIndex(idx);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleDropOnSlot(idx);
                    }}
                    onDragEnd={clearDrag}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-lg border transition-colors ${
                      isCurrent
                        ? "border-rose-500/60 bg-rose-950/15"
                        : isDropHere
                          ? "border-rose-500 bg-[#171B23]"
                          : "border-[#202530] bg-[#0E1117] hover:border-[#2E3647]"
                    }`}
                  >
                    <GripVertical className="w-4 h-4 text-slate-600 shrink-0 cursor-grab" />

                    {/* Start -> End Clock */}
                    <div className="w-[92px] shrink-0 font-mono tabular-nums text-[11px] leading-tight">
                      <div className={isCurrent ? "text-rose-400 font-semibold" : "text-slate-200"}>
                        {startClock}
                      </div>
                      <div className="text-slate-500">→ {endClock}</div>
                    </div>

                    {/* Poster */}
                    <div className="w-16 aspect-video rounded overflow-hidden bg-[#090B0E] border border-[#202530] shrink-0 hidden sm:flex items-center justify-center">
                      {content.backdropUrl || content.posterUrl ? (
                        <img
                          src={content.backdropUrl || content.posterUrl}
                          alt={content.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Film className="w-4 h-4 text-slate-600" />
                      )}
                    </div>

                    {/* Title & Meta */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-white truncate">{content.title}</span>
                        {isCurrent && (
                          <span className="text-[10px] font-mono uppercase text-rose-400 shrink-0">NO AR</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5 font-mono tabular-nums">
                        <span>{formatDuration(duration)}</span>
                        {content.ratingTag && <span>· {content.ratingTag}</span>}
                        {shortGap && (
                          <span className="text-amber-400 font-sans inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> Duração pendente
                          </span>
                        )}
                        {content.type && <span className="font-sans text-slate-500 truncate">{content.type}</span>}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void openTmdbModal(content)}
                        className="p-1.5 rounded hover:bg-[#1E2430] text-slate-400 hover:text-amber-300 cursor-pointer"
                        title="Enriquecer com TMDb"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0 || busyId !== null}
                        onClick={() => void moveItem(idx, idx - 1)}
                        className="p-1.5 rounded hover:bg-[#1E2430] text-slate-400 hover:text-slate-100 disabled:opacity-30 cursor-pointer"
                        title="Subir na timeline"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === timelineSlots.slots.length - 1 || busyId !== null}
                        onClick={() => void moveItem(idx, idx + 1)}
                        className="p-1.5 rounded hover:bg-[#1E2430] text-slate-400 hover:text-slate-100 disabled:opacity-30 cursor-pointer"
                        title="Descer na timeline"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `del:${item.id}`}
                        onClick={() => void handleRemoveItem(item.id)}
                        className="p-1.5 rounded hover:bg-rose-950/50 text-slate-400 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                        title="Remover bloco"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* TMDb Lookup & Apply Modal */}
      {tmdbTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setTmdbTarget(null)}
        >
          <div
            className="w-full max-w-2xl bg-[#12151B] border border-[#252B38] rounded-xl overflow-hidden flex flex-col max-h-[85vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#202530] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">Metadados TMDb</h3>
                <p className="text-xs text-slate-400 truncate mt-0.5">{tmdbTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setTmdbTarget(null)}
                className="p-1.5 rounded-md hover:bg-[#1E2430] text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {tmdbConfigured === null ? (
                <div className="flex items-center justify-center py-8 text-xs text-slate-400 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verificando integração TMDb...</span>
                </div>
              ) : !tmdbConfigured ? (
                <div className="p-4 rounded-lg border border-amber-500/35 bg-amber-950/20 text-xs text-amber-200 leading-relaxed">
                  Defina a variável <span className="font-mono">TMDB_API_KEY</span> no ambiente do servidor (arquivo{" "}
                  <span className="font-mono">.env</span> ou Docker Compose) para buscar capas, sinopses e classificação
                  indicativa automaticamente no guia XMLTV.
                </div>
              ) : (
                <>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runTmdbSearch(tmdbQuery);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      value={tmdbQuery}
                      onChange={(e) => setTmdbQuery(e.target.value)}
                      placeholder="Buscar filme ou série no TMDb..."
                      className="flex-1 px-3 py-2 text-xs rounded-md vtx-input"
                    />
                    <button
                      type="submit"
                      disabled={tmdbLoading}
                      className="px-4 py-2 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                    >
                      {tmdbLoading ? "Buscando..." : "Buscar"}
                    </button>
                  </form>

                  {tmdbError && (
                    <div className="px-3 py-2 rounded-md border border-rose-500/40 bg-rose-950/25 text-xs text-rose-300">
                      {tmdbError}
                    </div>
                  )}

                  <div className="space-y-2.5">
                    {tmdbResults.map((match) => (
                      <div
                        key={`${match.mediaType}-${match.id}`}
                        className="flex gap-3 p-3 rounded-lg border border-[#202530] bg-[#0E1117]"
                      >
                        <div className="w-14 h-20 rounded overflow-hidden bg-[#090B0E] border border-[#202530] shrink-0 flex items-center justify-center">
                          {match.posterUrl ? (
                            <img
                              src={match.posterUrl}
                              alt={match.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Film className="w-4 h-4 text-slate-600" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">{match.title}</div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {match.mediaType === "tv" ? "Série" : "Filme"}
                                {match.releaseYear ? ` · ${match.releaseYear}` : ""}
                                {match.voteAverage ? ` · ★ ${match.voteAverage}` : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={tmdbApplyingId !== null}
                              onClick={() => void applyTmdbMatch(match)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-medium shrink-0 cursor-pointer"
                            >
                              {tmdbApplyingId === match.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>Aplicar</span>
                            </button>
                          </div>
                          {match.overview && (
                            <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">{match.overview}</p>
                          )}
                        </div>
                      </div>
                    ))}
                    {!tmdbLoading && tmdbResults.length === 0 && !tmdbError && (
                      <div className="text-xs text-slate-500 text-center py-6">
                        Nenhum resultado encontrado para esta busca.
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
