/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from "react";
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
  freezeOnLastFrame?: boolean;
  programOnly?: boolean;
  lottieDurationSeconds?: number;
  bakedVideoPath?: string;
}

type CornerPosition = "top-right" | "top-left" | "bottom-right" | "bottom-left";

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
    ratingTag?: string;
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
  showAutoWatermark?: boolean;
  showAutoLowerThird?: boolean;
  showAutoRatingBadge?: boolean;
  autoWatermarkText?: string;
  autoWatermarkImageUrl?: string;
  autoWatermarkPosition?: CornerPosition;
  autoWatermarkColor?: string;
  autoWatermarkOpacity?: number;
  autoWatermarkProgramOnly?: boolean;
  autoLowerThirdNowLabel?: string;
  autoLowerThirdNextLabel?: string;
  autoLowerThirdAccentColor?: string;
  autoLowerThirdPosition?: "bottom-left" | "bottom-right";
  autoLowerThirdMode?: "always" | "start_end";
  autoRatingPosition?: CornerPosition;
  autoRatingDurationSeconds?: number;
  autoRatingDefault?: string;
  currentRatingTag?: string;
}

const RATING_META: Record<string, { bg: string; label: string; desc: string }> = {
  L: { bg: "#16a34a", label: "L", desc: "Livre para todos os públicos" },
  "10": { bg: "#0284c7", label: "10", desc: "Não recomendado para menores de 10 anos" },
  "12": { bg: "#eab308", label: "12", desc: "Não recomendado para menores de 12 anos" },
  "14": { bg: "#f97316", label: "14", desc: "Não recomendado para menores de 14 anos" },
  "16": { bg: "#dc2626", label: "16", desc: "Não recomendado para menores de 16 anos" },
  "18": { bg: "#111827", label: "18", desc: "Não recomendado para menores de 18 anos" },
};

function getCornerClasses(position: CornerPosition = "top-right"): string {
  switch (position) {
    case "top-left":
      return "top-16 left-20";
    case "bottom-left":
      return "bottom-16 left-20";
    case "bottom-right":
      return "bottom-16 right-20";
    case "top-right":
    default:
      return "top-16 right-20";
  }
}

function normalizeRatingTag(raw?: string): string {
  const token = String(raw || "L").trim().toUpperCase();
  if (token === "G" || token === "LIVRE" || token === "") return "L";
  if (["L", "10", "12", "14", "16", "18"].includes(token)) return token;
  const num = token.match(/\d+/);
  if (num && ["10", "12", "14", "16", "18"].includes(num[0])) return num[0];
  return "L";
}

function populateOverlayPlaceholders(rawCode: string, currentTitle: string, nextTitle: string, afterTitle: string): string {
  let hashtag = "#VTXPlayout";
  if (currentTitle) {
    const clean = currentTitle
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9\s]/g, "")
      .split(/\s+/)
      .filter(Boolean)
      .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join("");
    if (clean) hashtag = `#${clean}NaVTX`;
  }

  return (rawCode || "")
    .replace(/{agora}/gi, currentTitle)
    .replace(/{now}/gi, currentTitle)
    .replace(/{aseguir}/gi, nextTitle)
    .replace(/{next}/gi, nextTitle)
    .replace(/{depois}/gi, afterTitle)
    .replace(/{later}/gi, afterTitle)
    .replace(/{hashtag}/gi, hashtag);
}

function buildSandboxedHtmlDoc(populatedCode: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const injectedHead = `${origin ? `<base href="${origin}/" />` : ""}<style id="vtx-overlay-transparency">html, body { background: transparent !important; background-color: transparent !important; margin: 0 !important; padding: 0 !important; width: 100% !important; height: 100% !important; overflow: hidden !important; pointer-events: none !important; }</style>`;

  if (/<!doctype|<html\b/i.test(populatedCode)) {
    if (/<head[^>]*>/i.test(populatedCode)) {
      return populatedCode.replace(/<head([^>]*)>/i, `<head$1>${injectedHead}`);
    }
    return populatedCode.replace(/<html([^>]*)>/i, `<html$1><head>${injectedHead}</head>`);
  }

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${injectedHead}
</head>
<body>
${populatedCode}
</body>
</html>`;
}

function OverlayVideoElement({
  src,
  loop,
  freezeOnLastFrame,
  className,
  style
}: {
  src: string;
  loop: boolean;
  freezeOnLastFrame: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [endedHidden, setEndedHidden] = useState(false);

  useEffect(() => {
    setEndedHidden(false);
    const el = videoRef.current;
    if (el) {
      try {
        el.currentTime = 0;
        void el.play();
      } catch {}
    }
  }, [src, loop, freezeOnLastFrame]);

  const handleEnded = () => {
    const el = videoRef.current;
    if (!el) return;
    if (freezeOnLastFrame) {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        try {
          el.currentTime = Math.max(0, el.duration - 0.01);
        } catch {}
      }
      el.pause();
    } else if (!loop) {
      setEndedHidden(true);
    }
  };

  return (
    <video
      ref={videoRef}
      src={src}
      autoPlay
      loop={loop && !freezeOnLastFrame}
      playsInline
      muted
      onEnded={handleEnded}
      className={className}
      style={{
        ...style,
        opacity: endedHidden ? 0 : style?.opacity
      }}
    />
  );
}

function CustomOverlayLayer({
  overlay,
  zIndex,
  shouldFadeOut,
  data
}: {
  overlay: CustomOverlay;
  zIndex: number;
  shouldFadeOut: boolean;
  data: OverlayState;
  key?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastHtmlRef = useRef<string>("");

  const currentTitle = data?.currentContent?.title || "";
  const nextTitle = data?.nextContent?.title || "";
  const afterTitle = data?.afterContent?.title || "";

  const isHtmlOverlay = !overlay.isVideo && overlay.overlayType !== "lottie" && overlay.overlayType !== "media";
  const populatedCode = useMemo(() => {
    if (!isHtmlOverlay) return "";
    return populateOverlayPlaceholders(overlay.code || "", currentTitle, nextTitle, afterTitle);
  }, [isHtmlOverlay, overlay.code, currentTitle, nextTitle, afterTitle]);

  const shouldUseIframe = useMemo(() => {
    if (!isHtmlOverlay || !populatedCode.trim()) return false;
    return (
      overlay.overlayType === "file" ||
      /<!doctype|<html\b|<head\b|<body\b|<script\b/i.test(populatedCode)
    );
  }, [isHtmlOverlay, overlay.overlayType, populatedCode]);

  const iframeDoc = useMemo(() => {
    if (!shouldUseIframe) return "";
    return buildSandboxedHtmlDoc(populatedCode);
  }, [shouldUseIframe, populatedCode]);

  useEffect(() => {
    if (!isHtmlOverlay || shouldUseIframe) return;
    if (!containerRef.current) return;
    if (lastHtmlRef.current === populatedCode) return;

    lastHtmlRef.current = populatedCode;
    containerRef.current.innerHTML = "";
    try {
      const range = document.createRange();
      const documentFragment = range.createContextualFragment(populatedCode);
      containerRef.current.appendChild(documentFragment);
    } catch (err) {
      console.error(`Erro ao montar overlay customizado ${overlay.id}:`, err);
    }
  }, [isHtmlOverlay, shouldUseIframe, populatedCode, overlay.id]);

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
          freezeOnLastFrame={Boolean(overlay.freezeOnLastFrame)}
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
    const transformOriginStyle =
      overlay.position === "top-left"
        ? "top left"
        : overlay.position === "top-right"
          ? "top right"
          : overlay.position === "bottom-left"
            ? "bottom left"
            : overlay.position === "bottom-right"
              ? "bottom right"
              : "center center";

    return (
      <div
        className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-500 ease-in-out"
        style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
      >
        <div
          className={`absolute ${posClass}`}
          style={{
            opacity: Math.max(0.1, Math.min(1, overlay.opacity || 1)),
            transform: transformStyle,
            transformOrigin: transformOriginStyle
          }}
        >
          {isVideoAsset ? (
            <OverlayVideoElement
              src={finalMediaUrl}
              loop={overlay.lottieLoop !== false}
              freezeOnLastFrame={Boolean(overlay.freezeOnLastFrame)}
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
        <OverlayVideoElement
          src={finalVideoUrl}
          loop={overlay.lottieLoop !== false}
          freezeOnLastFrame={Boolean(overlay.freezeOnLastFrame)}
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

  if (shouldUseIframe) {
    return (
      <div
        className="absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-500 ease-in-out"
        style={{ zIndex, opacity: shouldFadeOut ? 0 : 1 }}
      >
        <iframe
          key={overlay.id}
          title={overlay.name || overlay.id}
          srcDoc={iframeDoc}
          sandbox="allow-scripts allow-same-origin"
          allow="autoplay"
          className="w-full h-full border-0 bg-transparent pointer-events-none"
          style={{ backgroundColor: "transparent" }}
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
      const compStyleId = "vtx-compositor-optimizations";
      if (!document.getElementById(compStyleId)) {
        const el = document.createElement("style");
        el.id = compStyleId;
        el.innerHTML = `
          * {
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }
          #global-1080p-virtual-viewport,
          #auto-watermark-layer,
          #auto-lower-third-layer,
          #auto-rating-badge-layer {
            will-change: transform, opacity;
            backface-visibility: hidden;
          }
          .animate-pulse, .animate-ping, .animate-bounce {
            animation: none !important;
          }
        `;
        document.head.appendChild(el);
      }
    }
  }, []);

  // Poll overlay state with raw-text deduplication so React skips unchanged frames (~0 wasted repaints)
  const lastPayloadRef = useRef<string>("");
  useEffect(() => {
    if (isLiveViewer) return;
    let active = true;
    const fetchOverlays = async () => {
      try {
        const res = await fetch("/api/overlays");
        if (res.ok && active) {
          const text = await res.text();
          if (text !== lastPayloadRef.current) {
            lastPayloadRef.current = text;
            setData(JSON.parse(text));
          }
        }
      } catch (err) {
        console.error("Erro ao ler dados do compositor:", err);
      }
    };

    void fetchOverlays();
    const interval = setInterval(() => {
      if (!isCompositorMode && typeof document !== "undefined" && document.hidden) return;
      void fetchOverlays();
    }, isCompositorMode ? 400 : 1200);
    return () => {
      active = false;
      clearInterval(interval);
    };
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
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchLiveStatus();
    }, 2500);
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

  const isOnAir = Boolean(data.isPlaying && !data.emergencyActive);
  const showProgramGraphics = Boolean(isOnAir && data.currentContent && !data.isBreakActive);
  const elapsed = Number(data.elapsedSeconds || 0);
  const totalDur = Number(data.duration || 0);

  // Automatic Watermark config
  const wmEnabled =
    data.showAutoWatermark !== false &&
    isOnAir &&
    (!data.autoWatermarkProgramOnly || (!data.isBreakActive && Boolean(data.currentContent)));
  const wmText = (data.autoWatermarkText || data.stationName || "VTX").trim();
  const wmImageUrl = (data.autoWatermarkImageUrl || "").trim();
  const wmPos = getCornerClasses(data.autoWatermarkPosition || "top-right");
  const wmColor = data.autoWatermarkColor || "#6366f1";
  const wmOpacity = Math.max(0.1, Math.min(1, Number(data.autoWatermarkOpacity ?? 0.9)));

  // Automatic Lower Third config
  const ltMode = data.autoLowerThirdMode || "always";
  const ltInWindow =
    ltMode === "always" ||
    elapsed <= 15 ||
    (totalDur > 0 && totalDur - elapsed <= 20);
  const ltEnabled = data.showAutoLowerThird !== false && showProgramGraphics && ltInWindow;
  const ltPos = data.autoLowerThirdPosition === "bottom-right" ? "bottom-16 right-20" : "bottom-16 left-20";
  const ltAccent = data.autoLowerThirdAccentColor || "#6366f1";
  const ltNowLabel = (data.autoLowerThirdNowLabel || "NO AR").trim();
  const ltNextLabel = (data.autoLowerThirdNextLabel || "A SEGUIR").trim();

  // Automatic Rating Badge config
  const ratingDuration = Math.max(3, Math.min(120, Number(data.autoRatingDurationSeconds ?? 15)));
  const ratingKey = normalizeRatingTag(data.currentRatingTag || data.currentContent?.ratingTag || data.autoRatingDefault);
  const ratingMeta = RATING_META[ratingKey] || RATING_META.L;
  const ratingPos = getCornerClasses(data.autoRatingPosition || "bottom-right");
  const ratingEnabled = data.showAutoRatingBadge !== false && showProgramGraphics && elapsed >= 0 && elapsed <= ratingDuration;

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
        {/* AUTOMATIC WATERMARK */}
        <AnimatePresence>
          {wmEnabled && (
            <motion.div
              key="auto-watermark"
              initial={{ opacity: 0 }}
              animate={{ opacity: wmOpacity }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4 }}
              className={`absolute ${wmPos} z-[60] pointer-events-none`}
              id="auto-watermark-layer"
            >
              {wmImageUrl ? (
                <img
                  src={wmImageUrl}
                  alt={wmText}
                  className="max-h-20 max-w-[300px] object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.65)]"
                />
              ) : (
                <div className="flex items-center gap-3 px-5 py-2.5 rounded-full bg-slate-950/65 border border-white/15 shadow-[0_6px_20px_rgba(0,0,0,0.45)]">
                  <span
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: wmColor }}
                  />
                  <span className="text-lg font-black tracking-[0.18em] uppercase font-mono text-white/95 whitespace-nowrap">
                    {wmText}
                  </span>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* AUTOMATIC LOWER THIRD */}
        <AnimatePresence>
          {ltEnabled && data.currentContent && (
            <motion.div
              key="auto-lower-third"
              initial={{ opacity: 0, x: data.autoLowerThirdPosition === "bottom-right" ? 36 : -36 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: data.autoLowerThirdPosition === "bottom-right" ? 36 : -36 }}
              transition={{ duration: 0.45, ease: "easeOut" }}
              className={`absolute ${ltPos} z-[65] max-w-[680px] min-w-[380px] bg-slate-950/90 border border-white/15 rounded-xl px-6 py-4 shadow-[0_12px_32px_rgba(0,0,0,0.55)] pointer-events-none`}
              style={
                data.autoLowerThirdPosition === "bottom-right"
                  ? { borderRightWidth: "6px", borderRightColor: ltAccent, textAlign: "right" }
                  : { borderLeftWidth: "6px", borderLeftColor: ltAccent }
              }
              id="auto-lower-third-layer"
            >
              <span
                className="inline-block px-2.5 py-0.5 rounded text-xs font-black tracking-[0.14em] uppercase mb-1.5 text-white"
                style={{ backgroundColor: ltAccent }}
              >
                {ltNowLabel}
              </span>
              <div className="text-2xl font-extrabold tracking-tight text-white truncate">
                {data.currentContent.title}
              </div>
              {data.nextContent && (
                <div className="mt-2 pt-2 border-t border-white/10">
                  <div className="text-[11px] font-bold tracking-[0.14em] uppercase text-slate-400 font-mono">
                    {ltNextLabel}
                  </div>
                  <div className="text-base font-semibold text-slate-200 truncate">
                    {data.nextContent.title}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* AUTOMATIC RATING BADGE (CLASSIND) - SQUARE SEAL */}
        <AnimatePresence>
          {ratingEnabled && (
            <motion.div
              key="auto-rating-badge"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.85 }}
              transition={{ duration: 0.3 }}
              className={`absolute ${ratingPos} z-[68] flex items-center justify-center w-16 h-16 rounded-lg shadow-[0_8px_24px_rgba(0,0,0,0.6)] border-2 border-white/30 pointer-events-none select-none`}
              style={{ backgroundColor: ratingMeta.bg }}
              id="auto-rating-badge-layer"
            >
              <span className="text-2xl font-black text-white font-sans tracking-tight drop-shadow-md">
                {ratingMeta.label}
              </span>
            </motion.div>
          )}
        </AnimatePresence>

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
            .filter(o => {
              if (!o.active || !data.currentOverlayIds || !data.currentOverlayIds.includes(o.id)) {
                return false;
              }
              if (o.programOnly && (!isOnAir || !data.currentContent || data.isBreakActive)) {
                if (!data.triggeredOverlayIds?.includes(o.id)) {
                  return false;
                }
              }
              return true;
            })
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
