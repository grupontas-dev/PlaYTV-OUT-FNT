/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from "react";
import {
  ListOrdered,
  Trash2,
  ArrowUp,
  ArrowDown,
  Plus,
  Layers,
  Clock as ClockIcon,
  Folder,
  FolderOpen,
  Scissors,
  Play,
  Check,
  X,
  ChevronRight,
  Settings,
  AlertCircle,
  GripVertical
} from "lucide-react";
import { PlaylistScheduleItem, Content, NowPlayingState, ContentCategory, Series } from "../types.js";

const DND_MIME = "application/x-fplayout-dnd";

type DndPayload =
  | { kind: "library_content"; id: string; title: string }
  | { kind: "dynamic_series"; id: string; title: string }
  | { kind: "queue_item"; id: string; index: number }
  | { kind: "overlay"; id: string; name: string };

interface SchedulesGridProps {
  scheduleItems: (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[];
  contents: Content[];
  onRefresh: () => void;
  nowPlaying: NowPlayingState | null;
}

function renderRatingBadge(tag?: string) {
  if (!tag) return null;
  const clean = tag.trim().toUpperCase();
  let bg = "bg-slate-700 text-white";
  if (clean === "L" || clean === "G") bg = "bg-emerald-600 text-white";
  else if (clean === "10" || clean === "PG") bg = "bg-blue-600 text-white";
  else if (clean === "12") bg = "bg-yellow-500 text-slate-950";
  else if (clean === "14" || clean === "PG-13") bg = "bg-orange-500 text-white";
  else if (clean === "16") bg = "bg-red-600 text-white";
  else if (clean === "18" || clean === "R" || clean === "NC-17") bg = "bg-black text-rose-50 border border-slate-700";

  return (
    <span className={`px-1.5 py-[1px] font-sans rounded text-[9px] font-black shrink-0 ${bg}`}>
      {clean}
    </span>
  );
}

export default function SchedulesGrid({
  scheduleItems,
  contents,
  onRefresh,
  nowPlaying
}: SchedulesGridProps) {
  const [localItems, setLocalItems] = useState(scheduleItems);
  useEffect(() => {
    setLocalItems(scheduleItems);
  }, [scheduleItems]);

  const [openFolders, setOpenFolders] = useState<{ [key: string]: boolean }>({
    blocos: false,
    films: true,
    series: true,
    dynamic_series_folder: true,
    anime_folder: false,
    news_folder: false
  });

  const [customOverlays, setCustomOverlays] = useState<any[]>([]);
  const [intervalMinutes, setIntervalMinutes] = useState<number>(2);
  const [intervalPosition, setIntervalPosition] = useState<"after_current" | "end">("after_current");
  const [intervalNotice, setIntervalNotice] = useState<string | null>(null);
  const [fillTarget, setFillTarget] = useState<"hour" | "half_hour">("hour");
  const [fillPreview, setFillPreview] = useState<{
    targetLabel: string;
    gapSeconds: number;
    coveredSeconds: number;
    assetCount: number;
  } | null>(null);
  const [dynamicSeries, setDynamicSeries] = useState<any[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);

  const [searchTerm, setSearchTerm] = useState("");
  const [loading, setLoading] = useState(false);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [dragOverEnd, setDragOverEnd] = useState(false);
  const [activeDragKind, setActiveDragKind] = useState<DndPayload["kind"] | null>(null);
  const activeDragRef = useRef<DndPayload | null>(null);

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editFields, setEditFields] = useState({
    segmentStart: "",
    segmentEnd: "",
    chapterName: "",
    overlayOverride: ""
  });

  const [chapterModalContent, setChapterModalContent] = useState<Content | null>(null);
  const [chapterParts, setChapterParts] = useState(3);
  const [chapterMode, setChapterMode] = useState<"breaks" | "equal">("breaks");

  const fetchCustomOverlays = async () => {
    try {
      const res = await fetch("/api/custom-overlays");
      if (res.ok) setCustomOverlays(await res.json());
    } catch {
      // ignore
    }
  };

  const fetchDynamicSeries = async () => {
    try {
      const res = await fetch("/api/series");
      if (res.ok) setDynamicSeries(await res.json());
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetchCustomOverlays();
    fetchDynamicSeries();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchCustomOverlays();
      fetchDynamicSeries();
    }, 4000);
    return () => clearInterval(interval);
  }, []);

  const clearDragState = () => {
    activeDragRef.current = null;
    setActiveDragKind(null);
    setDraggedIndex(null);
    setDragOverIndex(null);
    setDragOverEnd(false);
  };

  const startDrag = (e: React.DragEvent, payload: DndPayload, fallbackText?: string) => {
    activeDragRef.current = payload;
    setActiveDragKind(payload.kind);
    if (payload.kind === "queue_item") {
      setDraggedIndex(payload.index);
      e.dataTransfer.effectAllowed = "move";
    } else {
      setDraggedIndex(null);
      e.dataTransfer.effectAllowed = "copyMove";
    }
    e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", fallbackText || payload.id);
  };

  const parseDropPayload = (e: React.DragEvent): DndPayload | null => {
    const rawStructured = e.dataTransfer.getData(DND_MIME);
    if (rawStructured) {
      try {
        return JSON.parse(rawStructured) as DndPayload;
      } catch {
        // fallback below
      }
    }
    if (activeDragRef.current) {
      return activeDragRef.current;
    }
    const explorerJson = e.dataTransfer.getData("application/json");
    if (explorerJson) {
      try {
        const parsed = JSON.parse(explorerJson);
        if (parsed?.type === "file" && parsed?.path) {
          return { kind: "library_content", id: parsed.path, title: parsed.name || "Mídia" };
        }
      } catch {
        // ignore
      }
    }
    const plain = e.dataTransfer.getData("text/plain");
    if (plain) {
      if (customOverlays.some((o) => o.id === plain)) {
        return { kind: "overlay", id: plain, name: "" };
      }
      if (contents.some((c) => c.id === plain)) {
        return { kind: "library_content", id: plain, title: "" };
      }
      if (dynamicSeries.some((s) => s.id === plain)) {
        return { kind: "dynamic_series", id: plain, title: "" };
      }
    }
    return null;
  };

  const commitReorder = async (nextList: typeof localItems) => {
    const previous = localItems;
    setLocalItems(nextList);
    const orders = nextList.map((it, idx) => ({ id: it.id, order: idx + 1 }));
    try {
      setLoading(true);
      const res = await fetch("/api/schedules/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orders })
      });
      if (res.ok) {
        onRefresh();
      } else {
        setLocalItems(previous);
      }
    } catch {
      setLocalItems(previous);
    } finally {
      setLoading(false);
    }
  };

  const handleAddSchedule = async (contentId: string, insertAtIndex?: number) => {
    try {
      setLoading(true);
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          typeof insertAtIndex === "number" ? { contentId, insertAtIndex } : { contentId }
        )
      });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleAddSeriesSchedule = async (seriesId: string, insertAtIndex?: number) => {
    try {
      setLoading(true);
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seriesId,
          chapterName: "Bloco Série Automática",
          overlayOverride: "serie",
          ...(typeof insertAtIndex === "number" ? { insertAtIndex } : {})
        })
      });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error("Erro ao agendar série:", e);
    } finally {
      setLoading(false);
    }
  };

  const handleRowDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const kind = activeDragRef.current?.kind || activeDragKind;
    e.dataTransfer.dropEffect = kind === "queue_item" ? "move" : "copy";
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
    if (dragOverEnd) {
      setDragOverEnd(false);
    }
  };

  const handleRowDrop = async (e: React.DragEvent, targetIndex: number, targetItem: PlaylistScheduleItem) => {
    e.preventDefault();
    e.stopPropagation();
    const payload = parseDropPayload(e);
    clearDragState();
    if (!payload) return;

    if (payload.kind === "queue_item") {
      const fromIdx =
        localItems.findIndex((i) => i.id === payload.id) >= 0
          ? localItems.findIndex((i) => i.id === payload.id)
          : payload.index;
      if (fromIdx < 0 || fromIdx >= localItems.length || fromIdx === targetIndex) return;
      const next = [...localItems];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(targetIndex, 0, moved);
      await commitReorder(next);
      return;
    }

    if (payload.kind === "library_content") {
      await handleAddSchedule(payload.id, targetIndex);
      return;
    }

    if (payload.kind === "dynamic_series") {
      await handleAddSeriesSchedule(payload.id, targetIndex);
      return;
    }

    if (payload.kind === "overlay") {
      const existingOverlayIds = targetItem.overlayIds || [];
      const isSelected = existingOverlayIds.includes(payload.id);
      const updatedOverlayIds = isSelected
        ? existingOverlayIds.filter((id) => id !== payload.id)
        : [...existingOverlayIds, payload.id];
      try {
        setLoading(true);
        const res = await fetch(`/api/schedules/${targetItem.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ overlayIds: updatedOverlayIds })
        });
        if (res.ok) onRefresh();
      } catch (err) {
        console.error("Erro ao vincular overlay pelo drop:", err);
      } finally {
        setLoading(false);
      }
    }
  };

  const handleQueueContainerDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    const kind = activeDragRef.current?.kind || activeDragKind;
    if (kind === "overlay") {
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.dataTransfer.dropEffect = kind === "queue_item" ? "move" : "copy";
    if (!dragOverEnd) setDragOverEnd(true);
    if (dragOverIndex !== null) setDragOverIndex(null);
  };

  const handleQueueContainerDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const payload = parseDropPayload(e);
    clearDragState();
    if (!payload) return;

    if (payload.kind === "queue_item") {
      const fromIdx =
        localItems.findIndex((i) => i.id === payload.id) >= 0
          ? localItems.findIndex((i) => i.id === payload.id)
          : payload.index;
      const lastIdx = Math.max(0, localItems.length - 1);
      if (fromIdx < 0 || fromIdx === lastIdx || localItems.length < 2) return;
      const next = [...localItems];
      const [moved] = next.splice(fromIdx, 1);
      next.push(moved);
      await commitReorder(next);
      return;
    }

    if (payload.kind === "library_content") {
      await handleAddSchedule(payload.id);
      return;
    }

    if (payload.kind === "dynamic_series") {
      await handleAddSeriesSchedule(payload.id);
    }
  };

  const toggleFolder = (folderKey: string) => {
    setOpenFolders((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
  };

  const handleAddIntervalClick = async () => {
    const mins = Number(intervalMinutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      setIntervalNotice("Informe uma duração maior que 0 min.");
      return;
    }
    try {
      setLoading(true);
      setIntervalNotice(null);
      const res = await fetch("/api/controls/queue-break", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationSeconds: Math.round(mins * 60),
          position: intervalPosition,
          label: `Intervalo (${mins} min)`
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIntervalNotice(data.message || "Bloco inserido na fila.");
        onRefresh();
      } else {
        setIntervalNotice(data.error || "Falha ao adicionar intervalo.");
      }
    } catch (e: any) {
      setIntervalNotice("Erro ao adicionar intervalo: " + e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleScheduleIntervalAtEnd = async () => {
    const mins = Number(intervalMinutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      setIntervalNotice("Informe uma duração maior que 0 min.");
      return;
    }
    try {
      setLoading(true);
      setIntervalNotice(null);
      const res = await fetch("/api/controls/schedule-break-end", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationSeconds: Math.round(mins * 60),
          label: `Intervalo (${mins} min)`
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIntervalNotice(`Agendado (${mins} min) para o fim do arquivo em exibição.`);
      } else {
        setIntervalNotice(data.error || "Falha ao agendar bloco.");
      }
    } catch (e: any) {
      setIntervalNotice("Erro ao agendar: " + e.message);
    } finally {
      setLoading(false);
    }
  };

  const handlePreviewFillToHour = async (nextTarget = fillTarget) => {
    try {
      setFillTarget(nextTarget);
      const res = await fetch(`/api/schedules/fill-to-hour/preview?target=${nextTarget}`);
      if (res.ok) {
        const data = await res.json();
        setFillPreview({
          targetLabel: data.targetLabel,
          gapSeconds: data.gapSeconds,
          coveredSeconds: data.coveredSeconds,
          assetCount: data.assetCount
        });
      }
    } catch {
      setIntervalNotice("Erro ao calcular preenchimento da hora cheia.");
    }
  };

  const handleFillToHour = async () => {
    try {
      setLoading(true);
      setIntervalNotice(null);
      const res = await fetch("/api/schedules/fill-to-hour", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: fillTarget })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIntervalNotice(data.message || "Preenchimento inserido na fila.");
        setFillPreview(null);
        onRefresh();
      } else {
        setIntervalNotice(data.error || "Não foi possível preencher até a hora cheia.");
      }
    } catch {
      setIntervalNotice("Erro ao executar preenchimento.");
    } finally {
      setLoading(false);
    }
  };

  const handleAddChaptersBulk = async (content: Content) => {
    if (!content) return;
    const itemsToEnqueue: any[] = [];
    if (chapterMode === "breaks" && content.breaks.length > 0) {
      const sortedBreaks = [...content.breaks].sort((a, b) => a - b);
      let lastMark = 0;
      for (let i = 0; i <= sortedBreaks.length; i++) {
        const mark = i < sortedBreaks.length ? sortedBreaks[i] : content.duration;
        if (mark - lastMark > 2) {
          itemsToEnqueue.push({
            contentId: content.id,
            segmentStart: lastMark,
            segmentEnd: mark,
            chapterName: `Cena ${i + 1}`,
            overlayOverride: content.overlay || "off"
          });
        }
        lastMark = mark;
      }
    } else {
      const chunkCount = Math.max(2, Math.min(15, chapterParts));
      const segmentDuration = Math.floor(content.duration / chunkCount);
      for (let i = 0; i < chunkCount; i++) {
        const start = i * segmentDuration;
        const end = i === chunkCount - 1 ? content.duration : (i + 1) * segmentDuration;
        itemsToEnqueue.push({
          contentId: content.id,
          segmentStart: start,
          segmentEnd: end,
          chapterName: `Parte ${i + 1}`,
          overlayOverride: content.overlay || "off"
        });
      }
    }
    if (itemsToEnqueue.length === 0) return;

    try {
      setLoading(true);
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: itemsToEnqueue })
      });
      if (res.ok) {
        onRefresh();
        setChapterModalContent(null);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateItem = async (itemId: string) => {
    try {
      setLoading(true);
      const res = await fetch(`/api/schedules/${itemId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segmentStart: editFields.segmentStart === "" ? null : Number(editFields.segmentStart),
          segmentEnd: editFields.segmentEnd === "" ? null : Number(editFields.segmentEnd),
          chapterName: editFields.chapterName === "" ? null : editFields.chapterName,
          overlayOverride: editFields.overlayOverride === "" ? null : editFields.overlayOverride
        })
      });
      if (res.ok) {
        onRefresh();
        setEditingItemId(null);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const startEditing = (item: PlaylistScheduleItem) => {
    setEditingItemId(item.id);
    setEditFields({
      segmentStart: item.segmentStart !== undefined ? String(item.segmentStart) : "",
      segmentEnd: item.segmentEnd !== undefined ? String(item.segmentEnd) : "",
      chapterName: item.chapterName || "",
      overlayOverride: item.overlayOverride || ""
    });
  };

  const handleRemove = async (id: string) => {
    try {
      const res = await fetch(`/api/schedules/${id}`, { method: "DELETE" });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const handleClearSchedules = async () => {
    try {
      const res = await fetch("/api/schedules/clear", { method: "POST" });
      if (res.ok) {
        setConfirmClear(false);
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const moveItem = async (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= localItems.length) return;
    const list = [...localItems];
    const [temp] = list.splice(index, 1);
    list.splice(targetIndex, 0, temp);
    await commitReorder(list);
  };

  const handleCutToLive = async (scheduleId: string) => {
    try {
      const res = await fetch("/api/controls/cut-to", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduleId })
      });
      if (res.ok) onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  const formatDuration = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) return `${h}h ${m}m ${s}s`;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  const formatPredictDate = (date: Date) => {
    const weekday = date.toLocaleDateString("pt-BR", { weekday: "short" });
    const hms = date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    return `${weekday.replace(".", "").toUpperCase()}, ${hms}`;
  };

  const calculateGridPrevisions = () => {
    const previsions: {
      [itemId: string]: { start: Date; end: Date; breakCount: number; breakSecsAdded: number };
    } = {};
    if (localItems.length === 0) return previsions;

    const now = nowPlaying?.serverTime ? new Date(nowPlaying.serverTime) : new Date();
    const nowMs = now.getTime();

    let currentIdx = -1;
    if (nowPlaying?.currentScheduleItemId) {
      currentIdx = localItems.findIndex((item) => item.id === nowPlaying.currentScheduleItemId);
    }
    if (currentIdx === -1 && nowPlaying?.currentContent) {
      currentIdx = localItems.findIndex((item) => item.contentId === nowPlaying.currentContent?.id);
    }
    if (currentIdx === -1) currentIdx = 0;

    const currentItem = localItems[currentIdx];
    if (!currentItem) return previsions;

    const elapsed = nowPlaying ? nowPlaying.elapsedSeconds : 0;
    let curEndBoundary = currentItem.content?.duration || 0;
    let curStartBoundary = 0;
    if (currentItem.segmentStart !== undefined && currentItem.segmentEnd !== undefined) {
      curStartBoundary = currentItem.segmentStart;
      curEndBoundary = currentItem.segmentEnd;
    }
    const currentRemainingSec = Math.max(0, curEndBoundary - elapsed);

    let breakRemainingSec = 0;
    if (nowPlaying?.isBreakActive && nowPlaying.currentBreakAsset) {
      breakRemainingSec += Math.max(
        0,
        nowPlaying.currentBreakAsset.duration - nowPlaying.breakElapsedSeconds
      );
      if (nowPlaying.breakQueue) {
        breakRemainingSec += nowPlaying.breakQueue.reduce(
          (acc, asset) => acc + (asset.duration || 0),
          0
        );
      }
    }

    const aggregateRemainingSec = currentRemainingSec + breakRemainingSec;
    const currentStartTimeMs = nowMs - Math.max(0, elapsed - curStartBoundary) * 1000;
    const currentEndTimeMs = nowMs + aggregateRemainingSec * 1000;

    let currentBreaksAdded = 0;
    if (currentItem.content?.breaks && currentItem.segmentStart === undefined) {
      currentBreaksAdded = currentItem.content.breaks.filter((b) => b > elapsed).length;
    }

    previsions[currentItem.id] = {
      start: new Date(currentStartTimeMs),
      end: new Date(currentEndTimeMs),
      breakCount: currentBreaksAdded,
      breakSecsAdded: currentBreaksAdded * 80
    };

    let nextStartMs = currentEndTimeMs;
    const defaultBreakBlockSec = 80;

    for (let i = 1; i < localItems.length; i++) {
      const idx = (currentIdx + i) % localItems.length;
      const item = localItems[idx];
      if (!item) continue;

      const cont = item.content;
      let durSecs = item.isBreakItem
        ? item.breakDuration || 120
        : item.seriesId
          ? item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration ||
            1200
          : cont?.duration || 0;
      let bkCount = 0;

      if (!item.isBreakItem) {
        if (item.segmentStart !== undefined && item.segmentEnd !== undefined) {
          durSecs = item.segmentEnd - item.segmentStart;
          if (item.seriesId) bkCount = Math.floor(durSecs / 300);
          else if (cont?.breaks)
            bkCount = cont.breaks.filter((b) => b > item.segmentStart! && b < item.segmentEnd!).length;
        } else {
          if (item.seriesId) bkCount = Math.floor(durSecs / 300);
          else if (cont?.breaks) bkCount = cont.breaks.length;
        }
      }

      const additionalBreakSecs = bkCount * defaultBreakBlockSec;
      const itemEndMs = nextStartMs + (durSecs + additionalBreakSecs) * 1000;

      previsions[item.id] = {
        start: new Date(nextStartMs),
        end: new Date(itemEndMs),
        breakCount: bkCount,
        breakSecsAdded: additionalBreakSecs
      };

      nextStartMs = itemEndMs;
    }

    let prevItemStartMs = currentStartTimeMs;
    for (let i = 1; i <= currentIdx; i++) {
      const idx = currentIdx - i;
      if (idx >= 0) {
        const item = localItems[idx];
        const cont = item.content;
        let durSecs = item.isBreakItem
          ? item.breakDuration || 120
          : item.seriesId
            ? item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration ||
              1200
            : cont?.duration || 0;
        let bkCount = 0;

        if (!item.isBreakItem) {
          if (item.segmentStart !== undefined && item.segmentEnd !== undefined) {
            durSecs = item.segmentEnd - item.segmentStart;
            if (item.seriesId) bkCount = Math.floor(durSecs / 300);
            else if (cont?.breaks)
              bkCount = cont.breaks.filter((b) => b > item.segmentStart! && b < item.segmentEnd!).length;
          } else {
            if (item.seriesId) bkCount = Math.floor(durSecs / 300);
            else if (cont?.breaks) bkCount = cont.breaks.length;
          }
        }

        const itemStartMs = prevItemStartMs - (durSecs + bkCount * defaultBreakBlockSec) * 1000;
        previsions[item.id] = {
          start: new Date(itemStartMs),
          end: new Date(prevItemStartMs),
          breakCount: bkCount,
          breakSecsAdded: bkCount * defaultBreakBlockSec
        };
        prevItemStartMs = itemStartMs;
      }
    }

    return previsions;
  };

  const previsionsMap = calculateGridPrevisions();

  let activePlayingId = "";
  if (nowPlaying) {
    if (nowPlaying.currentScheduleItemId) {
      activePlayingId = nowPlaying.currentScheduleItemId;
    } else if (nowPlaying.currentContent) {
      const idx = localItems.findIndex((s) => s.contentId === nowPlaying.currentContent?.id);
      if (idx !== -1) activePlayingId = localItems[idx].id;
    }
  }

  const filteredContents = contents.filter(
    (c) =>
      c.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.type.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const movies = filteredContents.filter((c) => c.type === ContentCategory.FILME);
  const series = filteredContents.filter((c) => c.type === ContentCategory.SERIE);
  const anime = filteredContents.filter((c) => c.type === ContentCategory.ANIME);
  const jornal = filteredContents.filter((c) => c.type === ContentCategory.JORNAL);

  const totalSchedulesDuration = localItems.reduce((sum, item) => {
    let base = item.isBreakItem
      ? item.breakDuration || 120
      : item.seriesId
        ? item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration ||
          1200
        : item.content?.duration || 0;
    if (!item.isBreakItem && item.segmentStart !== undefined && item.segmentEnd !== undefined) {
      base = item.segmentEnd - item.segmentStart;
    }
    const previs = previsionsMap[item.id];
    const bkAdder = previs ? previs.breakSecsAdded : 0;
    return sum + base + bkAdder;
  }, 0);

  const renderDraggableContentRow = (c: Content) => (
    <div
      key={c.id}
      draggable
      onDragStart={(e) =>
        startDrag(e, { kind: "library_content", id: c.id, title: c.title }, c.id)
      }
      onDragEnd={clearDragState}
      className="group flex items-center justify-between gap-1.5 p-1.5 hover:bg-[#181C25] rounded border border-transparent hover:border-[#242936] transition text-[11px] text-slate-300 cursor-grab active:cursor-grabbing select-none"
      title={`Arraste "${c.title}" para a Fila`}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <GripVertical className="w-3.5 h-3.5 text-slate-600 group-hover:text-indigo-400 shrink-0" />
        <span className="truncate font-mono flex items-center gap-1.5" title={c.title}>
          <span className="truncate">{c.title}</span>
          {renderRatingBadge(c.ratingTag)}
        </span>
      </div>
      <div
        className="flex items-center gap-1 opacity-100 lg:opacity-40 lg:group-hover:opacity-100 transition-opacity shrink-0"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {c.type !== ContentCategory.JORNAL && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setChapterModalContent(c);
              setChapterMode("breaks");
            }}
            className="bg-indigo-950/60 text-indigo-300 p-1 rounded hover:bg-indigo-900 border border-indigo-800/40 cursor-pointer"
            title="Desmembrar em Cenas/Capítulos"
          >
            <Scissors className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleAddSchedule(c.id);
          }}
          className="bg-[#181C25] hover:bg-indigo-600 text-slate-200 hover:text-white p-1 rounded transition cursor-pointer"
          title="Adicionar ao final da fila"
        >
          <Plus className="w-3 h-3" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col lg:flex-row gap-4 items-stretch min-h-[calc(100vh-140px)]" id="plycast-workspace">
      {/* 1. LEFT SIDEBAR: PASTAS DE MÍDIA (DRAGGABLE TO QUEUE) */}
      <div
        className="w-full lg:w-80 shrink-0 bg-[#12151C] border border-[#242936] rounded-xl p-4 flex flex-col space-y-3"
        id="sidebar-folders"
      >
        <div className="flex items-center justify-between border-b border-[#242936] pb-3">
          <h3 className="text-xs font-bold tracking-wider uppercase text-white flex items-center gap-2">
            <Folder className="w-4 h-4 text-indigo-400" />
            Biblioteca &amp; Pastas
          </h3>
          <span className="text-[10px] font-mono text-indigo-300 bg-[#0A0C10] px-2 py-0.5 rounded border border-[#242936]">
            ARRASTE P/ FILA
          </span>
        </div>

        <div className="relative">
          <input
            type="text"
            placeholder="Filtrar biblioteca..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-[#0A0C10] border border-[#242936] rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-indigo-500 outline-none font-mono"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto space-y-1.5 max-h-[540px] pr-1" id="tree-root">
          {/* FOLDER: BLOCOS */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("blocos")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.blocos ? (
                  <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <span className="font-bold text-emerald-400">Blocos &amp; Hora Cheia</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.blocos ? "rotate-90" : ""
                }`}
              />
            </button>

            {openFolders.blocos && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-2 py-1">
                <div className="bg-[#0A0C10] p-2.5 rounded-lg border border-[#242936] space-y-2">
                  <span className="text-[10px] text-slate-400 font-mono block">
                    Bloco comercial manual ou agendado no fim do arquivo atual.
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0.5}
                      max={60}
                      step={0.5}
                      value={intervalMinutes}
                      onChange={(e) => setIntervalMinutes(Math.max(0.5, Number(e.target.value) || 2))}
                      className="w-16 bg-[#12151C] border border-[#242936] rounded px-2 py-1 text-[10px] text-slate-100 font-mono"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">min</span>
                    <select
                      value={intervalPosition}
                      onChange={(e) => setIntervalPosition(e.target.value as "after_current" | "end")}
                      className="flex-1 bg-[#12151C] border border-[#242936] rounded px-1.5 py-1 text-[10px] text-slate-200 font-mono"
                    >
                      <option value="after_current">Após atual</option>
                      <option value="end">Fim da fila</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddIntervalClick()}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-1.5 px-2 rounded text-[10px] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    Inserir Bloco na Fila
                  </button>
                  <button
                    type="button"
                    onClick={() => handleScheduleIntervalAtEnd()}
                    className="w-full bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 font-bold py-1.5 px-2 rounded text-[10px] cursor-pointer"
                  >
                    Agendar no Fim do Atual
                  </button>
                  {intervalNotice && (
                    <span className="block text-[9.5px] text-emerald-300 font-mono">{intervalNotice}</span>
                  )}
                </div>

                <div className="bg-[#0A0C10] p-2.5 rounded-lg border border-[#242936] space-y-2">
                  <span className="text-[10px] text-slate-300 font-mono font-bold block">
                    Preencher até hora cheia
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={fillTarget}
                      onChange={(e) => handlePreviewFillToHour(e.target.value as "hour" | "half_hour")}
                      className="flex-1 bg-[#12151C] border border-[#242936] rounded px-1.5 py-1 text-[10px] text-slate-200 font-mono"
                    >
                      <option value="hour">Hora cheia (:00)</option>
                      <option value="half_hour">Meia hora (:30)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => handlePreviewFillToHour(fillTarget)}
                      className="px-2 py-1 rounded bg-[#181C25] hover:bg-[#242936] text-[10px] text-slate-200 font-mono cursor-pointer"
                    >
                      Calcular
                    </button>
                  </div>
                  {fillPreview && (
                    <div className="text-[9.5px] font-mono text-slate-400">
                      Alvo {fillPreview.targetLabel} · Faltam {Math.floor(fillPreview.gapSeconds / 60)}m{" "}
                      {fillPreview.gapSeconds % 60}s · {fillPreview.assetCount} vinhetas
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => handleFillToHour()}
                    className="w-full bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 font-bold py-1.5 px-2 rounded text-[10px] cursor-pointer"
                  >
                    Preencher com Vinhetas
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* FOLDER: FILMES */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("films")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.films ? (
                  <FolderOpen className="w-4 h-4 text-amber-500 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                )}
                <span>Filmes ({movies.length})</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.films ? "rotate-90" : ""
                }`}
              />
            </button>
            {openFolders.films && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-1 pt-0.5">
                {movies.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  movies.map(renderDraggableContentRow)
                )}
              </div>
            )}
          </div>

          {/* FOLDER: SÉRIES */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("series")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.series ? (
                  <FolderOpen className="w-4 h-4 text-emerald-500 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-emerald-500 shrink-0" />
                )}
                <span>Séries ({series.length})</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.series ? "rotate-90" : ""
                }`}
              />
            </button>
            {openFolders.series && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-1 pt-0.5">
                {series.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  series.map(renderDraggableContentRow)
                )}
              </div>
            )}
          </div>

          {/* FOLDER: SÉRIES DINÂMICAS */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("dynamic_series_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.dynamic_series_folder ? (
                  <FolderOpen className="w-4 h-4 text-indigo-400 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-indigo-400 shrink-0" />
                )}
                <span>Séries em Pastas ({dynamicSeries.length})</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.dynamic_series_folder ? "rotate-90" : ""
                }`}
              />
            </button>
            {openFolders.dynamic_series_folder && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-1 pt-0.5">
                {dynamicSeries.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  dynamicSeries.map((ds) => (
                    <div
                      key={ds.id}
                      draggable
                      onDragStart={(e) =>
                        startDrag(
                          e,
                          { kind: "dynamic_series", id: ds.id, title: ds.title },
                          ds.id
                        )
                      }
                      onDragEnd={clearDragState}
                      className="group flex flex-col p-2 hover:bg-[#181C25] rounded border border-transparent hover:border-[#242936] space-y-1 cursor-grab active:cursor-grabbing select-none"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <GripVertical className="w-3.5 h-3.5 text-slate-600 group-hover:text-indigo-400 shrink-0" />
                          <span className="truncate font-sans text-[11px] font-bold text-slate-100">
                            {ds.title}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAddSeriesSchedule(ds.id);
                          }}
                          onMouseDown={(e) => e.stopPropagation()}
                          className="bg-indigo-950 hover:bg-indigo-600 text-indigo-300 hover:text-white p-1 px-2 rounded text-[9px] font-bold cursor-pointer"
                        >
                          + Agendar
                        </button>
                      </div>
                      <div className="flex justify-between items-center text-[9px] text-slate-500 font-mono pl-5">
                        <span>{ds.mode === "shuffled" ? "ALEATÓRIO" : "SEQUENCIAL"}</span>
                        <span>{ds.episodes?.length || 0} eps</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* FOLDER: ANIMES */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("anime_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.anime_folder ? (
                  <FolderOpen className="w-4 h-4 text-pink-500 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-pink-500 shrink-0" />
                )}
                <span>Animes ({anime.length})</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.anime_folder ? "rotate-90" : ""
                }`}
              />
            </button>
            {openFolders.anime_folder && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-1 pt-0.5">
                {anime.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  anime.map(renderDraggableContentRow)
                )}
              </div>
            )}
          </div>

          {/* FOLDER: JORNAIS / EXTRAS */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => toggleFolder("news_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-[#181C25] rounded transition font-mono text-xs text-slate-200 cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {openFolders.news_folder ? (
                  <FolderOpen className="w-4 h-4 text-blue-500 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-blue-500 shrink-0" />
                )}
                <span>Jornais &amp; Extras ({jornal.length})</span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  openFolders.news_folder ? "rotate-90" : ""
                }`}
              />
            </button>
            {openFolders.news_folder && (
              <div className="pl-3 border-l border-[#242936] ml-3 space-y-1 pt-0.5">
                {jornal.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  jornal.map(renderDraggableContentRow)
                )}
              </div>
            )}
          </div>
        </div>

        <div className="bg-[#0A0C10] border border-[#242936] rounded-lg p-2.5 text-[10px] font-mono text-slate-400">
          <p className="flex items-center gap-1.5 text-amber-400 font-bold mb-1">
            <AlertCircle className="w-3.5 h-3.5" /> Arraste para montar a grade
          </p>
          Arraste qualquer mídia ou série acima para dentro da Fila na posição desejada ou reorganize itens existentes.
        </div>
      </div>

      {/* 2. CENTER PANEL: LIVE PLAYLIST QUEUE */}
      <div
        className="flex-1 bg-[#12151C] border border-[#242936] rounded-xl p-5 flex flex-col space-y-4 min-w-0"
        id="playlist-flow"
        onDragOver={handleQueueContainerDragOver}
        onDrop={handleQueueContainerDrop}
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[#242936] pb-3.5">
          <div>
            <span className="text-[10px] text-indigo-400 font-mono tracking-widest uppercase font-bold">
              PROGRAMAÇÃO ATIVA {loading ? "· SINCRONIZANDO..." : ""}
            </span>
            <h2 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
              <ListOrdered className="w-5 h-5 text-indigo-500" />
              Fila de Exibição ({localItems.length})
            </h2>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="bg-[#0A0C10] border border-[#242936] px-3 py-1.5 rounded-lg text-right font-mono">
              <span className="text-[9px] text-slate-500 block uppercase leading-none mb-0.5">
                DURAÇÃO TOTAL
              </span>
              <span className="text-xs font-bold text-slate-200">
                {formatDuration(totalSchedulesDuration)}
              </span>
            </div>

            {localItems.length > 0 &&
              (confirmClear ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleClearSchedules}
                    className="bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] py-1.5 px-3 rounded-lg cursor-pointer"
                  >
                    Confirmar Limpeza
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="bg-[#181C25] text-slate-300 font-medium text-[11px] py-1.5 px-2.5 rounded-lg cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="bg-rose-950/40 border border-rose-800/50 hover:bg-rose-900/50 text-rose-300 font-bold text-[11px] py-1.5 px-3 rounded-lg transition cursor-pointer"
                >
                  Limpar Fila
                </button>
              ))}
          </div>
        </div>

        {localItems.length === 0 ? (
          <div
            onDragOver={handleQueueContainerDragOver}
            onDrop={handleQueueContainerDrop}
            className={`flex-1 flex flex-col items-center justify-center py-20 text-center rounded-xl border-2 border-dashed transition ${
              dragOverEnd
                ? "border-indigo-500 bg-indigo-950/20"
                : "border-[#242936] bg-[#0A0C10]/60"
            }`}
          >
            <div className="w-14 h-14 rounded-full bg-[#12151C] border border-[#242936] flex items-center justify-center mb-3 text-indigo-400">
              <ListOrdered className="w-7 h-7" />
            </div>
            <p className="text-sm font-bold text-slate-200">Fila vazia — arraste mídias para cá</p>
            <p className="text-xs font-mono text-slate-500 max-w-sm mt-1">
              Arraste filmes, séries ou blocos da lateral esquerda diretamente nesta área para iniciar a grade.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5" id="playlist-queue">
            {localItems.map((item, index) => {
              const content = item.content;
              const isCurrentlyPlaying = item.id === activePlayingId;
              const prev = previsionsMap[item.id];
              const isEditing = editingItemId === item.id;
              const isDropTarget = dragOverIndex === index && draggedIndex !== index;
              const isOverlayHover = isDropTarget && activeDragKind === "overlay";

              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) =>
                    startDrag(e, { kind: "queue_item", id: item.id, index }, item.id)
                  }
                  onDragEnd={clearDragState}
                  onDragOver={(e) => handleRowDragOver(e, index)}
                  onDrop={(e) => void handleRowDrop(e, index, item)}
                  className={`bg-[#0A0C10] border rounded-lg overflow-hidden transition-all duration-100 ${
                    isCurrentlyPlaying
                      ? "border-emerald-600/80 shadow-lg shadow-emerald-950/15"
                      : "border-[#242936] hover:border-slate-600"
                  } ${draggedIndex === index ? "opacity-40 border-dashed border-indigo-500 scale-[0.99]" : ""} ${
                    isOverlayHover
                      ? "border-pink-500 ring-2 ring-pink-500/40 bg-pink-950/15"
                      : isDropTarget
                        ? "border-t-2 border-t-indigo-400 ring-2 ring-indigo-500/30 bg-indigo-950/20"
                        : ""
                  }`}
                  id={`item-${item.id}`}
                >
                  <div className="p-3.5 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                    <div className="flex items-center space-x-3 min-w-0 flex-1">
                      <div
                        className="text-slate-500 hover:text-indigo-300 cursor-grab active:cursor-grabbing shrink-0 p-1 rounded hover:bg-[#181C25] transition"
                        title="Arraste para reordenar na fila"
                      >
                        <GripVertical className="w-4 h-4" />
                      </div>

                      <div className="shrink-0">
                        {isCurrentlyPlaying ? (
                          <div className="bg-rose-600 text-white h-8 px-2.5 rounded-lg flex items-center justify-center font-bold font-mono text-[11px]">
                            NO AR
                          </div>
                        ) : (
                          <div className="bg-[#12151C] border border-[#242936] text-slate-300 h-8 px-2 min-w-[3.5rem] rounded-lg flex items-center justify-center font-mono font-bold text-xs tabular-nums">
                            {prev
                              ? prev.start.toLocaleTimeString("pt-BR", {
                                  hour: "2-digit",
                                  minute: "2-digit"
                                })
                              : "--:--"}
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-bold text-slate-100 truncate max-w-[300px]">
                            {item.isBreakItem
                              ? `Intervalo: ${item.chapterName || "Comercial"}`
                              : item.seriesId
                                ? `Série: ${item.series?.title || "Série Automática"}`
                                : content?.title || "Mídia removida"}
                          </h4>
                          {item.isBreakItem ? (
                            <span className="bg-emerald-950/60 text-emerald-300 border border-emerald-800/40 font-mono text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">
                              INTERVALO
                            </span>
                          ) : item.seriesId ? (
                            <span className="bg-indigo-950/60 text-indigo-300 border border-indigo-800/40 font-mono text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">
                              SÉRIE AUTO
                            </span>
                          ) : content ? (
                            <span className="bg-[#181C25] text-indigo-300 border border-[#242936] font-mono text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">
                              {content.type}
                            </span>
                          ) : null}
                          {item.chapterName && !item.isBreakItem && (
                            <span className="bg-pink-950/50 text-pink-300 border border-pink-800/50 font-mono text-[9px] font-bold px-1.5 py-0.5 rounded">
                              {item.chapterName}
                            </span>
                          )}
                          <span className="bg-[#12151C] text-slate-400 border border-[#242936] px-1.5 py-0.5 rounded text-[9.5px] font-mono leading-none">
                            Overlay:{" "}
                            <span className="text-white uppercase font-bold">
                              {item.overlayOverride || content?.overlay || "OFF"}
                            </span>
                          </span>
                        </div>

                        {prev && (
                          <div className="flex items-center gap-2 text-[10.5px] font-mono text-slate-400 flex-wrap">
                            <span className="text-indigo-300 font-semibold flex items-center gap-1">
                              <ClockIcon className="w-3 h-3 shrink-0" />
                              {formatPredictDate(prev.start)}
                            </span>
                            <span className="text-slate-600">→</span>
                            <span className="text-slate-300">{formatPredictDate(prev.end)}</span>
                            <span className="text-slate-500">
                              ·{" "}
                              {item.segmentStart !== undefined && item.segmentEnd !== undefined
                                ? formatDuration(item.segmentEnd - item.segmentStart)
                                : content
                                  ? formatDuration(content.duration)
                                  : formatDuration(item.breakDuration || 0)}
                            </span>
                            {prev.breakCount > 0 && (
                              <span className="text-amber-400 bg-amber-950/30 border border-amber-800/30 px-1.5 rounded text-[9.5px]">
                                +{prev.breakCount} breaks
                              </span>
                            )}
                          </div>
                        )}

                        <div
                          className="flex flex-wrap gap-1.5 pt-1"
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          {customOverlays.map((co) => {
                            const isAttached = item.overlayIds && item.overlayIds.includes(co.id);
                            if (!isAttached) return null;
                            return (
                              <span
                                key={co.id}
                                className="bg-indigo-950/70 text-indigo-300 border border-indigo-800/60 font-mono text-[9.5px] px-2 py-0.5 rounded flex items-center gap-1"
                              >
                                {co.name}
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    const nextAttached = (item.overlayIds || []).filter((id) => id !== co.id);
                                    try {
                                      setLoading(true);
                                      await fetch(`/api/schedules/${item.id}`, {
                                        method: "PUT",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({ overlayIds: nextAttached })
                                      });
                                      onRefresh();
                                    } finally {
                                      setLoading(false);
                                    }
                                  }}
                                  className="text-[10px] text-rose-400 hover:text-rose-200 ml-1 px-1 rounded font-bold cursor-pointer"
                                  title="Remover overlay deste item"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}

                          <div className="relative group/tag">
                            <span className="bg-[#12151C] hover:bg-[#181C25] text-slate-400 hover:text-slate-200 border border-[#242936] px-2 py-0.5 rounded text-[9px] font-mono cursor-pointer inline-flex items-center">
                              + Overlay
                            </span>
                            <div className="hidden group-hover/tag:block absolute bottom-full left-0 pb-1 z-50 min-w-[200px]">
                              <div className="bg-[#12151C] border border-[#242936] rounded-lg shadow-xl p-2 max-h-48 overflow-y-auto space-y-1">
                                <span className="text-[8.5px] uppercase tracking-wider text-slate-500 font-bold block pb-1 border-b border-[#242936]">
                                  Vincular overlay
                                </span>
                                {customOverlays.length === 0 ? (
                                  <span className="text-[10px] text-slate-500 block py-1">
                                    Nenhum cadastrado
                                  </span>
                                ) : (
                                  customOverlays.map((co) => {
                                    const isAttached = item.overlayIds && item.overlayIds.includes(co.id);
                                    return (
                                      <button
                                        key={co.id}
                                        type="button"
                                        onClick={async () => {
                                          const currentAttached = item.overlayIds || [];
                                          const nextAttached = currentAttached.includes(co.id)
                                            ? currentAttached.filter((id) => id !== co.id)
                                            : [...currentAttached, co.id];
                                          try {
                                            setLoading(true);
                                            await fetch(`/api/schedules/${item.id}`, {
                                              method: "PUT",
                                              headers: { "Content-Type": "application/json" },
                                              body: JSON.stringify({ overlayIds: nextAttached })
                                            });
                                            onRefresh();
                                          } finally {
                                            setLoading(false);
                                          }
                                        }}
                                        className="w-full text-left px-2 py-1 hover:bg-[#181C25] rounded font-mono text-[10px] flex items-center justify-between gap-1 text-slate-200 cursor-pointer"
                                      >
                                        <span className="truncate">{co.name}</span>
                                        {isAttached ? (
                                          <span className="text-indigo-400">✓</span>
                                        ) : (
                                          <span className="text-slate-600">+</span>
                                        )}
                                      </button>
                                    );
                                  })
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end"
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingItemId(null) : startEditing(item))}
                        className={`p-1.5 rounded transition cursor-pointer ${
                          isEditing
                            ? "bg-indigo-600 text-white"
                            : "bg-[#12151C] hover:bg-[#181C25] border border-[#242936] text-slate-300"
                        }`}
                        title="Editar corte e overlay"
                      >
                        <Settings className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleCutToLive(item.id)}
                        disabled={isCurrentlyPlaying}
                        className={`text-[10.5px] font-mono leading-none py-1.5 px-2.5 rounded-lg font-bold flex items-center gap-1 transition cursor-pointer ${
                          isCurrentlyPlaying
                            ? "bg-emerald-950/40 text-emerald-400 border border-emerald-800 cursor-not-allowed"
                            : "bg-rose-600 hover:bg-rose-500 text-white"
                        }`}
                      >
                        <Play className="w-3 h-3" />
                        <span>NO AR</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void moveItem(index, "up")}
                        disabled={index === 0}
                        className="bg-[#12151C] border border-[#242936] hover:bg-[#181C25] disabled:opacity-30 p-1.5 rounded text-slate-300 cursor-pointer"
                        title="Mover acima"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => void moveItem(index, "down")}
                        disabled={index === localItems.length - 1}
                        className="bg-[#12151C] border border-[#242936] hover:bg-[#181C25] disabled:opacity-30 p-1.5 rounded text-slate-300 cursor-pointer"
                        title="Mover abaixo"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleRemove(item.id)}
                        className="bg-rose-950/30 border border-rose-900/40 hover:bg-rose-900/60 text-rose-400 p-1.5 rounded cursor-pointer"
                        title="Remover da fila"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div
                      className="bg-[#12151C] border-t border-[#242936] p-4 space-y-3 font-mono text-xs"
                      onMouseDown={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-2 text-indigo-400 font-bold border-b border-[#242936] pb-1.5">
                        <Scissors className="w-4 h-4" />
                        <span>CORTADOR DE CENA &amp; OVERLAY</span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">CAPÍTULO</label>
                          <input
                            type="text"
                            value={editFields.chapterName}
                            onChange={(e) =>
                              setEditFields((prev) => ({ ...prev, chapterName: e.target.value }))
                            }
                            placeholder="Ex: Bloco 1"
                            className="bg-[#0A0C10] border border-[#242936] rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">INÍCIO (s)</label>
                          <input
                            type="number"
                            value={editFields.segmentStart}
                            onChange={(e) =>
                              setEditFields((prev) => ({ ...prev, segmentStart: e.target.value }))
                            }
                            placeholder="0"
                            className="bg-[#0A0C10] border border-[#242936] rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">FIM (s)</label>
                          <input
                            type="number"
                            value={editFields.segmentEnd}
                            onChange={(e) =>
                              setEditFields((prev) => ({ ...prev, segmentEnd: e.target.value }))
                            }
                            placeholder={content ? String(content.duration) : "Fim"}
                            className="bg-[#0A0C10] border border-[#242936] rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">OVERLAY</label>
                          <select
                            value={editFields.overlayOverride}
                            onChange={(e) =>
                              setEditFields((prev) => ({ ...prev, overlayOverride: e.target.value }))
                            }
                            className="bg-[#0A0C10] border border-[#242936] rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          >
                            <option value="">(Padrão do Vídeo)</option>
                            <option value="filme">Cinema / Filme</option>
                            <option value="serie">Série TV</option>
                            <option value="anime">Anime Shonen</option>
                            <option value="news">Plantão News</option>
                            <option value="off">Desativado</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-2 border-t border-[#242936]">
                        <button
                          type="button"
                          onClick={() => setEditingItemId(null)}
                          className="bg-[#0A0C10] border border-[#242936] text-slate-300 rounded px-3 py-1 font-bold cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateItem(item.id)}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white rounded px-4 py-1 font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Salvar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* End-of-queue drop zone */}
            <div
              onDragOver={handleQueueContainerDragOver}
              onDrop={handleQueueContainerDrop}
              className={`rounded-lg border-2 border-dashed py-4 text-center text-xs font-mono transition ${
                dragOverEnd
                  ? "border-indigo-400 bg-indigo-950/30 text-indigo-200"
                  : "border-[#242936] text-slate-500"
              }`}
            >
              Solte aqui para adicionar ou mover para o final da fila
            </div>
          </div>
        )}
      </div>

      {/* 3. RIGHT SIDEBAR: OVERLAYS AO VIVO (DRAGGABLE ONTO QUEUE ITEMS) */}
      <div
        className="w-full lg:w-72 shrink-0 bg-[#12151C] border border-[#242936] rounded-xl p-4 flex flex-col space-y-3"
        id="sidebar-overlays"
      >
        <div className="flex items-center justify-between border-b border-[#242936] pb-3">
          <h3 className="text-xs font-bold tracking-wider uppercase text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-pink-400" />
            Overlays Ao Vivo
          </h3>
          <span className="text-[10px] font-mono text-pink-300 bg-[#0A0C10] px-2 py-0.5 rounded border border-[#242936]">
            SOLTE NO ITEM
          </span>
        </div>

        <p className="text-[11px] text-slate-400 font-mono leading-relaxed bg-[#0A0C10] p-2.5 rounded-lg border border-[#242936]">
          Arraste qualquer overlay e solte sobre um item da fila ao lado para atrelar ou remover grafismos.
        </p>

        <div className="flex-1 overflow-y-auto space-y-2 max-h-[460px] pr-1" id="overlays-list-drag">
          {customOverlays.length === 0 ? (
            <div className="text-[11px] text-slate-500 font-mono p-4 text-center border border-dashed border-[#242936] rounded-lg">
              Nenhum overlay customizado ativo cadastrado.
            </div>
          ) : (
            customOverlays.map((o) => (
              <div
                key={o.id}
                draggable
                onDragStart={(e) =>
                  startDrag(e, { kind: "overlay", id: o.id, name: o.name }, o.id)
                }
                onDragEnd={clearDragState}
                className={`p-3 bg-[#0A0C10] hover:bg-[#181C25] border rounded-lg cursor-grab active:cursor-grabbing font-mono text-xs select-none transition flex flex-col gap-1.5 ${
                  o.active ? "border-[#242936]" : "border-[#181C25] opacity-60"
                }`}
                title="Arraste e solte em cima de um item da fila"
              >
                <div className="flex items-center justify-between w-full gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <GripVertical className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                    <span className="font-bold text-slate-200 truncate">{o.name}</span>
                  </div>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      o.active ? "bg-emerald-400" : "bg-slate-600"
                    }`}
                  />
                </div>
                <div className="flex items-center justify-between text-[9px] text-slate-500 pl-5">
                  <span>z-Index: {o.zIndex || 0}</span>
                  <span className="text-pink-400 font-bold uppercase">Arrastar p/ item</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* MODAL: DESMEMBRAR CAPÍTULOS */}
      {chapterModalContent && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50">
          <div className="bg-[#12151C] border border-[#242936] w-full max-w-md rounded-xl overflow-hidden shadow-2xl">
            <div className="bg-[#0A0C10] p-4 border-b border-[#242936] flex items-center justify-between">
              <h3 className="font-bold flex items-center gap-2 text-indigo-400 text-sm">
                <Scissors className="w-4 h-4" />
                Desmembrador de Capítulos
              </h3>
              <button
                type="button"
                onClick={() => setChapterModalContent(null)}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 font-mono text-xs">
              <div>
                <span className="text-[10px] text-slate-400 block mb-0.5">MÍDIA SELECIONADA:</span>
                <span className="text-sm font-bold text-slate-100">{chapterModalContent.title}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 block mb-0.5">DURAÇÃO TOTAL:</span>
                <span className="text-slate-300">
                  {formatDuration(chapterModalContent.duration)} ({chapterModalContent.duration}s)
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-b border-[#242936] py-3">
                <button
                  type="button"
                  onClick={() => setChapterMode("breaks")}
                  disabled={chapterModalContent.breaks.length === 0}
                  className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                    chapterMode === "breaks"
                      ? "border-indigo-500 bg-indigo-950/30 text-indigo-300"
                      : "border-[#242936] text-slate-400 disabled:opacity-30"
                  }`}
                >
                  <span className="font-bold block">Por Intervalos</span>
                  <span className="text-[10px] text-slate-500">
                    {chapterModalContent.breaks.length} marcações
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setChapterMode("equal")}
                  className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                    chapterMode === "equal"
                      ? "border-indigo-500 bg-indigo-950/30 text-indigo-300"
                      : "border-[#242936] text-slate-400"
                  }`}
                >
                  <span className="font-bold block">Partes Iguais</span>
                  <span className="text-[10px] text-slate-500">Divisão automática</span>
                </button>
              </div>

              {chapterMode === "equal" && (
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-400 block font-bold">PARTES:</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={2}
                      max={8}
                      value={chapterParts}
                      onChange={(e) => setChapterParts(Number(e.target.value))}
                      className="w-full h-1 bg-[#242936] rounded-lg accent-indigo-500"
                    />
                    <span className="text-xs font-bold bg-[#0A0C10] px-2.5 py-1 rounded border border-[#242936] text-indigo-400 shrink-0">
                      {chapterParts}x
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="bg-[#0A0C10] p-4 border-t border-[#242936] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setChapterModalContent(null)}
                className="bg-[#181C25] text-slate-300 font-mono text-xs py-2 px-4 rounded-lg border border-[#242936] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleAddChaptersBulk(chapterModalContent)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-mono text-xs font-bold py-2 px-4 rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Inserir Capítulos
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
