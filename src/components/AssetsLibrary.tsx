/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from "react";
import { 
  Plus, Trash2, Edit2, Sparkles, Check, X, Scale, Clock, Activity, AlertCircle,
  FolderOpen, Upload, Search, RefreshCw, FileVideo, Database, Globe, Layers
} from "lucide-react";
import { Asset, AssetType, CustomOverlay } from "../types.js";

interface AssetsLibraryProps {
  assets: Asset[];
  onRefresh: () => void;
  onOpenGoogleAds?: () => void;
}

export default function AssetsLibrary({ assets, onRefresh, onOpenGoogleAds }: AssetsLibraryProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [editingItem, setEditingItem] = useState<Asset | null>(null);

  // Form states
  const [title, setTitle] = useState("");
  const [type, setType] = useState<AssetType>(AssetType.COMERCIAL);
  const [url, setUrl] = useState("");
  const [duration, setDuration] = useState<number>(30); // 30s default
  const [weight, setWeight] = useState<number>(5); // default weight 5
  const [activeHoursStart, setActiveHoursStart] = useState<number>(0);
  const [activeHoursEnd, setActiveHoursEnd] = useState<number>(23);
  const [activeDateStart, setActiveDateStart] = useState<string>("");
  const [activeDateEnd, setActiveDateEnd] = useState<string>("");
  const [overlayPreset, setOverlayPreset] = useState<string>("off");
  const [overlayIds, setOverlayIds] = useState<string[]>([]);
  const [availableOverlays, setAvailableOverlays] = useState<CustomOverlay[]>([]);

  useEffect(() => {
    let active = true;
    fetch("/api/custom-overlays")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (active && Array.isArray(data)) {
          setAvailableOverlays(data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const toggleAssetOverlay = (id: string) => {
    setOverlayIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  // Estados para buscador local no PC do playout + uploads
  const [showPicker, setShowPicker] = useState<"none" | "browse" | "upload">("none");
  const [folderPathInput, setFolderPathInput] = useState("");
  const [localFiles, setLocalFiles] = useState<any[]>([]);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const handleScanLocalFolder = async () => {
    if (!folderPathInput.trim()) {
      setPickerError("Por favor, digite um caminho de pasta válido!");
      return;
    }
    setPickerError(null);
    setScanningFolder(true);
    try {
      const res = await fetch("/api/media/browse-directory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: folderPathInput })
      });
      if (res.ok) {
        const data = await res.json();
        setLocalFiles(data.files || []);
        if (!data.files || data.files.length === 0) {
          setPickerError("Nenhum arquivo de vídeo (.mp4, .mov, etc) encontrado nesta pasta.");
        }
      } else {
        const errJson = await res.json().catch(() => ({ error: "Caminho inacessível" }));
        setPickerError(errJson.error || "Esta pasta não existe ou não pôde ser lida no PC.");
      }
    } catch (e) {
      console.error(e);
      setPickerError("Erro ao escanear diretórios locais.");
    } finally {
      setScanningFolder(false);
    }
  };

  const handleSelectLocalFile = (absolutePath: string, filename: string) => {
    const encoded = encodeURIComponent(absolutePath);
    const proxyStreamLink = `${window.location.origin}/api/media/stream-local?path=${encoded}`;
    
    setUrl(proxyStreamLink);
    if (!title.trim()) {
      setTitle(filename.replace(/\.[^/.]+$/, "").replace(/_/g, " "));
    }
    setShowPicker("none");
    setPickerError(null);
  };

  const handlePhysicalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploadProgress("Enviando mídia para o servidor de playout...");
      setPickerError(null);
      
      const formData = new FormData();
      formData.append("mediaFile", file);

      const res = await fetch("/api/media/upload", {
        method: "POST",
        body: formData
      });

      if (res.ok) {
        const data = await res.json();
        const serverLink = `${window.location.origin}${data.url}`;
        setUrl(serverLink);
        if (!title.trim()) {
          setTitle(data.title.replace(/\.[^/.]+$/, "").replace(/_/g, " "));
        }
        setShowPicker("none");
        setUploadProgress(null);
      } else {
        const err = await res.json().catch(() => ({ error: "Erro" }));
        setPickerError(err.error || "Erro de upload.");
      }
    } catch (err) {
      console.error(err);
      setPickerError("Erro de comunicação ao enviar arquivo.");
    } finally {
      setUploadProgress(null);
    }
  };

  const resetForm = () => {
    setTitle("");
    setType(AssetType.COMERCIAL);
    setUrl("");
    setDuration(30);
    setWeight(5);
    setActiveHoursStart(0);
    setActiveHoursEnd(23);
    setActiveDateStart("");
    setActiveDateEnd("");
    setOverlayPreset("off");
    setOverlayIds([]);
    setIsAdding(false);
    setEditingItem(null);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title || !url) return;

    try {
      const res = await fetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          type,
          url,
          duration,
          weight,
          activeHoursStart,
          activeHoursEnd,
          activeDateStart: activeDateStart || undefined,
          activeDateEnd: activeDateEnd || undefined,
          overlay: overlayPreset !== "off" ? overlayPreset : undefined,
          overlayIds
        })
      });

      if (res.ok) {
        onRefresh();
        resetForm();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !title || !url) return;

    try {
      const res = await fetch(`/api/assets/${editingItem.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          type,
          url,
          duration,
          weight,
          activeHoursStart,
          activeHoursEnd,
          activeDateStart: activeDateStart || undefined,
          activeDateEnd: activeDateEnd || undefined,
          overlay: overlayPreset !== "off" ? overlayPreset : undefined,
          overlayIds
        })
      });

      if (res.ok) {
        onRefresh();
        resetForm();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Confirmar exclusão deste asset? Ele não será mais veiculado nos intervalos automaticamente.")) return;
    try {
      const res = await fetch(`/api/assets/${id}`, { method: "DELETE" });
      if (res.ok) {
        onRefresh();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const startEdit = (item: Asset) => {
    setEditingItem(item);
    setTitle(item.title);
    setType(item.type);
    setUrl(item.url);
    setDuration(item.duration);
    setWeight(item.weight);
    setActiveHoursStart(item.activeHoursStart);
    setActiveHoursEnd(item.activeHoursEnd);
    setActiveDateStart(item.activeDateStart || "");
    setActiveDateEnd(item.activeDateEnd || "");
    setOverlayPreset(item.overlay || "off");
    setOverlayIds(Array.isArray(item.overlayIds) ? item.overlayIds : []);
    setIsAdding(false);
  };

  const formatHour = (h: number) => {
    return `${h.toString().padStart(2, "0")}:00`;
  };

  return (
    <div className="space-y-6" id="assets-container">
      {/* Top action bar */}
      <div className="flex justify-between items-center bg-slate-900/60 backdrop-blur-md border border-slate-800/80 rounded-xl px-5 py-4 shadow-xl">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 bg-indigo-600/10 rounded-lg text-indigo-400 border border-indigo-500/10">
            <Sparkles className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h2 className="text-sm font-extrabold tracking-tight text-white font-sans">Assets & Biblioteca de Comerciais</h2>
            <p className="text-xs text-slate-400 font-mono mt-0.5">Organize os comerciais, inserções institucionais e promos distribuídos pelos breaks automáticos.</p>
          </div>
        </div>
        {!isAdding && !editingItem && (
          <div className="flex items-center space-x-2.5">
            {onOpenGoogleAds && (
              <button
                type="button"
                onClick={onOpenGoogleAds}
                className="flex items-center space-x-1.5 bg-[#1C1F2E] hover:bg-[#252A3D] text-indigo-300 border border-indigo-500/30 font-bold text-xs py-2 px-3.5 rounded-lg transition-all duration-100 shadow-md active:scale-95 font-mono"
                title="Capturar anúncios oficiais diretamente do Google Ads Transparency Center"
              >
                <Globe className="w-4 h-4 text-indigo-400" />
                <span>Google Ads Transparency</span>
              </button>
            )}
            <button
              onClick={() => setIsAdding(true)}
              className="flex items-center space-x-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-2 px-4 rounded-lg transition-all duration-100 shadow-lg active:scale-95"
              id="btn-add-asset"
            >
              <Plus className="w-4 h-4" />
              <span>Cadastrar Asset</span>
            </button>
          </div>
        )}
      </div>

      {/* Editor component Form (Create / Edit) */}
      {(isAdding || editingItem) && (
        <form 
          onSubmit={editingItem ? handleUpdate : handleCreate}
          className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-lg space-y-4"
          id="asset-editor-form"
        >
          <div className="flex justify-between items-center border-b border-slate-800 pb-3">
            <h3 className="text-xs uppercase tracking-wider font-bold text-slate-400 font-mono flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              {editingItem ? `Editando Asset: ${editingItem.title}` : "Inserir Novo Asset no Sistema"}
            </h3>
            <button 
              type="button" 
              onClick={resetForm}
              className="text-slate-500 hover:text-slate-300 transition duration-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
            {/* Title */}
            <div className="md:col-span-8 flex flex-col space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold">Nome do Comercial / Promo</label>
              <input
                type="text"
                required
                placeholder="Ex. Comercial - Suco FPlayout 30s"
                value={title}
                onChange={e => setTitle(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
              />
            </div>

            {/* Type */}
            <div className="md:col-span-4 flex flex-col space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold">Tipo de Bloco</label>
              <select
                value={type}
                onChange={e => setType(e.target.value as AssetType)}
                className="bg-slate-950 border border-slate-800 rounded px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
              >
                {Object.values(AssetType).map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>

            {/* URL */}
            <div className="md:col-span-12 flex flex-col space-y-2">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold">Caminho da Mídia Local ou Link de Streaming (.mp4, .mov, etc)</label>
              <input
                type="text"
                required
                placeholder="Ex. C:\Videos\comercial.mp4 ou link remotos http://..."
                value={url}
                onChange={e => setUrl(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500 font-mono w-full"
              />

              {/* AUXILIARY MEDIA CONTROLLERS TOOLBAR */}
              <div className="flex items-center space-x-2 bg-slate-950/60 p-1.5 rounded-lg border border-slate-800">
                <span className="text-[9px] font-mono font-bold text-slate-500 uppercase px-2">Local:</span>
                
                <button
                  type="button"
                  onClick={() => setShowPicker(showPicker === "browse" ? "none" : "browse")}
                  className={`px-3 py-1.5 rounded text-[10.5px] font-bold font-mono transition flex items-center space-x-1 ${
                    showPicker === "browse" 
                      ? "bg-indigo-600 text-white" 
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
                  }`}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>📁 Procurar no PC de Playout</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPicker(showPicker === "upload" ? "none" : "upload")}
                  className={`px-3 py-1.5 rounded text-[10.5px] font-bold font-mono transition flex items-center space-x-1 ${
                    showPicker === "upload" 
                      ? "bg-indigo-600 text-white" 
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>☁️ Upar Comercial Física</span>
                </button>

                {showPicker !== "none" && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowPicker("none");
                      setPickerError(null);
                    }}
                    className="text-[10px] text-slate-500 hover:text-slate-300 ml-auto px-2"
                  >
                    Fechar Painel [X]
                  </button>
                )}
              </div>

              {/* SELECTOR PANELS */}
               {showPicker === "browse" && (
                 <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-4 animate-fadeIn">
                   <div className="flex items-center justify-between">
                     <span className="text-[10px] font-bold font-mono text-indigo-400 uppercase tracking-widest block">
                       🔍 Escaneador de Pastas do Windows / Linux (Local)
                     </span>
                     <span className="text-[9px] text-slate-500 font-mono">DIGITE O CAMINHO ABSOLUTO DA PASTA DE COMERCIAIS E PROMOS</span>
                   </div>

                   <div className="flex gap-2">
                     <input
                       type="text"
                       placeholder="Ex: C:\Comerciais ou /home/usuario/comerciais"
                       value={folderPathInput}
                       onChange={e => setFolderPathInput(e.target.value)}
                       className="bg-slate-900 border border-slate-800 text-slate-200 text-xs rounded px-3 py-2 outline-none focus:border-indigo-500 font-mono grow"
                     />
                     <button
                       type="button"
                       onClick={handleScanLocalFolder}
                       disabled={scanningFolder}
                       className="bg-indigo-600 hover:bg-indigo-600 px-4 rounded text-xs font-mono font-bold text-white transition flex items-center space-x-1 whitespace-nowrap"
                     >
                       <Search className="w-3.5 h-3.5" />
                       <span>{scanningFolder ? "Lendo..." : "Listar Vídeos"}</span>
                     </button>
                   </div>

                   {pickerError && (
                     <div className="p-2.5 bg-red-950/40 border border-red-500/20 text-red-400 text-xs rounded font-semibold whitespace-pre-wrap">
                       ⚠️ {pickerError}
                     </div>
                   )}

                   {localFiles.length > 0 && (
                     <div className="space-y-1.5 pt-1">
                       <label className="text-[9.5px] font-bold font-mono text-slate-400 uppercase tracking-wider block">
                         Comerciais / Promos Encontrados ({localFiles.length}):
                       </label>
                       
                       <div className="max-h-52 overflow-y-auto rounded border border-slate-800 bg-slate-900 divide-y divide-slate-800 scrollbar-thin">
                         {localFiles.map((f, i) => (
                           <div key={i} className="p-2.5 flex items-center justify-between hover:bg-slate-950 transition gap-4">
                             <div className="min-w-0 pr-3">
                               <div className="text-xs font-bold text-slate-200 truncate flex items-center gap-1.5">
                                 <FileVideo className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                 <span>{f.name}</span>
                               </div>
                               <div className="text-[9.5px] text-slate-500 font-mono mt-0.5 truncate select-all">
                                 {f.absolutePath}
                               </div>
                             </div>
                             
                             <div className="flex items-center space-x-2 shrink-0">
                               <span className="text-[10px] font-mono text-slate-500 pr-1">{(f.size / (1024 * 1024)).toFixed(1)} MB</span>
                               <button
                                 type="button"
                                 onClick={() => handleSelectLocalFile(f.absolutePath, f.name)}
                                 className="bg-indigo-950 hover:bg-indigo-900 border border-indigo-900 hover:border-indigo-600 text-indigo-300 hover:text-white font-bold text-[10px] px-2.5 py-1.5 rounded transition"
                               >
                                 Selecionar
                               </button>
                             </div>
                           </div>
                         ))}
                       </div>
                       <p className="text-[9.5px] text-slate-500 mt-1">
                         * Clicar em selecionar gera automaticamente o link proxy restrito para o preview funcionar sem erros de CORS do player web.
                       </p>
                     </div>
                   )}
                 </div>
               )}

               {showPicker === "upload" && (
                 <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-3 animate-fadeIn text-center">
                   <div className="flex items-center justify-between text-left">
                     <span className="text-[10px] font-bold font-mono text-indigo-400 uppercase tracking-widest block">
                       ☁️ Envio Físico de Mídias para o Playout
                     </span>
                     <span className="text-[9px] text-slate-500 font-mono">SUPORTA .MP4, .MOV, .WEBM</span>
                   </div>

                   {uploadProgress ? (
                     <div className="p-8 border border-indigo-900/30 rounded bg-slate-900/30 font-mono text-xs text-indigo-400 animate-pulse space-y-2">
                       <RefreshCw className="w-6 h-6 mx-auto animate-spin" />
                       <span className="block uppercase tracking-wider">{uploadProgress}</span>
                     </div>
                   ) : (
                     <label className="w-full flex flex-col items-center justify-center p-6 bg-slate-900 hover:bg-slate-900/50 border border-slate-800 border-dashed hover:border-indigo-500 rounded-lg cursor-pointer transition select-none">
                       <Upload className="w-8 h-8 text-indigo-400 mb-2 animate-bounce" />
                       <span className="text-xs text-slate-200 font-bold">Arraste ou Escolha seu Arquivo de Vídeo</span>
                       <span className="text-[10px] text-slate-500 mt-1 font-mono font-bold">O de comercial será gravado fisicamente na pasta de uploads</span>
                       <input 
                         type="file" 
                         accept="video/*" 
                         onChange={handlePhysicalUpload}
                         className="hidden" 
                       />
                     </label>
                   )}

                   {pickerError && (
                     <div className="p-2.5 bg-red-950/40 border border-red-500/20 text-red-400 text-xs rounded text-left font-semibold">
                       ⚠️ {pickerError}
                     </div>
                   )}
                 </div>
               )}
            </div>

            {/* Duration (Seconds) */}
            <div className="md:col-span-4 flex flex-col space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold">Duração (Segundos)</label>
              <input
                type="number"
                min="1"
                required
                value={duration}
                onChange={e => setDuration(Math.max(1, parseInt(e.target.value) || 15))}
                className="bg-slate-950 border border-slate-800 rounded px-3 py-2 text-sm text-slate-200 outline-none focus:border-indigo-500"
              />
            </div>

            {/* System of Weights (1 - 10) */}
            <div className="md:col-span-4 flex flex-col space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold flex items-center gap-1">
                  PESO DE SELEÇÃO {weight} <Scale className="w-3.5 h-3.5" />
                </label>
              </div>
              <input
                type="range"
                min="1"
                max="10"
                step="1"
                value={weight}
                onChange={e => setWeight(parseInt(e.target.value))}
                className="w-full accent-indigo-600 my-2 cursor-pointer"
              />
              <span className="text-[10px] text-slate-500 italic">Pesos maiores significam maior frequência de exibição nos breaks.</span>
            </div>

            {/* Active Schedule hours range */}
            <div className="md:col-span-2 space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold block mb-1">Horário de Veiculação</label>
              <div className="flex items-center space-x-2">
                <select
                  value={activeHoursStart}
                  onChange={e => setActiveHoursStart(parseInt(e.target.value))}
                  className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 w-full"
                >
                  {Array.from({ length: 24 }).map((_, i) => (
                    <option key={i} value={i}>{formatHour(i)}</option>
                  ))}
                </select>
                <span className="text-slate-500 text-xs">até</span>
                <select
                  value={activeHoursEnd}
                  onChange={e => setActiveHoursEnd(parseInt(e.target.value))}
                  className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 w-full"
                >
                  {Array.from({ length: 24 }).map((_, i) => (
                    <option key={i} value={i}>{formatHour(i)}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Active Date range */}
            <div className="md:col-span-2 space-y-1">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-bold block mb-1">Dias Especiais (Opcional)</label>
              <div className="flex items-center space-x-2">
                <input
                  type="date"
                  value={activeDateStart}
                  onChange={e => setActiveDateStart(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-400 outline-none focus:border-indigo-500 w-full font-mono"
                  placeholder="Início"
                />
                <span className="text-slate-500 text-xs">até</span>
                <input
                  type="date"
                  value={activeDateEnd}
                  onChange={e => setActiveDateEnd(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-xs text-slate-400 outline-none focus:border-indigo-500 w-full font-mono"
                  placeholder="Fim"
                />
              </div>
            </div>

            {/* Dedicated Overlays for breaks, chamadas, vinhetas */}
            <div className="md:col-span-12 space-y-2.5 pt-2 border-t border-slate-800/80">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label className="text-[11px] uppercase tracking-wider text-slate-300 font-mono font-bold flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-indigo-400" />
                  Overlays Dedicados (exibidos automaticamente quando esta chamada/vinheta/comercial entrar no ar)
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono text-slate-500">Modelo rápido:</span>
                  <select
                    value={overlayPreset}
                    onChange={e => setOverlayPreset(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                  >
                    <option value="off">Nenhum (só overlays marcados)</option>
                    <option value="filme">Filme</option>
                    <option value="serie">Série</option>
                    <option value="anime">Anime</option>
                    <option value="news">Jornal / News</option>
                    <option value="musica">Música / Clipe</option>
                  </select>
                </div>
              </div>

              {availableOverlays.length === 0 ? (
                <p className="text-xs text-slate-500 font-mono">
                  Nenhum overlay cadastrado ainda. Crie overlays em &ldquo;Comerciais e overlays &gt; Overlays&rdquo; para vinculá-los aqui.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {availableOverlays.map((ov) => {
                    const selected = overlayIds.includes(ov.id);
                    return (
                      <button
                        key={ov.id}
                        type="button"
                        onClick={() => toggleAssetOverlay(ov.id)}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition cursor-pointer ${
                          selected
                            ? "bg-indigo-950/60 border-indigo-500/70 text-indigo-200"
                            : "bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{ov.name}</div>
                          <div className="text-[10px] font-mono text-slate-500 uppercase">
                            {ov.overlayType || "html"}{!ov.active ? " · inativo" : ""}
                          </div>
                        </div>
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                            selected ? "bg-indigo-600 border-indigo-500 text-white" : "border-slate-700"
                          }`}
                        >
                          {selected && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end space-x-3 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={resetForm}
              className="bg-slate-800 hover:bg-slate-800 text-slate-300 font-semibold px-4 py-2 rounded text-xs transition duration-150"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="bg-indigo-600 hover:bg-indigo-500 text-white font-semibold px-5.5 py-2 rounded text-xs flex items-center space-x-1 transition duration-150"
              id="submit-asset-btn"
            >
              <Check className="w-4 h-4" />
              <span>{editingItem ? "Salvar Alterações" : "Salvar Asset"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Assets Grid list */}
      <div className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden shadow-lg" id="assets-table-card">
        {assets.length === 0 ? (
          <div className="p-12 text-center text-slate-500">
            <Sparkles className="w-12 h-12 mx-auto mb-3 opacity-30 text-indigo-400" />
            <p className="font-mono text-sm">Nenhum asset cadastrado ou configurado.</p>
            <button
              onClick={() => setIsAdding(true)}
              className="mt-3 text-xs bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-900 px-3.5 py-1.5 rounded transition duration-100 font-semibold"
            >
              Adicionar Primeiro Asset
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-950 text-slate-400 font-mono text-[10px] uppercase font-bold tracking-wider border-b border-slate-800 select-none">
                  <th className="py-3 px-4">Branding Asset</th>
                  <th className="py-3 px-4">Tipo</th>
                  <th className="py-3 px-4">Duração</th>
                  <th className="py-3 px-4">Peso</th>
                  <th className="py-3 px-4 flex items-center gap-1">Horário Ativo <Clock className="w-3 h-3" /></th>
                  <th className="py-3 px-4">Última Veiculação</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {assets.map(item => {
                  const relativeWeightBar = (item.weight / 10) * 100;
                  return (
                    <tr key={item.id} className="hover:bg-slate-800/30 transition text-slate-300">
                      {/* Name & URL */}
                      <td className="py-3.5 px-4 max-w-xs">
                        <div className="font-bold text-slate-200 text-sm truncate">{item.title}</div>
                        <div className="text-[10px] text-slate-500 font-mono truncate max-w-xs">{item.url}</div>
                      </td>
                      {/* Type Label */}
                      <td className="py-3.5 px-4 text-xs font-semibold whitespace-nowrap">
                        <div className="flex flex-col gap-1 items-start">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                             item.type === AssetType.COMERCIAL 
                              ? "bg-amber-950 text-amber-400 border-amber-900/60"
                              : "bg-slate-950 text-slate-400 border-slate-800"
                          }`}>
                            {item.type}
                          </span>
                          {((item.overlayIds && item.overlayIds.length > 0) || (item.overlay && item.overlay !== "off")) && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-indigo-950/60 text-indigo-300 border border-indigo-800/60">
                              <Layers className="w-3 h-3" />
                              {item.overlayIds && item.overlayIds.length > 0
                                ? `${item.overlayIds.length} overlay${item.overlayIds.length > 1 ? "s" : ""}`
                                : item.overlay}
                            </span>
                          )}
                        </div>
                      </td>
                      {/* Duration */}
                      <td className="py-3.5 px-4 text-xs font-mono text-slate-400">
                        {item.duration}s
                      </td>
                      {/* Weighted Rating */}
                      <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                        <div className="flex items-center space-x-2">
                          <span className="font-mono text-slate-300 font-bold w-4">{item.weight}</span>
                          <div className="w-12 bg-slate-950 h-1 rounded overflow-hidden">
                            <div className="bg-indigo-500 h-full" style={{ width: `${relativeWeightBar}%` }}></div>
                          </div>
                        </div>
                      </td>
                      {/* Active Hours Limits */}
                      <td className="py-3.5 px-4 text-xs font-mono">
                        <div className="flex flex-col space-y-1">
                          {item.activeHoursStart === 0 && item.activeHoursEnd === 23 ? (
                            <span className="text-[10px] text-emerald-400 bg-emerald-950/40 border border-emerald-900/50 px-1.5 py-0.5 rounded uppercase self-start">24h Ativo</span>
                          ) : (
                            <span className="text-slate-400 whitespace-nowrap">{formatHour(item.activeHoursStart)} - {formatHour(item.activeHoursEnd)}</span>
                          )}
                          {(item.activeDateStart || item.activeDateEnd) && (
                            <span className="text-[10px] text-amber-400 bg-amber-950/40 border border-amber-900/50 px-1.5 py-0.5 rounded uppercase self-start">
                              {item.activeDateStart ? item.activeDateStart.substring(5).replace('-', '/') : '...'}{" a "}{item.activeDateEnd ? item.activeDateEnd.substring(5).replace('-', '/') : '...'}
                            </span>
                          )}
                        </div>
                      </td>
                      {/* Repetition check */}
                      <td className="py-3.5 px-4 text-xs text-slate-400 font-mono">
                        {item.lastPlayed && item.lastPlayed > 0 ? (
                          <div className="flex items-center space-x-1 text-slate-500">
                            <Activity className="w-3.5 h-3.5 text-indigo-400" />
                            <span>{new Date(item.lastPlayed).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
                          </div>
                        ) : (
                          <span className="text-slate-600 italic text-[11px]">Nunca</span>
                        )}
                      </td>
                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex space-x-2">
                          <button
                            onClick={() => startEdit(item)}
                            className="bg-slate-800 hover:bg-slate-700 text-slate-200 p-1.5 rounded transition duration-100"
                            title="Editar"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDelete(item.id)}
                            className="bg-red-950/40 border border-red-900/40 hover:bg-red-900/40 text-red-400 p-1.5 rounded transition duration-100"
                            title="Excluir"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
