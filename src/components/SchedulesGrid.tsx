/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from "react";
import { 
  ListOrdered, Trash2, ArrowUp, ArrowDown, Plus, RefreshCw, Layers, 
  Clock as ClockIcon, Folder, FolderOpen, Film, Scissors, Play, 
  Check, X, ChevronRight, Settings, Sparkles, AlertCircle, Eye, EyeOff,
  GripVertical
} from "lucide-react";
import { PlaylistScheduleItem, Content, NowPlayingState, ContentCategory, AssetType, Series } from "../types.js";

interface SchedulesGridProps {
  scheduleItems: (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[];
  contents: Content[];
  onRefresh: () => void;
  nowPlaying: NowPlayingState | null;
}

function renderRatingBadge(tag?: string) {
  if (!tag) return null;
  const clean = tag.trim().toUpperCase();
  let bg = "bg-slate-700";
  if (clean === "L" || clean === "G") bg = "bg-emerald-600 text-white";
  else if (clean === "10" || clean === "PG") bg = "bg-blue-600 text-white";
  else if (clean === "12") bg = "bg-yellow-500 text-slate-950";
  else if (clean === "14" || clean === "PG-13") bg = "bg-orange-500 text-white";
  else if (clean === "16") bg = "bg-red-600 text-white";
  else if (clean === "18" || clean === "R" || clean === "NC-17") bg = "bg-black text-rose-50 border border-slate-800";
  
  return (
    <span className={`px-1.5 py-[1.5px] font-sans rounded text-[9px] font-black shrink-0 shadow-sm ${bg}`}>
      {clean}
    </span>
  );
}

export default function SchedulesGrid({ scheduleItems, contents, onRefresh, nowPlaying }: SchedulesGridProps) {
  // Folder navigation state
  const [openFolders, setOpenFolders] = useState<{ [key: string]: boolean }>({
    "library": true,
    "films": true,
    "series": true,
    "assets": false
  });

  // Custom overlays reactive list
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

  const fetchCustomOverlays = async () => {
    try {
      const res = await fetch("/api/custom-overlays");
      if (res.ok) {
        const json = await res.json();
        setCustomOverlays(json);
      }
    } catch (e) {
      console.error("Erro ao carregar overlays customizados no grid:", e);
    }
  };

  const [dynamicSeries, setDynamicSeries] = useState<any[]>([]);

  const fetchDynamicSeries = async () => {
    try {
      const res = await fetch("/api/series");
      if (res.ok) {
        setDynamicSeries(await res.json());
      }
    } catch (e) {
      console.error("Erro ao carregar séries dinâmicas no scheduler:", e);
    }
  };

  React.useEffect(() => {
    fetchCustomOverlays();
    fetchDynamicSeries();
    const interval = setInterval(() => {
      fetchCustomOverlays();
      fetchDynamicSeries();
    }, 3500);
    return () => clearInterval(interval);
  }, []);

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (draggedIndex !== null) {
      e.dataTransfer.dropEffect = "move";
      if (dragOverIndex !== index) {
        setDragOverIndex(index);
      }
    } else {
      e.dataTransfer.dropEffect = "link";
    }
  };

  const handleDrop = async (e: React.DragEvent, item: PlaylistScheduleItem) => {
    e.preventDefault();
    setDragOverIndex(null);

    // Reordering item drop
    if (draggedIndex !== null) {
      const targetIndex = scheduleItems.findIndex(i => i.id === item.id);
      if (targetIndex === -1 || targetIndex === draggedIndex) {
        setDraggedIndex(null);
        return;
      }

      const list = [...scheduleItems];
      const draggedItem = list[draggedIndex];
      
      // Move item
      list.splice(draggedIndex, 1);
      list.splice(targetIndex, 0, draggedItem);

      const orders = list.map((it, idx) => ({
        id: it.id,
        order: idx + 1
      }));

      try {
        setLoading(true);
        const res = await fetch("/api/schedules/reorder", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orders })
        });

        if (res.ok) {
          onRefresh();
        }
      } catch (err) {
        console.error("Erro ao ordenar via drag & drop:", err);
      } finally {
        setLoading(false);
        setDraggedIndex(null);
      }
      return;
    }

    // Overlay association drop
    const overlayId = e.dataTransfer.getData("text/plain");
    if (!overlayId) return;

    const existingOverlayIds = item.overlayIds || [];
    const isSelected = existingOverlayIds.includes(overlayId);
    const updatedOverlayIds = isSelected
      ? existingOverlayIds.filter(id => id !== overlayId)
      : [...existingOverlayIds, overlayId];

    try {
      setLoading(true);
      const res = await fetch(`/api/schedules/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          overlayIds: updatedOverlayIds
        })
      });
      if (res.ok) {
        onRefresh();
      }
    } catch (err) {
      console.error("Erro ao vincular overlay pelo drop:", err);
    } finally {
      setLoading(false);
    }
  };

  // UI management states
  const [searchTerm, setSearchTerm] = useState("");
  const [loading, setLoading] = useState(false);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editFields, setEditFields] = useState({
    segmentStart: "",
    segmentEnd: "",
    chapterName: "",
    overlayOverride: ""
  });

  // Chapter generator dialog state
  const [chapterModalContent, setChapterModalContent] = useState<Content | null>(null);
  const [chapterParts, setChapterParts] = useState(3);
  const [chapterMode, setChapterMode] = useState<"breaks" | "equal">("breaks");

  const toggleFolder = (folderKey: string) => {
    setOpenFolders(prev => ({ ...prev, [folderKey]: !prev[folderKey] }));
  };

  // Add standard video content to loops
  const handleAddSchedule = async (contentId: string) => {
    try {
      setLoading(true);
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentId })
      });

      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // Insert customized commercial block directly into queue without prompt/alert
  const handleAddIntervalClick = async () => {
    const mins = Number(intervalMinutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      setIntervalNotice("Informe uma duração maior que 0 min.");
      return;
    }
    const secs = Math.round(mins * 60);

    try {
      setLoading(true);
      setIntervalNotice(null);
      const res = await fetch("/api/controls/queue-break", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationSeconds: secs,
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
      console.error(e);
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

  // Add series dynamic loop content segment
  const handleAddSeriesSchedule = async (seriesId: string) => {
    try {
      setLoading(true);
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          seriesId,
          chapterName: "Bloco Série Automática",
          overlayOverride: "serie"
        })
      });

      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error("Erro ao agendar série:", e);
    } finally {
      setLoading(false);
    }
  };

  // Bulk add segmented chapters
  const handleAddChaptersBulk = async (content: Content) => {
    if (!content) return;

    let itemsToEnqueue: any[] = [];
    
    if (chapterMode === "breaks" && content.breaks.length > 0) {
      // Split using break marks
      // Example breaks: [120, 300] with total duration 600
      // Parts: 0-120 (Chapter 1), 120-300 (Chapter 2), 300-600 (Chapter 3)
      const sortedBreaks = [...content.breaks].sort((a, b) => a - b);
      let lastMark = 0;
      
      for (let i = 0; i <= sortedBreaks.length; i++) {
        const mark = i < sortedBreaks.length ? sortedBreaks[i] : content.duration;
        if (mark - lastMark > 2) { // Skip extremely tiny chapters (< 2 seconds)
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
      // Split into N equal intervals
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

  // Update schedule item attributes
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

  // Remove individual scheduled queue item
  const handleRemove = async (id: string) => {
    try {
      const res = await fetch(`/api/schedules/${id}`, { method: "DELETE" });
      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Clear total loop schedule
  const handleClearSchedules = async () => {
    if (!confirm("Tem certeza que deseja descarregar toda a playlist linear da FPlayout?")) return;
    try {
      const res = await fetch("/api/schedules/clear", { method: "POST" });
      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Swapping indices
  const moveItem = async (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= scheduleItems.length) return;

    const list = [...scheduleItems];
    const temp = list[index];
    list[index] = list[targetIndex];
    list[targetIndex] = temp;

    const orders = list.map((item, idx) => ({
      id: item.id,
      order: idx + 1
    }));

    try {
      const res = await fetch("/api/schedules/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orders })
      });

      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Immediately load schedule into output
  const handleCutToLive = async (scheduleId: string) => {
    try {
      const res = await fetch("/api/controls/cut-to", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduleId })
      });
      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Format time utilities
  const formatDuration = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) return `${h}h ${m}m ${s}s`;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  const formatPredictDate = (date: Date) => {
    const weekday = date.toLocaleDateString("pt-BR", { weekday: "short" });
    const hms = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    return `${weekday.replace(".", "").toUpperCase()}, ${hms}`;
  };

  // Calculate Linear Grid Times (takes commercial breaks of ~80s into account!)
  const calculateGridPrevisions = () => {
    const previsions: { [itemId: string]: { start: Date; end: Date; breakCount: number; breakSecsAdded: number } } = {};
    if (scheduleItems.length === 0) return previsions;

    const now = nowPlaying?.serverTime ? new Date(nowPlaying.serverTime) : new Date();
    const nowMs = now.getTime();

    // 1. Locate index currently playing
    let currentIdx = -1;
    if (nowPlaying && nowPlaying.currentScheduleItemId) {
      currentIdx = scheduleItems.findIndex(item => item.id === nowPlaying.currentScheduleItemId);
    }
    if (currentIdx === -1 && nowPlaying?.currentContent) {
      currentIdx = scheduleItems.findIndex(item => item.contentId === nowPlaying.currentContent?.id);
    }
    if (currentIdx === -1) {
      currentIdx = 0;
    }

    const currentItem = scheduleItems[currentIdx];
    if (!currentItem) return previsions;

    // Remaining seconds playhead calculations
    const elapsed = nowPlaying ? nowPlaying.elapsedSeconds : 0;
    
    // Compute current item duration boundaries
    let curEndBoundary = currentItem.content?.duration || 0;
    let curStartBoundary = 0;
    if (currentItem.segmentStart !== undefined && currentItem.segmentEnd !== undefined) {
      curStartBoundary = currentItem.segmentStart;
      curEndBoundary = currentItem.segmentEnd;
    }
    const currentRemainingSec = Math.max(0, curEndBoundary - elapsed);

    // Active block remaining commercials
    let breakRemainingSec = 0;
    if (nowPlaying?.isBreakActive && nowPlaying.currentBreakAsset) {
      breakRemainingSec += Math.max(0, nowPlaying.currentBreakAsset.duration - nowPlaying.breakElapsedSeconds);
      if (nowPlaying.breakQueue) {
        breakRemainingSec += nowPlaying.breakQueue.reduce((acc, asset) => acc + (asset.duration || 0), 0);
      }
    }

    const aggregateRemainingSec = currentRemainingSec + breakRemainingSec;

    // Current item start time estimation (trace retroactive)
    const currentStartTimeMs = nowMs - (Math.max(0, elapsed - curStartBoundary) * 1000);
    const currentEndTimeMs = nowMs + (aggregateRemainingSec * 1000);

    // Compute breaks within current remaining limits
    let currentBreaksAdded = 0;
    if (currentItem.content?.breaks && currentItem.segmentStart === undefined) {
      // Find breaks that have not happened yet
      currentBreaksAdded = currentItem.content.breaks.filter(b => b > elapsed).length;
    }

    previsions[currentItem.id] = {
      start: new Date(currentStartTimeMs),
      end: new Date(currentEndTimeMs),
      breakCount: currentBreaksAdded,
      breakSecsAdded: currentBreaksAdded * 80
    };

    // Forward loop planning
    let nextStartMs = currentEndTimeMs;
    const defaultBreakBlockSec = 80; // 1 rating + 2 commercials + 1 promo

    for (let i = 1; i < scheduleItems.length; i++) {
      const idx = (currentIdx + i) % scheduleItems.length;
      const item = scheduleItems[idx];
      if (!item) continue;

      const cont = item.content;
      let durSecs = item.isBreakItem
        ? (item.breakDuration || 120)
        : (item.seriesId 
            ? (item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration || 1200)
            : (cont?.duration || 0));
      let bkCount = 0;

      if (!item.isBreakItem) {
        if (item.segmentStart !== undefined && item.segmentEnd !== undefined) {
          durSecs = item.segmentEnd - item.segmentStart;
          if (item.seriesId) {
            bkCount = Math.floor(durSecs / 300);
          } else if (cont?.breaks) {
            bkCount = cont.breaks.filter(b => b > item.segmentStart! && b < item.segmentEnd!).length;
          }
        } else {
          if (item.seriesId) {
            bkCount = Math.floor(durSecs / 300);
          } else if (cont?.breaks) {
            bkCount = cont.breaks.length;
          }
        }
      }

      const additionalBreakSecs = bkCount * defaultBreakBlockSec;
      const totalEstimatedItemPlayoutSecs = durSecs + additionalBreakSecs;
      
      const itemEndMs = nextStartMs + (totalEstimatedItemPlayoutSecs * 1000);

      previsions[item.id] = {
        start: new Date(nextStartMs),
        end: new Date(itemEndMs),
        breakCount: bkCount,
        breakSecsAdded: additionalBreakSecs
      };

      nextStartMs = itemEndMs;
    }

    // Past items planning backwards
    let prevItemStartMs = currentStartTimeMs;
    for (let i = 1; i <= currentIdx; i++) {
      const idx = currentIdx - i;
      if (idx >= 0) {
        const item = scheduleItems[idx];
        const cont = item.content;
        let durSecs = item.isBreakItem
          ? (item.breakDuration || 120)
          : (item.seriesId 
              ? (item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration || 1200)
              : (cont?.duration || 0));
        let bkCount = 0;

        if (!item.isBreakItem) {
          if (item.segmentStart !== undefined && item.segmentEnd !== undefined) {
            durSecs = item.segmentEnd - item.segmentStart;
            if (item.seriesId) {
              bkCount = Math.floor(durSecs / 300);
            } else if (cont?.breaks) {
              bkCount = cont.breaks.filter(b => b > item.segmentStart! && b < item.segmentEnd!).length;
            }
          } else {
            if (item.seriesId) {
              bkCount = Math.floor(durSecs / 300);
            } else if (cont?.breaks) {
              bkCount = cont.breaks.length;
            }
          }
        }

        const totalEstimatedItemPlayoutSecs = durSecs + (bkCount * defaultBreakBlockSec);
        const itemStartMs = prevItemStartMs - (totalEstimatedItemPlayoutSecs * 1000);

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

  // Find index being outputted
  let activePlayingId = "";
  if (nowPlaying) {
    if (nowPlaying.currentScheduleItemId) {
      activePlayingId = nowPlaying.currentScheduleItemId;
    } else if (nowPlaying.currentContent) {
      // fallback
      const idx = scheduleItems.findIndex(s => s.contentId === nowPlaying.currentContent?.id);
      if (idx !== -1) activePlayingId = scheduleItems[idx].id;
    }
  }

  // Filter media library to list on directories
  const filteredContents = contents.filter(c =>
    c.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
    c.type.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Group assets or contents helper
  const movies = filteredContents.filter(c => c.type === ContentCategory.FILME);
  const series = filteredContents.filter(c => c.type === ContentCategory.SERIE);
  const anime = filteredContents.filter(c => c.type === ContentCategory.ANIME);
  const jornal = filteredContents.filter(c => c.type === ContentCategory.JORNAL);

  const totalSchedulesDuration = scheduleItems.reduce((sum, item) => {
    let base = item.isBreakItem
      ? (item.breakDuration || 120)
      : (item.seriesId 
          ? (item.series?.episodes?.[item.series.nextEpisodeIndex % Math.max(1, item.series.episodes.length)]?.duration || 1200) 
          : (item.content?.duration || 0));
    if (!item.isBreakItem && item.segmentStart !== undefined && item.segmentEnd !== undefined) {
      base = item.segmentEnd - item.segmentStart;
    }
    // Add estimated breaks too!
    const previs = previsionsMap[item.id];
    const bkAdder = previs ? previs.breakSecsAdded : 0;
    return sum + base + bkAdder;
  }, 0);

  return (
    <div className="flex flex-col lg:flex-row gap-6 items-stretch min-h-[calc(100vh-140px)]" id="plycast-workspace">
      
      {/* 1. SIDEBAR: PASTAS DE LINKS (MEDIA DIRECTORY & FOLDERS) */}
      <div className="w-full lg:w-80 shrink-0 bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col space-y-4" id="sidebar-folders">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
            <Folder className="w-4 h-4 text-indigo-400" />
            Navegador PlyCast
          </h3>
          <span className="text-[10px] font-mono text-slate-400 bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
            DRAG & ADD
          </span>
        </div>

        {/* Search inside tree */}
        <div className="relative">
          <input
            type="text"
            placeholder="Filtrar arquivos..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-300 placeholder:text-slate-600 focus:border-indigo-500 outline-none font-mono"
          />
          {searchTerm && (
            <button 
              type="button" 
              onClick={() => setSearchTerm("")} 
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 text-xs"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Directory Folders Tree */}
        <div className="flex-1 overflow-y-auto space-y-2 max-h-[500px] pr-1.5" id="tree-root">
          
          {/* FOLDER: BLOCOS */}
          <div className="space-y-1">
            <button
              onClick={() => toggleFolder("blocos")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.blocos ? <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" /> : <Folder className="w-4 h-4 text-emerald-400 shrink-0" />}
                <span className="font-bold text-emerald-400">⏸️ Blocos</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.blocos ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.blocos && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-2 pt-1 pb-1">
                <div className="bg-slate-950 p-2 rounded border border-slate-800/60 space-y-2">
                  <span className="text-[10px] text-slate-400 font-mono block leading-relaxed">
                    Insira um bloco comercial manualmente na fila ou agende para o fim do arquivo atual.
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0.5}
                      max={60}
                      step={0.5}
                      value={intervalMinutes}
                      onChange={e => setIntervalMinutes(Math.max(0.5, Number(e.target.value) || 2))}
                      className="w-16 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-[10px] text-slate-100 font-mono"
                    />
                    <span className="text-[10px] text-slate-500 font-mono">min</span>
                    <select
                      value={intervalPosition}
                      onChange={e => setIntervalPosition(e.target.value as "after_current" | "end")}
                      className="flex-1 bg-slate-900 border border-slate-800 rounded px-1.5 py-1 text-[10px] text-slate-200 font-mono"
                    >
                      <option value="after_current">Após atual</option>
                      <option value="end">Fim da fila</option>
                    </select>
                  </div>
                  <button
                    onClick={() => handleAddIntervalClick()}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-1.5 px-2 rounded text-[10px] transition duration-150 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    Inserir Bloco na Fila
                  </button>
                  <button
                    onClick={() => handleScheduleIntervalAtEnd()}
                    className="w-full bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 font-bold py-1.5 px-2 rounded text-[10px] transition duration-150 cursor-pointer"
                  >
                    Agendar no Fim do Arquivo Atual
                  </button>
                  {intervalNotice && (
                    <span className="block text-[9.5px] text-emerald-300 font-mono leading-snug">
                      {intervalNotice}
                    </span>
                  )}
                </div>

                <div className="bg-slate-950 p-2 rounded border border-slate-800/60 space-y-2">
                  <span className="text-[10px] text-slate-300 font-mono font-bold block">
                    Preencher até hora cheia
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={fillTarget}
                      onChange={e => handlePreviewFillToHour(e.target.value as "hour" | "half_hour")}
                      className="flex-1 bg-slate-900 border border-slate-800 rounded px-1.5 py-1 text-[10px] text-slate-200 font-mono"
                    >
                      <option value="hour">Hora cheia (:00)</option>
                      <option value="half_hour">Meia hora (:30)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => handlePreviewFillToHour(fillTarget)}
                      className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 font-mono cursor-pointer"
                    >
                      Calcular
                    </button>
                  </div>
                  {fillPreview && (
                    <div className="text-[9.5px] font-mono text-slate-400 leading-snug">
                      Alvo {fillPreview.targetLabel} · Faltam {Math.floor(fillPreview.gapSeconds / 60)}m {fillPreview.gapSeconds % 60}s · {fillPreview.assetCount} vinheta(s)/asset(s)
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => handleFillToHour()}
                    className="w-full bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 font-bold py-1.5 px-2 rounded text-[10px] transition duration-150 cursor-pointer"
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
              onClick={() => toggleFolder("films")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.films ? <FolderOpen className="w-4 h-4 text-amber-500 shrink-0" /> : <Folder className="w-4 h-4 text-amber-500 shrink-0" />}
                <span>📁 Filmes ({movies.length})</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.films ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.films && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-1 pt-0.5">
                {movies.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  movies.map(c => (
                    <div key={c.id} className="group flex items-center justify-between p-1.5 hover:bg-slate-950 rounded transition text-[11px] text-slate-300">
                      <span className="truncate max-w-[150px] font-mono flex items-center gap-1.5" title={c.title}>
                        {c.title}
                        {renderRatingBadge(c.ratingTag)}
                      </span>
                      <div className="flex items-center gap-1 opacity-100 lg:opacity-30 lg:group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => { setChapterModalContent(c); setChapterMode("breaks"); }}
                          className="bg-indigo-950 text-indigo-400 p-0.5 rounded hover:bg-indigo-900 border border-indigo-900/40"
                          title="Desmembrar em Cenas/Capítulos"
                        >
                          <Scissors className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleAddSchedule(c.id)}
                          className="bg-slate-800 hover:bg-indigo-600 hover:text-white p-1 rounded transition text-xs"
                          title="Lançar Normal"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* FOLDER: SÉRIES */}
          <div className="space-y-1">
            <button
              onClick={() => toggleFolder("series")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.series ? <FolderOpen className="w-4 h-4 text-emerald-500 shrink-0" /> : <Folder className="w-4 h-4 text-emerald-500 shrink-0" />}
                <span>📁 Séries ({series.length})</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.series ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.series && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-1 pt-0.5">
                {series.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  series.map(c => (
                    <div key={c.id} className="group flex items-center justify-between p-1.5 hover:bg-slate-950 rounded transition text-[11px] text-slate-300">
                      <span className="truncate max-w-[150px] font-mono flex items-center gap-1.5" title={c.title}>
                        {c.title}
                        {renderRatingBadge(c.ratingTag)}
                      </span>
                      <div className="flex items-center gap-1 opacity-100 lg:opacity-30 lg:group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => { setChapterModalContent(c); setChapterMode("breaks"); }}
                          className="bg-indigo-950 text-indigo-400 p-0.5 rounded hover:bg-indigo-900 border border-indigo-900/40"
                          title="Desmembrar em Cenas/Capítulos"
                        >
                          <Scissors className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleAddSchedule(c.id)}
                          className="bg-slate-800 hover:bg-indigo-600 hover:text-white p-1 rounded transition text-xs"
                          title="Lançar Normal"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* FOLDER: SÉRIES DINÂMICAS PASTAS */}
          <div className="space-y-1">
            <button
              onClick={() => toggleFolder("dynamic_series_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.dynamic_series_folder ? <FolderOpen className="w-4 h-4 text-indigo-400 shrink-0" /> : <Folder className="w-4 h-4 text-indigo-400 shrink-0" />}
                <span>📺 Séries em Pastas ({dynamicSeries.length})</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.dynamic_series_folder ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.dynamic_series_folder && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-1 pt-0.5">
                {dynamicSeries.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio (Crie na guia Séries)</span>
                ) : (
                  dynamicSeries.map(ds => (
                    <div key={ds.id} className="group flex flex-col p-2 hover:bg-slate-950 rounded transition text-[11px] text-slate-300 border border-transparent hover:border-slate-800 space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-sans font-bold text-slate-100" title={ds.title}>{ds.title}</span>
                        <button
                          onClick={() => handleAddSeriesSchedule(ds.id)}
                          className="bg-indigo-950 hover:bg-indigo-605 text-indigo-300 hover:text-white p-1 px-2 rounded transition text-[9px] font-bold"
                          title="Lançar Bloco de Série na Grade"
                        >
                          + Agendar
                        </button>
                      </div>
                      <div className="flex justify-between items-center text-[8.5px] text-slate-500 font-mono">
                        <span>{ds.mode === "shuffled" ? "🔄 ALEATÓRIO" : "🔢 SEQUENCIAL"}</span>
                        <span>📺 {ds.episodes?.length || 0} eps</span>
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
              onClick={() => toggleFolder("anime_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.anime_folder ? <FolderOpen className="w-4 h-4 text-pink-500 shrink-0" /> : <Folder className="w-4 h-4 text-pink-500 shrink-0" />}
                <span>📁 Animes ({anime.length})</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.anime_folder ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.anime_folder && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-1 pt-0.5">
                {anime.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  anime.map(c => (
                    <div key={c.id} className="group flex items-center justify-between p-1.5 hover:bg-slate-950 rounded transition text-[11px] text-slate-300">
                      <span className="truncate max-w-[150px] font-mono flex items-center gap-1.5" title={c.title}>
                        {c.title}
                        {renderRatingBadge(c.ratingTag)}
                      </span>
                      <div className="flex items-center gap-1 opacity-100 lg:opacity-30 lg:group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => { setChapterModalContent(c); setChapterMode("breaks"); }}
                          className="bg-indigo-950 text-indigo-400 p-0.5 rounded hover:bg-indigo-900 border border-indigo-900/40"
                          title="Desmembrar em Cenas/Capítulos"
                        >
                          <Scissors className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleAddSchedule(c.id)}
                          className="bg-slate-800 hover:bg-indigo-600 hover:text-white p-1 rounded transition text-xs"
                          title="Lançar Normal"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* FOLDER: JORNAIS / PLANTÕES */}
          <div className="space-y-1">
            <button
              onClick={() => toggleFolder("news_folder")}
              className="w-full text-left flex items-center justify-between py-1.5 px-2 hover:bg-slate-800/50 rounded transition font-mono text-xs text-slate-200"
            >
              <span className="flex items-center gap-2">
                {openFolders.news_folder ? <FolderOpen className="w-4 h-4 text-blue-500 shrink-0" /> : <Folder className="w-4 h-4 text-blue-500 shrink-0" />}
                <span>📁 Jornais & Extras ({jornal.length})</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-slate-500 transition-transform ${openFolders.news_folder ? 'rotate-90' : ''}`} />
            </button>

            {openFolders.news_folder && (
              <div className="pl-4 border-l border-slate-800/80 ml-4 space-y-1 pt-0.5">
                {jornal.length === 0 ? (
                  <span className="text-[10px] text-slate-600 block py-1">Vazio</span>
                ) : (
                  jornal.map(c => (
                    <div key={c.id} className="group flex items-center justify-between p-1.5 hover:bg-slate-950 rounded transition text-[11px] text-slate-300">
                      <span className="truncate max-w-[150px] font-mono" title={c.title}>{c.title}</span>
                      <button
                        onClick={() => handleAddSchedule(c.id)}
                        className="bg-slate-800 hover:bg-indigo-600 hover:text-white p-1 rounded transition text-xs opacity-100 lg:opacity-30 lg:group-hover:opacity-100"
                        title="Adicionar à playlist"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

        </div>

        {/* Directory footer details */}
        <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-[10px] font-mono text-slate-500">
          <p className="flex items-center gap-1.5 text-amber-500 font-bold mb-1">
            <AlertCircle className="w-3.5 h-3.5" /> Capitulação Inteligente:
          </p>
          Vídeos com ícone <Scissors className="w-2.5 h-2.5 inline mx-0.5" /> podem ser despedaçados de cena em cena para encaixar comerciais no meio da história.
        </div>
      </div>

      {/* 2. CENTER PANEL: LIVE PLAYLIST (CENTRO DA TELA) */}
      <div className="flex-1 bg-slate-900 border border-slate-800 rounded-xl p-5 flex flex-col space-y-5 shadow-inner" id="playlist-flow">
        
        {/* Playlist header statistics */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <span className="text-[10px] text-indigo-400 font-mono tracking-widest uppercase font-black">PROGRAMAÇÃO ATIVA</span>
            <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <ListOrdered className="w-5 h-5 text-indigo-500" />
              Playlist de Exibição Continuada
            </h2>
          </div>

          <div className="flex items-center gap-3">
            <div className="bg-slate-950 border border-slate-800 px-3 py-1.5 rounded-lg text-right font-mono">
              <span className="text-[9px] text-slate-500 block uppercase leading-none mb-1">TEMPO TOTAL ESTIMADO</span>
              <span className="text-xs font-bold text-slate-200">
                {formatDuration(totalSchedulesDuration)} <span className="text-[9px] text-indigo-400">(Com Intervalos)</span>
              </span>
            </div>
            
            {scheduleItems.length > 0 && (
              <button
                onClick={handleClearSchedules}
                className="bg-red-950/40 border border-red-900/60 hover:bg-red-900/40 text-red-400 font-bold text-[11px] py-1.5 px-3 rounded-lg transition"
              >
                Limpar Grade
              </button>
            )}
          </div>
        </div>

        {/* Outer Schedule Listing */}
        {scheduleItems.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 rounded-full bg-slate-950 border border-slate-800 flex items-center justify-center mb-4 text-indigo-400 animate-pulse">
              <ListOrdered className="w-8 h-8" />
            </div>
            <p className="text-sm font-bold text-slate-300">Nenhum programa carregado na grade.</p>
            <p className="text-xs font-mono text-slate-500 max-w-sm mt-1.5">
              Filtre ou abra os diretórios na lateral esquerda e dê "+" ou "Desmembrar" para preparar sua grade linear.
            </p>
          </div>
        ) : (
          <div className="space-y-3" id="playlist-queue">
            {scheduleItems.map((item, index) => {
              const content = item.content;
              const isCurrentlyPlaying = item.id === activePlayingId;
              const prev = previsionsMap[item.id];
              const isEditing = editingItemId === item.id;

              return (
                <div 
                  key={item.id} 
                  draggable
                  onDragStart={(e) => {
                    setDraggedIndex(index);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", item.id);
                  }}
                  onDragEnd={() => {
                    setDraggedIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragOver={(e) => handleDragOver(e, index)}
                  onDragLeave={() => {
                    if (dragOverIndex === index) {
                      setDragOverIndex(null);
                    }
                  }}
                  onDrop={(e) => handleDrop(e, item)}
                  className={`bg-slate-950 border rounded-lg overflow-hidden transition-all duration-100 ${
                    isCurrentlyPlaying 
                      ? 'border-emerald-700/80 shadow-lg shadow-emerald-950/15 bg-slate-950' 
                      : 'border-slate-800 hover:border-slate-700'
                  } ${
                    draggedIndex === index ? 'opacity-40 border-dashed border-indigo-500 scale-[0.98]' : ''
                  } ${
                    dragOverIndex === index && draggedIndex !== index ? 'border-indigo-500 bg-indigo-950/15 ring-2 ring-indigo-500/30' : ''
                  }`}
                  id={`item-${item.id}`}
                >
                  <div className="p-3.5 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
                    
                    {/* Position & Basic Description */}
                    <div className="flex items-center space-x-3.5 min-w-0 flex-1">
                      
                      {/* Drag Grip Handle */}
                      <div className="text-slate-500 hover:text-slate-300 cursor-grab active:cursor-grabbing shrink-0 p-1 rounded hover:bg-slate-900/60 transition" title="Arraste para reordenar">
                        <GripVertical className="w-4 h-4" />
                      </div>

                      {/* Badge Position or playing status */}
                      <div className="shrink-0">
                        {isCurrentlyPlaying ? (
                          <div className="bg-emerald-950 border border-emerald-800 text-emerald-400 h-8 px-2 rounded-lg flex items-center justify-center font-bold font-mono text-xs animate-pulse">
                            NoAR
                          </div>
                        ) : (
                          <div className="bg-slate-900 border border-slate-800 text-slate-400 h-8 px-2 min-w-[3.5rem] rounded-lg flex items-center justify-center font-mono font-bold text-xs">
                            {prev ? prev.start.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "--:--"}
                          </div>
                        )}
                      </div>

                      {/* Title & timing data */}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-bold text-slate-100 truncate max-w-[280px]">
                            {item.isBreakItem ? `⏸️ Intervalo: ${item.chapterName || "Intervalo Comercial"}` : (item.seriesId ? `📺 Série: ${item.series?.title || "Carregando..."}` : (content?.title || "Filme Deletado de Arquivos"))}
                          </h4>
                          {item.isBreakItem ? (
                            <span className="bg-emerald-950 text-emerald-400 border border-emerald-900/40 font-mono text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
                              INTERVALO COMERCIAL
                            </span>
                          ) : item.seriesId ? (
                            <span className="bg-indigo-950 text-indigo-300 border border-indigo-900/40 font-mono text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
                              SÉRIE AUTOMÁTICA
                            </span>
                          ) : content ? (
                            <span className="bg-indigo-950 text-indigo-400 font-mono text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
                              {content.type}
                            </span>
                          ) : null}
                          {item.chapterName && !item.isBreakItem && (
                            <span className="bg-pink-905 text-pink-400 border border-pink-900 bg-pink-950/50 font-mono text-[9px] font-black px-1.5 py-0.5 rounded">
                              🎬 {item.chapterName}
                            </span>
                          )}
                          {/* Overlay display indicator */}
                          <span className="bg-slate-900 text-slate-400 border border-slate-800 px-1.5 py-0.5 rounded text-[9.5px] font-mono leading-none">
                            Overlay: <span className="text-white uppercase font-bold">{item.overlayOverride || content?.overlay || "OFF"}</span>
                          </span>
                        </div>

                        {/* PREVISÃO DE DIA E INÍCIO / FIM */}
                        {prev && (
                          <div className="flex items-center gap-3 text-[10.5px] font-mono bg-slate-900/50 border border-slate-900 py-1 px-2.5 rounded max-w-fit flex-wrap">
                            <span className="text-indigo-400 font-bold flex items-center gap-1">
                              <ClockIcon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                              INÍCIO: <span className="text-indigo-300">{formatPredictDate(prev.start)}</span>
                            </span>
                            <span className="text-slate-500">→</span>
                            <span className="text-indigo-400 font-bold flex items-center gap-1">
                              FIM: <span className="text-indigo-300">{formatPredictDate(prev.end)}</span>
                            </span>
                            {prev.breakCount > 0 && (
                              <span className="text-amber-500 bg-amber-950/20 border border-amber-900/30 px-1.5 py-0.1 rounded text-[9.5px]">
                                +{prev.breakCount} Breaks ({formatDuration(prev.breakSecsAdded)})
                              </span>
                            )}
                          </div>
                        )}

                        {/* Extra Duration Information */}
                        <div className="text-[10px] text-slate-500 font-mono flex items-center gap-x-2">
                          <span>
                            Duração: {
                              item.segmentStart !== undefined && item.segmentEnd !== undefined 
                                ? formatDuration(item.segmentEnd - item.segmentStart)
                                : (content ? formatDuration(content.duration) : "00:00")
                            }
                          </span>
                          {item.segmentStart !== undefined && (
                            <>
                              <span>•</span>
                              <span>Pedaço do original: {item.segmentStart}s - {item.segmentEnd}s</span>
                            </>
                          )}
                        </div>

                        {/* Associated custom overlays listing inside card */}
                        <div className="flex flex-wrap gap-1.5 pt-1.5">
                          {customOverlays.map(co => {
                            const isAttached = item.overlayIds && item.overlayIds.includes(co.id);
                            if (!isAttached) return null;
                            return (
                              <span 
                                key={co.id}
                                className="bg-indigo-950/70 text-indigo-300 border border-indigo-900/60 font-mono text-[9.5px] px-2 py-0.5 rounded flex items-center gap-1 select-none"
                              >
                                🏷️ {co.name}
                                <button 
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    const nextAttached = (item.overlayIds || []).filter(id => id !== co.id);
                                    try {
                                      setLoading(true);
                                      await fetch(`/api/schedules/${item.id}`, {
                                        method: "PUT",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({ overlayIds: nextAttached })
                                      });
                                      onRefresh();
                                    } catch (err) {
                                      console.error(err);
                                    } finally {
                                      setLoading(false);
                                    }
                                  }}
                                  className="text-[10px] text-red-400 hover:text-red-300 ml-1 hover:bg-slate-900 px-1 rounded font-bold"
                                  title="Remover grafismo do arquivo"
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}
                          
                          {/* Add Tags button trigger */}
                          <div className="relative group/tag">
                            <span className="bg-slate-950 hover:bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800 px-2 py-0.5 rounded text-[9px] font-mono cursor-pointer flex items-center gap-1 select-none">
                              <span>+ Grafismo</span>
                            </span>
                            
                            {/* Hover Tag checklist menu */}
                            <div className="hidden group-hover/tag:block absolute bottom-full left-0 pb-1 z-50 min-w-[200px]">
                              <div className="bg-slate-900 border border-slate-800 rounded-lg shadow-xl p-2 max-h-48 overflow-y-auto space-y-1">
                                <span className="text-[8.5px] uppercase tracking-wider text-slate-500 font-bold block pb-1 border-b border-slate-800">Cliquar p/ atrelar</span>
                                {customOverlays.length === 0 ? (
                                  <span className="text-[10px] text-slate-600 block py-1 italic">Nenhum cadastrado</span>
                                ) : (
                                  customOverlays.map(co => {
                                    const isAttached = item.overlayIds && item.overlayIds.includes(co.id);
                                    return (
                                      <button
                                        key={co.id}
                                        onClick={async () => {
                                          const currentAttached = item.overlayIds || [];
                                          const nextAttached = currentAttached.includes(co.id)
                                            ? currentAttached.filter(id => id !== co.id)
                                            : [...currentAttached, co.id];
                                          try {
                                            setLoading(true);
                                            await fetch(`/api/schedules/${item.id}`, {
                                              method: "PUT",
                                              headers: { "Content-Type": "application/json" },
                                              body: JSON.stringify({ overlayIds: nextAttached })
                                            });
                                            onRefresh();
                                          } catch (err) {
                                            console.error(err);
                                          } finally {
                                            setLoading(false);
                                          }
                                        }}
                                        className="w-full text-left px-2 py-1 hover:bg-slate-800 rounded font-mono text-[10px] flex items-center justify-between gap-1 text-slate-300"
                                      >
                                        <span className="truncate">{co.name}</span>
                                        {isAttached ? <span className="text-indigo-400">✓</span> : <span className="text-slate-700">+</span>}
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

                    {/* PlyCast Interactive Options Area */}
                    <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                      
                      {/* EDIT MODIFIER BUTTON */}
                      <button
                        onClick={() => isEditing ? setEditingItemId(null) : startEditing(item)}
                        className={`text-slate-300 p-1.5 rounded transition ${isEditing ? 'bg-indigo-600 text-white' : 'bg-slate-900 hover:bg-slate-800 border border-slate-800'}`}
                        title="Modificar Configuração da Cena / Overlay"
                      >
                        <Settings className="w-3.5 h-3.5" />
                      </button>

                      {/* FAST SWITCH: CORTAR AGORA PARA ESSE ARQUIVO NO AR */}
                      <button
                        onClick={() => handleCutToLive(item.id)}
                        disabled={isCurrentlyPlaying}
                        className={`text-[10.5px] font-mono leading-none py-1.5 px-2.5 rounded-lg font-bold flex items-center gap-1 transition ${
                          isCurrentlyPlaying 
                            ? 'bg-emerald-950/40 text-emerald-500 border border-emerald-800 cursor-not-allowed' 
                            : 'bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-700 shadow shadow-indigo-900'
                        }`}
                        title="Executa um corte seco para este programa imediatamente"
                      >
                        <Play className="w-3 h-3" />
                        <span>CORTAR NO AR</span>
                      </button>

                      {/* UP ORDER SHIFTER */}
                      <button
                        onClick={() => moveItem(index, "up")}
                        disabled={index === 0}
                        className="bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-30 p-1.5 rounded text-slate-300 transition"
                        title="Mover acima"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>

                      {/* DOWN ORDER SHIFTER */}
                      <button
                        onClick={() => moveItem(index, "down")}
                        disabled={index === scheduleItems.length - 1}
                        className="bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-30 p-1.5 rounded text-slate-300 transition"
                        title="Mover abaixo"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>

                      {/* REMOVE QUEUE ITEM */}
                      <button
                        onClick={() => handleRemove(item.id)}
                        className="bg-red-950/20 border border-red-900/30 hover:bg-red-900/50 text-red-400 p-1.5 rounded transition"
                        title="Retirar da playlist"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                  </div>

                  {/* Expandable item editing box (In-playlist custom cropper & overrides) */}
                  {isEditing && (
                    <div className="bg-slate-900 border-t border-slate-800 p-4 space-y-3 font-mono text-xs">
                      <div className="flex items-center gap-2 text-indigo-400 font-bold mb-1 border-b border-slate-800 pb-1.5">
                        <Scissors className="w-4 h-4" />
                        <span>CORTADOR DE CENA & ESTILIZAÇÃO DO OVERLAY</span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">NOME DO CAPÍTULO</label>
                          <input
                            type="text"
                            value={editFields.chapterName}
                            onChange={e => setEditFields(prev => ({ ...prev, chapterName: e.target.value }))}
                            placeholder="Ex: Capítulo 1"
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">INÍCIO DA CENA (SEGUNDOS)</label>
                          <input
                            type="number"
                            value={editFields.segmentStart}
                            onChange={e => setEditFields(prev => ({ ...prev, segmentStart: e.target.value }))}
                            placeholder="0 (início total)"
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">FIM DA CENA (SEGUNDOS)</label>
                          <input
                            type="number"
                            value={editFields.segmentEnd}
                            onChange={e => setEditFields(prev => ({ ...prev, segmentEnd: e.target.value }))}
                            placeholder={content ? String(content.duration) : "Fim do vídeo"}
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] text-slate-400 block font-bold">FORÇAR ARTE OVERLAY</label>
                          <select
                            value={editFields.overlayOverride}
                            onChange={e => setEditFields(prev => ({ ...prev, overlayOverride: e.target.value }))}
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1.5 w-full text-slate-200 outline-none"
                          >
                            <option value="">(Manter Padrão do Vídeo)</option>
                            <option value="filme">Cinema / Filme</option>
                            <option value="serie">Série TV</option>
                            <option value="anime">Anime Shonen</option>
                            <option value="news">Plantão News</option>
                            <option value="off">Off (Nenhum Overlay)</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                        <button
                          onClick={() => setEditingItemId(null)}
                          className="bg-slate-950 border border-slate-800 text-slate-400 hover:text-slate-200 rounded px-3 py-1 font-bold"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={() => handleUpdateItem(item.id)}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white rounded px-4 py-1 font-bold flex items-center gap-1.5"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Salvar Ajustes
                        </button>
                      </div>
                    </div>
                  )}

                </div>
              );
            })}
          </div>
        )}

      </div>

      {/* 3. RIGHT SIDEBAR: CONTROLE DO OVERLAY AO VIVO (PAINEL LATERAL) */}
      <div className="w-full lg:w-72 shrink-0 bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col space-y-4" id="sidebar-overlays">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-pink-400 animate-pulse" />
            Vincular Overlays Ao Vivo
          </h3>
          <span className="text-[9px] font-mono text-slate-400 bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
            DRAG & DROP
          </span>
        </div>

        <p className="text-[10px] text-slate-400 font-mono leading-relaxed bg-slate-950/40 p-2.5 rounded border border-slate-800">
          Esta é a sua biblioteca de overlays personalizados. Arraste qualquer overlay e jogue sob um arquivo da playlist à esquerda para atrelar!
        </p>

        <div className="flex-1 overflow-y-auto space-y-2 max-h-[420px] pr-1.5" id="overlays-list-drag">
          {customOverlays.length === 0 ? (
            <div className="text-[11px] text-slate-500 italic font-mono p-4 text-center border border-dashed border-slate-800 rounded">
              Nenhum overlay customizado ativo encontrado no sistema. Cadastre-os na aba de Camadas de Grafismo!
            </div>
          ) : (
            customOverlays.map(o => (
              <div
                key={o.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", o.id);
                  e.dataTransfer.effectAllowed = "link";
                }}
                className={`p-3 bg-slate-950 hover:bg-slate-900 border rounded-lg cursor-grab active:cursor-grabbing font-mono text-xs select-none transition-all flex flex-col gap-2 ${
                  o.active ? "border-slate-800" : "border-slate-900 opacity-60"
                }`}
                title="Arraste para colar em um vídeo da grade de programação!"
              >
                <div className="flex items-center justify-between w-full">
                  <span className="font-bold text-slate-200 truncate pr-2" title={o.name}>{o.name}</span>
                  <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${o.active ? "bg-emerald-400 shadow-sm shadow-emerald-400" : "bg-slate-600"}`} />
                </div>
                
                <div className="flex items-center justify-between text-[9px] text-slate-500 font-mono">
                  <span>z-Index: {o.zIndex || 0}</span>
                  <span className="text-indigo-400 font-extrabold uppercase shrink-0">Arraste para o Vídeo 🚀</span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Legend */}
        <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-[9.5px] font-mono text-slate-500 leading-normal">
          <span className="text-pink-400 font-bold block mb-1">Como Funcionam as Chapas:</span>
          Se um vídeo tem uma etiqueta, o overlay entra automaticamente no ar com ele. 1 segundo antes do fim do arquivo, o overlay se esmaece caso o próximo vídeo não possua a mesma etiqueta.
        </div>
      </div>

      {/* 3. DIALOG MODAL: AUTOMATIC SCENE CHAPTERING CHANGER */}
      {chapterModalContent && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50 animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 w-full max-w-md rounded-xl overflow-hidden shadow-2xl">
            {/* Header */}
            <div className="bg-slate-950 p-4 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold flex items-center gap-2 text-indigo-400">
                <Scissors className="w-5 h-5" />
                Desmembrador de Capítulos
              </h3>
              <button 
                onClick={() => setChapterModalContent(null)}
                className="text-slate-500 hover:text-slate-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content body */}
            <div className="p-5 space-y-4 font-mono text-xs">
              <div>
                <span className="text-[10px] text-slate-400 block block mb-0.5">VÍDEO DE ORIGEM SELECIONADO:</span>
                <span className="text-sm font-black text-slate-100">{chapterModalContent.title}</span>
              </div>

              <div>
                <span className="text-[10px] text-slate-400 block mb-0.5">DURAÇÃO TOTAL DA MÍDIA:</span>
                <span className="text-slate-300">{formatDuration(chapterModalContent.duration)} ({chapterModalContent.duration} segundos)</span>
              </div>

              <div className="space-y-2 border-t border-b border-slate-800 py-3.5">
                <span className="text-[10px] text-slate-400 block font-bold mb-1">MÉTODO DE FRACIONAMENTO DAS CENAS:</span>
                
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => setChapterMode("breaks")}
                    disabled={chapterModalContent.breaks.length === 0}
                    className={`p-2.5 rounded-lg border text-left transition flex flex-col justify-between ${
                      chapterMode === "breaks"
                        ? "border-indigo-600 bg-indigo-950/20 text-indigo-300"
                        : "border-slate-800 hover:border-slate-800 text-slate-400 disabled:opacity-30 disabled:cursor-not-allowed"
                    }`}
                  >
                    <span className="font-bold text-[11px]">Intervalos Fixos</span>
                    <span className="text-[9px] mt-1 text-slate-500 leading-tight">Usa os {chapterModalContent.breaks.length} pontos de break originais</span>
                  </button>

                  <button
                    onClick={() => setChapterMode("equal")}
                    className={`p-2.5 rounded-lg border text-left transition flex flex-col justify-between ${
                      chapterMode === "equal"
                        ? "border-indigo-600 bg-indigo-950/20 text-indigo-300"
                        : "border-slate-800 hover:border-slate-800 text-slate-400"
                    }`}
                  >
                    <span className="font-bold text-[11px]">Fatiar em Partes</span>
                    <span className="text-[9px] mt-1 text-slate-500 leading-tight">Divide igualmente em partes customizáveis</span>
                  </button>
                </div>
              </div>

              {chapterMode === "equal" && (
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-400 block font-bold">NÚMERO DE CAPÍTULOS DE CENA:</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={2}
                      max={8}
                      value={chapterParts}
                      onChange={e => setChapterParts(Number(e.target.value))}
                      className="w-full h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                    <span className="text-sm font-black bg-slate-950 px-3 py-1 rounded border border-slate-800 text-indigo-400 shrink-0">
                      {chapterParts} Partes
                    </span>
                  </div>
                  <span className="text-[9.5px] text-slate-500">
                    Ex: Cada capítulo terá aprox. {formatDuration(Math.floor(chapterModalContent.duration / chapterParts))} de duração.
                  </span>
                </div>
              )}

              {chapterMode === "breaks" && (
                <div className="p-2.5 rounded bg-slate-950 border border-slate-800 space-y-1">
                  <span className="text-[10px] text-slate-500">Divisões em segundos:</span>
                  <p className="text-slate-300 flex items-center gap-1.5 flex-wrap">
                    <span>0s</span>
                    {chapterModalContent.breaks.map((time, idx) => (
                      <span key={idx} className="flex items-center gap-1.5">
                        <span className="text-indigo-400 text-[10px]">•</span> <span>{time}s</span>
                      </span>
                    ))}
                    <span>→ {chapterModalContent.duration}s</span>
                  </p>
                  <span className="text-[9px] text-amber-500 block pt-1 font-semibold leading-tight">
                    *Isso criará {chapterModalContent.breaks.length + 1} itens de playlist independentes.
                  </span>
                </div>
              )}
            </div>

            {/* Bottom actions */}
            <div className="bg-slate-950 p-4 border-t border-slate-800 flex justify-end gap-2.5">
              <button
                onClick={() => setChapterModalContent(null)}
                className="bg-slate-900 hover:bg-slate-800 text-slate-300 font-mono text-xs py-2 px-4 rounded-lg border border-slate-800"
              >
                Cancelar
              </button>
              <button
                onClick={() => handleAddChaptersBulk(chapterModalContent)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-mono text-xs font-bold py-2 px-4 rounded-lg flex items-center gap-1.5 shadow-md shadow-indigo-950"
              >
                <Plus className="w-4 h-4" />
                Lançar Fila Desmembrada
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
