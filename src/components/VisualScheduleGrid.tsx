/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from "react";
import { 
  Calendar, Clock, Plus, Trash2, Edit3, Check, X, RefreshCw, 
  Sparkles, Layers, Film, Tv, Radio, AlertTriangle, AlertCircle, 
  ChevronLeft, ChevronRight, Play, CheckCircle2, ArrowRight, 
  Columns, Compass, ListOrdered, CalendarRange, Eye, Sliders, 
  Copy, FolderOpen
} from "lucide-react";
import { ProgramSchedule, Playlist, ContentCategory, NowPlayingState } from "../types.js";

interface VisualScheduleGridProps {
  onRefreshAll?: () => void;
  nowPlaying?: NowPlayingState | null;
}

const DAYS_OF_WEEK = [
  { id: 0, label: "Domingo", short: "Dom" },
  { id: 1, label: "Segunda-feira", short: "Seg" },
  { id: 2, label: "Terça-feira", short: "Ter" },
  { id: 3, label: "Quarta-feira", short: "Qua" },
  { id: 4, label: "Quinta-feira", short: "Qui" },
  { id: 5, label: "Sexta-feira", short: "Sex" },
  { id: 6, label: "Sábado", short: "Sáb" }
];

const DAYPARTS = [
  { id: "madrugada", label: "Madrugada", startHour: 0, endHour: 6, icon: "🌙", color: "from-blue-950/40 to-indigo-950/30" },
  { id: "manha", label: "Manhã", startHour: 6, endHour: 12, icon: "🌅", color: "from-amber-950/30 to-yellow-950/20" },
  { id: "tarde", label: "Tarde", startHour: 12, endHour: 18, icon: "☀️", color: "from-sky-950/30 to-blue-950/20" },
  { id: "noite", label: "Noite / Horário Nobre", startHour: 18, endHour: 24, icon: "🌆", color: "from-purple-950/40 to-rose-950/30" }
];

const PRESETS = [
  { name: "Sessão Pipoca (Filmes)", category: ContentCategory.FILME, durationMinutes: 120, priority: 5 },
  { name: "Maratona de Séries", category: ContentCategory.SERIE, durationMinutes: 90, priority: 4 },
  { name: "Faixa de Animes", category: ContentCategory.ANIME, durationMinutes: 60, priority: 3 },
  { name: "Jornalismo & Notícias", category: ContentCategory.JORNAL, durationMinutes: 45, priority: 8 },
  { name: "Programa de Auditório / Variedades", category: ContentCategory.PROGRAMA, durationMinutes: 60, priority: 3 },
  { name: "Transmissão Especial / Ao Vivo", category: ContentCategory.EVENTO_AO_VIVO, durationMinutes: 120, priority: 9 }
];

// Color mapping for block badges
function getCategoryBadgeColor(name: string) {
  const n = (name || "").toLowerCase();
  if (n.includes("filme") || n.includes("cinema") || n.includes("cine")) {
    return { bg: "bg-purple-950/80 text-purple-200 border-purple-800/60", bar: "bg-purple-500" };
  }
  if (n.includes("série") || n.includes("serie") || n.includes("maratona")) {
    return { bg: "bg-blue-950/80 text-blue-200 border-blue-800/60", bar: "bg-blue-500" };
  }
  if (n.includes("anime") || n.includes("desenho") || n.includes("animação")) {
    return { bg: "bg-orange-950/80 text-orange-200 border-orange-800/60", bar: "bg-orange-500" };
  }
  if (n.includes("jornal") || n.includes("news") || n.includes("notícia")) {
    return { bg: "bg-red-950/80 text-red-200 border-red-800/60", bar: "bg-red-500" };
  }
  if (n.includes("vivo") || n.includes("evento") || n.includes("especial")) {
    return { bg: "bg-rose-950/80 text-rose-200 border-rose-800/60", bar: "bg-rose-500" };
  }
  return { bg: "bg-indigo-950/80 text-indigo-200 border-indigo-800/60", bar: "bg-indigo-500" };
}

// Helper to convert "HH:MM" to minutes of day (0..1439)
function timeToMinutes(timeStr: string): number {
  if (!timeStr) return 0;
  const [h, m] = timeStr.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

// Helper to convert minutes of day to "HH:MM"
function minutesToTime(mins: number): string {
  const normalized = Math.max(0, Math.min(1439, mins));
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

export default function VisualScheduleGrid({ onRefreshAll, nowPlaying }: VisualScheduleGridProps) {
  // View states
  const [viewMode, setViewMode] = useState<"timeline" | "weekly" | "rundown">("timeline");
  const [selectedDayOfWeek, setSelectedDayOfWeek] = useState<number>(() => new Date().getDay());
  const [rules, setRules] = useState<ProgramSchedule[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [currentLaserTime, setCurrentLaserTime] = useState<string>("");

  // Compiler state
  const [isCompiling, setIsCompiling] = useState<boolean>(false);
  const [compileDate, setCompileDate] = useState<string>(() => {
    const today = new Date();
    return today.toISOString().split("T")[0];
  });
  const [feedbackMessage, setFeedbackMessage] = useState<{ text: string; type: "success" | "error" | "info" } | null>(null);

  // Modal editor states
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [blockName, setBlockName] = useState("");
  const [blockStartTime, setBlockStartTime] = useState("14:00");
  const [blockEndTime, setBlockEndTime] = useState("16:00");
  const [blockPlaylistId, setBlockPlaylistId] = useState("");
  const [blockFolderPath, setBlockFolderPath] = useState("/");
  const [blockDays, setBlockDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [blockPriority, setBlockPriority] = useState<number>(5);
  const [blockPlaybackMode, setBlockPlaybackMode] = useState<"sequential" | "shuffled">("sequential");

  // Keep live time updated for laser pointer
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const hh = now.getHours().toString().padStart(2, "0");
      const mm = now.getMinutes().toString().padStart(2, "0");
      setCurrentLaserTime(`${hh}:${mm}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 10000); // every 10s
    return () => clearInterval(interval);
  }, []);

  // Fetch program schedule rules and playlists
  const fetchData = async () => {
    setIsLoading(true);
    try {
      const [resRules, resPlaylists] = await Promise.all([
        fetch("/api/program-schedules"),
        fetch("/api/playlists")
      ]);
      if (resRules.ok) {
        setRules(await resRules.json());
      }
      if (resPlaylists.ok) {
        setPlaylists(await resPlaylists.json());
      }
    } catch (e) {
      console.error("Erro carregando regras de grade:", e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const showToast = (text: string, type: "success" | "error" | "info" = "success") => {
    setFeedbackMessage({ text, type });
    setTimeout(() => setFeedbackMessage(null), 5000);
  };

  // Filter rules for the selected day of week
  const dayRules = useMemo(() => {
    return rules
      .filter(r => {
        if (r.scheduleType === "event") {
          return true;
        }
        return Array.isArray(r.daysOfWeek) && r.daysOfWeek.includes(selectedDayOfWeek);
      })
      .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  }, [rules, selectedDayOfWeek]);

  // Calculate gaps (dead air / buracos na grade) for the selected day
  const gridAnalysis = useMemo(() => {
    let totalMinutesScheduled = 0;
    const gaps: Array<{ start: string; end: string; durationMinutes: number }> = [];
    const collisions: Array<{ ruleA: ProgramSchedule; ruleB: ProgramSchedule }> = [];

    // Compute gaps along the 24 hours (1440 minutes)
    let pointerMinute = 0;

    for (let i = 0; i < dayRules.length; i++) {
      const rule = dayRules[i];
      const startMin = timeToMinutes(rule.startTime);
      const endMin = rule.endTime ? timeToMinutes(rule.endTime) : (startMin + 60);

      // Check gap before this rule
      if (startMin > pointerMinute) {
        gaps.push({
          start: minutesToTime(pointerMinute),
          end: minutesToTime(startMin),
          durationMinutes: startMin - pointerMinute
        });
      }

      // Check collision with previous rule
      if (i > 0) {
        const prevRule = dayRules[i - 1];
        const prevEndMin = prevRule.endTime ? timeToMinutes(prevRule.endTime) : (timeToMinutes(prevRule.startTime) + 60);
        if (startMin < prevEndMin) {
          collisions.push({ ruleA: prevRule, ruleB: rule });
        }
      }

      const ruleDuration = Math.max(0, endMin - startMin);
      totalMinutesScheduled += ruleDuration;
      pointerMinute = Math.max(pointerMinute, endMin);
    }

    // Check gap after last rule until midnight
    if (pointerMinute < 1440) {
      gaps.push({
        start: minutesToTime(pointerMinute),
        end: "24:00",
        durationMinutes: 1440 - pointerMinute
      });
    }

    const occupancyPercent = Math.min(100, Math.round((totalMinutesScheduled / 1440) * 100));

    return {
      totalMinutesScheduled,
      totalHoursStr: `${Math.floor(totalMinutesScheduled / 60)}h ${totalMinutesScheduled % 60}m`,
      occupancyPercent,
      gaps,
      collisions
    };
  }, [dayRules]);

  // Open modal to add or edit
  const handleOpenModal = (ruleToEdit?: ProgramSchedule, defaultStart?: string, defaultEnd?: string) => {
    if (ruleToEdit) {
      setEditingRuleId(ruleToEdit.id);
      setBlockName(ruleToEdit.name);
      setBlockStartTime(ruleToEdit.startTime);
      setBlockEndTime(ruleToEdit.endTime || minutesToTime(timeToMinutes(ruleToEdit.startTime) + 60));
      setBlockPlaylistId(ruleToEdit.playlistId || "");
      setBlockFolderPath(ruleToEdit.folderPath || "/");
      setBlockDays(ruleToEdit.daysOfWeek || [selectedDayOfWeek]);
      setBlockPriority(ruleToEdit.priority || 5);
      setBlockPlaybackMode(ruleToEdit.playbackMode || "sequential");
    } else {
      setEditingRuleId(null);
      setBlockName("Novo Bloco de Programação");
      setBlockStartTime(defaultStart || "14:00");
      setBlockEndTime(defaultEnd || "16:00");
      setBlockPlaylistId(playlists.length > 0 ? playlists[0].id : "");
      setBlockFolderPath("/");
      setBlockDays([selectedDayOfWeek]);
      setBlockPriority(5);
      setBlockPlaybackMode("sequential");
    }
    setIsModalOpen(true);
  };

  // Save Block
  const handleSaveBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockName || !blockStartTime) {
      showToast("Preencha o nome do bloco e o horário de início.", "error");
      return;
    }

    const payload = {
      name: blockName,
      startTime: blockStartTime,
      endTime: blockEndTime || minutesToTime(timeToMinutes(blockStartTime) + 60),
      playlistId: blockPlaylistId || undefined,
      folderPath: blockFolderPath || "/",
      scheduleType: "weekly",
      daysOfWeek: blockDays,
      priority: blockPriority,
      playbackMode: blockPlaybackMode
    };

    try {
      if (editingRuleId) {
        const res = await fetch(`/api/program-schedules/${editingRuleId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error("Falha ao atualizar bloco.");
        showToast("Bloco de programação atualizado com sucesso!");
      } else {
        const res = await fetch("/api/program-schedules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error("Falha ao cadastrar bloco.");
        showToast("Bloco adicionado à grade com sucesso!");
      }

      setIsModalOpen(false);
      fetchData();
      if (onRefreshAll) onRefreshAll();
    } catch (err: any) {
      showToast(err.message, "error");
    }
  };

  // Delete Block
  const handleDeleteBlock = async (id: string) => {
    if (!confirm("Deseja realmente remover este bloco da grade?")) return;
    try {
      const res = await fetch(`/api/program-schedules/${id}`, { method: "DELETE" });
      if (res.ok) {
        showToast("Bloco removido da grade.");
        fetchData();
        if (onRefreshAll) onRefreshAll();
      }
    } catch (err) {
      showToast("Erro ao remover bloco.", "error");
    }
  };

  // Compile Grade to live Playout schedules
  const handleCompileToPlayout = async () => {
    setIsCompiling(true);
    try {
      const res = await fetch("/api/program-schedules/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetDate: compileDate })
      });
      const data = await res.json();
      if (res.ok) {
        showToast(data.message || `Grade compilada com sucesso! ${data.compiledCount || 0} itens na fila.`, "success");
        if (onRefreshAll) onRefreshAll();
      } else {
        showToast(data.error || "Erro ao compilar grade.", "error");
      }
    } catch (err: any) {
      showToast("Erro de compilação: " + err.message, "error");
    } finally {
      setIsCompiling(false);
    }
  };

  // Calculate pixel position percentage for current live time laser (0..100%)
  const liveLaserPercent = useMemo(() => {
    if (!currentLaserTime) return 0;
    const mins = timeToMinutes(currentLaserTime);
    return Math.min(100, Math.max(0, (mins / 1440) * 100));
  }, [currentLaserTime]);

  return (
    <div className="space-y-6" id="visual-schedule-grid-container">
      
      {/* TOAST FEEDBACK */}
      {feedbackMessage && (
        <div className={`fixed top-5 right-5 z-50 px-4 py-3 rounded-xl shadow-2xl border flex items-center space-x-2.5 animate-in fade-in slide-in-from-top-3 ${
          feedbackMessage.type === "success" 
            ? "bg-emerald-950/95 border-emerald-500/50 text-emerald-200" 
            : feedbackMessage.type === "error"
            ? "bg-rose-950/95 border-rose-500/50 text-rose-200"
            : "bg-indigo-950/95 border-indigo-500/50 text-indigo-200"
        }`}>
          {feedbackMessage.type === "success" ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />}
          <span className="text-xs font-semibold">{feedbackMessage.text}</span>
        </div>
      )}

      {/* TOP HEADER & MASTER CONTROLS */}
      <div className="bg-[#111111] border border-[#222222] rounded-xl p-5 shadow-2xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2 mb-1">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 animate-pulse"></span>
              <span className="text-[10px] font-mono tracking-widest uppercase text-indigo-400 font-bold bg-indigo-950/60 border border-indigo-900/50 px-2 py-0.5 rounded">
                SISTEMA DE GRADE EM BLOCOS (EPG)
              </span>
              <span className="text-[10px] font-mono text-slate-400 bg-slate-900 px-2 py-0.5 rounded border border-slate-800">
                HORA NO AR: <strong className="text-emerald-400">{currentLaserTime}</strong>
              </span>
            </div>
            <h2 className="text-xl font-black text-slate-100 tracking-tight font-mono flex items-center gap-2">
              <CalendarRange className="w-5 h-5 text-indigo-400" />
              GRADE VISUAL DE PROGRAMAÇÃO & ORIENTAÇÃO
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Configure faixas horárias, sessões de filmes, séries e telejornais em blocos visuais. 
              Monitore buracos na grade (dead air) e compile para a fila de exibição ininterrupta 24/7.
            </p>
          </div>

          {/* ACTION BUTTONS & COMPILER */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={() => handleOpenModal()}
              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-mono text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-indigo-600/20 active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo Bloco</span>
            </button>

            <div className="flex items-center bg-[#1A1A1A] border border-[#333333] rounded-lg p-1">
              <input
                type="date"
                value={compileDate}
                onChange={e => setCompileDate(e.target.value)}
                className="bg-transparent text-[11px] font-mono text-slate-300 px-2 outline-none"
              />
              <button
                onClick={handleCompileToPlayout}
                disabled={isCompiling}
                className="bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 text-white font-mono text-xs font-bold px-3 py-1.5 rounded transition flex items-center gap-1.5"
                title="Aplica e compila esta grade para a fila do OBS e Playout"
              >
                {isCompiling ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                <span>Compilar p/ o Ar</span>
              </button>
            </div>

            <button
              onClick={fetchData}
              disabled={isLoading}
              className="p-2 rounded-lg bg-[#1A1A1A] hover:bg-[#252525] border border-[#333333] text-slate-400 hover:text-white transition"
              title="Atualizar dados"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin text-indigo-400" : ""}`} />
            </button>
          </div>
        </div>

        {/* VIEW PERSPECTIVE SWITCHER & DAY BAR */}
        <div className="mt-5 pt-4 border-t border-[#222222] flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          
          {/* Days of Week Tabs */}
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {DAYS_OF_WEEK.map(d => {
              const isSelected = selectedDayOfWeek === d.id;
              const isToday = new Date().getDay() === d.id;
              return (
                <button
                  key={d.id}
                  onClick={() => setSelectedDayOfWeek(d.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    isSelected
                      ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30"
                      : "bg-[#181818] text-slate-400 hover:bg-[#222222] hover:text-slate-200"
                  }`}
                >
                  <span>{d.short}</span>
                  {isToday && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Mode Switcher */}
          <div className="flex bg-[#161616] p-0.5 rounded-lg border border-[#2a2a2a] shrink-0 text-xs font-mono">
            <button
              onClick={() => setViewMode("timeline")}
              className={`px-3 py-1.5 rounded flex items-center gap-1.5 transition ${
                viewMode === "timeline" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-white"
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Linha do Tempo 24h</span>
            </button>
            <button
              onClick={() => setViewMode("weekly")}
              className={`px-3 py-1.5 rounded flex items-center gap-1.5 transition ${
                viewMode === "weekly" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-white"
              }`}
            >
              <Columns className="w-3.5 h-3.5" />
              <span>Visão Semanal</span>
            </button>
            <button
              onClick={() => setViewMode("rundown")}
              className={`px-3 py-1.5 rounded flex items-center gap-1.5 transition ${
                viewMode === "rundown" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-white"
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>Auditoria & Gaps</span>
            </button>
          </div>
        </div>

      </div>

      {/* AUDIT SUMMARY & ORIENTATION RIBBON */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        
        {/* Occupancy card */}
        <div className="bg-[#111111] border border-[#222222] rounded-xl p-3.5 shadow flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono text-slate-500 uppercase font-bold">Ocupação do Dia</span>
            <div className="text-base font-black font-mono text-slate-100 mt-0.5">
              {gridAnalysis.occupancyPercent}% <span className="text-xs text-slate-400 font-normal">({gridAnalysis.totalHoursStr})</span>
            </div>
          </div>
          <div className="w-12 h-12 rounded-full border-2 border-indigo-500/30 flex items-center justify-center font-mono font-bold text-xs text-indigo-400 bg-indigo-950/30">
            {gridAnalysis.occupancyPercent}%
          </div>
        </div>

        {/* Blocks Count */}
        <div className="bg-[#111111] border border-[#222222] rounded-xl p-3.5 shadow flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono text-slate-500 uppercase font-bold">Blocos Programados</span>
            <div className="text-base font-black font-mono text-slate-100 mt-0.5">
              {dayRules.length} programas
            </div>
          </div>
          <Tv className="w-5 h-5 text-indigo-400" />
        </div>

        {/* Dead Air / Gaps Alert */}
        <div className={`border rounded-xl p-3.5 shadow flex items-center justify-between ${
          gridAnalysis.gaps.length > 0
            ? "bg-amber-950/20 border-amber-800/40 text-amber-200"
            : "bg-emerald-950/20 border-emerald-800/40 text-emerald-200"
        }`}>
          <div>
            <span className="text-[10px] font-mono uppercase font-bold">Buracos na Grade</span>
            <div className="text-base font-black font-mono mt-0.5">
              {gridAnalysis.gaps.length > 0 ? `${gridAnalysis.gaps.length} espaços vagos` : "100% Preenchida"}
            </div>
          </div>
          {gridAnalysis.gaps.length > 0 ? (
            <AlertTriangle className="w-5 h-5 text-amber-400" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
          )}
        </div>

        {/* Collision Warning */}
        <div className={`border rounded-xl p-3.5 shadow flex items-center justify-between ${
          gridAnalysis.collisions.length > 0
            ? "bg-rose-950/20 border-rose-800/40 text-rose-200"
            : "bg-[#111111] border-[#222222] text-slate-300"
        }`}>
          <div>
            <span className="text-[10px] font-mono uppercase font-bold">Conflito de Horário</span>
            <div className="text-base font-black font-mono mt-0.5">
              {gridAnalysis.collisions.length > 0 ? `${gridAnalysis.collisions.length} sobreposições` : "Sem conflitos"}
            </div>
          </div>
          {gridAnalysis.collisions.length > 0 && <AlertCircle className="w-5 h-5 text-rose-400" />}
        </div>

      </div>

      {/* MAIN VIEW: 24-HOUR TIMELINE */}
      {viewMode === "timeline" && (
        <div className="bg-[#111111] border border-[#222222] rounded-xl p-5 shadow-2xl space-y-6">
          
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
                LINHA DO TEMPO 24 HORAS • {DAYS_OF_WEEK.find(d => d.id === selectedDayOfWeek)?.label.toUpperCase()}
              </span>
            </div>
            <span className="text-[11px] font-mono text-slate-500">
              Clique em qualquer bloco para editar ou em espaços vagos para preencher
            </span>
          </div>

          {/* 24-HOUR HORIZONTAL RULER WITH LASER */}
          <div className="space-y-2">
            
            {/* Hour labels */}
            <div className="grid grid-cols-12 text-[10px] font-mono text-slate-500 text-center select-none">
              {Array.from({ length: 12 }).map((_, i) => (
                <span key={i}>{(i * 2).toString().padStart(2, "0")}:00</span>
              ))}
            </div>

            {/* Visual 24h Bar */}
            <div className="h-10 bg-[#0A0A0A] rounded-xl border border-[#262626] relative overflow-hidden flex items-center">
              
              {/* Daypart background tints */}
              <div className="absolute inset-0 grid grid-cols-4 pointer-events-none opacity-40">
                {DAYPARTS.map(dp => (
                  <div key={dp.id} className={`bg-gradient-to-r ${dp.color} border-r border-white/5`}></div>
                ))}
              </div>

              {/* Program blocks inside bar */}
              {dayRules.map(rule => {
                const startMin = timeToMinutes(rule.startTime);
                const endMin = rule.endTime ? timeToMinutes(rule.endTime) : (startMin + 60);
                const left = (startMin / 1440) * 100;
                const width = Math.max(1, ((endMin - startMin) / 1440) * 100);
                const styleColors = getCategoryBadgeColor(rule.name);

                return (
                  <div
                    key={rule.id}
                    onClick={() => handleOpenModal(rule)}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    className={`absolute h-8 rounded-md ${styleColors.bg} border hover:border-white transition-all cursor-pointer flex items-center px-1.5 overflow-hidden shadow group z-10`}
                    title={`${rule.name} (${rule.startTime} - ${rule.endTime || "?"})`}
                  >
                    <span className="text-[10px] font-mono font-bold text-white truncate">
                      {rule.name}
                    </span>
                  </div>
                );
              })}

              {/* LIVE LASER POINTER (Only for today) */}
              {new Date().getDay() === selectedDayOfWeek && (
                <div
                  style={{ left: `${liveLaserPercent}%` }}
                  className="absolute top-0 bottom-0 w-0.5 bg-red-500 shadow-[0_0_12px_#ef4444] z-30 pointer-events-none"
                >
                  <div className="absolute -top-1 -translate-x-1/2 w-2 h-2 rounded-full bg-red-500 animate-ping"></div>
                </div>
              )}

            </div>
          </div>

          {/* DAYPARTS CARDS GRID */}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            {DAYPARTS.map(part => {
              const partStartMin = part.startHour * 60;
              const partEndMin = part.endHour * 60;

              // Rules falling into this daypart
              const partRules = dayRules.filter(r => {
                const s = timeToMinutes(r.startTime);
                return s >= partStartMin && s < partEndMin;
              });

              return (
                <div
                  key={part.id}
                  className="bg-[#141414] border border-[#222222] rounded-xl p-4 flex flex-col justify-between space-y-3 shadow"
                >
                  {/* Daypart header */}
                  <div className="flex items-center justify-between border-b border-[#222222] pb-2.5">
                    <div className="flex items-center space-x-2">
                      <span className="text-base">{part.icon}</span>
                      <div>
                        <h4 className="text-xs font-mono font-bold text-slate-200">{part.label}</h4>
                        <span className="text-[10px] font-mono text-slate-500">
                          {part.startHour.toString().padStart(2, "0")}:00 às {part.endHour.toString().padStart(2, "0")}:00
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => handleOpenModal(undefined, `${part.startHour.toString().padStart(2, "0")}:00`, `${(part.startHour + 2).toString().padStart(2, "0")}:00`)}
                      className="p-1 rounded bg-[#202020] hover:bg-[#2b2b2b] text-slate-400 hover:text-white transition"
                      title="Adicionar bloco neste período"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Program list in daypart */}
                  <div className="space-y-2 min-h-[160px] flex-1">
                    {partRules.length === 0 ? (
                      <div 
                        onClick={() => handleOpenModal(undefined, `${part.startHour.toString().padStart(2, "0")}:00`, `${(part.startHour + 2).toString().padStart(2, "0")}:00`)}
                        className="h-full border border-dashed border-[#2a2a2a] hover:border-indigo-500/50 rounded-lg p-4 flex flex-col items-center justify-center text-center cursor-pointer transition group"
                      >
                        <span className="text-xs text-slate-500 group-hover:text-indigo-400 font-mono">
                          + Vago neste período
                        </span>
                        <span className="text-[10px] text-slate-600 font-mono mt-1">Clique para agendar</span>
                      </div>
                    ) : (
                      partRules.map(rule => {
                        const styleColors = getCategoryBadgeColor(rule.name);
                        const playlistObj = playlists.find(p => p.id === rule.playlistId);

                        return (
                          <div
                            key={rule.id}
                            className={`p-3 rounded-lg border ${styleColors.bg} space-y-2 relative group hover:border-white/40 transition shadow`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="text-[10px] font-mono text-slate-300 font-bold block">
                                  {rule.startTime} - {rule.endTime || "?"}
                                </span>
                                <h5 className="text-xs font-mono font-black text-white mt-0.5 leading-snug">
                                  {rule.name}
                                </h5>
                              </div>
                              <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition">
                                <button
                                  onClick={() => handleOpenModal(rule)}
                                  className="p-1 rounded hover:bg-black/50 text-slate-300 hover:text-white"
                                  title="Editar Bloco"
                                >
                                  <Edit3 className="w-3 h-3" />
                                </button>
                                <button
                                  onClick={() => handleDeleteBlock(rule.id)}
                                  className="p-1 rounded hover:bg-rose-950/60 text-slate-400 hover:text-rose-300"
                                  title="Remover Bloco"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 pt-1 border-t border-white/10">
                              <span className="truncate max-w-[120px]">
                                📁 {playlistObj ? playlistObj.name : (rule.folderPath || "Raiz")}
                              </span>
                              <span className="bg-black/50 px-1.5 py-0.5 rounded font-bold">
                                P{rule.priority || 5}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                </div>
              );
            })}
          </div>

        </div>
      )}

      {/* WEEKLY VIEW (Seg a Dom) */}
      {viewMode === "weekly" && (
        <div className="bg-[#111111] border border-[#222222] rounded-xl p-5 shadow-2xl space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300">
              GRADE SEMANAL COMPLETA (SEGUNDA A DOMINGO)
            </h3>
            <span className="text-[11px] font-mono text-slate-500">
              Visão consolidada da programação recorrente
            </span>
          </div>

          <div className="grid grid-cols-7 gap-2 overflow-x-auto min-w-[760px]">
            {DAYS_OF_WEEK.map(day => {
              const dayItems = rules
                .filter(r => Array.isArray(r.daysOfWeek) && r.daysOfWeek.includes(day.id))
                .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));

              return (
                <div key={day.id} className="bg-[#141414] border border-[#222222] rounded-xl p-3 space-y-3">
                  <div className="text-center border-b border-[#222222] pb-2">
                    <span className="text-xs font-mono font-bold text-slate-200">{day.label}</span>
                    <span className="block text-[10px] font-mono text-slate-500">{dayItems.length} blocos</span>
                  </div>

                  <div className="space-y-1.5 min-h-[300px]">
                    {dayItems.map(item => {
                      const colors = getCategoryBadgeColor(item.name);
                      return (
                        <div
                          key={item.id}
                          onClick={() => handleOpenModal(item)}
                          className={`p-2 rounded-lg border text-[10px] font-mono ${colors.bg} cursor-pointer hover:border-white/50 transition`}
                        >
                          <span className="font-bold block text-slate-300">{item.startTime}</span>
                          <span className="font-black text-white truncate block">{item.name}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* RUNDOWN & GAPS AUDIT VIEW */}
      {viewMode === "rundown" && (
        <div className="bg-[#111111] border border-[#222222] rounded-xl p-6 shadow-2xl space-y-6">
          <div className="border-b border-[#222222] pb-4">
            <h3 className="text-sm font-mono font-bold uppercase tracking-wider text-slate-200">
              AUDITORIA DE TRANSMISSÃO & DETECTOR DE BURACOS NO AR
            </h3>
            <p className="text-xs text-slate-400 font-mono mt-1">
              Verifique períodos desprovidos de programação e preencha-os com um clique.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Gaps List */}
            <div className="space-y-3">
              <h4 className="text-xs font-mono font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Espaços Vagos / Dead Air Encontrados ({gridAnalysis.gaps.length}):
              </h4>

              {gridAnalysis.gaps.length === 0 ? (
                <div className="p-8 text-center bg-emerald-950/20 border border-emerald-800/40 rounded-xl space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                  <h5 className="text-xs font-mono font-bold text-emerald-200">Perfeição de Grade!</h5>
                  <p className="text-[11px] font-mono text-slate-400">
                    Todas as 24 horas deste dia estão cobertas sem nenhum buraco de transmissão.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {gridAnalysis.gaps.map((gap, i) => (
                    <div
                      key={i}
                      className="bg-amber-950/20 border border-amber-800/40 rounded-xl p-3.5 flex items-center justify-between"
                    >
                      <div>
                        <span className="text-xs font-mono font-bold text-amber-200">
                          {gap.start} às {gap.end} ({gap.durationMinutes} minutos vagos)
                        </span>
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                          Sem conteúdo cadastrado. Risco de sinal mudo / barra de testes.
                        </p>
                      </div>
                      <button
                        onClick={() => handleOpenModal(undefined, gap.start, gap.end)}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-slate-950 font-mono text-xs font-bold transition flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Preencher</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Collisions List */}
            <div className="space-y-3">
              <h4 className="text-xs font-mono font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4" />
                Conflitos de Horário ({gridAnalysis.collisions.length}):
              </h4>

              {gridAnalysis.collisions.length === 0 ? (
                <div className="p-8 text-center bg-[#151515] border border-[#262626] rounded-xl space-y-2">
                  <Check className="w-8 h-8 text-indigo-400 mx-auto" />
                  <h5 className="text-xs font-mono font-bold text-slate-200">Horários Harmonizados</h5>
                  <p className="text-[11px] font-mono text-slate-400">
                    Nenhum programa está se sobrepondo ao outro no mesmo minuto.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {gridAnalysis.collisions.map((col, i) => (
                    <div
                      key={i}
                      className="bg-rose-950/20 border border-rose-800/40 rounded-xl p-3.5 text-xs font-mono text-rose-200 space-y-1"
                    >
                      <span className="font-bold">⚠️ Conflito Detectado:</span>
                      <p className="text-[11px] text-slate-300">
                        "{col.ruleA.name}" ({col.ruleA.startTime} - {col.ruleA.endTime}) colide com "{col.ruleB.name}" ({col.ruleB.startTime} - {col.ruleB.endTime})
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      {/* CREATE / EDIT BLOCK MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
          <form
            onSubmit={handleSaveBlock}
            className="bg-[#141414] border border-[#333333] rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-5 text-slate-200"
          >
            <div className="flex items-center justify-between border-b border-[#262626] pb-4">
              <div className="flex items-center space-x-2.5">
                <CalendarRange className="w-5 h-5 text-indigo-400" />
                <h3 className="font-black font-mono text-sm tracking-wide text-white">
                  {editingRuleId ? "EDITAR BLOCO DE PROGRAMAÇÃO" : "CONFIGURAR NOVO BLOCO"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-[#222222] transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* PRESETS BUTTONS */}
            <div>
              <span className="block text-[10px] font-mono text-slate-500 uppercase font-bold mb-1.5">
                Modelos Rápidos (Templates):
              </span>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map(p => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => {
                      setBlockName(p.name);
                      setBlockPriority(p.priority);
                      const startMin = timeToMinutes(blockStartTime);
                      setBlockEndTime(minutesToTime(startMin + p.durationMinutes));
                    }}
                    className="px-2.5 py-1 rounded bg-[#1f1f1f] hover:bg-[#2a2a2a] border border-[#303030] text-[10px] font-mono text-slate-300 hover:text-white transition"
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            {/* FIELDS */}
            <div className="space-y-4 text-xs font-mono">
              
              {/* Name */}
              <div>
                <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                  Nome do Bloco / Programa:
                </label>
                <input
                  type="text"
                  required
                  value={blockName}
                  onChange={e => setBlockName(e.target.value)}
                  placeholder="Ex: Sessão da Tarde - Filmes de Ação"
                  className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                />
              </div>

              {/* Start & End Times */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                    Horário Início (HH:MM):
                  </label>
                  <input
                    type="time"
                    required
                    value={blockStartTime}
                    onChange={e => setBlockStartTime(e.target.value)}
                    className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                    Horário Término (HH:MM):
                  </label>
                  <input
                    type="time"
                    value={blockEndTime}
                    onChange={e => setBlockEndTime(e.target.value)}
                    className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                  />
                </div>
              </div>

              {/* Playlist Selection */}
              <div>
                <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                  Playlist / Conteúdo Vinculado:
                </label>
                <select
                  value={blockPlaylistId}
                  onChange={e => setBlockPlaylistId(e.target.value)}
                  className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                >
                  <option value="">(Usar Pasta de Arquivos Direta)</option>
                  {playlists.map(p => (
                    <option key={p.id} value={p.id}>
                      Playlist: {p.name} (Prioridade P{p.priority})
                    </option>
                  ))}
                </select>
              </div>

              {/* Days of Week Checkboxes */}
              <div>
                <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                  Dias de Exibição Recorrente:
                </label>
                <div className="grid grid-cols-7 gap-1">
                  {DAYS_OF_WEEK.map(d => {
                    const active = blockDays.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          if (active) {
                            if (blockDays.length > 1) {
                              setBlockDays(blockDays.filter(x => x !== d.id));
                            }
                          } else {
                            setBlockDays([...blockDays, d.id]);
                          }
                        }}
                        className={`py-1.5 rounded border text-[11px] font-bold transition text-center ${
                          active
                            ? "bg-indigo-600 border-indigo-500 text-white"
                            : "bg-[#181818] border-[#2e2e2e] text-slate-500 hover:text-slate-300"
                        }`}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mode & Priority */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                    Modo de Reprodução:
                  </label>
                  <select
                    value={blockPlaybackMode}
                    onChange={e => setBlockPlaybackMode(e.target.value as any)}
                    className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                  >
                    <option value="sequential">Sequencial (Em Ordem)</option>
                    <option value="shuffled">Aleatório (Embaralhado)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 uppercase text-[10px] font-bold mb-1.5">
                    Prioridade (1 a 10):
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="10"
                    value={blockPriority}
                    onChange={e => setBlockPriority(Math.max(1, Math.min(10, parseInt(e.target.value) || 5)))}
                    className="w-full bg-[#1A1A1A] border border-[#333333] focus:border-indigo-500 rounded-lg px-3 py-2 text-white font-medium focus:outline-none transition"
                  />
                </div>
              </div>

            </div>

            {/* MODAL ACTIONS */}
            <div className="flex items-center justify-end space-x-3 pt-3 border-t border-[#262626]">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-[#1A1A1A] hover:bg-[#252525] border border-[#333333] text-slate-300 text-xs font-mono font-bold transition"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-mono font-bold transition flex items-center space-x-2 shadow-lg shadow-indigo-600/30"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Salvar Bloco</span>
              </button>
            </div>

          </form>
        </div>
      )}

    </div>
  );
}
