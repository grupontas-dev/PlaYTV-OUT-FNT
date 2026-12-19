import React, { useState, useEffect, useMemo } from "react";
import {
  Search,
  Loader2,
  X,
  Check,
  Download,
  Film,
  Tv,
  SlidersHorizontal
} from "lucide-react";

interface TmdbImporterModalProps {
  onClose: () => void;
  onRefresh: () => void;
  targetFolder: string;
}

interface TorrentSource {
  name: string;
  size: string;
  seeds: number;
  seeders?: number;
  peers?: number;
  magnet: string;
  source: string;
  fileIdx?: number;
  infoHash?: string;
  isDirectUrl?: boolean;
}

interface TorrentFileItem {
  id: number;
  path: string;
  bytes: number;
  selected: boolean;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function parseSizeToMb(sizeStr: string): number {
  const m = String(sizeStr || "").match(/([\d.]+)\s*(GB|MB|KB)/i);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const val = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === "GB") return val * 1024;
  if (unit === "KB") return val / 1024;
  return val;
}

export default function TmdbImporterModal({
  onClose,
  onRefresh,
  targetFolder
}: TmdbImporterModalProps) {
  const [apiConfig, setApiConfig] = useState({ hasTmdb: false, hasRd: false });
  const [tmdbKeyInput, setTmdbKeyInput] = useState("");
  const [rdKeyInput, setRdKeyInput] = useState("");
  const [showConfigKeys, setShowConfigKeys] = useState(false);
  const [savingKeys, setSavingKeys] = useState(false);

  const [tmdbQuery, setTmdbQuery] = useState("");
  const [searchingTmdb, setSearchingTmdb] = useState(false);
  const [tmdbResults, setTmdbResults] = useState<any[]>([]);
  const [tmdbError, setTmdbError] = useState("");

  const [selectedMedia, setSelectedMedia] = useState<any | null>(null);
  const [fetchingDetails, setFetchingDetails] = useState(false);
  const [seasonsList, setSeasonsList] = useState<any[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [selectedEpisode, setSelectedEpisode] = useState<number>(1);
  const [mediaImdbId, setMediaImdbId] = useState<string>("");

  const [scanningTorrents, setScanningTorrents] = useState(false);
  const [torrentResults, setTorrentResults] = useState<TorrentSource[]>([]);
  const [availableSources, setAvailableSources] = useState<string[]>([]);
  const [sourceFilter, setSourceFilter] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<"seeds" | "size" | "direct">("seeds");
  const [customTorrentQuery, setCustomTorrentQuery] = useState("");
  const [torrentError, setTorrentError] = useState("");

  // Explicit user-selected source
  const [selectedTorrent, setSelectedTorrent] = useState<TorrentSource | null>(null);
  const [manualFilePick, setManualFilePick] = useState<boolean>(true);
  const [submittingDownload, setSubmittingDownload] = useState(false);

  // Real-Debrid active download & manual file picker state
  const [rdActiveId, setRdActiveId] = useState<string | null>(null);
  const [rdStatus, setRdStatus] = useState<any | null>(null);
  const [pendingFiles, setPendingFiles] = useState<TorrentFileItem[]>([]);
  const [chosenFileIds, setChosenFileIds] = useState<number[]>([]);
  const [monitoringDownload, setMonitoringDownload] = useState(false);
  const [monitorError, setMonitorError] = useState("");

  const checkApiKeys = async () => {
    try {
      const res = await fetch("/api/tmdb/config");
      const data = await res.json();
      if (res.ok && data.success) {
        setApiConfig({ hasTmdb: data.hasTmdb, hasRd: data.hasRd });
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    checkApiKeys();
  }, []);

  const filteredTorrents = useMemo(() => {
    let list = [...torrentResults];
    if (sourceFilter !== "ALL") {
      list = list.filter((t) => t.source === sourceFilter);
    }
    if (customTorrentQuery.trim()) {
      const q = customTorrentQuery.toLowerCase();
      list = list.filter(
        (t) =>
          (t.name || "").toLowerCase().includes(q) ||
          (t.source || "").toLowerCase().includes(q)
      );
    }
    if (sortBy === "size") {
      list.sort((a, b) => parseSizeToMb(a.size) - parseSizeToMb(b.size));
    } else if (sortBy === "direct") {
      list.sort((a, b) => Number(Boolean(b.isDirectUrl)) - Number(Boolean(a.isDirectUrl)) || (b.seeders ?? b.seeds ?? 0) - (a.seeders ?? a.seeds ?? 0));
    } else {
      list.sort((a, b) => (b.seeders ?? b.seeds ?? 0) - (a.seeders ?? a.seeds ?? 0));
    }
    return list;
  }, [torrentResults, sourceFilter, customTorrentQuery, sortBy]);

  const handleSaveApiKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingKeys(true);
    try {
      const res = await fetch("/api/tmdb/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbApiKey: tmdbKeyInput, realDebridApiKey: rdKeyInput })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        window.alert("Chaves atualizadas com sucesso.");
        setShowConfigKeys(false);
        checkApiKeys();
      } else {
        window.alert(data.error || "Não foi possível salvar as chaves.");
      }
    } catch {
      window.alert("Erro de conexão ao salvar as chaves.");
    } finally {
      setSavingKeys(false);
    }
  };

  const handleTmdbSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tmdbQuery.trim()) return;
    setSearchingTmdb(true);
    setTmdbError("");
    setTmdbResults([]);
    setSelectedMedia(null);
    setTorrentResults([]);
    setSelectedTorrent(null);
    setPendingFiles([]);
    try {
      const res = await fetch(`/api/tmdb/search?query=${encodeURIComponent(tmdbQuery)}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setTmdbResults(data.results || []);
        if ((data.results || []).length === 0) {
          setTmdbError("Nenhum título encontrado.");
        }
      } else {
        setTmdbError(data.error || "Falha ao pesquisar no TMDB.");
      }
    } catch (err: any) {
      setTmdbError("Erro de comunicação: " + err.message);
    } finally {
      setSearchingTmdb(false);
    }
  };

  const fetchTorrentsFromServer = async (params: {
    imdbId: string;
    isTv?: boolean;
    season?: number;
    episode?: number;
    title?: string;
    year?: string;
  }) => {
    setScanningTorrents(true);
    setTorrentError("");
    setSelectedTorrent(null);
    setSourceFilter("ALL");
    try {
      const qs = new URLSearchParams({ imdbId: params.imdbId });
      if (params.isTv) {
        qs.set("type", "series");
        qs.set("season", String(params.season || 1));
        qs.set("episode", String(params.episode || 1));
      } else {
        if (params.title) qs.set("title", params.title);
        if (params.year) qs.set("year", params.year);
      }

      const res = await fetch(`/api/real-debrid/torrents/search?${qs.toString()}`);
      const data = await res.json();
      if (res.ok && data.success) {
        const list: TorrentSource[] = (data.results || data.torrents || []).map((t: any) => ({
          ...t,
          seeds: t.seeders ?? t.seeds ?? 0,
          seeders: t.seeders ?? t.seeds ?? 0
        }));
        setTorrentResults(list);
        const srcs: string[] = Array.isArray(data.sources)
          ? data.sources
          : Array.from(new Set(list.map((t) => t.source))).sort();
        setAvailableSources(srcs);
        if (list.length === 0) {
          setTorrentError("Nenhuma fonte localizada para este título.");
        }
      } else {
        setTorrentResults([]);
        setAvailableSources([]);
        setTorrentError(data.error || "Não foi possível consultar as fontes.");
      }
    } catch (err: any) {
      setTorrentError("Erro ao pesquisar fontes: " + err.message);
    } finally {
      setScanningTorrents(false);
    }
  };

  const selectMediaItem = async (media: any) => {
    setSelectedMedia(media);
    setTorrentResults([]);
    setAvailableSources([]);
    setSelectedTorrent(null);
    setPendingFiles([]);
    setTorrentError("");
    setSeasonsList([]);
    setMediaImdbId("");

    setFetchingDetails(true);
    try {
      const typeParam = media.isTv ? "tv" : "movie";
      const res = await fetch(`/api/tmdb/details/${typeParam}/${media.id}`);
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.details.imdb_id) {
          setMediaImdbId(data.details.imdb_id);
        } else {
          setTorrentError("ID IMDB não encontrado para este título.");
        }
        if (media.isTv && Array.isArray(data.details.seasons)) {
          const valid = data.details.seasons.filter((s: any) => s.season_number > 0);
          setSeasonsList(valid);
          if (valid.length > 0) setSelectedSeason(valid[0].season_number);
        }
        if (!media.isTv && data.details.imdb_id) {
          fetchTorrentsFromServer({
            imdbId: data.details.imdb_id,
            title: media.title,
            year: media.year
          });
        }
      }
    } catch {
      setTorrentError("Erro ao buscar detalhes no TMDB.");
    } finally {
      setFetchingDetails(false);
    }
  };

  useEffect(() => {
    if (selectedMedia?.isTv && mediaImdbId) {
      fetchTorrentsFromServer({
        imdbId: mediaImdbId,
        isTv: true,
        season: selectedSeason,
        episode: selectedEpisode
      });
    }
  }, [selectedSeason, selectedEpisode, mediaImdbId]);

  const handleStartDownload = async (tor: TorrentSource) => {
    if (!tor.isDirectUrl && !apiConfig.hasRd) {
      window.alert("Configure a chave do Real-Debrid antes de baixar.");
      return;
    }

    const forcedTitle = selectedMedia?.isTv
      ? `${selectedMedia.name || selectedMedia.title} - S${String(selectedSeason).padStart(2, "0")}E${String(selectedEpisode).padStart(2, "0")}`
      : selectedMedia?.title || tor.name;
    const fallbackDuration = selectedMedia?.isTv ? 2400 : 7200;

    setSubmittingDownload(true);
    setMonitorError("");
    setPendingFiles([]);
    try {
      const res = await fetch("/api/real-debrid/torrents/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          magnet: tor.magnet,
          title: forcedTitle,
          type: selectedMedia?.isTv ? "Série" : "Filme",
          duration: fallbackDuration,
          tmdbId: selectedMedia?.id ? String(selectedMedia.id) : undefined,
          backdropUrl: selectedMedia?.backdrop,
          posterUrl: selectedMedia?.poster,
          targetFolder,
          fileIdx: tor.fileIdx,
          selectMode: manualFilePick && !tor.isDirectUrl ? "manual" : "auto"
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.isDirectImport) {
          window.alert("Link adicionado à biblioteca com sucesso.");
          onRefresh();
          onClose();
        } else if (data.needsFileSelection && Array.isArray(data.files) && data.files.length > 0) {
          setRdActiveId(data.torrentId);
          setPendingFiles(data.files);
          setChosenFileIds([data.files[0].id]);
        } else {
          setRdActiveId(data.torrentId);
          setMonitoringDownload(true);
        }
      } else {
        window.alert(data.error || "Não foi possível iniciar o download.");
      }
    } catch (err: any) {
      window.alert("Erro de comunicação: " + err.message);
    } finally {
      setSubmittingDownload(false);
    }
  };

  const handleConfirmSelectedFiles = async () => {
    if (!rdActiveId || chosenFileIds.length === 0) return;
    setSubmittingDownload(true);
    try {
      const res = await fetch(`/api/real-debrid/torrents/${rdActiveId}/select-files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileIds: chosenFileIds })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setPendingFiles([]);
        setMonitoringDownload(true);
      } else {
        window.alert(data.error || "Erro ao confirmar arquivos selecionados.");
      }
    } finally {
      setSubmittingDownload(false);
    }
  };

  useEffect(() => {
    if (!monitoringDownload || !rdActiveId) return;
    const interval = setInterval(async () => {
      try {
        const typeParam = selectedMedia?.isTv ? "Série" : "Filme";
        const qs = new URLSearchParams({
          type: typeParam,
          tmdbId: String(selectedMedia?.id || ""),
          backdropUrl: selectedMedia?.backdrop || "",
          posterUrl: selectedMedia?.poster || "",
          targetFolder: targetFolder || ""
        });
        const res = await fetch(`/api/real-debrid/torrents/status/${rdActiveId}?${qs.toString()}`);
        const data = await res.json();
        if (res.ok && data.success) {
          setRdStatus(data);
          if (data.status === "waiting_files_selection" && Array.isArray(data.files) && data.files.length > 0) {
            setMonitoringDownload(false);
            setPendingFiles(data.files);
            setChosenFileIds([data.files[0].id]);
          } else if (data.status === "downloaded") {
            setMonitoringDownload(false);
            clearInterval(interval);
            window.alert("Download concluído e adicionado à biblioteca.");
            onRefresh();
            onClose();
          } else if (data.status === "error" || data.status === "dead" || data.status === "magnet_error") {
            setMonitoringDownload(false);
            clearInterval(interval);
            setMonitorError("Erro no Real-Debrid: " + data.status);
          }
        }
      } catch {
        // ignore transient polling errors
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [monitoringDownload, rdActiveId, selectedMedia, targetFolder]);

  return (
    <div className="mt-6 w-full" id="tmdb-importer-section">
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#252A33]">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Buscar e baixar via Real-Debrid
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Destino: <span className="text-slate-200 font-mono">{targetFolder || "/"}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowConfigKeys((v) => !v)}
              className="px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-xs font-medium text-slate-200 cursor-pointer"
            >
              Chaves API ({apiConfig.hasTmdb && apiConfig.hasRd ? "OK" : "Pendente"})
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
              aria-label="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {showConfigKeys && (
            <form
              onSubmit={handleSaveApiKeys}
              className="p-4 bg-[#0D0F12] border border-[#252A33] rounded-lg space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">TMDB API Key</label>
                  <input
                    type="password"
                    value={tmdbKeyInput}
                    onChange={(e) => setTmdbKeyInput(e.target.value)}
                    placeholder={apiConfig.hasTmdb ? "Configurada" : "Cole a chave TMDB"}
                    className="w-full px-3 py-2 rounded-lg bg-[#13161B] border border-[#252A33] text-sm text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Real-Debrid API Key</label>
                  <input
                    type="password"
                    value={rdKeyInput}
                    onChange={(e) => setRdKeyInput(e.target.value)}
                    placeholder={apiConfig.hasRd ? "Configurada" : "Cole o token Real-Debrid"}
                    className="w-full px-3 py-2 rounded-lg bg-[#13161B] border border-[#252A33] text-sm text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingKeys}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {savingKeys ? "Salvando..." : "Salvar chaves"}
              </button>
            </form>
          )}

          {/* TMDB Search */}
          <form onSubmit={handleTmdbSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tmdbQuery}
                onChange={(e) => setTmdbQuery(e.target.value)}
                placeholder="Pesquise um filme, série ou anime..."
                className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#0D0F12] border border-[#252A33] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                required
              />
            </div>
            <button
              type="submit"
              disabled={searchingTmdb || !apiConfig.hasTmdb}
              className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {searchingTmdb ? <Loader2 className="w-4 h-4 animate-spin" /> : "Buscar"}
            </button>
          </form>

          {tmdbError && <p className="text-sm text-rose-400">{tmdbError}</p>}

          {/* TMDB Results */}
          {tmdbResults.length > 0 && !selectedMedia && (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3">
              {tmdbResults.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectMediaItem(item)}
                  className="text-left bg-[#0D0F12] border border-[#252A33] hover:border-rose-500 rounded-lg overflow-hidden transition-colors cursor-pointer"
                >
                  <div className="aspect-[2/3] w-full bg-[#1B1F26] flex items-center justify-center">
                    {item.poster ? (
                      <img src={item.poster} alt={item.title} className="w-full h-full object-cover" />
                    ) : (
                      <Film className="w-6 h-6 text-slate-600" />
                    )}
                  </div>
                  <div className="p-2.5">
                    <p className="text-xs font-medium text-slate-100 truncate">{item.title}</p>
                    <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1">
                      {item.isTv ? <Tv className="w-3 h-3" /> : <Film className="w-3 h-3" />}
                      <span>{item.year || "—"}</span>
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Selected Title + Source Picker */}
          {selectedMedia && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-4 p-4 rounded-lg bg-[#0D0F12] border border-[#252A33]">
                {selectedMedia.poster && (
                  <img
                    src={selectedMedia.poster}
                    alt={selectedMedia.title}
                    className="w-20 h-28 rounded-md object-cover shrink-0 border border-[#252A33]"
                  />
                )}
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-slate-100">{selectedMedia.title}</h3>
                      <p className="text-xs text-slate-400">
                        {selectedMedia.isTv ? "Série" : "Filme"} · {selectedMedia.year || "—"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMedia(null);
                        setSelectedTorrent(null);
                        setPendingFiles([]);
                      }}
                      className="text-xs text-slate-400 hover:text-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      Trocar título
                    </button>
                  </div>

                  {selectedMedia.isTv && seasonsList.length > 0 && (
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <label className="text-xs text-slate-400 flex items-center gap-2">
                        Temporada
                        <select
                          value={selectedSeason}
                          onChange={(e) => setSelectedSeason(Number(e.target.value))}
                          className="px-2.5 py-1 rounded-md bg-[#13161B] border border-[#252A33] text-xs text-slate-100"
                        >
                          {seasonsList.map((s: any) => (
                            <option key={s.season_number} value={s.season_number}>
                              T{s.season_number} ({s.episode_count} eps)
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-xs text-slate-400 flex items-center gap-2">
                        Episódio
                        <input
                          type="number"
                          min={1}
                          value={selectedEpisode}
                          onChange={(e) => setSelectedEpisode(Number(e.target.value))}
                          className="w-16 px-2 py-1 rounded-md bg-[#13161B] border border-[#252A33] text-xs text-slate-100"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>

              {/* Manual multi-file picker inside a selected torrent */}
              {pendingFiles.length > 0 && (
                <div className="p-4 rounded-lg bg-[#0D0F12] border border-amber-500/40 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-medium text-slate-100">
                      Escolha o arquivo dentro do torrent
                    </h4>
                    <span className="text-xs text-slate-400">
                      {chosenFileIds.length} selecionado(s)
                    </span>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-[#252A33] border border-[#252A33] rounded-lg">
                    {pendingFiles.map((file) => {
                      const checked = chosenFileIds.includes(file.id);
                      return (
                        <label
                          key={file.id}
                          className={`flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer ${
                            checked ? "bg-[#1B1F26] text-slate-100" : "text-slate-300 hover:bg-[#13161B]"
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setChosenFileIds((prev) =>
                                  prev.includes(file.id)
                                    ? prev.filter((id) => id !== file.id)
                                    : [...prev, file.id]
                                )
                              }
                              className="accent-rose-600"
                            />
                            <span className="truncate font-mono">{file.path}</span>
                          </span>
                          <span className="font-mono text-slate-400 shrink-0">
                            {formatBytes(file.bytes)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingFiles([])}
                      className="px-3 py-2 rounded-lg border border-[#252A33] text-xs text-slate-300 hover:text-white cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={chosenFileIds.length === 0 || submittingDownload}
                      onClick={handleConfirmSelectedFiles}
                      className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {submittingDownload ? "Enviando..." : "Baixar arquivo(s) selecionado(s)"}
                    </button>
                  </div>
                </div>
              )}

              {/* Download progress monitor */}
              {monitoringDownload && (
                <div className="p-6 rounded-lg bg-[#0D0F12] border border-[#252A33] flex flex-col items-center gap-2 text-center">
                  <Loader2 className="w-6 h-6 animate-spin text-rose-500" />
                  <p className="text-sm font-medium text-slate-100">
                    Baixando no Real-Debrid ({rdStatus?.progress || 0}%)
                  </p>
                  <p className="text-xs text-slate-400 font-mono">
                    {rdStatus?.status || "Conectando..."} · {rdStatus?.filename || ""}
                  </p>
                </div>
              )}

              {monitorError && <p className="text-sm text-rose-400">{monitorError}</p>}

              {/* Source list with explicit provider filter + selection */}
              {!monitoringDownload && pendingFiles.length === 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 justify-between">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span>{filteredTorrents.length} fonte(s) disponível(is)</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={sourceFilter}
                        onChange={(e) => {
                          setSourceFilter(e.target.value);
                          setSelectedTorrent(null);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs text-slate-200"
                        title="Filtrar por provedor/fonte"
                      >
                        <option value="ALL">Todas as fontes</option>
                        {availableSources.map((src) => (
                          <option key={src} value={src}>
                            {src}
                          </option>
                        ))}
                      </select>
                      <select
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as "seeds" | "size" | "direct")}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs text-slate-200"
                      >
                        <option value="seeds">Mais seeders</option>
                        <option value="size">Menor tamanho</option>
                        <option value="direct">Streams diretos primeiro</option>
                      </select>
                      <input
                        type="text"
                        value={customTorrentQuery}
                        onChange={(e) => setCustomTorrentQuery(e.target.value)}
                        placeholder="Filtrar (ex: PT-BR, 1080p)"
                        className="px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] text-xs text-slate-100 placeholder:text-slate-500 w-44 focus:outline-none focus:border-rose-500"
                      />
                    </div>
                  </div>

                  {fetchingDetails || scanningTorrents ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-rose-500" />
                      <span>Buscando fontes disponíveis...</span>
                    </div>
                  ) : torrentError ? (
                    <p className="text-sm text-rose-400">{torrentError}</p>
                  ) : (
                    <>
                      <div className="max-h-72 overflow-y-auto border border-[#252A33] rounded-lg divide-y divide-[#252A33] bg-[#0D0F12]">
                        {filteredTorrents.map((tor, i) => {
                          const isSelected = selectedTorrent?.magnet === tor.magnet;
                          const seedCount = tor.seeders ?? tor.seeds ?? 0;
                          return (
                            <div
                              key={`${tor.magnet}-${i}`}
                              onClick={() => setSelectedTorrent(tor)}
                              className={`flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                                isSelected
                                  ? "bg-[#1B1F26]"
                                  : "hover:bg-[#13161B]"
                              }`}
                            >
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                <span
                                  className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                                    isSelected
                                      ? "border-rose-500 bg-rose-600 text-white"
                                      : "border-slate-600"
                                  }`}
                                >
                                  {isSelected && <Check className="w-2.5 h-2.5" />}
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs text-slate-100 truncate" title={tor.name}>
                                    {tor.name}
                                  </p>
                                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                                    {tor.source} · {tor.size} · {seedCount} seeders
                                    {tor.isDirectUrl ? " · Link direto" : ""}
                                  </p>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                        {filteredTorrents.length === 0 && (
                          <div className="p-4 text-xs text-slate-500 text-center">
                            Nenhuma fonte corresponde ao filtro.
                          </div>
                        )}
                      </div>

                      {/* Sticky selection action bar */}
                      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-[#0D0F12] border border-[#252A33]">
                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={manualFilePick}
                            onChange={(e) => setManualFilePick(e.target.checked)}
                            className="accent-rose-600"
                          />
                          <span>Escolher arquivo manualmente se o torrent tiver vários</span>
                        </label>
                        <button
                          type="button"
                          disabled={!selectedTorrent || submittingDownload}
                          onClick={() => selectedTorrent && handleStartDownload(selectedTorrent)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {submittingDownload
                              ? "Iniciando..."
                              : selectedTorrent?.isDirectUrl
                                ? "Importar fonte selecionada"
                                : "Baixar fonte selecionada"}
                          </span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
