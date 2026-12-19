/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from "react";
import { 
  Tv, Folder, FolderOpen, Shuffle, ListOrdered, UploadCloud, 
  RotateCw, Plus, Trash2, Edit2, Play, CheckCircle2, 
  AlertTriangle, ListPlus, Loader2, Save, X, PlayCircle, Scissors, Sparkles
} from "lucide-react";
import { Series, SeriesEpisode } from "../types.js";
import EpisodeBreaksEditor from "./EpisodeBreaksEditor.js";

interface SeriesManagerProps {
  onRefresh: () => void;
}

export default function SeriesManager({ onRefresh }: SeriesManagerProps) {
  const [seriesList, setSeriesList] = useState<Series[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  
  // Selection
  const [selectedSeries, setSelectedSeries] = useState<Series | null>(null);

  // Form states
  const [newTitle, setNewTitle] = useState("");
  const [newMode, setNewMode] = useState<"shuffled" | "sequential">("sequential");
  const [newTmdbId, setNewTmdbId] = useState("");
  const [newBackdropUrl, setNewBackdropUrl] = useState("");

  // Episode Edit states
  const [editingEpId, setEditingEpId] = useState<string | null>(null);
  const [editEpTitle, setEditEpTitle] = useState("");
  const [editEpDuration, setEditEpDuration] = useState("");
  const [editingEpMarkers, setEditingEpMarkers] = useState<SeriesEpisode | null>(null);

  // Series Edit details
  const [editingSeriesMetadata, setEditingSeriesMetadata] = useState(false);
  const [editSeriesTitle, setEditSeriesTitle] = useState("");
  const [editSeriesMode, setEditSeriesMode] = useState<"shuffled" | "sequential">("sequential");
  const [editSeriesNextIndex, setEditSeriesNextIndex] = useState("0");
  const [editSeriesTmdbId, setEditSeriesTmdbId] = useState("");
  const [editSeriesBackdropUrl, setEditSeriesBackdropUrl] = useState("");
  const [editSeriesFolderPath, setEditSeriesFolderPath] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  // Estados para vinculação de episódios locais do disco
  const [manualEpTitle, setManualEpTitle] = useState("");
  const [manualEpUrl, setManualEpUrl] = useState("");
  const [manualEpDuration, setManualEpDuration] = useState("20:00");
  const [linkingManualEp, setLinkingManualEp] = useState(false);

  const handleLinkManualEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSeries) return;
    if (!manualEpTitle.trim() || !manualEpUrl.trim()) {
      alert("Por favor, preencha o Título e o Caminho/URL do arquivo!");
      return;
    }

    let seconds = 1200; // 20 min default
    if (manualEpDuration.includes(":")) {
      const parts = manualEpDuration.trim().split(":");
      if (parts.length === 2) {
        const m = parseInt(parts[0], 10);
        const s = parseInt(parts[1], 10);
        if (!isNaN(m) && !isNaN(s)) seconds = m * 60 + s;
      } else if (parts.length === 3) {
        const h = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const s = parseInt(parts[2], 10);
        if (!isNaN(h) && !isNaN(m) && !isNaN(s)) seconds = h * 3600 + m * 60 + s;
      }
    } else {
      const parsed = parseInt(manualEpDuration, 10);
      if (!isNaN(parsed)) seconds = parsed;
    }

    setLinkingManualEp(true);
    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/episodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: manualEpTitle.trim(),
          url: manualEpUrl.trim(),
          duration: seconds
        })
      });

      if (res.ok) {
        const data = await res.json();
        setSelectedSeries(data.series);
        if (onRefresh) onRefresh();
        
        // Refresh local series list as well
        setSeriesList(prev => prev.map(s => s.id === selectedSeries.id ? data.series : s));

        setManualEpTitle("");
        setManualEpUrl("");
        setManualEpDuration("20:00");
        alert("Sucesso: Vídeo do disco vinculado!");
      } else {
        const err = await res.json().catch(() => ({ error: "Erro na resposta do servidor." }));
        alert("Erro: " + (err.error || "Não foi possível vincular o episódio."));
      }
    } catch (err: any) {
      alert("Falha de conexão: " + err.message);
    } finally {
      setLinkingManualEp(false);
    }
  };

  useEffect(() => {
    fetchSeries();
  }, []);

  const fetchSeries = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/series");
      if (res.ok) {
        const data = await res.json();
        setSeriesList(data);
        
        // Update selection reference with latest sync
        if (selectedSeries) {
          const updated = data.find((s: Series) => s.id === selectedSeries.id);
          if (updated) {
            setSelectedSeries(updated);
          }
        }
      }
    } catch (e) {
      console.error("Error fetching series", e);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateSeries = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    setActionLoading("create");
    try {
      const res = await fetch("/api/series", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          title: newTitle, 
          mode: newMode,
          tmdbId: newTmdbId,
          backdropUrl: newBackdropUrl
        })
      });

      if (res.ok) {
        setNewTitle("");
        setNewTmdbId("");
        setNewBackdropUrl("");
        await fetchSeries();
      } else {
        const err = await res.json();
        alert(`Erro: ${err.error || "Não foi possível criar a série."}`);
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleUpdateSeriesMetadata = async () => {
    if (!selectedSeries) return;
    setActionLoading("update-metadata");

    try {
      const res = await fetch(`/api/series/${selectedSeries.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editSeriesTitle,
          mode: editSeriesMode,
          nextEpisodeIndex: Number(editSeriesNextIndex) || 0,
          tmdbId: editSeriesTmdbId,
          backdropUrl: editSeriesBackdropUrl,
          folderPath: editSeriesFolderPath || undefined
        })
      });

      if (res.ok) {
        setEditingSeriesMetadata(false);
        await fetchSeries();
      } else {
        const err = await res.json();
        alert(`Erro: ${err.error || "Erro ao atualizar metadados"}`);
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleDeleteSeries = async (id: string) => {
    if (!confirm("Tem certeza que deseja apagar esta série? Os episódios continuarão na pasta mas o registro será removido do gerenciador.")) return;

    setActionLoading(`delete-${id}`);
    try {
      const res = await fetch(`/api/series/${id}`, { method: "DELETE" });
      if (res.ok) {
        if (selectedSeries?.id === id) {
          setSelectedSeries(null);
        }
        await fetchSeries();
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleScanFolder = async () => {
    if (!selectedSeries) return;
    setActionLoading("scan");

    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/scan`, { method: "POST" });
      if (res.ok) {
        const result = await res.json();
        alert(`Escaneamento realizado!\r\nTotal de vídeos encontrados: ${result.scannedCount}\r\nNovos carregados automaticamente: ${result.addedCount}`);
        await fetchSeries();
      } else {
        const err = await res.json();
        alert(`Erro: ${err.error}`);
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleAddAllToLibrary = async () => {
    if (!selectedSeries) return;
    setActionLoading("add-library");

    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/add-to-library`, { method: "POST" });
      if (res.ok) {
        const result = await res.json();
        alert(`Registrados: ${result.addedCount} novos episódios como Mídia de Playout Geral na biblioteca de conteúdos!`);
        onRefresh(); // Refresh general content lists in parent app
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleUploadEpisode = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedSeries || !e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];

    const formData = new FormData();
    formData.append("mediaFile", file);

    setUploadFeedback("Fazendo upload e processando...");
    setUploadProgress(0);

    try {
      // Direct raw XML HTTP Request to count percentage easily
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/series/${selectedSeries.id}/upload`, true);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          const percent = Math.round((event.loaded / event.total) * 100);
          setUploadProgress(percent);
        }
      };

      xhr.onload = async () => {
        if (xhr.status === 201 || xhr.status === 200) {
          setUploadFeedback("Upload concluído com sucesso e arquivo salvo na pasta!");
          setUploadProgress(100);
          if (fileInputRef.current) fileInputRef.current.value = "";
          await fetchSeries();
        } else {
          setUploadFeedback(`Erro no servidor: Código ${xhr.status}`);
        }
        setTimeout(() => {
          setUploadFeedback(null);
          setUploadProgress(null);
        }, 4000);
      };

      xhr.onerror = () => {
        setUploadFeedback("Falha na rede durante o envio.");
        setUploadProgress(null);
      };

      xhr.send(formData);

    } catch (err: any) {
      setUploadFeedback(`Erro: ${err.message}`);
      setUploadProgress(null);
    }
  };

  const handleStartEditEpisode = (ep: SeriesEpisode) => {
    setEditingEpId(ep.id);
    setEditEpTitle(ep.title);
    setEditEpDuration(String(ep.duration));
  };

  const handleSaveEpisode = async (epId: string) => {
    if (!selectedSeries) return;
    setActionLoading(`save-ep-${epId}`);

    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/episodes/${epId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editEpTitle,
          duration: Number(editEpDuration) || 1200
        })
      });

      if (res.ok) {
        setEditingEpId(null);
        await fetchSeries();
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveSuccess = (updatedSeries: Series) => {
    setSelectedSeries(updatedSeries);
    fetchSeries();
    if (editingEpMarkers) {
      const freshEp = updatedSeries.episodes.find(e => e.id === editingEpMarkers.id);
      if (freshEp) {
        setEditingEpMarkers(freshEp);
      } else {
        setEditingEpMarkers(null);
      }
    }
    onRefresh();
  };

  const handleBatchDetectFfmpeg = async () => {
    if (!selectedSeries) return;
    setActionLoading("batch-detect");
    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/batch-detect-episodes`, {
        method: "POST"
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Falha na varredura em lote");
      }
      if (data.series) {
        setSelectedSeries(data.series);
        await fetchSeries();
      }
      alert(data.message || "Varredura FFmpeg concluída com sucesso!");
    } catch (err: any) {
      alert("Erro na varredura FFmpeg da série: " + err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleDeleteEpisode = async (epId: string) => {
    if (!selectedSeries || !confirm("Tem certeza que deseja apagar física e logicamente este episódio da série?")) return;
    setActionLoading(`delete-ep-${epId}`);

    try {
      const res = await fetch(`/api/series/${selectedSeries.id}/episodes/${epId}`, {
        method: "DELETE"
      });

      if (res.ok) {
        await fetchSeries();
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  // Add the entire dynamic series show to the playout scheduler
  const handleScheduleShow = async (seriesId: string) => {
    setActionLoading(`schedule-${seriesId}`);
    try {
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
        alert("Sucesso! Bloco Dinâmico da Série adicionado ao final da Grade de Programações.");
        onRefresh();
      } else {
        const err = await res.json();
        alert(`Erro: ${err.error}`);
      }
    } catch (err: any) {
      alert(`Erro: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const formatDuration = (secs: number) => {
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const remain = secs % 60;
    return `${hrs > 0 ? hrs + "h " : ""}${mins}m ${remain}s`;
  };

  return (
    <div className="space-y-6" id="series-manager-root">
      
      {/* Intro Header */}
      <div className="bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-xl p-5 shadow-lg flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Tv className="w-5 h-5 text-indigo-400" />
            <h2 className="text-base font-extrabold tracking-tight text-white font-sans">
              GERENCIAMENTO DE SÉRIES E SHOWS LINEARES
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
            Crie pastas virtuais/físicas e agrupe episódios automaticamente. Configure séries para serem exibidas em ordem contínua sequencial <strong>(ex: Supernatural)</strong> ou em formato de grade embaralhada <strong>(ex: Chaves, Os Simpsons)</strong>. Insira um bloco dinâmico na grade para playout 100% automatizado!
          </p>
        </div>
        <button 
          onClick={fetchSeries}
          className="shrink-0 bg-slate-800 hover:bg-slate-755 text-slate-300 hover:text-white px-4 py-1.5 rounded-lg border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" /> Atualizar Tudo
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* ESQUERDA: LISTAGEM E CRIAÇÃO */}
        <div className="lg:col-span-5 space-y-6">
          
          {/* Card: Nova Série */}
          <div className="bg-slate-900/40 backdrop-blur-sm border border-slate-800/80 rounded-xl p-5 shadow space-y-4">
            <h3 className="text-xs font-extrabold tracking-wider uppercase text-indigo-400 font-mono flex items-center gap-2">
              <Plus className="w-4 h-4" /> CRIAR NOVA PASTA DE SÉRIE
            </h3>

            <form onSubmit={handleCreateSeries} className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-[10px] uppercase font-bold text-slate-400 font-mono">Nome do Show / Série</label>
                <input 
                  type="text"
                  placeholder="Ex: Todo Mundo Odeia o Chris, Chaves, etc."
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded p-2.5 text-xs text-white focus:ring-1 focus:ring-indigo-500 transition-all font-sans"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] uppercase font-bold text-slate-400 font-mono">Variável de Exibição (Comportamento na Grade)</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewMode("sequential")}
                    className={`p-3 rounded-lg border text-left flex flex-col gap-1 transition-all ${
                      newMode === "sequential"
                        ? "bg-indigo-600/15 border-indigo-500 text-indigo-300"
                        : "bg-slate-950 border-slate-800 hover:border-slate-700 text-slate-400"
                    }`}
                  >
                    <span className="text-xs font-bold font-sans flex items-center gap-1">
                      <ListOrdered className="w-3.5 h-3.5" /> Em Ordem (Sequencial)
                    </span>
                    <span className="text-[8.5px] leading-tight text-slate-500">
                      Supernatural. Segue a ordem de episódios S01E01, E02 e salva o índice do último que passou.
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewMode("shuffled")}
                    className={`p-3 rounded-lg border text-left flex flex-col gap-1 transition-all ${
                      newMode === "shuffled"
                        ? "bg-indigo-600/15 border-indigo-500 text-indigo-300"
                        : "bg-slate-950 border-slate-800 hover:border-slate-700 text-slate-400"
                    }`}
                  >
                    <span className="text-xs font-bold font-sans flex items-center gap-1">
                      <Shuffle className="w-3.5 h-3.5" /> Embaralhado (Aleatório)
                    </span>
                    <span className="text-[8.5px] leading-tight text-slate-500">
                      Chaves, Os Simpsons, etc. Sorteia episódios sem ordem lógica e sem repetir de imediato.
                    </span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5Fixed">
                  <label className="text-[10px] uppercase font-bold text-slate-400 font-mono">Ref TMDB ID (Opcional)</label>
                  <input 
                    type="text"
                    placeholder="Ex: 1402"
                    value={newTmdbId}
                    onChange={(e) => setNewTmdbId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded p-2 px-3 text-xs text-white focus:ring-1 focus:ring-indigo-500 transition-all font-mono"
                  />
                </div>

                <div className="space-y-1.5Fixed">
                  <label className="text-[10px] uppercase font-bold text-slate-400 font-mono font-semibold">Capa Backdrop (URL)</label>
                  <input 
                    type="url"
                    placeholder="https://..."
                    value={newBackdropUrl}
                    onChange={(e) => setNewBackdropUrl(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded p-2 px-3 text-xs text-white focus:ring-1 focus:ring-indigo-500 transition-all font-mono"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={actionLoading === "create" || !newTitle.trim()}
                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-2.5 px-4 rounded-lg flex items-center justify-center gap-1.5 transition active:scale-95 disabled:opacity-50 select-none cursor-pointer"
              >
                {actionLoading === "create" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Folder className="w-3.5 h-3.5" />
                )}
                CRIAR E REGISTRAR SÉRIE
              </button>
            </form>
          </div>

          {/* Card: Lista de Pastas */}
          <div className="bg-slate-900/40 backdrop-blur-sm border border-slate-800/80 rounded-xl p-5 shadow space-y-3">
            <h3 className="text-xs font-extrabold tracking-wider uppercase text-indigo-400 font-mono">
              PASTAS DE SÉRIES ATIVAS ({seriesList.length})
            </h3>

            {seriesList.length === 0 ? (
              <div className="bg-slate-950/70 py-10 rounded-lg text-center border border-slate-800">
                <FolderOpen className="w-8 h-8 text-slate-600 mx-auto opacity-70 mb-2" />
                <p className="text-xs text-slate-500 italic">Nenhuma série cadastrada. Crie uma acima para começar.</p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {seriesList.sort((a,b)=>b.createdAt - a.createdAt).map((ser) => {
                  const isSelected = selectedSeries?.id === ser.id;
                  return (
                    <div 
                      key={ser.id}
                      className={`p-3 rounded-lg border transition duration-150 relative group cursor-pointer ${
                        isSelected 
                          ? "bg-slate-900 border-indigo-500 shadow-md" 
                          : "bg-slate-950/80 border-slate-800 hover:bg-slate-900/50 hover:border-slate-800"
                      }`}
                      onClick={() => {
                        setSelectedSeries(ser);
                        setEditingSeriesMetadata(false);
                      }}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0">
                          <p className="font-sans font-bold text-[13px] text-slate-100 leading-snug truncate">
                            {ser.title}
                          </p>
                          <p className="text-[10px] font-mono text-slate-500 mt-1 flex items-center gap-1 flex-wrap">
                            <span className="bg-slate-900 border border-slate-800 px-1 py-0.5 rounded text-indigo-400 text-[9px] font-bold">
                              {ser.mode === "shuffled" ? "EMBARALHADO" : "SEQUENCIAL"}
                            </span>
                            <span>📁 uploads/series/{ser.folderName}</span>
                          </p>
                        </div>
                        <div className="shrink-0 flex items-center gap-1">
                          <button
                            title="Deletar Série"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSeries(ser.id);
                            }}
                            className="p-1 px-1.5 rounded hover:bg-red-950/40 text-slate-500 hover:text-red-400 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-2.5 pt-2 border-t border-slate-900 flex justify-between items-center text-[10px]">
                        <span className="text-slate-400 font-sans">
                          📺 <strong>{ser.episodes?.length || 0}</strong> episódios
                        </span>

                        <div className="flex gap-1.5 items-center">
                          {ser.episodes && ser.episodes.length > 0 && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleScheduleShow(ser.id);
                              }}
                              className="text-[9px] font-sans font-bold bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-900 px-2 py-0.5 rounded transition"
                              title="Inserir Bloco desta Série na Grade de Programação"
                            >
                              + Agendar na Grade 📺
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* DIREITA: DETALHAR SELEÇÃO */}
        <div className="lg:col-span-7">
          {selectedSeries ? (
            <div className="bg-slate-900/40 backdrop-blur-sm border border-slate-800 rounded-xl p-5 shadow space-y-6">
              
              {/* Card Title Header */}
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between border-b border-slate-800 pb-4 gap-4">
                <div className="space-y-1">
                  <span className="text-[9px] bg-indigo-500/10 text-indigo-400 font-mono font-bold border border-indigo-500/20 px-2 py-0.5 rounded-full uppercase tracking-wider select-none">
                    Diretório de Conteúdo Operacional
                  </span>
                  
                  {editingSeriesMetadata ? (
                    <div className="space-y-2.5 pt-1.5">
                      <input 
                        type="text"
                        value={editSeriesTitle}
                        onChange={(e) => setEditSeriesTitle(e.target.value)}
                        className="bg-slate-950 border border-slate-800 p-1.5 px-2.5 text-xs text-white rounded font-sans leading-none focus:outline-none w-full"
                      />
                      <div className="grid grid-cols-2 gap-2 mt-1">
                        <input 
                          type="text"
                          placeholder="TMDB ID"
                          value={editSeriesTmdbId}
                          onChange={(e) => setEditSeriesTmdbId(e.target.value)}
                          className="bg-slate-950 border border-slate-800 p-1.5 px-2 text-[10px] text-white rounded font-mono focus:outline-none placeholder-slate-600"
                        />
                        <input 
                          type="url"
                          placeholder="Backdrop URL"
                          value={editSeriesBackdropUrl}
                          onChange={(e) => setEditSeriesBackdropUrl(e.target.value)}
                          className="bg-slate-950 border border-slate-800 p-1.5 px-2 text-[10px] text-white rounded font-mono focus:outline-none placeholder-slate-600"
                        />
                      </div>
                      <input 
                        type="text"
                        placeholder="Caminho Físico Personalizado (Opcional, ex: data/realdebrid/show_xyz)"
                        value={editSeriesFolderPath}
                        onChange={(e) => setEditSeriesFolderPath(e.target.value)}
                        className="bg-slate-950 border border-slate-800 p-1.5 px-2.5 text-[10px] text-white rounded font-mono focus:outline-none w-full placeholder-slate-600"
                        title="Caso queira vincular esta série a uma pasta customizada no disco"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={editSeriesMode}
                          onChange={(e) => setEditSeriesMode(e.target.value as any)}
                          className="bg-slate-950 border border-slate-800 text-xs text-slate-300 p-1 px-1.5 rounded"
                        >
                          <option value="sequential">Em Ordem (Sequencial)</option>
                          <option value="shuffled">Embaralhado (Misto)</option>
                        </select>
                        {editSeriesMode === "sequential" && (
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-slate-500 font-mono">Próximo Ep:</span>
                            <input 
                              type="number"
                              min="0"
                              value={editSeriesNextIndex}
                              onChange={(e) => setEditSeriesNextIndex(e.target.value)}
                              className="bg-slate-950 border border-slate-800 text-[10px] text-white p-1 w-14 rounded text-center"
                            />
                          </div>
                        )}
                        <button
                          onClick={handleUpdateSeriesMetadata}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold p-1 px-2.5 rounded text-[10px]"
                        >
                          Salvar
                        </button>
                        <button
                          onClick={() => setEditingSeriesMetadata(false)}
                          className="bg-slate-800 hover:bg-slate-700 text-slate-300 p-1 px-2.5 rounded text-[10px]"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      {selectedSeries.backdropUrl && (
                        <div className="shrink-0 relative">
                          <img 
                            src={selectedSeries.backdropUrl} 
                            alt="Capa de Série" 
                            referrerPolicy="no-referrer"
                            className="w-16 h-10 object-cover rounded-md border border-slate-800 shadow-md"
                          />
                        </div>
                      )}
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-base font-extrabold text-white font-sans">{selectedSeries.title}</h3>
                          <button
                            onClick={() => {
                              setEditSeriesTitle(selectedSeries.title);
                              setEditSeriesMode(selectedSeries.mode);
                              setEditSeriesNextIndex(String(selectedSeries.nextEpisodeIndex || 0));
                              setEditSeriesTmdbId(selectedSeries.tmdbId || "");
                              setEditSeriesBackdropUrl(selectedSeries.backdropUrl || "");
                              setEditSeriesFolderPath(selectedSeries.folderPath || "");
                              setEditingSeriesMetadata(true);
                            }}
                            className="text-slate-500 hover:text-indigo-400 p-1 rounded"
                            title="Modificar Configuração da Série"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {selectedSeries.tmdbId && (
                          <div className="text-[9.5px] font-mono text-indigo-400 font-bold mt-0.5">
                            🎬 ID TMDB: <span className="font-extrabold text-indigo-300">{selectedSeries.tmdbId}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <p className="text-[10.5px] font-mono text-slate-500 flex items-center gap-1 pt-0.5">
                    📁 Caminho Físico: <code className="text-indigo-400 font-bold">{selectedSeries.folderPath || `data/uploads/series/${selectedSeries.folderName}`}</code>
                  </p>
                </div>

                {/* Operations */}
                <div className="flex flex-wrap gap-2 shrink-0">
                  <button
                    onClick={handleScanFolder}
                    disabled={actionLoading === "scan"}
                    className="bg-slate-800 hover:bg-slate-700 hover:text-white border border-slate-700 text-slate-300 px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 select-none active:scale-95 transition disabled:opacity-50 cursor-pointer"
                    title="Varre a pasta física por novos vídeos que você colocou via FTP, SFTP ou rede interna"
                  >
                    {actionLoading === "scan" ? <Loader2 className="w-3 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />}
                    Varrer Pasta Física 📁
                  </button>

                  <button
                    onClick={handleBatchDetectFfmpeg}
                    disabled={actionLoading === "batch-detect" || !selectedSeries.episodes || selectedSeries.episodes.length === 0}
                    className="bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-700 text-indigo-300 px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 select-none active:scale-95 transition disabled:opacity-50 cursor-pointer"
                    title="Varre episódios com o FFmpeg reestruturado para identificar vinheta de abertura e créditos de encerramento automaticamente"
                  >
                    {actionLoading === "batch-detect" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-indigo-400" />}
                    Auto-Detectar Vinhetas FFmpeg ⚡
                  </button>

                  <button
                    onClick={handleAddAllToLibrary}
                    title="Registra em lote todos estes episódios na Biblioteca de Vídeos Playout Geral para que você possa agendá-los individualmente"
                    disabled={actionLoading === "add-library" || !selectedSeries.episodes || selectedSeries.episodes.length === 0}
                    className="bg-violet-950/80 hover:bg-violet-900 border border-violet-800 text-violet-300 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 select-none active:scale-95 transition disabled:opacity-50 cursor-pointer text-center"
                  >
                    Exportar p/ Biblioteca Geral 📦
                  </button>
                </div>
              </div>

              {/* ADICIONAR EPISÓDIOS SECTIONS */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* VINCULACAO MANUAL DIRECT DISK (RECOMENDADO - ECONOMIZA ESPACO) */}
                <div className="bg-slate-950/65 rounded-xl border border-slate-800/70 p-4 space-y-3">
                  <div className="flex justify-between items-center border-b border-slate-900 pb-2">
                    <h4 className="text-[10px] uppercase font-bold tracking-wider font-mono text-emerald-400">
                      🔗 VINCULAR DO DISCO (RECOMENDADO - 0MB USO)
                    </h4>
                    <span className="text-[9px] text-slate-500 font-mono uppercase">SEM COPIAR</span>
                  </div>
                  
                  <p className="text-[10px] text-slate-400 leading-normal">
                    Adicione os episódios informando o caminho físico deles no disco do playout. Evita downloads duplicados e economiza seu espaço!
                  </p>

                  <form onSubmit={handleLinkManualEpisode} className="space-y-2.5">
                    <div>
                      <label className="block text-[9px] font-mono text-slate-500 uppercase tracking-wider mb-1">Título do Episódio</label>
                      <input 
                        type="text"
                        placeholder="Ex: Chaves - O Filme"
                        value={manualEpTitle}
                        onChange={(e) => setManualEpTitle(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 text-xs text-white p-2 rounded focus:outline-none font-sans"
                      />
                    </div>

                    <div>
                      <label className="block text-[9px] font-mono text-slate-500 uppercase tracking-wider mb-1">Caminho Absoluto do Vídeo no Disco</label>
                      <input 
                        type="text"
                        placeholder="Ex: C:\Videos\Chaves\filme.mp4"
                        value={manualEpUrl}
                        onChange={(e) => setManualEpUrl(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 text-xs text-emerald-300 font-mono p-2 rounded focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[9px] font-mono text-slate-500 uppercase tracking-wider mb-1">Duração (MM:SS ou s)</label>
                        <input 
                          type="text"
                          placeholder="Ex: 20:00"
                          value={manualEpDuration}
                          onChange={(e) => setManualEpDuration(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 text-xs text-white p-2 rounded focus:outline-none font-mono"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          type="submit"
                          disabled={linkingManualEp}
                          className="w-full bg-emerald-700 hover:bg-emerald-600 active:bg-emerald-800 text-white font-bold text-xs p-2 rounded transition cursor-pointer select-none font-sans"
                        >
                          {linkingManualEp ? "Vinculando..." : "Vincular Vídeo"}
                        </button>
                      </div>
                    </div>
                  </form>
                </div>

                {/* UPLOAD ZONE */}
                <div className="bg-slate-950/65 rounded-xl border border-slate-800/70 p-4 space-y-3">
                  <div className="flex justify-between items-center border-b border-slate-900 pb-2">
                    <h4 className="text-[10px] uppercase font-bold tracking-wider font-mono text-slate-400">
                      ☁️ UPAR VÍDEO (FAZ CÓPIA FÍSICA)
                    </h4>
                    <span className="text-[9px] text-slate-500 font-mono uppercase">COPIA ARQUIVO</span>
                  </div>

                  <p className="text-[10px] text-slate-500 leading-normal">
                    Fazer upload enviará o arquivo físico do seu navegador para a pasta de uploads do playout, duplicando o tamanho do arquivo em disco.
                  </p>
                  
                  <div className="flex flex-col items-center justify-center border border-dashed border-slate-800 hover:border-slate-700 rounded-lg py-4 px-3 bg-slate-950/80 transition-all text-center relative">
                    <UploadCloud className="w-6 h-6 text-indigo-500/80 animate-bounce mb-1" />
                    
                    <input 
                      type="file" 
                      accept="video/*"
                      ref={fileInputRef}
                      onChange={handleUploadEpisode}
                      className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                    />
                    <button className="bg-indigo-950 hover:bg-indigo-900 border border-indigo-900 hover:border-indigo-700 text-indigo-300 font-bold text-[10px] py-1.5 px-3 rounded select-none font-sans">
                      SELECIONAR ARQUIVO DE VÍDEO
                    </button>
                  </div>

                  {/* Feedback line */}
                  {uploadFeedback && (
                    <div className="text-[11px] font-mono text-indigo-400 bg-indigo-950/30 border border-indigo-900/30 p-2 rounded text-center">
                      {uploadFeedback}
                      {uploadProgress !== null && (
                        <div className="w-full bg-slate-900 h-1.5 rounded overflow-hidden mt-1.5 border border-slate-800">
                          <div className="bg-indigo-500 h-full transition-all" style={{ width: `${uploadProgress}%` }} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* SUB-EDITOR ZONE (EPISODE MARKERS) */}
              {editingEpMarkers && (
                <div className="relative border-2 border-indigo-500/30 rounded-xl bg-slate-950/20 p-1">
                  <EpisodeBreaksEditor
                    series={selectedSeries}
                    episode={editingEpMarkers}
                    onClose={() => setEditingEpMarkers(null)}
                    onSaveSuccess={handleSaveSuccess}
                  />
                </div>
              )}

              {/* LIST OF EPISODES */}
              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <h4 className="text-[10px] uppercase font-bold tracking-wider font-mono text-indigo-400">
                    EPISÓDIOS DA SÉRIE ({selectedSeries.episodes?.length || 0})
                  </h4>
                  
                  {selectedSeries.mode === "sequential" && (
                    <span className="text-[9.5px] font-mono font-bold bg-slate-950 text-indigo-300 border border-indigo-900/40 p-1 px-2.5 rounded">
                      EPISÓDIO ATUAL: <strong className="text-white font-mono font-extrabold">{selectedSeries.nextEpisodeIndex || 0}</strong> / {(selectedSeries.episodes?.length || 0) > 0 ? selectedSeries.episodes[selectedSeries.nextEpisodeIndex % selectedSeries.episodes.length]?.title || "N/A" : "Vazio"}
                    </span>
                  )}
                </div>

                {(!selectedSeries.episodes || selectedSeries.episodes.length === 0) ? (
                  <div className="bg-slate-950/50 p-8 rounded-lg text-center border border-slate-800 italic text-[11px] text-slate-500 space-y-2">
                    <p>Nenhum episódio registrado nesta pasta.</p>
                    <p className="text-[10px] text-slate-600 not-italic">Envie arquivos pelo painel de upload acima ou execute uma varredura se já existirem arquivos.</p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                    {selectedSeries.episodes.map((ep, idx) => {
                      const isNextToPlay = selectedSeries.mode === "sequential" && (selectedSeries.nextEpisodeIndex % selectedSeries.episodes.length) === idx;
                      const isEditing = editingEpId === ep.id;

                      return (
                        <div 
                          key={ep.id} 
                          className={`p-3 rounded-lg border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition ${
                            isNextToPlay 
                              ? "bg-indigo-950/45 border-indigo-500/50" 
                              : "bg-slate-950/70 border-slate-800 hover:bg-slate-950"
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            {isEditing ? (
                              <div className="space-y-2">
                                <span className="text-[9px] text-slate-500 uppercase font-bold font-mono block">Editando Título</span>
                                <input 
                                  type="text" 
                                  value={editEpTitle}
                                  onChange={(e) => setEditEpTitle(e.target.value)}
                                  className="w-full bg-slate-900 border border-slate-800 p-1 px-2 text-xs text-white rounded focus:outline-none"
                                />
                                <div className="flex items-center gap-2">
                                  <div className="flex items-center gap-1">
                                    <span className="text-[10px] text-slate-400 font-mono">Duração (sec):</span>
                                    <input 
                                      type="number" 
                                      value={editEpDuration}
                                      onChange={(e) => setEditEpDuration(e.target.value)}
                                      className="bg-slate-900 border border-slate-800 text-[10px] text-white p-1 w-20 rounded text-center focus:outline-none"
                                    />
                                  </div>
                                  <button
                                    onClick={() => handleSaveEpisode(ep.id)}
                                    className="bg-emerald-600 text-white font-bold text-[9.5px] p-1 px-2.5 rounded transition"
                                  >
                                    Salvar
                                  </button>
                                  <button
                                    onClick={() => setEditingEpId(null)}
                                    className="bg-slate-800 text-slate-300 font-bold text-[9.5px] p-1 px-2.5 rounded transition"
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div>
                                <p className="text-[12.5px] font-sans font-bold text-slate-200 truncate">
                                  {idx + 1}. {ep.title}
                                </p>
                                <p className="text-[10px] text-slate-500 font-mono truncate pt-0.5">
                                  🎬 {ep.filename} • URL: <code className="text-[9.5px] text-slate-500">{ep.url}</code>
                                </p>
                              </div>
                            )}
                          </div>

                          {!isEditing && (
                            <div className="flex items-center gap-3 shrink-0 self-end sm:self-center">
                              <span className="text-xs font-mono bg-slate-900/80 border border-slate-800 px-2 py-0.5 rounded text-slate-400 font-semibold flex items-center gap-1.5 select-none hover:border-slate-800">
                                🕒 {formatDuration(ep.duration || 1200)}
                              </span>

                              <div className="flex gap-1">
                                <button
                                  onClick={() => setEditingEpMarkers(ep)}
                                  className={`p-1 px-1.5 rounded border transition ${
                                    editingEpMarkers?.id === ep.id
                                      ? "bg-indigo-600 text-white border-indigo-700 font-bold shadow"
                                      : "bg-slate-900 border-slate-800 text-indigo-400 hover:text-indigo-300 hover:bg-slate-800"
                                  }`}
                                  title="Marcar comercial de abertura/créditos (Smart Identificar)"
                                >
                                  <Scissors className="w-3 h-3" />
                                </button>
                                <button
                                  onClick={() => handleStartEditEpisode(ep)}
                                  className="p-1 px-1.5 rounded bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800 transition"
                                  title="Editar informações do episódio"
                                >
                                  <Edit2 className="w-3 h-3" />
                                </button>
                                <button
                                  onClick={() => handleDeleteEpisode(ep.id)}
                                  className="p-1 px-1.5 rounded hover:bg-red-950/40 border border-transparent hover:border-red-900/40 text-slate-400 hover:text-red-400 transition"
                                  title="Deletar episódio permanentemente"
                                >
                                  <Trash2 className="w-3 h-3" />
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
            </div>
          ) : (
            <div className="bg-slate-900/20 border-2 border-dashed border-slate-800/80 rounded-xl py-24 text-center">
              <FolderOpen className="w-12 h-12 text-slate-700 mx-auto animate-pulse mb-3" />
              <h3 className="font-sans font-bold text-slate-400 text-sm uppercase tracking-wider">SELECIONE UMA SÉRIE</h3>
              <p className="text-xs text-slate-600 max-w-sm mx-auto mt-1 leading-normal">
                Escolha uma série/pasta no painel à esquerda para carregar episódios, alterar configurações de variáveis e gerenciar arquivos de exibição automática.
              </p>
            </div>
          )}
        </div>

      </div>

    </div>
  );
}
