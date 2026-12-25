/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from "react";
import { X, CheckCircle2, AlertCircle, Info, Menu, Play, Square } from "lucide-react";
import type {
  Content,
  Asset,
  PlaylistScheduleItem,
  PlayoutConfig,
  NowPlayingState,
  Series,
} from "./types.js";
import type { LiveStatusPayload } from "./components/vtx/VtxMonitorView.js";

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
        if (!isDynamicImportError(err) || attempt === delays.length) break;
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
    if (isDynamicImportError(lastError) && typeof window !== "undefined") {
      try {
        const key = "vtx_chunk_reload_at";
        const lastReload = Number(window.sessionStorage.getItem(key) || "0");
        const now = Date.now();
        if (!lastReload || now - lastReload > 15000) {
          window.sessionStorage.setItem(key, String(now));
          window.location.reload();
          return await new Promise<never>(() => {});
        }
      } catch {}
    }
    throw lastError;
  });
}

const OverlaysHtml = lazyWithRetry(() => import("./components/OverlaysHtml.js"));
const VtxMonitorView = lazyWithRetry(() => import("./components/vtx/VtxMonitorView.js"));
const VtxLibraryView = lazyWithRetry(() => import("./components/vtx/VtxLibraryView.js"));
const VtxScheduleView = lazyWithRetry(() => import("./components/vtx/VtxScheduleView.js"));
const VtxObsView = lazyWithRetry(() => import("./components/vtx/VtxObsView.js"));
const VtxSettingsView = lazyWithRetry(() => import("./components/vtx/VtxSettingsView.js"));

type NavId = "monitor" | "library" | "schedule" | "obs" | "settings";

const NAV_ITEMS: { id: NavId; label: string }[] = [
  { id: "monitor", label: "Monitor" },
  { id: "library", label: "Biblioteca" },
  { id: "schedule", label: "Agenda" },
  { id: "obs", label: "OBS" },
  { id: "settings", label: "Ajustes" },
];

function detectOverlayMode(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return (
    window.location.pathname === "/live" ||
    (params.get("overlay") === "true" && params.get("compositor") === "true")
  );
}

function VtxMark() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="24" height="24" rx="6" fill="#E11D48" />
      <path d="M5.5 7.5L10.2 16.5L14.2 7.5" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16.5 7.5L18.5 7.5M17.5 7.5V16.5" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" />
    </svg>
  );
}

export default function App() {
  const [isOverlayOnly] = useState<boolean>(detectOverlayMode);
  const [activeNav, setActiveNav] = useState<NavId>("monitor");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [nowPlaying, setNowPlaying] = useState<NowPlayingState | null>(null);
  const [config, setConfig] = useState<PlayoutConfig | null>(null);
  const [liveStatus, setLiveStatus] = useState<LiveStatusPayload | null>(null);
  const [contents, setContents] = useState<Content[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [schedules, setSchedules] = useState<
    (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[]
  >([]);
  const [togglingBroadcast, setTogglingBroadcast] = useState(false);
  const [toasts, setToasts] = useState<
    { id: string; message: string; type: "success" | "error" | "info" }[]
  >([]);
  const dataVersionsRef = useRef({ contents: -1, assets: -1, schedules: -1 });

  // Non-blocking toast replacement for window.alert
  useEffect(() => {
    if (typeof window === "undefined") return;
    const originalAlert = window.alert;
    window.alert = (message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const text = String(message ?? "");
      const lower = text.toLowerCase();
      const type =
        lower.includes("erro") || lower.includes("falha") || lower.includes("invalid")
          ? "error"
          : lower.includes("sucesso") || lower.includes("salvas") || lower.includes("concluído")
            ? "success"
            : "info";
      setToasts((prev) => [...prev.slice(-3), { id, message: text, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    };
    return () => {
      window.alert = originalAlert;
    };
  }, []);

  const fetchHeavyData = useCallback(async () => {
    try {
      const [contentsRes, assetsRes, schedulesRes] = await Promise.all([
        fetch("/api/contents"),
        fetch("/api/assets"),
        fetch("/api/playlist"),
      ]);
      if (contentsRes.ok) setContents(await contentsRes.json());
      if (assetsRes.ok) setAssets(await assetsRes.json());
      if (schedulesRes.ok) setSchedules(await schedulesRes.json());
    } catch {}
  }, []);

  const fetchData = useCallback(
    async (forceHeavy = false) => {
      try {
        const [syncRes, statusRes, liveRes] = await Promise.all([
          fetch("/api/sync"),
          fetch("/api/status"),
          fetch("/api/live/status"),
        ]);
        if (syncRes.ok) {
          const syncData = await syncRes.json();
          setNowPlaying(syncData.nowPlaying);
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
              schedules: v.schedules || 0,
            };
            void fetchHeavyData();
          }
        }
        if (statusRes.ok) {
          const stats = await statusRes.json();
          setConfig(stats.config);
        }
        if (liveRes.ok) {
          setLiveStatus(await liveRes.json());
        }
      } catch {}
    },
    [fetchHeavyData]
  );

  useEffect(() => {
    if (isOverlayOnly) return;
    void fetchData(true);
    let lastHeavy = Date.now();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const shouldCheckHeavy = Date.now() - lastHeavy > 15000;
      if (shouldCheckHeavy) lastHeavy = Date.now();
      void fetchData(shouldCheckHeavy);
    }, 2000);
    return () => clearInterval(timer);
  }, [isOverlayOnly, fetchData]);

  // Preserve transparent HTML/Chromium compositor overlay output at /live
  if (isOverlayOnly) {
    return (
      <Suspense fallback={null}>
        <OverlaysHtml />
      </Suspense>
    );
  }

  const broadcastActive = Boolean(liveStatus?.broadcast?.active);

  const handleToggleBroadcast = async () => {
    setTogglingBroadcast(true);
    try {
      const endpoint = broadcastActive ? "/api/live/broadcast/stop" : "/api/live/broadcast/start";
      await fetch(endpoint, { method: "POST" });
      await fetchData(false);
    } finally {
      setTogglingBroadcast(false);
    }
  };

  const buildVersionText =
    typeof __APP_BUILD_VERSION__ !== "undefined" ? __APP_BUILD_VERSION__ : "8.0.0 • dev";

  return (
    <div className="min-h-screen bg-[#0B0D11] text-slate-100 flex flex-col font-sans">
      {/* Top Bar Contract: [VTX] — [5 single-line nav links] — [1 primary action] */}
      <header className="sticky top-0 z-30 h-14 px-4 lg:px-8 bg-[#0B0D11]/95 backdrop-blur border-b border-[#202530] flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Brand Mark */}
        <a
          href="#monitor"
          onClick={(e) => {
            e.preventDefault();
            setActiveNav("monitor");
            setMobileMenuOpen(false);
          }}
          className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 hover:opacity-90 transition-opacity"
        >
          <VtxMark />
          <span>VTX</span>
        </a>

        {/* Zone 2: 5 concise single-line navigation links */}
        <nav className="hidden md:flex items-center gap-8 h-full text-sm font-medium">
          {NAV_ITEMS.map((item) => {
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`relative h-full px-1 inline-flex items-center whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active ? "text-white" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <span>{item.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 right-0 bottom-0 h-[2px] bg-rose-600"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action (+ mobile menu trigger) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={togglingBroadcast}
            onClick={handleToggleBroadcast}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60 ${
              broadcastActive
                ? "bg-[#171B23] border border-[#2A3140] text-slate-100 hover:bg-[#1E232E]"
                : "bg-rose-600 hover:bg-rose-500 text-white"
            }`}
          >
            {broadcastActive ? (
              <Square className="w-3 h-3 fill-rose-500 text-rose-500" />
            ) : (
              <Play className="w-3 h-3 fill-current" />
            )}
            <span>{broadcastActive ? "Parar sinal" : "Iniciar sinal"}</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="md:hidden p-2 rounded-lg text-slate-300 hover:bg-[#151922] cursor-pointer"
            aria-label="Menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </header>

      {/* Mobile Nav Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden border-b border-[#1F2532] bg-[#101319]/98 backdrop-blur px-4 py-2.5 flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveNav(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`text-left px-3.5 py-2.5 rounded-lg text-sm font-medium cursor-pointer transition-colors ${
                  active ? "bg-rose-600/15 text-white border border-rose-500/30" : "text-slate-400 hover:text-slate-100 hover:bg-[#151922]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 lg:px-8 py-7">
        <Suspense
          fallback={
            <div className="py-20 flex items-center justify-center">
              <div className="text-sm text-slate-500">Carregando módulo...</div>
            </div>
          }
        >
          {activeNav === "monitor" && (
            <VtxMonitorView
              nowPlaying={nowPlaying}
              config={config}
              liveStatus={liveStatus}
              schedules={schedules}
              onRefresh={() => void fetchData(true)}
              onNavigateSettings={() => setActiveNav("settings")}
              onNavigateObs={() => setActiveNav("obs")}
            />
          )}

          {activeNav === "library" && (
            <VtxLibraryView
              contents={contents}
              config={config}
              onRefresh={() => void fetchData(true)}
            />
          )}

          {activeNav === "schedule" && (
            <VtxScheduleView
              schedules={schedules}
              contents={contents}
              assets={assets}
              nowPlaying={nowPlaying}
              onRefresh={() => void fetchData(true)}
            />
          )}

          {activeNav === "obs" && (
            <VtxObsView liveStatus={liveStatus} onRefresh={() => void fetchData(false)} />
          )}

          {activeNav === "settings" && (
            <VtxSettingsView
              config={config}
              liveStatus={liveStatus}
              onRefresh={() => void fetchData(true)}
            />
          )}
        </Suspense>
      </main>

      {/* Quiet Versioned Footer (auto-stamped with build day & time) */}
      <footer className="h-9 px-4 lg:px-8 border-t border-[#202530] bg-[#0B0D11] flex items-center justify-between text-[11px] font-mono text-slate-500 shrink-0">
        <span>VTX</span>
        <span className="tabular-nums text-slate-400">v{buildVersionText}</span>
      </footer>

      {/* Toasts */}
      <div className="fixed bottom-12 right-4 z-[9999] flex flex-col gap-2 pointer-events-none max-w-sm w-full px-4 sm:px-0">
        {toasts.map((toast) => {
          const Icon =
            toast.type === "error"
              ? AlertCircle
              : toast.type === "success"
                ? CheckCircle2
                : Info;
          const color =
            toast.type === "error"
              ? "text-rose-400"
              : toast.type === "success"
                ? "text-emerald-400"
                : "text-slate-400";
          return (
            <div
              key={toast.id}
              className="pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-xl vtx-panel-elevated text-slate-100"
            >
              <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${color}`} />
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
