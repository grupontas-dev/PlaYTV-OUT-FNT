import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Film,
  Tv,
  Search,
  Download,
  Zap,
  Sparkles,
  Star,
  Calendar,
  FolderOpen,
  FileText,
  CheckCircle2,
  AlertCircle,
  Loader2,
  SlidersHorizontal,
  X,
  ChevronRight,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  Clock,
  Layers
} from "lucide-react";
import { PlayoutConfig } from "../types.js";

interface TmdbCatalogProps {
  config?: PlayoutConfig | null;
  onRefresh?: () => void;
  onNavigateToFiles?: (folder?: string) => void;
}

interface TmdbItem {
  id: number;
  title: string;
  originalTitle?: string;
  type: string; // "Filme" | "Série"
  isTv: boolean;
  year: string;
  releaseDate?: string;
  overview: string;
  poster: string;
  backdrop: string;
  rating: number;
  voteCount?: number;
  popularity?: number;
}

interface TorrentStream {
  name: string;
  size: string;
  seeds: number;
  seeders?: number;
  magnet: string;
  source: string;
  isDirectUrl?: boolean;
}

type CatalogCategory = "trending" | "popular_movies" | "popular_series" | "top_rated_movies" | "top_rated_series";

export default function TmdbCatalog({ config, onRefresh, onNavigateToFiles }: TmdbCatalogProps) {
  // State
  const [category, setCategory] = useState<CatalogCategory>("trending");
  const [filterType, setFilterType] = useState<"all" | "movie" | "tv">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [items, setItems] = useState<TmdbItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [hasApiKey, setHasApiKey] = useState(true);
  const [hasRd, setHasRd] = useState(true);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  // Quick API Key modal / form
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [tmdbKeyInput, setTmdbKeyInput] = useState("");
  const [rdKeyInput, setRdKeyInput] = useState("");
  const [savingKeys, setSavingKeys] = useState(false);

  // Detail Modal State
  const [selectedItem, setSelectedItem] = useState<TmdbItem | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [imdbId, setImdbId] = useState("");
  const [seasons, setSeasons] = useState<any[]>([]);
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [selectedEpisode, setSelectedEpisode] = useState(1);
  const [targetFolder, setTargetFolder] = useState("/Filmes");

  // Streams selection state
  const [loadingStreams, setLoadingStreams] = useState(false);
  const [streams, setStreams] = useState<TorrentStream[]>([]);
  const [streamsError, setStreamsError] = useState("");
  const [selectedStream, setSelectedStream] = useState<TorrentStream | null>(null);

  // Active Download & Monitoring state
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [downloadStatusText, setDownloadStatusText] = useState("");
  const [downloadSuccessItem, setDownloadSuccessItem] = useState<{
    title: string;
    folderPath: string;
    jsonFile?: string;
  } | null>(null);
  const [downloadError, setDownloadError] = useState("");

  // Load API config
  const fetchConfigStatus = async () => {
    try {
      const res = await fetch("/api/tmdb/config");
      if (res.ok) {
        const data = await res.json();
        setHasApiKey(data.hasTmdb);
        setHasRd(data.hasRd);
      }
    } catch (_) {}
  };

  useEffect(() => {
    fetchConfigStatus();
  }, []);

  // Fetch Catalog items
  const loadCatalog = useCallback(async (cat: CatalogCategory, q: string, p: number, fType: string) => {
    setLoading(true);
    setInfoBanner(null);
    try {
      const qs = new URLSearchParams({
        category: cat,
        page: String(p),
        query: q,
        type: fType
      });
      const res = await fetch(`/api/tmdb/catalog?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setItems(data.results || []);
        setTotalPages(data.totalPages || 1);
        setHasApiKey(data.hasApiKey);
        setHasRd(data.hasRd);
        if (data.message && !data.hasApiKey) {
          setInfoBanner(data.message);
        }
      }
    } catch (err: any) {
      console.error("Falha ao carregar catálogo TMDB:", err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalog(category, activeQuery, page, filterType);
  }, [category, activeQuery, page, filterType, loadCatalog]);

  // Handle Search Submit
  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveQuery(searchQuery.trim());
    setPage(1);
  };

  const handleClearSearch = () => {
    setSearchQuery("");
    setActiveQuery("");
    setPage(1);
  };

  // Open Details Modal for an item
  const handleOpenDetails = async (item: TmdbItem) => {
    setSelectedItem(item);
    setLoadingDetails(true);
    setStreams([]);
    setStreamsError("");
    setSelectedStream(null);
    setDownloadError("");
    setDownloadSuccessItem(null);

    // Initial default folder
    if (item.isTv) {
      setTargetFolder(`/Séries/${item.title}/Temporada 01`);
    } else {
      setTargetFolder("/Filmes");
    }

    try {
      const typeParam = item.isTv ? "tv" : "movie";
      const res = await fetch(`/api/tmdb/details/${typeParam}/${item.id}`);
      if (res.ok) {
        const data = await res.json();
        setImdbId(data.imdbId || "");
        if (data.seasons && Array.isArray(data.seasons)) {
          // Filter out special season 0 if wanted, or keep it
          const validSeasons = data.seasons.filter((s: any) => s.season_number > 0);
          setSeasons(validSeasons.length > 0 ? validSeasons : data.seasons);
          setSelectedSeason(1);
          setSelectedEpisode(1);
        }
      }
    } catch (err: any) {
      console.warn("Falha ao carregar detalhes TMDB:", err.message);
    } finally {
      setLoadingDetails(false);
    }
  };

  // Fetch Torrents / Streams for detailed item
  const handleFetchStreams = async () => {
    if (!imdbId && !selectedItem) return;
    setLoadingStreams(true);
    setStreamsError("");
    try {
      const qs = new URLSearchParams({
        imdbId,
        type: selectedItem?.isTv ? "tv" : "movie"
      });
      if (selectedItem?.isTv) {
        qs.append("season", String(selectedSeason));
        qs.append("episode", String(selectedEpisode));
      }
      const res = await fetch(`/api/real-debrid/torrents/search?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const results: TorrentStream[] = data.results || [];
        setStreams(results);
        if (results.length === 0) {
          setStreamsError("Nenhum torrent ou stream disponível encontrado nos addons para este título.");
        } else {
          setSelectedStream(results[0]);
        }
      } else {
        const err = await res.json();
        setStreamsError(err.error || "Erro ao consultar torrents nos addons.");
      }
    } catch (err: any) {
      setStreamsError("Falha de conexão com os indexadores: " + err.message);
    } finally {
      setLoadingStreams(false);
    }
  };

  // 1-Click Automated Download & JSON Export via Real-Debrid
  const handleAutoDownload = async (item: TmdbItem, customMagnet?: string) => {
    setIsDownloading(true);
    setDownloadProgress(10);
    setDownloadStatusText("Conectando ao Real-Debrid e buscando melhor fonte...");
    setDownloadError("");
    setDownloadSuccessItem(null);

    const isTv = item.isTv;
    const destFolder = isTv
      ? `/Séries/${item.title}/Temporada ${String(selectedSeason).padStart(2, "0")}`
      : (targetFolder || "/Filmes");

    try {
      const payload: any = {
        id: item.id,
        type: isTv ? "tv" : "movie",
        title: item.title,
        season: isTv ? selectedSeason : undefined,
        episode: isTv ? selectedEpisode : undefined,
        targetFolder: destFolder
      };

      if (customMagnet) {
        payload.magnet = customMagnet;
      }

      setDownloadProgress(25);
      setDownloadStatusText("Registrando e desbloqueando torrent no Real-Debrid...");

      const res = await fetch("/api/tmdb/auto-download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Falha ao iniciar o download.");
      }

      // If it's already complete (cached torrent or direct stream)
      if (data.status === "completed" || data.instant) {
        setDownloadProgress(100);
        setDownloadStatusText("Download concluído! Metadados .json salvos e mídia adicionada ao Explorador.");
        setDownloadSuccessItem({
          title: data.content?.title || item.title,
          folderPath: data.folderPath || destFolder,
          jsonFile: data.jsonFile
        });
        setIsDownloading(false);
        if (onRefresh) onRefresh();
        return;
      }

      // Otherwise poll status
      if (data.torrentId) {
        setDownloadProgress(40);
        setDownloadStatusText("Aguardando cache / download do Real-Debrid...");
        pollDownloadStatus(data.torrentId, item, destFolder);
      }

    } catch (err: any) {
      setDownloadError(err.message);
      setIsDownloading(false);
    }
  };

  // Poll Real-Debrid status until finished
  const pollDownloadStatus = (torrentId: string, item: TmdbItem, destFolder: string) => {
    let attempts = 0;
    const maxAttempts = 60; // ~3 minutes
    const interval = setInterval(async () => {
      attempts++;
      try {
        const qs = new URLSearchParams({
          type: item.isTv ? "tv" : "movie",
          tmdbId: String(item.id),
          title: item.title,
          targetFolder: destFolder,
          backdropUrl: item.backdrop,
          posterUrl: item.poster
        });

        const res = await fetch(`/api/real-debrid/torrents/status/${torrentId}?${qs.toString()}`);
        if (res.ok) {
          const statusData = await res.json();
          if (statusData.status === "downloaded") {
            clearInterval(interval);
            setDownloadProgress(100);
            setDownloadStatusText("Download finalizado! Metadados .json gerados com sucesso.");
            setDownloadSuccessItem({
              title: item.title,
              folderPath: destFolder
            });
            setIsDownloading(false);
            if (onRefresh) onRefresh();
            return;
          }

          if (statusData.progress) {
            setDownloadProgress(Math.min(95, Math.max(30, Math.round(statusData.progress))));
            setDownloadStatusText(`Baixando no Real-Debrid: ${statusData.progress}% (${formatSpeed(statusData.speed || 0)})`);
          }

          if (statusData.status === "error" || statusData.status === "dead") {
            clearInterval(interval);
            setIsDownloading(false);
            setDownloadError("O torrent expirou ou foi interrompido no Real-Debrid.");
          }
        }
      } catch (_) {
        // continue polling
      }

      if (attempts >= maxAttempts) {
        clearInterval(interval);
        setIsDownloading(false);
        setDownloadStatusText("Download em segundo plano nos servidores do Real-Debrid.");
      }
    }, 3000);
  };

  // Save API keys handler
  const handleSaveKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingKeys(true);
    try {
      const res = await fetch("/api/tmdb/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tmdbApiKey: tmdbKeyInput.trim(),
          realDebridApiKey: rdKeyInput.trim()
        })
      });
      if (res.ok) {
        await fetchConfigStatus();
        setShowKeyModal(false);
        loadCatalog(category, activeQuery, 1, filterType);
      }
    } catch (_) {}
    setSavingKeys(false);
  };

  function formatSpeed(bytesPerSec: number): string {
    if (!bytesPerSec || bytesPerSec <= 0) return "0 MB/s";
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Top Header / Bar */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-2xl p-5 shadow-lg relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none" />
        
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <span className="p-2 bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 rounded-xl">
                <Film className="w-5 h-5" />
              </span>
              <div>
                <h1 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  Catálogo TMDB & Downloader
                  <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-800/40 px-2 py-0.5 rounded-full uppercase tracking-wider">
                    Real-Debrid Sync
                  </span>
                </h1>
                <p className="text-xs text-slate-400">
                  Navegue pelos principais títulos do TMDB, baixe com 1 clique via Real-Debrid e exporte arquivos <code className="text-indigo-300 font-mono">.json</code> automaticamente para o Explorador.
                </p>
              </div>
            </div>
          </div>

          {/* Quick Status and Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowKeyModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer bg-[#1B1F26] border-[#2E3540] text-slate-300 hover:text-slate-100 hover:bg-[#252A33]"
            >
              <Zap className={`w-3.5 h-3.5 ${hasRd ? "text-amber-400" : "text-slate-500"}`} />
              <span>Chaves API:</span>
              <span className={hasApiKey && hasRd ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"}>
                {hasApiKey && hasRd ? "Ativas" : "Configurar"}
              </span>
            </button>

            {onNavigateToFiles && (
              <button
                type="button"
                onClick={() => onNavigateToFiles("/Filmes")}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Explorador de Arquivos</span>
              </button>
            )}
          </div>
        </div>

        {/* Warning Banner if API key missing */}
        {infoBanner && (
          <div className="mt-4 p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl flex items-center justify-between text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
              <span>{infoBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowKeyModal(true)}
              className="underline font-semibold hover:text-white cursor-pointer ml-3 flex-shrink-0"
            >
              Adicionar Chaves Agora
            </button>
          </div>
        )}

        {/* Search Bar & Category Controls */}
        <div className="mt-5 pt-4 border-t border-[#252A33] flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
          {/* Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "trending", label: "🔥 Em Alta" },
              { id: "popular_movies", label: "🎬 Filmes Populares" },
              { id: "popular_series", label: "📺 Séries Populares" },
              { id: "top_rated_movies", label: "⭐ Mais Votados" }
            ].map((tab) => {
              const active = category === tab.id && !activeQuery;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setCategory(tab.id as CatalogCategory);
                    setActiveQuery("");
                    setSearchQuery("");
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? "bg-indigo-600 text-white font-semibold shadow"
                      : "bg-[#1B1F26] text-slate-300 hover:text-slate-100 hover:bg-[#252A33]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Search Form */}
          <form onSubmit={handleSearch} className="flex items-center gap-2 max-w-md w-full">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Pesquisar filmes ou séries no TMDB..."
                className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg pl-9 pr-8 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 placeholder:text-slate-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="submit"
              className="px-3.5 py-1.5 bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-slate-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
            >
              Buscar
            </button>
          </form>
        </div>

        {/* Filters and Counters */}
        <div className="mt-3 flex items-center justify-between text-xs text-slate-400">
          <div className="flex items-center gap-3">
            <span>Filtrar por:</span>
            <div className="flex items-center gap-1">
              {[
                { id: "all", label: "Todos" },
                { id: "movie", label: "Filmes" },
                { id: "tv", label: "Séries" }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFilterType(t.id as any)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    filterType === t.id
                      ? "bg-slate-700 text-white font-semibold"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/60"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {activeQuery && (
              <span className="text-indigo-400 font-medium">
                Buscando por &ldquo;{activeQuery}&rdquo; ({items.length} resultados)
              </span>
            )}
            <button
              type="button"
              onClick={() => loadCatalog(category, activeQuery, page, filterType)}
              className="p-1 text-slate-400 hover:text-slate-200 hover:bg-[#1B1F26] rounded cursor-pointer"
              title="Atualizar"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Main Grid of Movies / TV Shows */}
      {loading ? (
        <div className="py-24 flex flex-col items-center justify-center space-y-3">
          <Loader2 className="w-8 h-8 text-indigo-500 animate-spin" />
          <p className="text-xs text-slate-400 font-medium">Carregando catálogo TMDB...</p>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-[#13161B] border border-[#252A33] rounded-2xl p-12 text-center space-y-3">
          <Film className="w-10 h-10 text-slate-600 mx-auto" />
          <h3 className="text-sm font-semibold text-slate-200">Nenhum título encontrado</h3>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            Não encontramos nenhum filme ou série para esta busca ou categoria. Tente usar termos diferentes.
          </p>
          <button
            type="button"
            onClick={handleClearSearch}
            className="px-4 py-2 bg-[#1B1F26] hover:bg-[#252A33] text-xs font-semibold text-slate-200 rounded-lg cursor-pointer"
          >
            Limpar Busca
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {items.map((item) => (
            <div
              key={item.id}
              className="group bg-[#13161B] border border-[#252A33] hover:border-indigo-500/50 rounded-xl overflow-hidden shadow-md flex flex-col transition-all duration-200 hover:-translate-y-1"
            >
              {/* Poster Container */}
              <div className="relative aspect-[2/3] w-full bg-slate-900 overflow-hidden">
                {item.poster ? (
                  <img
                    src={item.poster}
                    alt={item.title}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-3 text-slate-600 text-center">
                    <Film className="w-8 h-8 mb-1" />
                    <span className="text-[10px]">Sem Capa</span>
                  </div>
                )}

                {/* Rating Badge */}
                {item.rating > 0 && (
                  <div className="absolute top-2 right-2 bg-black/80 backdrop-blur-md border border-amber-500/40 text-amber-400 px-1.5 py-0.5 rounded flex items-center gap-1 text-[10px] font-bold shadow">
                    <Star className="w-3 h-3 fill-amber-400" />
                    <span>{item.rating.toFixed(1)}</span>
                  </div>
                )}

                {/* Type Badge */}
                <div className="absolute top-2 left-2 bg-black/80 backdrop-blur-md border border-slate-700 text-slate-300 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider">
                  {item.isTv ? "SÉRIE" : "FILME"}
                </div>

                {/* Hover overlay with Quick Download */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity p-3 flex flex-col justify-end gap-2">
                  <p className="text-[11px] text-slate-300 line-clamp-3 leading-tight">
                    {item.overview || "Sem sinopse."}
                  </p>
                  
                  <div className="space-y-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleAutoDownload(item)}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold shadow transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Baixar (Debrid)</span>
                    </button>
                    
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(item)}
                      className="w-full flex items-center justify-center gap-1.5 py-1 px-2 bg-slate-800/80 hover:bg-slate-700 text-slate-200 rounded-lg text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      <span>Detalhes / Streams</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Title & Info */}
              <div className="p-3 flex-1 flex flex-col justify-between">
                <div>
                  <h4 className="text-xs font-semibold text-slate-100 line-clamp-1 title" title={item.title}>
                    {item.title}
                  </h4>
                  <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1">
                    <span>{item.year || "—"}</span>
                    <span className="text-[10px] text-indigo-400 font-mono">ID {item.id}</span>
                  </div>
                </div>

                {/* Mobile / Direct Action button */}
                <button
                  type="button"
                  onClick={() => handleOpenDetails(item)}
                  className="mt-2.5 w-full md:hidden flex items-center justify-center gap-1 py-1 px-2 bg-[#1B1F26] hover:bg-[#252A33] text-slate-300 rounded text-[11px] font-medium"
                >
                  <span>Ver Opções</span>
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-6">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1.5 bg-[#13161B] border border-[#252A33] rounded-lg text-xs text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[#1B1F26] cursor-pointer"
          >
            Anterior
          </button>
          <span className="text-xs text-slate-400 font-mono px-2">
            Página {page} de {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1.5 bg-[#13161B] border border-[#252A33] rounded-lg text-xs text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[#1B1F26] cursor-pointer"
          >
            Próxima
          </button>
        </div>
      )}

      {/* Item Details & Custom Stream Selection Modal */}
      {selectedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#13161B] border border-[#252A33] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden relative">
            
            {/* Modal Backdrop Banner */}
            {selectedItem.backdrop && (
              <div className="relative h-44 w-full overflow-hidden bg-slate-900 flex-shrink-0">
                <img
                  src={selectedItem.backdrop}
                  alt={selectedItem.title}
                  className="w-full h-full object-cover opacity-35"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#13161B] via-[#13161B]/60 to-transparent" />
              </div>
            )}

            {/* Modal Close Button */}
            <button
              type="button"
              onClick={() => setSelectedItem(null)}
              className="absolute top-4 right-4 z-10 p-2 bg-black/60 hover:bg-black/80 text-slate-300 hover:text-white rounded-full transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* Media Title & Badges */}
              <div className="flex gap-4 items-start">
                {selectedItem.poster && (
                  <img
                    src={selectedItem.poster}
                    alt={selectedItem.title}
                    className="w-24 h-36 object-cover rounded-xl shadow-lg border border-[#252A33] flex-shrink-0"
                  />
                )}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
                      {selectedItem.isTv ? "SÉRIE" : "FILME"}
                    </span>
                    {selectedItem.year && (
                      <span className="text-xs text-slate-400 font-medium">{selectedItem.year}</span>
                    )}
                    {selectedItem.rating > 0 && (
                      <span className="flex items-center gap-1 text-xs font-bold text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded">
                        <Star className="w-3 h-3 fill-amber-400" />
                        {selectedItem.rating.toFixed(1)}
                      </span>
                    )}
                    {imdbId && (
                      <span className="text-[10px] text-amber-300 bg-black/60 border border-amber-500/30 px-1.5 py-0.5 rounded font-mono">
                        IMDB: {imdbId}
                      </span>
                    )}
                  </div>

                  <h2 className="text-lg font-bold text-slate-100">{selectedItem.title}</h2>
                  {selectedItem.originalTitle && selectedItem.originalTitle !== selectedItem.title && (
                    <p className="text-xs text-slate-400 italic">Título original: {selectedItem.originalTitle}</p>
                  )}
                  <p className="text-xs text-slate-300 leading-relaxed line-clamp-3 pt-1">
                    {selectedItem.overview || "Sem sinopse disponível."}
                  </p>
                </div>
              </div>

              {/* TV Series Season / Episode Selector */}
              {selectedItem.isTv && seasons.length > 0 && (
                <div className="bg-[#1B1F26] p-4 rounded-xl border border-[#252A33] space-y-3">
                  <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Tv className="w-3.5 h-3.5 text-indigo-400" /> Selecionar Temporada & Episódio
                  </span>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Temporada</label>
                      <select
                        value={selectedSeason}
                        onChange={(e) => {
                          const s = Number(e.target.value);
                          setSelectedSeason(s);
                          setSelectedEpisode(1);
                          setTargetFolder(`/Séries/${selectedItem.title}/Temporada ${String(s).padStart(2, "0")}`);
                        }}
                        className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500"
                      >
                        {seasons.map((s: any) => (
                          <option key={s.id || s.season_number} value={s.season_number}>
                            {s.name || `Temporada ${s.season_number}`} ({s.episode_count || "?"} episódios)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Episódio</label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={selectedEpisode}
                        onChange={(e) => setSelectedEpisode(Math.max(1, Number(e.target.value)))}
                        className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Destination Folder Path */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Pasta de Destino no Explorador de Arquivos:
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={targetFolder}
                    onChange={(e) => setTargetFolder(e.target.value)}
                    className="flex-1 bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                  />
                </div>
                <p className="text-[10px] text-slate-500">
                  O vídeo e o arquivo de metadados <code className="text-slate-400 font-mono">.json</code> serão salvos nesta pasta e vinculados automaticamente à biblioteca.
                </p>
              </div>

              {/* Download Actions */}
              <div className="space-y-3 pt-2">
                <button
                  type="button"
                  onClick={() => handleAutoDownload(selectedItem)}
                  className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Zap className="w-4 h-4 text-amber-300" />
                  <span>1-Clique: Baixar Melhor Torrent & Gerar .JSON</span>
                </button>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs text-slate-400">Quer escolher a qualidade específica?</span>
                  <button
                    type="button"
                    onClick={handleFetchStreams}
                    disabled={loadingStreams}
                    className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold underline flex items-center gap-1 cursor-pointer"
                  >
                    {loadingStreams ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                    <span>Buscar Streams / Torrents</span>
                  </button>
                </div>
              </div>

              {/* Torrents Stream List (If searched manually) */}
              {streams.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#252A33]">
                  <span className="text-xs font-semibold text-slate-200">
                    Fontes disponíveis ({streams.length}):
                  </span>
                  <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                    {streams.map((stream, idx) => (
                      <div
                        key={idx}
                        onClick={() => setSelectedStream(stream)}
                        className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-colors flex items-center justify-between ${
                          selectedStream?.magnet === stream.magnet
                            ? "bg-indigo-950/40 border-indigo-500 text-slate-100"
                            : "bg-[#1B1F26] border-[#252A33] text-slate-300 hover:bg-[#252A33]"
                        }`}
                      >
                        <div className="space-y-0.5 max-w-[80%]">
                          <p className="font-medium line-clamp-1">{stream.name}</p>
                          <div className="flex items-center gap-3 text-[10px] text-slate-400">
                            <span>Tamanho: {stream.size || "N/A"}</span>
                            <span className="text-emerald-400 font-semibold">👤 {stream.seeders ?? stream.seeds ?? 0} seeds</span>
                            <span className="text-slate-500 font-mono">{stream.source}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAutoDownload(selectedItem, stream.magnet);
                          }}
                          className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-[11px] font-semibold cursor-pointer"
                        >
                          Baixar Este
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {streamsError && (
                <div className="p-3 bg-red-950/40 border border-red-800/40 rounded-xl text-xs text-red-200">
                  {streamsError}
                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {/* Live Download Status & Progress Overlay Modal */}
      {(isDownloading || downloadSuccessItem || downloadError) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#13161B] border border-[#252A33] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5 text-center">
            
            {isDownloading && (
              <>
                <div className="w-12 h-12 bg-indigo-500/10 border border-indigo-500/30 rounded-full flex items-center justify-center mx-auto text-indigo-400 animate-pulse">
                  <Download className="w-6 h-6 animate-bounce" />
                </div>

                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-100">Processando Download</h3>
                  <p className="text-xs text-slate-400">{downloadStatusText}</p>
                </div>

                {downloadProgress !== null && (
                  <div className="space-y-1.5">
                    <div className="w-full bg-[#1B1F26] rounded-full h-2 overflow-hidden border border-[#252A33]">
                      <div
                        className="bg-indigo-500 h-full transition-all duration-300 rounded-full"
                        style={{ width: `${downloadProgress}%` }}
                      />
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">{downloadProgress}%</span>
                  </div>
                )}
              </>
            )}

            {downloadSuccessItem && (
              <>
                <div className="w-12 h-12 bg-emerald-500/10 border border-emerald-500/30 rounded-full flex items-center justify-center mx-auto text-emerald-400">
                  <CheckCircle2 className="w-6 h-6" />
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-emerald-400">Download Concluído com Sucesso!</h3>
                  <p className="text-xs text-slate-200 font-medium">
                    &ldquo;{downloadSuccessItem.title}&rdquo;
                  </p>
                  <p className="text-[11px] text-slate-400">
                    O arquivo de vídeo e os metadados <code className="text-indigo-300 font-mono">.json</code> já estão disponíveis no Explorador de Arquivos na pasta:
                  </p>
                  <p className="text-xs font-mono text-indigo-300 bg-indigo-950/40 border border-indigo-800/40 py-1 px-2 rounded">
                    {downloadSuccessItem.folderPath}
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  {onNavigateToFiles && (
                    <button
                      type="button"
                      onClick={() => {
                        const folder = downloadSuccessItem.folderPath;
                        setDownloadSuccessItem(null);
                        setSelectedItem(null);
                        onNavigateToFiles(folder);
                      }}
                      className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer"
                    >
                      Abrir no Explorador
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDownloadSuccessItem(null);
                      setSelectedItem(null);
                    }}
                    className="flex-1 py-2 px-3 bg-[#1B1F26] hover:bg-[#252A33] text-slate-300 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                  >
                    Concluir
                  </button>
                </div>
              </>
            )}

            {downloadError && (
              <>
                <div className="w-12 h-12 bg-red-500/10 border border-red-500/30 rounded-full flex items-center justify-center mx-auto text-red-400">
                  <AlertCircle className="w-6 h-6" />
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-red-400">Falha no Download</h3>
                  <p className="text-xs text-red-200/90 leading-relaxed">{downloadError}</p>
                </div>

                <button
                  type="button"
                  onClick={() => setDownloadError("")}
                  className="w-full py-2 px-3 bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                >
                  Fechar
                </button>
              </>
            )}

          </div>
        </div>
      )}

      {/* API Key Modal */}
      {showKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
          <div className="bg-[#13161B] border border-[#252A33] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3">
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                Configurar Chaves TMDB & Real-Debrid
              </h3>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveKeys} className="space-y-4">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-300">
                  TMDB API Key (v3)
                </label>
                <input
                  type="password"
                  value={tmdbKeyInput}
                  onChange={(e) => setTmdbKeyInput(e.target.value)}
                  placeholder="Cole sua API Key do TheMovieDB..."
                  className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-2 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                />
                <p className="text-[10px] text-slate-500">
                  Permite buscar filmes e séries completos em português (pt-BR).
                </p>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-300">
                  Real-Debrid API Token
                </label>
                <input
                  type="password"
                  value={rdKeyInput}
                  onChange={(e) => setRdKeyInput(e.target.value)}
                  placeholder="Cole seu token de API do Real-Debrid..."
                  className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-2 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                />
                <p className="text-[10px] text-slate-500">
                  Necessário para desbloquear e baixar torrents instantaneamente.
                </p>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowKeyModal(false)}
                  className="flex-1 py-2 px-3 bg-[#1B1F26] hover:bg-[#252A33] text-slate-300 rounded-lg text-xs font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingKeys}
                  className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingKeys ? "Salvando..." : "Salvar Chaves"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
