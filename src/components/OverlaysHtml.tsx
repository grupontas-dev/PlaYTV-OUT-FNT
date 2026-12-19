/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import LottieOverlayPlayer, { getOverlayPositionClasses } from "./LottieOverlayPlayer.js";
import LiveHlsPlayer from "./LiveHlsPlayer.js";

interface CustomOverlay {
  id: string;
  name: string;
  code: string;
  active: boolean;
  zIndex: number;
  createdAt: number;
  overlayType?: "code" | "file" | "lottie" | "media";
  htmlFilePath?: string;
  targetCategories?: string[];
  isVideo?: boolean;
  videoUrl?: string;
  mediaUrl?: string;
  burnInFfmpeg?: boolean;
  position?: "fullscreen" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";
  scale?: number;
  opacity?: number;
  lottieJson?: string;
  lottieUrl?: string;
  lottieTrigger?: "always" | "break_all" | "break_start" | "break_end" | "manual";
  lottieLoop?: boolean;
  lottieDurationSeconds?: number;
  bakedVideoPath?: string;
}

interface OverlayState {
  isPlaying: boolean;
  logoVisible: boolean;
  overlayType: string;
  currentContent: {
    id: string;
    title: string;
    type: string;
    url: string;
    duration: number;
    overlay: string;
  } | null;
  isBreakActive: boolean;
  currentBreakAsset: {
    id: string;
    title: string;
    type: string;
    url: string;
    duration: number;
  } | null;
  emergencyActive: boolean;
  emergencyText: string;
  nextContent: {
    title: string;
    type: string;
    duration: number;
  } | null;
  afterContent: {
    title: string;
    type: string;
    duration: number;
  } | null;
  elapsedSeconds: number;
  duration: number;
  customOverlays?: CustomOverlay[];
  currentOverlayIds?: string[];
  nextOverlayIds?: string[];
  triggeredOverlayIds?: string[];
  activeBreakElapsed?: number;
  activeBreakDuration?: number;
  stationName?: string;
  liveAlertText?: string;
}

function CustomOverlayLayer({ overlay, zIndex, shouldFadeOut, data }: { overlay: CustomOverlay; zIndex: number; shouldFadeOut: boolean; data: any; key?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  const currentTitle = data?.currentContent?.title || "";
  const nextTitle = data?.nextContent?.title || "";
  const afterTitle = data?.afterContent?.title || "";

  useEffect(() => {
    if (overlay.isVideo || overlay.overlayType === "lottie" || overlay.overlayType === "media") return;
    if (!containerRef.current) return;

    containerRef.current.innerHTML = "";

    try {
      let hashtag = "";
      if (currentTitle) {
        const clean = currentTitle
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-zA-Z0-9\s]/g, "")
          .split(/\s+/)
          .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
          .join("");
        hashtag = `#${clean}NaVTX`;
      } else {
        hashtag = "#VTXPlayout";
      }

      const populatedCode = overlay.code
        .replace(/{agora}/gi, currentTitle)
        .replace(/{now}/gi, currentTitle)
        .replace(/{aseguir}/gi, nextTitle)
        .replace(/{next}/gi, nextTitle)
        .replace(/{depois}/gi, afterTitle)
        .replace(/{later}/gi, afterTitle)
        .replace(/{hashtag}/gi, hashtag);

      const range = document.createRange();
      const documentFragment = range.createContextualFragment(populatedCode);
      containerRef.current.appendChild(documentFragment);
    } catch (err) {
      console.error(`Erro ao montar overlay customizado ${overlay.id}:`, err);
    }
  }, [overlay.code, overlay.id, overlay.overlayType, currentTitle, nextTitle, afterTitle, overlay.isVideo]);

  if (overlay.overlayType === "lottie" && (overlay.lottieJson || overlay.lottieUrl)) {
    const placeholders = {
      agora: currentTitle || "Programação",
      aseguir: nextTitle || "A seguir",
      canal: data?.stationName || "Web TV",
      hora: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    };
    return (
      <div
        className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-500 ease-in-out"
        style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
      >
        <LottieOverlayPlayer
          lottieJson={overlay.lottieJson}
          lottieUrl={overlay.lottieUrl}
          loop={overlay.lottieLoop !== false}
          scale={overlay.scale || 1}
          opacity={overlay.opacity || 1}
          position={overlay.position || "fullscreen"}
          placeholders={placeholders}
        />
      </div>
    );
  }

  if (overlay.overlayType === "media" && overlay.mediaUrl) {
    let finalMediaUrl = overlay.mediaUrl;
    if (typeof window !== "undefined") {
      if (finalMediaUrl.startsWith("http://localhost:3000")) {
        finalMediaUrl = finalMediaUrl.replace("http://localhost:3000", window.location.origin);
      } else if (finalMediaUrl.startsWith("http://127.0.0.1:3000")) {
        finalMediaUrl = finalMediaUrl.replace("http://127.0.0.1:3000", window.location.origin);
      }
    }
    const isVideoAsset = /\.(webm|mp4|mov)(\?.*)?$/i.test(finalMediaUrl);
    const posClass = getOverlayPositionClasses(overlay.position || "fullscreen");
    const transformStyle =
      overlay.position === "center"
        ? `translate(-50%, -50%) scale(${overlay.scale || 1})`
        : `scale(${overlay.scale || 1})`;

    return (
      <div
        className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-500 ease-in-out"
        style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
      >
        <div
          className={`absolute ${posClass}`}
          style={{
            opacity: Math.max(0.1, Math.min(1, overlay.opacity || 1)),
            transform: transformStyle
          }}
        >
          {isVideoAsset ? (
            <video
              key={overlay.id}
              src={finalMediaUrl}
              autoPlay
              loop={overlay.lottieLoop !== false}
              playsInline
              muted
              className="w-full h-full object-contain bg-transparent"
            />
          ) : (
            <img
              src={finalMediaUrl}
              alt={overlay.name}
              className="w-full h-full object-contain"
            />
          )}
        </div>
      </div>
    );
  }

  if (overlay.isVideo && overlay.videoUrl) {
    let finalVideoUrl = overlay.videoUrl;
    if (typeof window !== "undefined") {
      if (finalVideoUrl.startsWith("http://localhost:3000")) {
        finalVideoUrl = finalVideoUrl.replace("http://localhost:3000", window.location.origin);
      } else if (finalVideoUrl.startsWith("http://127.0.0.1:3000")) {
        finalVideoUrl = finalVideoUrl.replace("http://127.0.0.1:3000", window.location.origin);
      }
    }

    return (
      <div
        className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-1000 ease-in-out"
        style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
      >
        <video
          key={overlay.id}
          src={finalVideoUrl}
          autoPlay
          playsInline
          muted
          style={{
            width: "100%",
            height: "100%",
            objectFit: "contain",
            backgroundColor: "transparent"
          }}
        />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-1000 ease-in-out"
      style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
    />
  );
}

export default function OverlaysHtml() {
  const [data, setData] = useState<OverlayState | null>(null);
  const [isLiveViewer, setIsLiveViewer] = useState(false);
  const [isCompositorMode, setIsCompositorMode] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [hlsStatus, setHlsStatus] = useState<{
    generation: number;
    hlsReady: boolean;
    active: boolean;
    lastError: string | null;
  }>({ generation: 1, hlsReady: false, active: true, lastError: null });
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const styleId = "overlays-reset-style";
    if (!document.getElementById(styleId)) {
      const styleEl = document.createElement("style");
      styleEl.id = styleId;
      styleEl.innerHTML = `
        html, body, #root {
          margin: 0 !important;
          padding: 0 !important;
          width: 100% !important;
          height: 100% !important;
          background-color: transparent !important;
          overflow: hidden !important;
        }
      `;
      document.head.appendChild(styleEl);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => {
      const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
      setScale(s || 1);
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname === "/live") {
      setIsLiveViewer(true);
    }
    if (params.get("muted") === "false") {
      setIsMuted(false);
    }
    if (params.get("compositor") === "true") {
      setIsCompositorMode(true);
      const compStyleId = "ffmpeg-compositor-optimizations";
      if (!document.getElementById(compStyleId)) {
        const el = document.createElement("style");
        el.id = compStyleId;
        el.innerHTML = `
          * {
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
        `;
        document.head.appendChild(el);
      }
    }
  }, []);

  // Poll overlay state for the internal FFmpeg compositor
  useEffect(() => {
    if (isLiveViewer) return;
    const fetchOverlays = async () => {
      try {
        const res = await fetch("/api/overlays");
        if (res.ok) {
          const json = await res.json();
          setData(json);
        }
      } catch (err) {
        console.error("Erro ao ler dados do compositor:", err);
      }
    };

    fetchOverlays();
    const interval = setInterval(fetchOverlays, isCompositorMode ? 800 : 1200);
    return () => clearInterval(interval);
  }, [isLiveViewer, isCompositorMode]);

  // Poll FFmpeg live encoder status for /live (.m3u8) viewer
  useEffect(() => {
    if (!isLiveViewer) return;
    const fetchLiveStatus = async () => {
      try {
        const res = await fetch("/api/live/status");
        if (res.ok) {
          const json = await res.json();
          setHlsStatus({
            generation: Number(json.generation || 1),
            hlsReady: Boolean(json.broadcast?.hlsReady),
            active: Boolean(json.broadcast?.active),
            lastError: json.broadcast?.lastError || null,
          });
        }
      } catch {
        // ignore transient network glitches
      }
    };
    fetchLiveStatus();
    const timer = setInterval(fetchLiveStatus, 2000);
    return () => clearInterval(timer);
  }, [isLiveViewer]);

  if (isLiveViewer) {
    return (
      <div
        className="fixed inset-0 w-full h-full overflow-hidden bg-black text-white select-none"
        id="root-live-tv-container"
      >
        <LiveHlsPlayer
          generation={hlsStatus.generation}
          hlsReady={hlsStatus.hlsReady}
          broadcastActive={hlsStatus.active}
          muted={isMuted}
          onMutedChange={setIsMuted}
          lastError={hlsStatus.lastError}
          minimal
          aspectVideo={false}
          className="w-full h-full"
        />
      </div>
    );
  }

  if (!data) {
    return <div className="fixed inset-0 bg-transparent pointer-events-none" />;
  }

  return (
    <div
      className="fixed inset-0 w-full h-full overflow-hidden text-white font-sans bg-transparent select-none pointer-events-none"
      id="root-overlay-display-container"
    >
      <div
        style={{
          width: "1920px",
          height: "1080px",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: `translate(-50%, -50%) scale(${scale})`,
          transformOrigin: "center center",
        }}
        className="overflow-hidden bg-transparent"
        id="global-1080p-virtual-viewport"
      >
        {/* LIVE ALERT BANNER */}
        <AnimatePresence>
          {data.liveAlertText && !data.emergencyActive && (
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ duration: 0.25 }}
              className="absolute bottom-14 left-1/2 -translate-x-1/2 max-w-[1400px] w-[calc(100%-160px)] bg-slate-950/92 border border-amber-500/60 text-white px-8 py-4 rounded-xl z-[95] flex items-center gap-5"
            >
              <span className="text-amber-400 font-semibold text-base tracking-wide uppercase shrink-0">Aviso</span>
              <span className="w-px h-6 bg-white/20 shrink-0" aria-hidden="true" />
              <p className="text-2xl font-medium tracking-tight truncate">{data.liveAlertText}</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* DYNAMIC CUSTOM OVERLAY LAYERS */}
        <div
          className="absolute inset-0 w-full h-full overflow-hidden pointer-events-none"
          id="virtual-custom-overlays-container"
        >
          {(data.customOverlays || [])
            .filter(o => o.active && data.currentOverlayIds && data.currentOverlayIds.includes(o.id))
            .sort((a, b) => {
              if (a.zIndex !== b.zIndex) {
                return a.zIndex - b.zIndex;
              }
              return a.createdAt - b.createdAt;
            })
            .map((overlay, index) => {
              const finalZIndex = 70 + (overlay.zIndex || 0) + index;
              const isNextMissingThisOverlay = data.nextOverlayIds && !data.nextOverlayIds.includes(overlay.id);
              const timeRemaining = (data.duration || 0) - (data.elapsedSeconds || 0);
              const shouldFadeOut = !!(isNextMissingThisOverlay && timeRemaining <= 1);
              return (
                <CustomOverlayLayer
                  key={overlay.id}
                  overlay={overlay}
                  zIndex={finalZIndex}
                  shouldFadeOut={shouldFadeOut}
                  data={data}
                />
              );
            })}
        </div>
      </div>
    </div>
  );
}
