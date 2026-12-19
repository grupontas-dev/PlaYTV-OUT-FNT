import React, { useState, useEffect } from "react";
import { Plus, Trash2, Folder, Sparkles, Film, Play, ListOrdered, Layers, Search, RefreshCw, Check, X, Edit, ChevronRight } from "lucide-react";
import { Playlist, Content, Series } from "../types.js";

interface PlaylistsManagerProps {
  onRefresh?: () => void;
}

export default function PlaylistsManager({ onRefresh }: PlaylistsManagerProps) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [contents, setContents] = useState<Content[]>([]);
  const [series, setSeries] = useState<Series[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Form states for creating/editing playlist
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState<string>("");
  const [priority, setPriority] = useState<number>(5);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);

  // Helpers for adding individual items or folders inside the form
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [newFolderPath, setNewFolderPath] = useState<string>("");

  // UI display state (which playlist is currently open for detailed inspection/management)
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);

  const fetchAllData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [plRes, contentsRes, seriesRes] = await Promise.all([
        fetch("/api/playlists"),
        fetch("/api/contents"),
        fetch("/api/series")
      ]);

      if (plRes.ok) setPlaylists(await plRes.json());
      if (contentsRes.ok) setContents(await contentsRes.json());
      if (seriesRes.ok) setSeries(await seriesRes.json());
    } catch (err: any) {
      setError("Erro ao se conectar com a API de playlists.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllData();
  }, []);

  const handleCreateOrUpdatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      alert("O nome da playlist é obrigatório.");
      return;
    }

    const payload = {
      name: name.trim(),
      priority: Number(priority) || 5,
      itemIds: selectedItems,
      folderPaths: selectedFolders
    };

    try {
      const url = isEditing ? `/api/playlists/${editingId}` : "/api/playlists";
      const method = isEditing ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        setName("");
        setPriority(5);
        setSelectedItems([]);
        setSelectedFolders([]);
        setIsEditing(false);
        setEditingId(null);
        fetchAllData();
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao salvar playlist.");
      }
    } catch (err) {
      alert("Erro ao salvar playlist.");
    }
  };

  const handleEditClick = (pl: Playlist) => {
    setIsEditing(true);
    setEditingId(pl.id);
    setName(pl.name);
    setPriority(pl.priority);
    setSelectedItems(pl.itemIds || []);
    setSelectedFolders(pl.folderPaths || []);
    setActivePlaylistId(null); // Close active view to focus on editor
  };

  const handleDeletePlaylist = async (id: string) => {
    if (!confirm("Tem certeza que deseja excluir esta playlist? As mídias continuarão no sistema.")) return;
    try {
      const res = await fetch(`/api/playlists/${id}`, { method: "DELETE" });
      if (res.ok) {
        if (activePlaylistId === id) setActivePlaylistId(null);
        fetchAllData();
        if (onRefresh) onRefresh();
      } else {
        alert("Erro ao excluir playlist.");
      }
    } catch (err) {
      alert("Erro ao excluir playlist.");
    }
  };

  const handleAddFolder = () => {
    let cleanPath = newFolderPath.trim();
    if (!cleanPath) return;
    if (!cleanPath.startsWith("/")) cleanPath = "/" + cleanPath;
    if (selectedFolders.includes(cleanPath)) {
      alert("Esta pasta já foi adicionada!");
      return;
    }
    setSelectedFolders([...selectedFolders, cleanPath]);
    setNewFolderPath("");
  };

  const handleRemoveFolder = (path: string) => {
    setSelectedFolders(selectedFolders.filter(f => f !== path));
  };

  const handleToggleItem = (itemId: string) => {
    if (selectedItems.includes(itemId)) {
      setSelectedItems(selectedItems.filter(id => id !== itemId));
    } else {
      setSelectedItems([...selectedItems, itemId]);
    }
  };

  const filteredContentsAndSeries = [
    ...contents.map(c => ({ id: c.id, title: c.title, type: "video", category: c.type })),
    ...series.map(s => ({ id: s.id, title: `${s.title} (Série / Show)`, type: "series", category: "SERIE" }))
  ].filter(item => item.title.toLowerCase().includes(searchQuery.toLowerCase()));

  const activePlaylist = playlists.find(p => p.id === activePlaylistId);

  return (
    <div className="space-y-6" id="playlists-manager-panel">
      
      {/* HEADER WIDGET */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between bg-[#111111] p-5 rounded-2xl border border-[#222222] gap-4">
        <div>
          <h2 className="text-base font-black uppercase tracking-wider text-slate-100 flex items-center gap-2">
            <ListOrdered className="w-5 h-5 text-[#FF004D]" />
            Gerenciador de Playlists Estáticas & Temáticas
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Crie playlists customizadas e defina prioridades. Integre com o Gemini AI para auto-montar sua grade perfeitamente.
          </p>
        </div>
        <button
          onClick={fetchAllData}
          className="self-start sm:self-center bg-[#1A1A1A] hover:bg-[#222222] border border-[#333333] text-slate-300 hover:text-white px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-1.5 active:scale-95"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Sincronizar
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* PLAYLISTS LIST (2 COLS on Large screens) */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-[#111111] rounded-2xl border border-[#222222] p-5">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xs font-bold font-mono uppercase tracking-widest text-slate-300">Playlists Disponíveis ({playlists.length})</h3>
              {!isEditing && (
                <button
                  onClick={() => {
                    setIsEditing(false);
                    setEditingId(null);
                    setName("");
                    setPriority(5);
                    setSelectedItems([]);
                    setSelectedFolders([]);
                    setActivePlaylistId(null);
                  }}
                  className="bg-[#FF004D] hover:bg-opacity-90 text-white font-bold px-3 py-1.5 rounded-lg text-[11px] flex items-center gap-1 active:scale-95 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nova Playlist
                </button>
              )}
            </div>

            {playlists.length === 0 ? (
              <div className="text-center py-12 bg-[#0A0A0A] border border-[#222222] rounded-xl text-slate-500 font-mono text-xs">
                Nenhuma playlist cadastrada. Use o formulário ao lado para começar.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {playlists.map(pl => {
                  const isActive = activePlaylistId === pl.id;
                  return (
                    <div
                      key={pl.id}
                      onClick={() => setActivePlaylistId(isActive ? null : pl.id)}
                      className={`p-4 rounded-xl border transition-all cursor-pointer relative overflow-hidden ${
                        isActive
                          ? "bg-[#1C1215] border-[#FF004D]/30 shadow-md shadow-[#FF004D]/5"
                          : "bg-[#151515] border-[#222222] hover:border-[#333333]"
                      }`}
                    >
                      <div className="absolute top-0 right-0 w-24 h-24 bg-[#FF004D]/5 blur-2xl rounded-full" />
                      
                      <div className="flex justify-between items-start mb-2 relative z-10">
                        <div>
                          <h4 className="text-xs font-bold text-slate-100 font-mono tracking-wide truncate max-w-[180px]">{pl.name}</h4>
                          <span className="text-[9px] font-mono text-slate-500 block mt-0.5">ID: {pl.id}</span>
                        </div>
                        <div className="flex items-center space-x-1">
                          <span className="bg-amber-600/10 border border-amber-500/20 text-amber-500 text-[9px] px-1.5 py-0.5 rounded font-mono font-bold">
                            P{pl.priority}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-400 font-mono pt-3 border-t border-[#222222] relative z-10">
                        <div>
                          📁 Pastas: <span className="text-slate-200 font-semibold">{pl.folderPaths?.length || 0}</span>
                        </div>
                        <div>
                          🎬 Mídias: <span className="text-slate-200 font-semibold">{pl.itemIds?.length || 0}</span>
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 mt-4 pt-3 border-t border-[#222222]/50 relative z-10">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEditClick(pl);
                          }}
                          className="p-1.5 bg-[#222222] hover:bg-[#333333] text-slate-300 hover:text-white rounded transition"
                          title="Editar"
                        >
                          <Edit className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePlaylist(pl.id);
                          }}
                          className="p-1.5 bg-red-650/15 hover:bg-red-600/30 text-red-500 rounded transition"
                          title="Remover"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* PLAYLIST INSPECTION CARD (shows selected content list when clicked) */}
          {activePlaylist && (
            <div className="bg-[#111111] rounded-2xl border border-[#222222] p-5 animate-slideUp">
              <div className="flex items-center justify-between border-b border-[#222222] pb-3 mb-4">
                <div className="flex items-center space-x-2">
                  <Layers className="w-4.5 h-4.5 text-[#FF004D]" />
                  <h4 className="text-xs font-bold text-slate-200 font-mono uppercase tracking-widest">
                    Detalhes da Playlist: {activePlaylist.name}
                  </h4>
                </div>
                <button
                  onClick={() => setActivePlaylistId(null)}
                  className="text-slate-500 hover:text-slate-300 text-xs font-bold"
                >
                  Fechar
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                
                {/* Associated Folders */}
                <div>
                  <h5 className="text-[10px] font-mono text-indigo-400 uppercase tracking-widest mb-2 font-bold">📂 Pastas Virtuais Associadas</h5>
                  {(!activePlaylist.folderPaths || activePlaylist.folderPaths.length === 0) ? (
                    <p className="text-[10px] text-slate-500 font-mono">Nenhuma pasta vinculada.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {activePlaylist.folderPaths.map((f, i) => (
                        <div key={i} className="flex items-center justify-between p-2 bg-[#1A1A1A] border border-[#222222] rounded-lg">
                          <span className="text-[10px] font-mono text-slate-300">{f}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Individual Contents */}
                <div>
                  <h5 className="text-[10px] font-mono text-indigo-400 uppercase tracking-widest mb-2 font-bold">🎬 Mídias e Séries Vinculadas</h5>
                  {(!activePlaylist.itemIds || activePlaylist.itemIds.length === 0) ? (
                    <p className="text-[10px] text-slate-500 font-mono">Nenhuma mídia individual vinculada.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar">
                      {activePlaylist.itemIds.map(id => {
                        const directContent = contents.find(c => c.id === id);
                        const sContent = series.find(s => s.id === id);
                        const title = directContent?.title || (sContent ? `${sContent.title} (Série)` : `Mídia #${id}`);
                        
                        return (
                          <div key={id} className="flex items-center p-2 bg-[#1A1A1A] border border-[#222222] rounded-lg gap-2">
                            {sContent ? (
                              <Layers className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                            ) : (
                              <Film className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            )}
                            <span className="text-[10px] font-mono text-slate-300 truncate">{title}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

              </div>
            </div>
          )}

        </div>

        {/* EDITOR/CREATION FORM (1 COL on Large screens) */}
        <div className="space-y-4">
          <div className="bg-[#111111] rounded-2xl border border-[#222222] p-5">
            <h3 className="text-xs font-bold font-mono uppercase tracking-widest text-slate-300 mb-4 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              {isEditing ? "Editar Playlist" : "Criar Nova Playlist"}
            </h3>

            <form onSubmit={handleCreateOrUpdatePlaylist} className="space-y-4">
              <div>
                <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Nome da Playlist</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Maratonas de Fim de Ano"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg py-2 px-3 text-xs text-white focus:outline-none focus:border-indigo-500"
                  required
                />
              </div>

              <div>
                <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">
                  Nível de Prioridade: <span className="text-amber-500 font-bold font-mono">{priority}</span>
                </label>
                <input
                  type="range"
                  min="1"
                  max="10"
                  step="1"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="w-full accent-[#FF004D] bg-slate-950 h-1.5 rounded-lg appearance-none cursor-pointer border border-slate-800"
                />
                <div className="flex justify-between text-[8px] font-mono text-slate-500 mt-1">
                  <span>Prioridade Baixa (1)</span>
                  <span>Especiais/Natal (10)</span>
                </div>
              </div>

              {/* FOLDERS ASSIGNMENT */}
              <div className="pt-3 border-t border-[#222222]">
                <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Vincular Pastas de Mídia</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newFolderPath}
                    onChange={(e) => setNewFolderPath(e.target.value)}
                    placeholder="Ex: /Filmes/Comedia"
                    className="flex-1 bg-slate-950 border border-slate-800 rounded-lg py-1.5 px-3 text-xs text-slate-300 font-mono focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddFolder}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-3 rounded-lg text-xs"
                  >
                    Adicionar
                  </button>
                </div>

                <div className="mt-2 space-y-1 max-h-24 overflow-y-auto custom-scrollbar">
                  {selectedFolders.map(path => (
                    <div key={path} className="flex items-center justify-between p-1.5 bg-slate-950/60 border border-slate-800 rounded-md">
                      <span className="text-[10px] font-mono text-slate-300">{path}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveFolder(path)}
                        className="text-red-500 hover:text-red-400 p-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  {selectedFolders.length === 0 && (
                    <p className="text-[9px] text-slate-600 font-mono italic">Nenhuma pasta vinculada ainda.</p>
                  )}
                </div>
              </div>

              {/* INDIVIDUAL ITEMS SELECTION */}
              <div className="pt-3 border-t border-[#222222]">
                <div className="flex justify-between items-center mb-1.5">
                  <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider">Vincular Mídias Individuais</label>
                  <span className="text-[9px] font-mono text-indigo-400 font-bold">{selectedItems.length} selecionadas</span>
                </div>
                
                {/* Micro Search Bar */}
                <div className="relative mb-2">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filtrar mídias ou séries..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 px-2 text-[11px] text-slate-300 focus:outline-none pl-7 font-mono"
                  />
                  <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-2" />
                </div>

                <div className="space-y-1 max-h-40 overflow-y-auto custom-scrollbar border border-slate-800 rounded-lg bg-slate-950/50 p-1.5">
                  {filteredContentsAndSeries.map(item => {
                    const isChecked = selectedItems.includes(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`flex items-center space-x-2 p-1 px-1.5 rounded text-[10px] font-mono cursor-pointer transition ${
                          isChecked ? "bg-indigo-550/15 text-indigo-200" : "text-slate-400 hover:bg-[#1A1A1A]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleItem(item.id)}
                          className="rounded bg-slate-950 border-slate-800 text-indigo-600 focus:ring-0 w-3 h-3"
                        />
                        <span className="truncate flex-1">{item.title}</span>
                      </label>
                    );
                  })}
                  {filteredContentsAndSeries.length === 0 && (
                    <p className="text-[9px] text-slate-600 font-mono italic text-center py-2">Nenhuma mídia encontrada.</p>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-[#222222] flex gap-2">
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-2 px-4 rounded-lg text-xs active:scale-95 transition flex items-center justify-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  <span>{isEditing ? "Salvar Alterações" : "Criar Playlist"}</span>
                </button>
                {isEditing && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditing(false);
                      setEditingId(null);
                      setName("");
                      setPriority(5);
                      setSelectedItems([]);
                      setSelectedFolders([]);
                    }}
                    className="bg-[#222222] hover:bg-[#333333] text-slate-300 font-bold py-2 px-4 rounded-lg text-xs"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>

      </div>

    </div>
  );
}
