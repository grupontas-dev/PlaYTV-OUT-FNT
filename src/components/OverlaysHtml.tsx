/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Tv, Volume2, VolumeX } from "lucide-react";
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

function getRatingStyle(tag: string) {
  const clean = String(tag).trim().toUpperCase();
  if (clean === "L" || clean === "G") {
    return { bg: "bg-emerald-600", text: "Livre", code: "L" };
  }
  if (clean === "10" || clean === "PG") {
    return { bg: "bg-blue-600", text: "Não recomendado para menores de 10 anos", code: "10" };
  }
  if (clean === "12") {
    return { bg: "bg-yellow-500 text-slate-950", text: "Não recomendado para menores de 12 anos", code: "12" };
  }
  if (clean === "14" || clean === "PG-13") {
    return { bg: "bg-orange-500", text: "Não recomendado para menores de 14 anos", code: "14" };
  }
  if (clean === "16") {
    return { bg: "bg-red-600", text: "Não recomendado para menores de 16 anos", code: "16" };
  }
  if (clean === "18" || clean === "R" || clean === "NC-17") {
    return { bg: "bg-black text-rose-500 border border-rose-950", text: "Não recomendado para menores de 18 anos", code: "18" };
  }
  return { bg: "bg-slate-750", text: "Classificação Livre", code: "L" };
}

function CustomOverlayLayer({ overlay, zIndex, shouldFadeOut, data }: { overlay: CustomOverlay; zIndex: number; shouldFadeOut: boolean; data: any; key?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  const currentTitle = data?.currentContent?.title || "";
  const nextTitle = data?.nextContent?.title || "";
  const afterTitle = data?.afterContent?.title || "";

  useEffect(() => {
    if (overlay.isVideo || overlay.overlayType === "lottie" || overlay.overlayType === "media") return;
    if (!containerRef.current) return;
    
    // Esvazia conteúdo anterior antes de renderizar para prevenir poluição ou duplicações
    containerRef.current.innerHTML = "";
    
    try {
      // Format hashtag
      let hashtag = "";
      if (currentTitle) {
        const clean = currentTitle
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "") // remove accents
          .replace(/[^a-zA-Z0-9\s]/g, "") // remove non-alphanumeric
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
  const [currentTime, setCurrentTime] = useState("");

  // HTML5 Built-In Video Player States
  const [isVideoEnabled, setIsVideoEnabled] = useState(false);
  const [isHlsMode, setIsHlsMode] = useState(false);
  const [isCleanMode, setIsCleanMode] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [hlsStatus, setHlsStatus] = useState<{
    generation: number;
    hlsReady: boolean;
    active: boolean;
    lastError: string | null;
  }>({ generation: 1, hlsReady: false, active: true, lastError: null });
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [scale, setScale] = useState(1);
  const [customScale, setCustomScale] = useState<number | null>(null);

  // CSS reset de body e html para garantir transparência total e ausência de scrollbars no OBS
  useEffect(() => {
    if (typeof document === "undefined") return;
    const styleId = "overlays-reset-style";
    let styleEl = document.getElementById(styleId);
    if (!styleEl) {
      styleEl = document.createElement("style");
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

  // Monitora redimensionamento de janela para cálculo de auto-escala baseado em canvas 1080p virtual
  useEffect(() => {
    if (typeof window === "undefined") return;
    
    const handleResize = () => {
      const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
      setScale(s || 1);
    };

    const params = new URLSearchParams(window.location.search);
    const scaleParam = params.get("scale") || params.get("zoom");
    if (scaleParam) {
      const parsed = parseFloat(scaleParam);
      if (!isNaN(parsed) && parsed > 0) {
        setCustomScale(parsed);
      }
    }

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const finalScale = customScale !== null ? customScale : scale;

  // Detect mode settings from query params
  const [isEcoMode, setIsEcoMode] = useState(false);
  const [isCompositorMode, setIsCompositorMode] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const forceDirect = params.get("source") === "direct";
      const forceOverlays = params.get("forceOverlays") === "true";
      if (
        params.get("video") === "true" ||
        params.get("playVideo") === "true" ||
        params.get("channel") === "true" ||
        params.get("live") === "true" ||
        params.get("feed") === "true" ||
        window.location.pathname === "/live"
      ) {
        setIsVideoEnabled(true);
        if (!forceDirect) {
          setIsHlsMode(true);
          if (!forceOverlays) {
            setIsCleanMode(true);
          }
        }
      }
      if (params.get("source") === "hls" || window.location.pathname === "/live") {
        setIsHlsMode(true);
        if (!forceOverlays) setIsCleanMode(true);
      }
      if (
        params.get("clean") === "true" ||
        params.get("cleanVideo") === "true" ||
        params.get("noOverlays") === "true"
      ) {
        setIsCleanMode(true);
      }
      if (params.get("muted") === "false") {
        setIsMuted(false);
        console.log("🔊 Inicializando com áudio ativado via query param.");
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
      if (params.get("eco") === "true" || params.get("vps") === "true" || params.get("lowcpu") === "true") {
        setIsEcoMode(true);
        console.log("⚡ Modo VPS / Baixo Consumo (Eco Mode) ativado no Browser Source: Desativando blur e reduzindo overhead de CPU do CEF.");
        
        // Inject high-performance CSS rules for OBS Browser Source on VPS
        const ecoStyleId = "vps-eco-optimizations";
        let ecoEl = document.getElementById(ecoStyleId);
        if (!ecoEl) {
          ecoEl = document.createElement("style");
          ecoEl.id = ecoStyleId;
          ecoEl.innerHTML = `
            * {
              backdrop-filter: none !important;
              -webkit-backdrop-filter: none !important;
              box-shadow: none !important;
              text-shadow: 1px 1px 1px rgba(0,0,0,0.8) !important;
            }
            .backdrop-blur-md, .backdrop-blur-sm, .backdrop-blur-lg, .backdrop-blur-xl {
              backdrop-filter: none !important;
              background-color: rgba(12, 12, 16, 0.94) !important;
            }
            video, iframe, canvas {
              contain: strict !important;
              transform: translateZ(0) !important;
            }
          `;
          document.head.appendChild(ecoEl);
        }
      }
    }
  }, []);

  // Poll overlay parameters from /api/overlays with dynamic interval
  useEffect(() => {
    const fetchOverlays = async () => {
      try {
        const res = await fetch("/api/overlays");
        if (res.ok) {
          const json = await res.json();
          setData(json);
        }
      } catch (err) {
        console.error("Erro ao ler dados do overlay mestre:", err);
      }
    };

    fetchOverlays();
    const intervalMs = isCompositorMode ? 800 : isEcoMode ? 2500 : 1200;
    const interval = setInterval(fetchOverlays, intervalMs);
    return () => clearInterval(interval);
  }, [isEcoMode, isCompositorMode]);

  // Poll FFmpeg live encoder status when rendering /live (.m3u8) viewer
  useEffect(() => {
    if (!isVideoEnabled || !isHlsMode) return;
    const fetchLiveStatus = async () => {
      try {
        const res = await fetch("/api/live/status");
        if (res.ok) {
          const json = await res.json();
          setHlsStatus({
            generation: Number(json.generation || 1),
            hlsReady: Boolean(json.broadcast?.hlsReady),
            active: Boolean(json.broadcast?.active || json.broadcast?.activeSource === "obs_live"),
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
  }, [isVideoEnabled, isHlsMode]);

  // Sync virtual clock ticks
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    };
    updateTime();
    const clockInterval = setInterval(updateTime, 1000);
    return () => clearInterval(clockInterval);
  }, []);

  // Active playing stream details
  let activeVideoUrl = data
    ? (data.isBreakActive ? data.currentBreakAsset?.url : data.currentContent?.url)
    : null;

  // Normalize activeVideoUrl for the browser preview player to point to the correct live origin
  if (activeVideoUrl && typeof window !== "undefined") {
    if (activeVideoUrl.startsWith("http://localhost:3000")) {
      activeVideoUrl = activeVideoUrl.replace("http://localhost:3000", window.location.origin);
    } else if (activeVideoUrl.startsWith("http://127.0.0.1:3000")) {
      activeVideoUrl = activeVideoUrl.replace("http://127.0.0.1:3000", window.location.origin);
    }
  }

  const serverElapsed = data ? data.elapsedSeconds : 0;
  const isPlaying = data && typeof data.isPlaying === "boolean" ? data.isPlaying : true;

  const lastUrlRef = useRef<string | null>(null);
  const needsInitialSeekRef = useRef<boolean>(true);
  const lastSeekTimeRef = useRef<number>(0);

  // When activeVideoUrl changes, flag that an initial seek is needed
  useEffect(() => {
    if (activeVideoUrl) {
      if (lastUrlRef.current !== activeVideoUrl) {
        lastUrlRef.current = activeVideoUrl;
        needsInitialSeekRef.current = true;
        console.log("🎬 HTML5 Player identificou mudança de URL:", activeVideoUrl);
      }
    } else {
      lastUrlRef.current = null;
    }
  }, [activeVideoUrl]);

  // Real HLS stream rendering is delegated to <LiveHlsPlayer />.

  // Hook 1: Robust HTML5 video source loader. Runs ONLY when activeVideoUrl changes (non-HLS mode).
  useEffect(() => {
    if (!isVideoEnabled || isHlsMode || !videoRef.current) return;

    const player = videoRef.current;

    if (!activeVideoUrl) {
      if (player.src) {
        player.removeAttribute("src");
        player.load();
      }
      return;
    }

    // Compare clean source paths to avoid reload loops
    const cleanPlayerSrc = player.src ? decodeURIComponent(player.src) : "";
    const cleanActiveUrl = decodeURIComponent(activeVideoUrl);

    const isSameVideo = cleanPlayerSrc === cleanActiveUrl || 
                        cleanPlayerSrc.endsWith(activeVideoUrl) ||
                        (activeVideoUrl.includes("stream-local") && 
                         cleanPlayerSrc.includes("path=") && 
                         cleanActiveUrl.includes("path=") && 
                         cleanPlayerSrc.split("path=").pop() === cleanActiveUrl.split("path=").pop());

    if (!isSameVideo) {
      console.log("🎬 HTML5 Player mudando de fonte de vídeo física:", activeVideoUrl);
      player.src = activeVideoUrl;
      player.load();
      needsInitialSeekRef.current = true;
    }
  }, [activeVideoUrl, isVideoEnabled, isHlsMode]);

  // Hook 2: Playback play/pause and drift sync. Runs dynamically on frame ticks (non-HLS mode).
  useEffect(() => {
    if (!isVideoEnabled || isHlsMode || !videoRef.current || !activeVideoUrl) return;

    const player = videoRef.current;

    // Prevent play/pause/seek controls if the player has not loaded metadata yet
    if (player.seeking || player.readyState < 1) {
      return;
    }

    // Play / Pause states synchronization with direct autoplay fallback for browsers
    if (isPlaying) {
      if (player.paused) {
        player.play().catch((err) => {
          console.warn("🔇 Autoplay bloqueado com áudio. Ativando mute para forçar reprodução automática...", err);
          player.muted = true;
          setIsMuted(true);
          player.play().catch((err2) => {
            console.error("❌ Erro crítico: Autoplay falhou mesmo no modo mutado:", err2);
          });
        });
      }
    } else {
      if (!player.paused) {
        player.pause();
      }
    }

    const now = Date.now();

    // Initial seek upon video loading
    if (needsInitialSeekRef.current) {
      console.log(`⏱️ Efetuando seek inicial pós-carregamento para: ${serverElapsed}s`);
      player.currentTime = serverElapsed;
      needsInitialSeekRef.current = false;
      lastSeekTimeRef.current = now;
      return;
    }

    // Delta drift adjustment (precise 1.8 seconds drift tolerance)
    const drift = Math.abs(player.currentTime - serverElapsed);
    
    // Ensure we don't spam seek commands too quickly (wait at least 2.5 seconds between seeks)
    if (drift > 1.8 && (now - lastSeekTimeRef.current > 2500)) {
      console.log(`⏱️ Sincronizando drift de tempo (Desvio: ${drift.toFixed(1)}s). Corrigindo para ${serverElapsed}s`);
      player.currentTime = serverElapsed;
      lastSeekTimeRef.current = now;
    }
  }, [serverElapsed, isPlaying, isVideoEnabled, activeVideoUrl]);

  const handleToggleMute = (_e: React.MouseEvent) => {
    if (!isVideoEnabled) return;
    const targetMute = !isMuted;
    setIsMuted(targetMute);
    if (videoRef.current) {
      videoRef.current.muted = targetMute;
      if (!targetMute && videoRef.current.paused && isPlaying) {
        videoRef.current.play().catch(() => {});
      }
    }
  };

  if (!data) {
    if (isCompositorMode) {
      return <div className="fixed inset-0 bg-transparent pointer-events-none" />;
    }
    return (
      <div className="fixed inset-0 bg-black/80 flex flex-col items-center justify-center font-mono text-slate-400">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-indigo-500 mb-2"></div>
        <p className="text-xs uppercase tracking-widest">Sincronizando Overlays OBS...</p>
      </div>
    );
  }

  return (
    <div 
      onClick={handleToggleMute}
      className={`fixed inset-0 w-full h-full overflow-hidden text-white font-sans ${
        isVideoEnabled 
          ? "bg-black select-none pointer-events-auto cursor-pointer" 
          : "bg-transparent select-none pointer-events-none"
      }`}
      id="root-overlay-display-container"
    >
      {/* GLOBAL 1080P VIRTUAL VIEWPORT FOR PERFECT SCALE & RATIO */}
      <div
        style={{
          width: "1920px",
          height: "1080px",
          position: "absolute",
          top: "50%",
          left: "50%",
          transform: `translate(-50%, -50%) scale(${finalScale})`,
          transformOrigin: "center center",
        }}
        className="overflow-hidden bg-transparent"
        id="global-1080p-virtual-viewport"
      >
        {/* LIVE .M3U8 OR DIRECT SYNC VIDEO UNDERLAY */}
        {isVideoEnabled && isHlsMode && (
          <div className="absolute inset-0 w-full h-full">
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
        )}

        {isVideoEnabled && !isHlsMode && activeVideoUrl && (
          <video
            ref={videoRef}
            muted={isMuted}
            autoPlay
            playsInline
            preload="auto"
            onLoadedMetadata={() => {
              if (videoRef.current) {
                console.log("⏱️ Evento onLoadedMetadata: Sincronizando currentTime inicial para", serverElapsed);
                videoRef.current.currentTime = serverElapsed;
                needsInitialSeekRef.current = false;
                try {
                  const v = videoRef.current as any;
                  if (v.audioTracks && v.audioTracks.length > 1) {
                    let ptIndex = -1;
                    for (let i = 0; i < v.audioTracks.length; i++) {
                      const track = v.audioTracks[i];
                      const lang = (track.language || "").toLowerCase();
                      const label = (track.label || "").toLowerCase();
                      if (lang.includes("por") || lang.includes("pt") || label.includes("português") || label.includes("portugues") || label.includes("dublado") || label.includes("bra")) {
                        ptIndex = i;
                        break;
                      }
                    }
                    if (ptIndex !== -1) {
                      for (let i = 0; i < v.audioTracks.length; i++) {
                        v.audioTracks[i].enabled = (i === ptIndex);
                      }
                      console.log(`[Áudio PT-BR] Faixa selecionada no OBS player: Faixa #${ptIndex + 1}`);
                    }
                  }
                } catch (errAudio) {
                  console.warn("Seleção de faixas de áudio não suportada:", errAudio);
                }
              }
            }}
            className="absolute inset-0 w-full h-full object-contain bg-slate-950"
            id="splx-tv-underlay-player"
            src={activeVideoUrl}
          />
        )}

        {/* CLEAN AUDIO TOGGLE BUTTON */}
        {isVideoEnabled && !isHlsMode && !data.emergencyActive && !isCleanMode && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleToggleMute(e);
            }}
            className="absolute top-8 left-10 bg-black/70 hover:bg-black/90 px-4 py-2 rounded-lg border border-white/15 text-sm font-medium flex items-center gap-2 pointer-events-auto cursor-pointer z-[60] text-white transition-colors"
            title={isMuted ? "Ativar som" : "Silenciar"}
            id="btn-floating-volume-toggle"
          >
            {isMuted ? (
              <>
                <VolumeX className="w-4 h-4 text-rose-400" />
                <span>Ativar áudio</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 text-emerald-400" />
                <span>Áudio ativo</span>
              </>
            )}
          </button>
        )}
        
        {/* RENDER GRAPHICS ONLY IF NOT IN CLEAN FEED MODE */}
        {!isCleanMode && (
          <>
            {/* 1. EMERGENCY MODE OVERLAY STATUS (transparent in compositor mode so custom off-air image shows underneath) */}
            <AnimatePresence>
              {data.emergencyActive && !isCompositorMode && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 bg-slate-950 flex flex-col items-center justify-center text-center p-12 z-50 pointer-events-auto"
                  id="obs-emergency-container"
                >
                  <div className="space-y-6">
                    <motion.div
                      animate={{ scale: [1, 1.05, 1] }}
                      transition={{ repeat: Infinity, duration: 2.5 }}
                      className="w-24 h-24 bg-red-600/15 rounded-full border border-red-500/40 flex items-center justify-center mx-auto"
                    >
                      <Tv className="w-12 h-12 text-red-500" />
                    </motion.div>
                    <div className="space-y-3">
                      <h1 className="text-4xl font-extrabold tracking-widest text-slate-100 font-sans">
                        SINAL TEMPORARIAMENTE FORA DO AR
                      </h1>
                      <p className="text-lg font-mono text-slate-400 uppercase tracking-widest max-w-2xl mx-auto border-t border-slate-900 pt-4">
                        {data.emergencyText || "AGUARDE RETORNO DAS ATRAÇÕES - FPLAYOUT TV"}
                      </p>
                    </div>
                  </div>
                  <div className="absolute bottom-10 font-mono text-slate-600 text-[11px] tracking-widest">
                    FPLAYOUT CORE • TRANSMISSÃO AUTOMATIZADA ESTÁVEL
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* 1.5 LIVE ALERT BANNER */}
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

            {/* 2. CAMADAS DE OVERLAYS DINÂMICAS PERSONALIZADAS POR CÓDIGO */}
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
          </>
        )}
      </div>
    </div>
  );
}
