/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from "react";
import {
  Radio,
  FolderOpen,
  Calendar,
  Sparkles,
  Settings as SettingsIcon,
  ExternalLink,
  RefreshCw,
  Menu,
  X,
  CheckCircle2,
  AlertCircle,
  Info,
  BarChart3,
  Film
} from "lucide-react";
import {
  Content,
  Asset,
  PlaylistScheduleItem,
  PlayoutConfig,
  NowPlayingState,
  PlayoutLog,
  Series
} from "./types.js";

function isDynamicImportError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "");
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk|ChunkLoadError/i.test(
    msg
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    const delays = [350, 800, 1400];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === delays.length) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
    if (isDynamicImportError(lastError) && typeof window !== "undefined") {
      try {
        const key = "playout_chunk_reload_at";
        const lastReload = Number(window.sessionStorage.getItem(key) || "0");
        const now = Date.now();
        if (!lastReload || now - lastReload > 15000) {
          window.sessionStorage.setItem(key, String(now));
          window.location.reload();
          return await new Promise<never>(() => {});
        }
      } catch {
        // sessionStorage blocked; let ErrorBoundary handle cleanly
      }
    }
    throw lastError;
  });
}

const Dashboard = lazyWithRetry(() => import("./components/Dashboard.js"));
const AssetsLibrary = lazyWithRetry(() => import("./components/AssetsLibrary.js"));
const SchedulesGrid = lazyWithRetry(() => import("./components/SchedulesGrid.js"));
const SystemSettings = lazyWithRetry(() => import("./components/SystemSettings.js"));
const OverlaysHtml = lazyWithRetry(() => import("./components/OverlaysHtml.js"));
const OverlaysManager = lazyWithRetry(() => import("./components/OverlaysManager.js"));
const FileExplorer = lazyWithRetry(() => import("./components/FileExplorer.js"));
const ProgramScheduler = lazyWithRetry(() => import("./components/ProgramScheduler.js"));
const PlaylistsManager = lazyWithRetry(() => import("./components/PlaylistsManager.js"));
const GoogleAdsTransparency = lazyWithRetry(() => import("./components/GoogleAdsTransparency.js"));
const VisualScheduleGrid = lazyWithRetry(() => import("./components/VisualScheduleGrid.js"));
const Documentation = lazyWithRetry(() => import("./components/Documentation.js"));
const AudienceStatsPanel = lazyWithRetry(() => import("./components/AudienceStatsPanel.js"));
const TmdbCatalog = lazyWithRetry(() => import("./components/TmdbCatalog.js"));

type SectionId = "live" | "ibope" | "tmdb" | "files" | "schedule" | "ads" | "settings";
type ScheduleSubTab = "queue" | "grid" | "playlists" | "rules";
type AdsSubTab = "breaks" | "overlays" | "google-ads";
type SettingsSubTab = "general" | "docs";

interface NavItem {
  id: SectionId;
  label: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { id: "live", label: "Ao vivo", icon: <Radio className="w-4 h-4" /> },
  { id: "ibope", label: "Ibope", icon: <BarChart3 className="w-4 h-4" /> },
  { id: "tmdb", label: "Catálogo TMDB", icon: <Film className="w-4 h-4" /> },
  { id: "files", label: "Arquivos", icon: <FolderOpen className="w-4 h-4" /> },
  { id: "schedule", label: "Programação", icon: <Calendar className="w-4 h-4" /> },
  { id: "ads", label: "Comerciais e overlays", icon: <Sparkles className="w-4 h-4" /> },
  { id: "settings", label: "Configurações", icon: <SettingsIcon className="w-4 h-4" /> }
];

const SECTION_TITLES: Record<SectionId, string> = {
  live: "Ao vivo",
  ibope: "Ibope — Audiência em tempo real",
  tmdb: "Catálogo TMDB & Downloader",
  files: "Arquivos",
  schedule: "Programação",
  ads: "Comerciais e overlays",
  settings: "Configurações"
};

function detectOverlayMode(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return (
    window.location.pathname === "/live" ||
    (params.get("overlay") === "true" && params.get("compositor") === "true")
  );
}

function SubTabBar<T extends string>({
  tabs,
  active,
  onChange
}: {
  tabs: { id: T; label: string }[];
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="flex items-center gap-1 border-b border-[#252A33] mb-6 overflow-x-auto">
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`px-3.5 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors cursor-pointer ${
              isActive
                ? "border-rose-600 text-slate-100"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export default function App() {
  const [isOverlayOnly] = useState<boolean>(detectOverlayMode);
  const [activeSection, setActiveSection] = useState<SectionId>("live");
  const [scheduleSubTab, setScheduleSubTab] = useState<ScheduleSubTab>("queue");
  const [adsSubTab, setAdsSubTab] = useState<AdsSubTab>("breaks");
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>("general");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [explorerInitialFolder, setExplorerInitialFolder] = useState<string | undefined>(undefined);

  const [isPlaying, setIsPlaying] = useState(true);
  const [toasts, setToasts] = useState<
    { id: string; message: string; type: "success" | "error" | "info" }[]
  >([]);
  const [nowPlaying, setNowPlaying] = useState<NowPlayingState | null>(null);
  const [config, setConfig] = useState<PlayoutConfig | null>(null);
  const [contents, setContents] = useState<Content[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [schedules, setSchedules] = useState<
    (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[]
  >([]);
  const [logs, setLogs] = useState<PlayoutLog[]>([]);
  const [downloads, setDownloads] = useState<{
    active: any[];
    logs: any[];
    cachedIds: string[];
  }>({ active: [], logs: [], cachedIds: [] });
  const [availableUpdateVersion, setAvailableUpdateVersion] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<string>(() =>
    typeof window !== "undefined"
      ? new Date().toLocaleTimeString("pt-BR", { hour12: false })
      : "00:00:00"
  );
  const dataVersionsRef = useRef({ contents: -1, assets: -1, schedules: -1 });

  // Live clock
  useEffect(() => {
    const tick = () => {
      setCurrentTime(new Date().toLocaleTimeString("pt-BR", { hour12: false }));
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, []);

  // Toast replacement for window.alert
  useEffect(() => {
    if (typeof window === "undefined") return;
    const originalAlert = window.alert;
    window.alert = (message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const text = String(message ?? "");
      const lower = text.toLowerCase();
      const isError =
        lower.includes("erro") ||
        lower.includes("falha") ||
        lower.includes("invalid") ||
        lower.includes("não foi possível") ||
        lower.includes("fail");
      const isSuccess =
        lower.includes("sucesso") ||
        lower.includes("concluído") ||
        lower.includes("atualizado") ||
        lower.includes("salvas") ||
        lower.includes("registrados");
      const type = isError ? "error" : isSuccess ? "success" : "info";
      setToasts((prev) => [...prev.slice(-3), { id, message: text, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5000);
    };
    return () => {
      window.alert = originalAlert;
    };
  }, []);

  // Read cached GitHub update status (never triggers external GitHub requests directly)
  useEffect(() => {
    if (isOverlayOnly) return;
    let cancelled = false;
    const checkCachedUpdate = async () => {
      try {
        const res = await fetch("/api/updates/status");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled && data?.updateAvailable && data?.latest?.version) {
          setAvailableUpdateVersion(String(data.latest.version));
        } else if (!cancelled) {
          setAvailableUpdateVersion(null);
        }
      } catch {}
    };
    checkCachedUpdate();
    const timer = setInterval(checkCachedUpdate, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOverlayOnly]);

  const fetchHeavyData = useCallback(async () => {
    try {
      const [contentsRes, assetsRes, schedulesRes, downloadsRes] = await Promise.all([
        fetch("/api/contents"),
        fetch("/api/assets"),
        fetch("/api/playlist"),
        fetch("/api/downloads")
      ]);
      if (contentsRes.ok) setContents(await contentsRes.json());
      if (assetsRes.ok) setAssets(await assetsRes.json());
      if (schedulesRes.ok) setSchedules(await schedulesRes.json());
      if (downloadsRes.ok) setDownloads(await downloadsRes.json());
    } catch (e) {
      console.warn("Falha ao carregar listas:", e);
    }
  }, []);

  const fetchData = useCallback(
    async (forceHeavy = false) => {
      try {
        const [syncRes, statusRes] = await Promise.all([
          fetch("/api/sync"),
          fetch("/api/status")
        ]);
        if (syncRes.ok) {
          const syncData = await syncRes.json();
          setNowPlaying(syncData.nowPlaying);
          setIsPlaying(syncData.isPlaying);
          const v = syncData.versions || {};
          const prev = dataVersionsRef.current;
          if (
            forceHeavy ||
            prev.contents === -1 ||
            v.contents !== prev.contents ||
            v.assets !== prev.assets ||
            v.schedules !== prev.schedules
          ) {
            dataVersionsRef.current = {
              contents: v.contents || 0,
              assets: v.assets || 0,
              schedules: v.schedules || 0
            };
            fetchHeavyData();
          }
        }
        if (statusRes.ok) {
          const stats = await statusRes.json();
          setConfig(stats.config);
          setLogs(stats.logs || []);
        }
      } catch (e) {
        console.warn("Aguardando sincronia do servidor...", e);
      }
    },
    [fetchHeavyData]
  );

  useEffect(() => {
    if (isOverlayOnly) return;
    fetchData(true);
    let lastHeavySync = Date.now();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const shouldCheckHeavy = Date.now() - lastHeavySync > 15000;
      if (shouldCheckHeavy) lastHeavySync = Date.now();
      fetchData(shouldCheckHeavy);
    }, config?.vpsPollIntervalMs || 2000);
    return () => clearInterval(interval);
  }, [isOverlayOnly, config?.vpsPollIntervalMs, fetchData]);

  const handleSelectSection = (section: SectionId) => {
    setActiveSection(section);
    setMobileMenuOpen(false);
  };

  if (isOverlayOnly) {
    return (
      <Suspense fallback={null}>
        <OverlaysHtml />
      </Suspense>
    );
  }

  const stationName = config?.stationName || "FPlayout";
  const feedUrl = "/live";

  return (
    <div className="h-screen bg-[#0A0C10] text-slate-100 flex font-sans overflow-hidden">
      {/* Mobile backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-56 bg-[#12151C] border-r border-[#242936] flex flex-col shrink-0 transition-transform duration-150 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        <div className="h-14 px-4 border-b border-[#242936] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-rose-600 text-white flex items-center justify-center font-semibold text-xs shrink-0">
              FP
            </div>
            <span className="text-sm font-semibold text-slate-100 truncate">
              {stationName}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
            aria-label="Fechar menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSection(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? "bg-[#181C25] text-slate-100"
                    : "text-slate-400 hover:text-slate-200 hover:bg-[#181C25]/60"
                }`}
              >
                <span className={isActive ? "text-rose-500" : "text-slate-500"}>
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#242936] flex items-center justify-between text-xs text-slate-500">
          <span className="truncate">
            {nowPlaying?.content?.title ? (isPlaying ? "No ar" : "Pausado") : "Aguardando"}
          </span>
          <button
            type="button"
            onClick={() => fetchData(true)}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#181C25] transition-colors cursor-pointer"
            title="Atualizar dados"
            aria-label="Atualizar dados"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden bg-[#0A0C10]">
        <header className="h-14 border-b border-[#242936] bg-[#0A0C10] flex items-center justify-between px-4 lg:px-6 shrink-0 gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26] cursor-pointer"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base font-semibold text-slate-100 truncate">
              {SECTION_TITLES[activeSection]}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="text-sm font-mono text-slate-400 tabular-nums hidden sm:inline">
              {currentTime}
            </span>
            <a
              href={feedUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <span>Abrir Web TV</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <div className="max-w-[1440px] mx-auto">
            <Suspense
              fallback={
                <div className="py-12 text-center text-sm text-slate-400">
                  Carregando módulo...
                </div>
              }
            >
              {activeSection === "live" && (
                <Dashboard
                  nowPlaying={nowPlaying}
                  onRefresh={() => fetchData(true)}
                  logs={logs}
                  downloads={downloads}
                  contents={contents}
                  schedules={schedules}
                  onNavigate={(tab) => handleSelectSection(tab)}
                />
              )}

              {activeSection === "ibope" && (
                <div className="space-y-4">
                  <AudienceStatsPanel />
                </div>
              )}

              {activeSection === "tmdb" && (
                <TmdbCatalog
                  config={config}
                  onRefresh={() => fetchData(true)}
                  onNavigateToFiles={(folder) => {
                    if (folder) setExplorerInitialFolder(folder);
                    handleSelectSection("files");
                  }}
                />
              )}

              {activeSection === "files" && (
                <FileExplorer
                  onRefresh={() => fetchData(true)}
                  config={config}
                  initialFolder={explorerInitialFolder}
                />
              )}

              {activeSection === "schedule" && (
                <div>
                  <SubTabBar<ScheduleSubTab>
                    active={scheduleSubTab}
                    onChange={setScheduleSubTab}
                    tabs={[
                      { id: "queue", label: "Fila" },
                      { id: "grid", label: "Grade" },
                      { id: "playlists", label: "Playlists" },
                      { id: "rules", label: "Regras" }
                    ]}
                  />
                  {scheduleSubTab === "queue" && (
                    <SchedulesGrid
                      scheduleItems={schedules}
                      contents={contents}
                      onRefresh={() => fetchData(true)}
                      nowPlaying={nowPlaying}
                    />
                  )}
                  {scheduleSubTab === "grid" && (
                    <VisualScheduleGrid
                      onRefreshAll={() => fetchData(true)}
                      nowPlaying={nowPlaying}
                    />
                  )}
                  {scheduleSubTab === "playlists" && (
                    <PlaylistsManager onRefresh={() => fetchData(true)} />
                  )}
                  {scheduleSubTab === "rules" && (
                    <ProgramScheduler onCompiled={() => fetchData(true)} />
                  )}
                </div>
              )}

              {activeSection === "ads" && (
                <div>
                  <SubTabBar<AdsSubTab>
                    active={adsSubTab}
                    onChange={setAdsSubTab}
                    tabs={[
                      { id: "breaks", label: "Intervalos" },
                      { id: "overlays", label: "Overlays" },
                      { id: "google-ads", label: "Google Ads" }
                    ]}
                  />
                  {adsSubTab === "breaks" && (
                    <AssetsLibrary
                      assets={assets}
                      onRefresh={() => fetchData(true)}
                      onOpenGoogleAds={() => setAdsSubTab("google-ads")}
                    />
                  )}
                  {adsSubTab === "overlays" && (
                    <OverlaysManager onRefresh={() => fetchData(true)} />
                  )}
                  {adsSubTab === "google-ads" && (
                    <GoogleAdsTransparency
                      onAssetImported={() => fetchData(true)}
                      onNavigateToAssets={() => setAdsSubTab("breaks")}
                    />
                  )}
                </div>
              )}

              {activeSection === "settings" && (
                <div>
                  <SubTabBar<SettingsSubTab>
                    active={settingsSubTab}
                    onChange={setSettingsSubTab}
                    tabs={[
                      { id: "general", label: "Geral" },
                      { id: "docs", label: "API" }
                    ]}
                  />
                  {settingsSubTab === "general" && (
                    <SystemSettings
                      config={config}
                      onRefresh={() => fetchData(true)}
                    />
                  )}
                  {settingsSubTab === "docs" && <Documentation config={config} />}
                </div>
              )}
            </Suspense>
          </div>
        </main>
        
        {/* Footer Version Stamp */}
        <footer className="h-8 px-4 lg:px-6 bg-[#0A0C10] border-t border-[#242936] flex items-center justify-between text-[11px] font-mono text-slate-500 shrink-0">
          <span>{stationName} • Sistema de Transmissão Linear MCR</span>
          <div className="flex items-center gap-3 tabular-nums">
            {availableUpdateVersion && (
              <button
                type="button"
                onClick={() => {
                  setActiveSection("settings");
                  setSettingsSubTab("general");
                }}
                className="text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
              >
                Nova versão v{availableUpdateVersion} disponível
              </button>
            )}
            <span className="text-slate-400">
              Versão {typeof __APP_BUILD_VERSION__ !== "undefined" ? __APP_BUILD_VERSION__ : "6.0.1 • dev"}
            </span>
          </div>
        </footer>
      </div>

      {/* Minimalist Toasts */}
      <div className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none max-w-sm w-full px-4 sm:px-0">
        {toasts.map((toast) => {
          const Icon =
            toast.type === "error"
              ? AlertCircle
              : toast.type === "success"
                ? CheckCircle2
                : Info;
          const iconColor =
            toast.type === "error"
              ? "text-rose-400"
              : toast.type === "success"
                ? "text-emerald-400"
                : "text-slate-400";
          return (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-start gap-2.5 px-3.5 py-3 rounded-lg bg-[#12151C] border border-[#242936] text-slate-100 shadow-lg"
            >
              <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
              <p className="text-sm leading-snug flex-1">{toast.message}</p>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
                aria-label="Fechar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
