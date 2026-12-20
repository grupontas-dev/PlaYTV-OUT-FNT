import React, { useState, useEffect } from "react";
import { Calendar, Clock, ArrowRight, Plus, Trash2, Edit, Check, Play, Folder, Loader2, RefreshCw, Layers, FileVideo, Sparkles } from "lucide-react";
import { ProgramSchedule, Playlist } from "../types.js";

interface ProgramSchedulerProps {
  onCompiled?: () => void;
}

const DAYS_NAMES = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export default function ProgramScheduler({ onCompiled }: ProgramSchedulerProps) {
  const [rules, setRules] = useState<ProgramSchedule[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Form states
  const [showFormModal, setShowFormModal] = useState<boolean>(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [name, setName] = useState<string>("");
  const [folderPath, setFolderPath] = useState<string>("");
  const [playlistId, setPlaylistId] = useState<string>("");
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [useGeminiAI, setUseGeminiAI] = useState<boolean>(false);
  const [scheduleType, setScheduleType] = useState<"weekly" | "event">("weekly");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([]);
  const [specificDate, setSpecificDate] = useState<string>("");
  const [startTime, setStartTime] = useState<string>("12:00");
  const [endTime, setEndTime] = useState<string>("");
  const [priority, setPriority] = useState<number>(3); // 3 as standard default
  const [playbackMode, setPlaybackMode] = useState<"shuffled" | "sequential">("sequential");

  // Compiler state
  const [targetCompileDate, setTargetCompileDate] = useState<string>(() => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });
  const [compiling, setCompiling] = useState<boolean>(false);
  const [fillToBoundary, setFillToBoundary] = useState<"off" | "hour" | "half_hour">("hour");
  const [copiedFeed, setCopiedFeed] = useState<string | null>(null);
  const [compileReport, setCompileReport] = useState<{
    success: boolean;
    compiledCount: number;
    rulesApplied?: any[];
    gapFillReport?: { mode: string; blocksClosed: number; insertedCount: number; filledSeconds: number; remainingGapSeconds: number } | null;
    message?: string;
  } | null>(null);

  // Folder Explorer Picker Dialog inside Scheduler
  const [showFolderPicker, setShowFolderPicker] = useState<boolean>(false);
  const [pickerCurrentPath, setPickerCurrentPath] = useState<string>("");
  const [pickerSubfolders, setPickerSubfolders] = useState<{ name: string; path: string }[]>([]);
  const [pickerLoading, setPickerLoading] = useState<boolean>(false);

  useEffect(() => {
    fetchRules();
    fetchPlaylists();
  }, []);

  const fetchPlaylists = async () => {
    try {
      const res = await fetch("/api/playlists");
      if (res.ok) {
        setPlaylists(await res.json());
      }
    } catch (err) {
      console.warn("Could not fetch playlists", err);
    }
  };

  const fetchRules = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/program-schedules");
      if (res.ok) {
        const data = await res.json();
        setRules(data || []);
      } else {
        setError("Erro ao ler regras do banco de dados.");
      }
    } catch (err) {
      setError("Erro de conexão.");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenFolderPicker = async (folderPath: string = "/") => {
    setShowFolderPicker(true);
    setPickerLoading(true);
    const targetPath = folderPath || "/";
    try {
      const res = await fetch("/api/explorer/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: targetPath })
      });
      if (res.ok) {
        const data = await res.json();
        setPickerCurrentPath(data.currentPath);
        setPickerSubfolders(data.subfolders || []);
      }
    } catch (err) {
      console.error("Folder picker error:", err);
    } finally {
      setPickerLoading(false);
    }
  };

  const selectFolderFromPicker = (path: string) => {
    setFolderPath(path);
    setShowFolderPicker(false);
  };

  const handleDayToggle = (dayIndex: number) => {
    if (daysOfWeek.includes(dayIndex)) {
      setDaysOfWeek(daysOfWeek.filter(d => d !== dayIndex));
    } else {
      setDaysOfWeek([...daysOfWeek, dayIndex].sort());
    }
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || (!folderPath.trim() && !playlistId) || !startTime) {
      alert("Por favor preencha Nome, Pasta/Playlist e Horário de Início!");
      return;
    }

    if (scheduleType === "weekly" && daysOfWeek.length === 0) {
      alert("Por favor escolha pelo menos um dia da semana para a recorrência!");
      return;
    }

    if (scheduleType === "event" && !specificDate) {
      alert("Por favor escolha uma data para o evento programado!");
      return;
    }

    const payload = {
      name: name.trim(),
      folderPath: folderPath.trim() || undefined,
      playlistId: playlistId || undefined,
      useGeminiAI: !!useGeminiAI,
      scheduleType,
      daysOfWeek: scheduleType === "weekly" ? daysOfWeek : undefined,
      specificDate: scheduleType === "event" ? specificDate : undefined,
      startTime,
      endTime: endTime || undefined,
      priority: Number(priority) || 0,
      playbackMode
    };

    setLoading(true);
    try {
      const url = editingRuleId ? `/api/program-schedules/${editingRuleId}` : "/api/program-schedules";
      const method = editingRuleId ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        setShowFormModal(false);
        resetForm();
        fetchRules();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao salvar regra.");
      }
    } catch (err) {
      alert("Erro de conexão ao salvar regra.");
    } finally {
      setLoading(false);
    }
  };

  const handleEditRuleClick = (rule: ProgramSchedule) => {
    setEditingRuleId(rule.id);
    setName(rule.name);
    setFolderPath(rule.folderPath || "");
    setPlaylistId(rule.playlistId || "");
    setUseGeminiAI(!!rule.useGeminiAI);
    setScheduleType(rule.scheduleType);
    setDaysOfWeek(rule.daysOfWeek || []);
    setSpecificDate(rule.specificDate || "");
    setStartTime(rule.startTime);
    setEndTime(rule.endTime || "");
    setPriority(rule.priority);
    setPlaybackMode(rule.playbackMode || "sequential");
    setShowFormModal(true);
  };

  const handleDeleteRule = async (id: string) => {
    if (!confirm("Tem certeza que deseja remover esta regra de programação programada?")) return;
    try {
      const res = await fetch(`/api/program-schedules/${id}`, { method: "DELETE" });
      if (res.ok) {
        fetchRules();
      } else {
        alert("Erro ao excluir.");
      }
    } catch (err) {
      alert("Erro de conexão.");
    }
  };

  const resetForm = () => {
    setEditingRuleId(null);
    setName("");
    setFolderPath("");
    setPlaylistId("");
    setUseGeminiAI(false);
    setScheduleType("weekly");
    setDaysOfWeek([]);
    setSpecificDate("");
    setStartTime("12:00");
    setEndTime("");
    setPriority(3);
    setPlaybackMode("sequential");
  };

  const triggerCompile = async () => {
    if (!targetCompileDate) {
      setError("Escolha uma data de destino antes de compilar.");
      return;
    }

    setCompiling(true);
    setError(null);
    setCompileReport(null);
    try {
      const res = await fetch("/api/program-schedules/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetDate: targetCompileDate, fillToBoundary })
      });

      if (res.ok) {
        const data = await res.json();
        setCompileReport(data);
        if (data.compiledCount > 0 && onCompiled) {
          onCompiled();
        }
      } else {
        const err = await res.json().catch(() => ({}));
        setError(err.error || "Erro ao compilar timeline automaticamente.");
      }
    } catch {
      setError("Erro ao conectar com o compilador.");
    } finally {
      setCompiling(false);
    }
  };

  const copyFeedLink = (key: string, pathSuffix: string) => {
    const fullUrl = `${window.location.origin}${pathSuffix}`;
    navigator.clipboard?.writeText(fullUrl).then(() => {
      setCopiedFeed(key);
      setTimeout(() => setCopiedFeed(null), 1800);
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6" id="program-scheduler-page">
      {/* LEFT: Compiler Actions Panel */}
      <div className="col-span-1 lg:col-span-4 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col justify-between">
        <div className="space-y-4">
          <div className="flex items-center space-x-2.5 pb-3.5 border-b border-slate-800">
            <RefreshCw className="w-5 h-5 text-indigo-400 animate-spin" style={{ animationDuration: "12s" }} />
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider font-mono">Compilador Automático</h3>
              <p className="text-[10px] text-slate-400">Geração de playlist baseada em regras</p>
            </div>
          </div>

          <div className="p-3.5 bg-slate-950/80 rounded-xl space-y-3 border border-slate-800">
            <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-widest font-bold">Data Alvo</label>
            <input
              type="date"
              value={targetCompileDate}
              onChange={(e) => setTargetCompileDate(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-100 font-semibold focus:outline-none focus:border-indigo-500 font-mono"
            />
            <p className="text-[10px] text-slate-400 leading-relaxed font-mono">
              O motor de playout lerá todas as regras agendadas para este dia (recorrentes ou eventos específicos) e construirá a timeline ordenada.
            </p>
            <div className="pt-2 border-t border-slate-800 space-y-1.5">
              <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-widest font-bold">
                Fechar Bloco na Hora Cheia
              </label>
              <select
                value={fillToBoundary}
                onChange={(e) => setFillToBoundary(e.target.value as "off" | "hour" | "half_hour")}
                className="w-full bg-slate-900 border border-slate-800 rounded-lg py-2 px-2.5 text-xs text-slate-100 font-mono focus:outline-none focus:border-indigo-500"
              >
                <option value="hour">Hora cheia (:00) com calhaus/comerciais</option>
                <option value="half_hour">Meia hora (:30) com calhaus/comerciais</option>
                <option value="off">Desligado (sem preenchimento)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => copyFeedLink("m3u", "/api/playlist.m3u")}
              className="px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-[11px] font-mono text-slate-300 cursor-pointer"
            >
              {copiedFeed === "m3u" ? "✓ IPTV .M3U copiado" : "Copiar IPTV .M3U"}
            </button>
            <button
              type="button"
              onClick={() => copyFeedLink("epg", "/api/epg.xml")}
              className="px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-[11px] font-mono text-slate-300 cursor-pointer"
            >
              {copiedFeed === "epg" ? "✓ EPG .XML copiado" : "Copiar EPG XMLTV"}
            </button>
          </div>

          <button
            onClick={triggerCompile}
            disabled={compiling}
            className="w-full bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-600 hover:to-violet-500 text-white font-bold py-3.5 rounded-xl text-xs flex items-center justify-center gap-2 active:scale-95 transition shadow-lg shadow-indigo-900/40"
          >
            {compiling ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-white" />
                <span>Compilando Grade...</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 text-emerald-400 fill-emerald-400" />
                <span>GERAR PROGRAMAÇÃO DO DIA</span>
              </>
            )}
          </button>
        </div>

        {/* COMPILED REPORT CONTAINER */}
        {compileReport && (
          <div className="mt-5 p-4 rounded-xl border bg-slate-950/60 border-indigo-500/20 text-xs text-slate-300 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="font-semibold text-white">Relatório de Compilação</span>
              <span className="bg-emerald-500/10 text-emerald-400 text-[9px] font-mono px-2 py-0.5 rounded-full font-bold">Sucesso</span>
            </div>
            {compileReport.compiledCount > 0 ? (
              <div className="space-y-2 font-mono">
                <p className="text-[11px]">
                  ✓ <strong className="text-indigo-400">{compileReport.compiledCount}</strong> mídias agendadas da árvore de arquivos e inseridas na timeline ativa!
                </p>
                {compileReport.gapFillReport && compileReport.gapFillReport.mode !== "off" && (
                  <p className="text-[10px] text-emerald-300 bg-emerald-950/30 border border-emerald-800/40 px-2.5 py-1.5 rounded-lg">
                    Hora cheia: {compileReport.gapFillReport.insertedCount} calhau/comercial inserido(s) ({Math.round(compileReport.gapFillReport.filledSeconds)}s preenchidos · sobra {compileReport.gapFillReport.remainingGapSeconds}s).
                  </p>
                )}
                {compileReport.rulesApplied && compileReport.rulesApplied.length > 0 && (
                  <div className="text-[10px] text-slate-400 space-y-1 mt-2.5">
                    <span className="block text-[9px] uppercase tracking-wider text-slate-500">Regras Correspondidas:</span>
                    {compileReport.rulesApplied.map((applied: any, index: number) => (
                      <div key={index} className="flex justify-between items-center bg-slate-900 px-2 py-1 rounded">
                        <span className="truncate pr-1 text-slate-300 font-semibold">🕒 {applied.startTime} - {applied.name}</span>
                        <span className="text-[9px] shrink-0 text-amber-500" title="Prioridade Hierárquica">Prio {applied.priority}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-slate-400 italic font-mono text-[10px]">
                {compileReport.message || "Nenhuma regra de programação agendou conteúdos para este dia da semana."}
              </p>
            )}
          </div>
        )}
      </div>

      {/* RIGHT: Rules Management Grid */}
      <div className="col-span-1 lg:col-span-8 bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl relative overflow-hidden">
        {/* Abstract design elements */}
        <div className="absolute top-0 right-0 w-80 h-80 bg-violet-600/5 blur-3xl rounded-full pointer-events-none" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-800 pb-4 mb-4 gap-3 relative z-10">
          <div>
            <h3 className="text-sm font-bold text-slate-100 uppercase tracking-wider font-mono">Diretrizes de Exibição</h3>
            <p className="text-xs text-slate-400">Regule quais pastas físicas vão ao ar em determinados horários / dias</p>
          </div>

          <button
            onClick={() => {
              resetForm();
              setShowFormModal(true);
            }}
            className="bg-indigo-600 hover:bg-indigo-600 text-slate-100 font-semibold px-4 py-2 rounded-lg text-xs flex items-center justify-center gap-1.5 active:scale-95 transition"
          >
            <Plus className="w-4 h-4 text-white" />
            <span>Adicionar Programação</span>
          </button>
        </div>

        {rules.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 bg-slate-950/20 border border-dashed border-slate-800 rounded-xl">
            <Clock className="w-10 h-10 text-slate-600 mb-3 animate-pulse" />
            <p className="text-xs text-slate-400 font-mono">Nenhuma regra de programação criada ainda no servidor.</p>
            <p className="text-[10px] text-slate-500 text-center max-w-sm mt-1">
              Crie uma regra vinculando uma pasta de mídias e definindo dias e horários para automatizar seu canal de Playout.
            </p>
          </div>
        ) : (
          <div className="space-y-3 relative z-10">
            {rules.map((rule) => {
              return (
                <div
                  key={rule.id}
                  className="p-4 bg-slate-950/80 hover:bg-slate-950 border border-slate-800 hover:border-indigo-950 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-4 transition duration-100"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center space-x-2">
                      <span className="text-xs font-semibold text-slate-100 font-mono truncate">{rule.name}</span>
                      <span className="bg-indigo-600/15 border border-indigo-500/10 text-indigo-400 text-[9.5px] px-2 py-0.5 rounded-full font-bold">
                        🕒 {rule.startTime}
                      </span>
                      <span className="bg-amber-600/15 border border-amber-500/10 text-amber-500 text-[9.5px] px-2 py-0.5 rounded-full font-mono font-bold" title="Prioridade da hierarquia de playout">
                        P{rule.priority}
                      </span>
                    </div>

                     {rule.playlistId ? (
                       <p className="text-[10px] text-slate-400 font-mono truncate max-w-lg mt-1">
                         📝 Playlist: <span className="text-slate-300 font-semibold">
                           {playlists.find(p => p.id === rule.playlistId)?.name || rule.playlistId}
                         </span>
                         {rule.useGeminiAI && (
                           <span className="ml-2 bg-indigo-950/80 text-indigo-300 border border-indigo-500/30 text-[9.5px] py-0.5 px-2 rounded-full font-bold font-sans inline-flex items-center gap-1 animate-pulse">
                             <Sparkles className="w-2.5 h-2.5" /> Gemini AI
                           </span>
                         )}
                       </p>
                     ) : (
                       <p className="text-[10px] text-slate-400 font-mono truncate max-w-lg mt-1" title={rule.folderPath}>
                         📁 Pasta Virtual: <span className="text-slate-300 font-semibold">{rule.folderPath}</span>
                         <span className="ml-2 bg-slate-800 text-[9.5px] text-indigo-400 py-0.5 px-2 rounded-full font-bold font-sans">
                           {rule.playbackMode === "shuffled" ? "🔀 Aleatório" : "🔁 Sequencial"}
                         </span>
                       </p>
                     )}

                    <div className="flex flex-wrap gap-1 mt-1 bg-slate-900/50 p-1.5 rounded-lg border border-slate-800">
                      {rule.scheduleType === "weekly" ? (
                        DAYS_NAMES.map((n, i) => {
                          const isActive = rule.daysOfWeek?.includes(i);
                          return (
                            <span
                              key={i}
                              className={`text-[9px] font-mono px-1.5 py-0.5 rounded font-bold ${
                                isActive ? "bg-indigo-600 text-indigo-100" : "bg-slate-950 text-slate-600"
                              }`}
                            >
                              {n}
                            </span>
                          );
                        })
                      ) : (
                        <span className="text-[9.5px] font-mono text-violet-400 bg-violet-500/10 px-2 py-0.5 rounded font-bold flex items-center gap-1">
                          <Calendar className="w-3 h-3" /> Evento: {rule.specificDate}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 self-end md:self-center">
                    <button
                      onClick={() => handleEditRuleClick(rule)}
                      className="p-2 hover:bg-slate-800 text-slate-400 hover:text-white rounded-lg transition"
                      title="Editar"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteRule(rule.id)}
                      className="p-2 hover:bg-rose-500/15 text-slate-400 hover:text-rose-400 rounded-lg transition"
                      title="Remover"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* DETAILS/TIPS BOX */}
        <div className="mt-6 p-4 rounded-xl bg-slate-950/40 border border-slate-800 text-[11px] text-slate-400 space-y-2 leading-relaxed">
          <span className="block font-mono text-white text-xs uppercase tracking-wider font-bold">ℹ️ Explication of Playout Hierarchies</span>
          <p>
            O Playout gerenciará automaticamente as prioridades de exibição quando múltiples programas colidirem no mesmo horário (ex: início às 14:30).
          </p>
          <p className="font-mono bg-slate-950/80 p-2 border border-slate-800 rounded text-slate-300">
            Quanto <strong className="text-indigo-400">MAIOR a prioridade</strong> setada (ex: prioridade 5), mais alto na sequência ela ficará (vencerá o conflito). O Playout tocará primeiro os itens de prioridade alta (como <strong className="text-amber-500">intervalos/comerciais (prio 5)</strong>), antes de rodar os de prioridade abaixo (como <strong className="text-white">filmes ou episódios regulares (prio 3)</strong>) no feed consolidado do canal!
          </p>
        </div>
      </div>

      {/* RULE EDIT/CREATE MODAL */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 w-full max-w-xl shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/5 blur-3xl rounded-full" />

            <div className="flex items-center space-x-2.5 border-b border-slate-800 pb-3 mb-4">
              <Clock className="w-5 h-5 text-indigo-400" />
              <h4 className="text-sm font-bold text-slate-200 uppercase tracking-widest font-mono">
                {editingRuleId ? "Editar Diretriz de Programação" : "Nova Diretriz de Programação"}
              </h4>
            </div>

            <form onSubmit={handleSaveRule} className="space-y-4 relative z-10">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Identificação / Título do Bloco</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex: Bloco de Filmes de Ação / Intervalos Cine"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-white focus:outline-none focus:border-indigo-500"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Origem dos Arquivos</label>
                  <div className="flex bg-slate-950 p-1 rounded-lg border border-slate-800">
                    <button
                      type="button"
                      onClick={() => { setPlaylistId(""); }}
                      className={`flex-1 py-1.5 rounded text-[10px] font-bold uppercase tracking-wider font-mono transition-all ${!playlistId ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
                    >
                      📁 Pasta Virtual
                    </button>
                    <button
                      type="button"
                      onClick={() => { if (playlists.length > 0 && !playlistId) setPlaylistId(playlists[0].id); }}
                      className={`flex-1 py-1.5 rounded text-[10px] font-bold uppercase tracking-wider font-mono transition-all ${playlistId ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
                    >
                      📝 Playlist
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4">
                {!playlistId ? (
                  <div>
                    <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Pasta Virtual de Mídia</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        className="flex-1 bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-400 font-mono focus:outline-none truncate"
                        value={folderPath}
                        placeholder="Pasta Virtual (ex: /Filmes)"
                        required={!playlistId}
                        onChange={(e) => setFolderPath(e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() => handleOpenFolderPicker(folderPath)}
                        className="bg-indigo-600 hover:bg-indigo-600 text-white font-semibold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1 active:scale-95 transition"
                        title="Explorar e Selecionar Diretório Virtual"
                      >
                        <Folder className="w-3.5 h-3.5" />
                        <span>Selecionar</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Selecione a Playlist</label>
                      <select
                        value={playlistId}
                        onChange={(e) => setPlaylistId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                        required={!!playlistId}
                      >
                        {playlists.map(pl => (
                          <option key={pl.id} value={pl.id}>{pl.name} (Prioridade: {pl.priority})</option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center pt-5">
                      <label className="flex items-center space-x-2.5 cursor-pointer bg-indigo-500/10 border border-indigo-500/20 rounded-lg p-3 w-full">
                        <input
                          type="checkbox"
                          checked={useGeminiAI}
                          onChange={(e) => setUseGeminiAI(e.target.checked)}
                          className="rounded bg-slate-950 border-slate-800 text-indigo-600 focus:ring-0 w-4 h-4"
                        />
                        <div>
                          <div className="text-xs font-bold text-indigo-400 font-mono tracking-wide uppercase flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                            Grade Inteligente Gemini
                          </div>
                          <p className="text-[9px] text-slate-400 leading-tight">Escolha randômica, temática e lógica de episódios/filmes.</p>
                        </div>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Modelo de Programação</label>
                  <select
                    value={scheduleType}
                    onChange={(e) => setScheduleType(e.target.value as any)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="weekly">Semanal</option>
                    <option value="event">Data Evento</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Modo da Pasta</label>
                  <select
                    value={playbackMode}
                    onChange={(e) => setPlaybackMode(e.target.value as any)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="sequential">🔁 Sequencial</option>
                    <option value="shuffled">🔀 Shuffle (Random)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Prioridade (Hierarquia)</label>
                  <input
                    type="number"
                    value={priority}
                    onChange={(e) => setPriority(Number(e.target.value))}
                    placeholder="Ex: 5"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-100 font-bold focus:outline-none focus:border-indigo-500 font-mono"
                    min="1"
                    max="100"
                    required
                  />
                </div>
              </div>

              {scheduleType === "weekly" ? (
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-2">Selecione os dias da semana para exibição</label>
                  <div className="flex flex-wrap gap-2">
                    {DAYS_NAMES.map((name, idx) => {
                      const isSelected = daysOfWeek.includes(idx);
                      return (
                        <button
                          type="button"
                          key={idx}
                          onClick={() => handleDayToggle(idx)}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                            isSelected
                              ? "bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-950/40"
                              : "bg-slate-950 border-slate-800 hover:border-slate-800 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Data Específica do Evento</label>
                  <input
                    type="date"
                    value={specificDate}
                    onChange={(e) => setSpecificDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-100 focus:outline-none focus:border-indigo-500 font-mono"
                    required
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Horário de Início (HH:MM)</label>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2  px-3 text-xs text-slate-100 font-bold focus:outline-none focus:border-indigo-500 font-mono"
                    required
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Horário limite de Término (Opcional)</label>
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-slate-100 focus:outline-none focus:border-indigo-500 font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end space-x-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setShowFormModal(false);
                    resetForm();
                  }}
                  className="bg-transparent hover:bg-slate-800 text-slate-400 font-semibold px-4 py-2 rounded-lg text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="bg-indigo-600 hover:bg-indigo-600 text-slate-100 font-semibold px-5 py-2 rounded-lg text-xs"
                >
                  Salvar Diretriz
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SUB-FOLDER PICKER MODAL */}
      {showFolderPicker && (
        <div className="fixed inset-0 z-55 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 w-full max-w-lg shadow-2xl space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-2">
              <span className="text-xs font-bold text-white uppercase tracking-wider font-mono">Selecionador de Pastas Virtuais</span>
              <button onClick={() => setShowFolderPicker(false)} className="text-slate-400 hover:text-white font-bold text-sm">✕</button>
            </div>

            <div className="p-2.5 bg-slate-950/80 rounded-lg border border-slate-855 text-[10px] font-mono text-indigo-400 truncate">
              Pasta Atual: <span className="text-white">{pickerCurrentPath || "Raiz (/)"}</span>
            </div>

            {pickerLoading ? (
              <div className="flex justify-center items-center py-10 gap-2">
                <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
                <span className="text-slate-400 text-xs font-mono">Buscando pastas...</span>
              </div>
            ) : (
              <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                {pickerCurrentPath && pickerCurrentPath !== "/" && (
                  <button
                    onClick={() => {
                      const parts = pickerCurrentPath.split("/").filter(Boolean);
                      parts.pop();
                      const parent = "/" + parts.join("/");
                      handleOpenFolderPicker(parent);
                    }}
                    className="w-full text-left p-2 hover:bg-slate-800/60 font-semibold text-slate-400 hover:text-slate-200 text-xs flex items-center gap-2 rounded border border-slate-800"
                  >
                    <span>↩ Voltar para diretório pai</span>
                  </button>
                )}

                {pickerSubfolders.length === 0 ? (
                  <p className="text-xs text-slate-500 italic py-4">Nenhuma subpasta neste nível.</p>
                ) : (
                  pickerSubfolders.map((f, i) => (
                    <div key={i} className="flex justify-between items-center bg-slate-950/40 p-2.5 hover:bg-slate-950 border border-slate-800 hover:border-slate-800 rounded-lg transition">
                      <button
                        type="button"
                        onClick={() => handleOpenFolderPicker(f.path)}
                        className="flex-1 text-left flex items-center space-x-2 text-xs text-slate-200 hover:text-indigo-400 truncate font-semibold"
                      >
                        <Folder className="w-4 h-4 text-amber-500 shrink-0 fill-amber-500/10" />
                        <span className="truncate">{f.name}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => selectFolderFromPicker(f.path)}
                        className="bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-400 hover:text-indigo-300 font-semibold text-[10px] px-2.5 py-1.5 rounded transition tracking-wider uppercase font-mono"
                      >
                        Confirmar
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="flex justify-between items-center pt-2 border-t border-slate-800 text-[10px] font-mono text-slate-500">
              <span>Selecione a pasta destino e clique em "Confirmar"</span>
              <button
                type="button"
                onClick={() => selectFolderFromPicker(pickerCurrentPath)}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-lg text-xs"
              >
                Escolher Esta Pasta Atual
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
