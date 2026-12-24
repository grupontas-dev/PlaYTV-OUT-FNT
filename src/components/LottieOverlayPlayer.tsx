import React, { useEffect, useRef, useState } from "react";
import lottie, { AnimationItem } from "lottie-web";

export interface LottieOverlayPlaceholders {
  agora?: string;
  aseguir?: string;
  canal?: string;
  hora?: string;
}

export function injectLottiePlaceholders(
  rawJson: any,
  placeholders?: LottieOverlayPlaceholders
): any {
  if (!rawJson) return null;
  let str = typeof rawJson === "string" ? rawJson : JSON.stringify(rawJson);
  const agora = (placeholders?.agora || "Programação").replace(/"/g, "'");
  const aseguir = (placeholders?.aseguir || "Em breve").replace(/"/g, "'");
  const canal = (placeholders?.canal || "FPlayout TV").replace(/"/g, "'");
  const hora =
    placeholders?.hora ||
    new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  str = str
    .replace(/\{agora\}/gi, agora)
    .replace(/\{now\}/gi, agora)
    .replace(/\{aseguir\}/gi, aseguir)
    .replace(/\{next\}/gi, aseguir)
    .replace(/\{canal\}/gi, canal)
    .replace(/\{hora\}/gi, hora);

  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

export function getOverlayPositionClasses(
  position?: "fullscreen" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center"
): string {
  switch (position) {
    case "top-left":
      return "top-16 left-20";
    case "top-right":
      return "top-16 right-20";
    case "bottom-left":
      return "bottom-16 left-20";
    case "bottom-right":
      return "bottom-16 right-20";
    case "center":
      return "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2";
    case "fullscreen":
    default:
      return "inset-0 w-full h-full";
  }
}

export const SAMPLE_BREAK_LOTTIE_JSON = JSON.stringify({
  v: "5.7.4",
  fr: 25,
  ip: 0,
  op: 100,
  w: 640,
  h: 180,
  nm: "Chamada_Intervalo_Dinamica",
  ddd: 0,
  assets: [],
  layers: [
    {
      ddd: 0,
      ind: 1,
      ty: 4,
      nm: "AccentBar",
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: { a: 0, k: 0 },
        p: {
          a: 1,
          k: [
            { t: 0, s: [-220, 90, 0], e: [28, 90, 0] },
            { t: 15, s: [28, 90, 0], e: [28, 90, 0] },
            { t: 85, s: [28, 90, 0], e: [-220, 90, 0] },
            { t: 100, s: [-220, 90, 0] }
          ]
        },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] }
      },
      shapes: [
        {
          ty: "rc",
          d: 1,
          s: { a: 0, k: [10, 110] },
          p: { a: 0, k: [0, 0] },
          r: { a: 0, k: 4 },
          nm: "Bar"
        },
        {
          ty: "fl",
          c: { a: 0, k: [0.88, 0.11, 0.28, 1] },
          o: { a: 0, k: 100 },
          nm: "Fill"
        }
      ],
      ip: 0,
      op: 100,
      st: 0,
      bm: 0
    },
    {
      ddd: 0,
      ind: 2,
      ty: 4,
      nm: "CardBg",
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 0, s: [0], e: [92] },
            { t: 12, s: [92], e: [92] },
            { t: 88, s: [92], e: [0] },
            { t: 100, s: [0] }
          ]
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [320, 90, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] }
      },
      shapes: [
        {
          ty: "rc",
          d: 1,
          s: { a: 0, k: [580, 110] },
          p: { a: 0, k: [0, 0] },
          r: { a: 0, k: 14 },
          nm: "Rect"
        },
        {
          ty: "fl",
          c: { a: 0, k: [0.05, 0.06, 0.08, 1] },
          o: { a: 0, k: 92 },
          nm: "Fill"
        }
      ],
      ip: 0,
      op: 100,
      st: 0,
      bm: 0
    },
    {
      ddd: 0,
      ind: 3,
      ty: 5,
      nm: "Title",
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 6, s: [0], e: [100] },
            { t: 18, s: [100], e: [100] },
            { t: 84, s: [100], e: [0] },
            { t: 96, s: [0] }
          ]
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [56, 76, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] }
      },
      t: {
        d: {
          k: [
            {
              s: {
                s: 28,
                f: "Arial",
                t: "INTERVALO · {canal}",
                j: 0,
                tr: 0,
                lh: 34,
                ls: 0,
                fc: [0.98, 0.98, 0.99]
              },
              t: 0
            }
          ]
        },
        p: {},
        m: { g: 1, a: { a: 0, k: [0, 0] } },
        a: []
      },
      ip: 0,
      op: 100,
      st: 0,
      bm: 0
    },
    {
      ddd: 0,
      ind: 4,
      ty: 5,
      nm: "Subtitle",
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 10, s: [0], e: [100] },
            { t: 22, s: [100], e: [100] },
            { t: 84, s: [100], e: [0] },
            { t: 96, s: [0] }
          ]
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [56, 114, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] }
      },
      t: {
        d: {
          k: [
            {
              s: {
                s: 20,
                f: "Arial",
                t: "A seguir: {aseguir}",
                j: 0,
                tr: 0,
                lh: 26,
                ls: 0,
                fc: [0.88, 0.11, 0.28]
              },
              t: 0
            }
          ]
        },
        p: {},
        m: { g: 1, a: { a: 0, k: [0, 0] } },
        a: []
      },
      ip: 0,
      op: 100,
      st: 0,
      bm: 0
    }
  ]
});

/**
 * Renders a Lottie JSON animation offscreen onto a transparent canvas
 * and encodes it as a transparent WebM Blob so server-side FFmpeg can burn it
 * directly onto the distributed .m3u8/MPEG-TS/RTMP video layer.
 */
export async function bakeLottieToWebm(
  lottieDataOrJson: string | object,
  options?: {
    durationSeconds?: number;
    fps?: number;
    maxWidth?: number;
    loop?: boolean;
    freezeOnLastFrame?: boolean;
    placeholders?: LottieOverlayPlaceholders;
  }
): Promise<Blob> {
  const parsed = injectLottiePlaceholders(lottieDataOrJson, options?.placeholders);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("JSON Lottie inválido.");
  }

  const origW = Number(parsed.w) || 640;
  const origH = Number(parsed.h) || 360;
  const maxW = options?.maxWidth || 960;
  const ratio = origW > maxW ? maxW / origW : 1;
  const width = Math.max(64, Math.round(origW * ratio));
  const height = Math.max(64, Math.round(origH * ratio));
  const fps = options?.fps || Math.min(60, Math.max(15, Number(parsed.fr) || 60));
  const naturalDuration =
    parsed.op !== undefined && parsed.ip !== undefined && parsed.fr
      ? Math.max(1, (parsed.op - parsed.ip) / parsed.fr)
      : 4;
  const durationSeconds = Math.min(15, Math.max(1, options?.durationSeconds || naturalDuration));

  const container = document.createElement("div");
  container.style.cssText = `position:fixed;left:-9999px;top:-9999px;width:${width}px;height:${height}px;pointer-events:none;opacity:0;`;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  container.appendChild(canvas);
  document.body.appendChild(container);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    document.body.removeChild(container);
    throw new Error("Canvas 2D indisponível neste navegador.");
  }

  const effectiveLoop = options?.freezeOnLastFrame ? false : options?.loop !== false;
  const anim = lottie.loadAnimation({
    container,
    renderer: "canvas",
    loop: effectiveLoop,
    autoplay: false,
    animationData: parsed,
    rendererSettings: {
      context: ctx,
      clearCanvas: true,
      preserveAspectRatio: "xMidYMid meet"
    }
  });

  if (options?.freezeOnLastFrame) {
    anim.addEventListener("complete", () => {
      try {
        const lastFrame = Math.max(0, (anim.totalFrames || 1) - 1);
        anim.goToAndStop(lastFrame, true);
      } catch {}
    });
  }

  await new Promise<void>((resolve) => setTimeout(resolve, 80));

  const mimeCandidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm"
  ];
  const supportedMime =
    mimeCandidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "";
  if (!supportedMime) {
    anim.destroy();
    document.body.removeChild(container);
    throw new Error("Seu navegador não suporta gravação WebM (MediaRecorder).");
  }

  const stream = (canvas as HTMLCanvasElement).captureStream(fps);
  const recorder = new MediaRecorder(stream, {
    mimeType: supportedMime,
    videoBitsPerSecond: 2_000_000
  });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const donePromise = new Promise<Blob>((resolve, reject) => {
    recorder.onerror = () => reject(new Error("Erro ao codificar animação Lottie em WebM."));
    recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
  });

  recorder.start(100);
  anim.goToAndPlay(0, true);

  await new Promise<void>((resolve) => setTimeout(resolve, durationSeconds * 1000));

  recorder.stop();
  anim.destroy();
  stream.getTracks().forEach((t) => t.stop());
  document.body.removeChild(container);

  const blob = await donePromise;
  if (blob.size < 200) {
    throw new Error("O arquivo WebM gerado ficou vazio. Verifique o JSON Lottie.");
  }
  return blob;
}

interface LottieOverlayPlayerProps {
  key?: React.Key;
  lottieJson?: string;
  lottieUrl?: string;
  loop?: boolean;
  freezeOnLastFrame?: boolean;
  scale?: number;
  opacity?: number;
  position?: "fullscreen" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";
  placeholders?: LottieOverlayPlaceholders;
  className?: string;
}

const PLACEHOLDER_REGEX = /\{(agora|now|aseguir|next|canal|hora)\}/i;

export default function LottieOverlayPlayer({
  lottieJson,
  lottieUrl,
  loop = true,
  freezeOnLastFrame = false,
  scale = 1,
  opacity = 1,
  position = "fullscreen",
  placeholders,
  className = ""
}: LottieOverlayPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<AnimationItem | null>(null);
  const [rawTemplate, setRawTemplate] = useState<string | null>(null);
  const [loadedData, setLoadedData] = useState<any | null>(null);
  const [completedHidden, setCompletedHidden] = useState(false);

  // Load raw JSON template only when lottieJson or lottieUrl changes
  useEffect(() => {
    let cancelled = false;
    async function loadSource() {
      if (lottieJson && lottieJson.trim()) {
        if (!cancelled) setRawTemplate(lottieJson);
        return;
      }
      if (lottieUrl && lottieUrl.trim()) {
        try {
          const res = await fetch(lottieUrl);
          if (res.ok) {
            const text = await res.text();
            if (!cancelled) setRawTemplate(text);
          } else if (!cancelled) {
            setRawTemplate(null);
          }
        } catch {
          if (!cancelled) setRawTemplate(null);
        }
      } else if (!cancelled) {
        setRawTemplate(null);
      }
    }
    loadSource();
    return () => {
      cancelled = true;
    };
  }, [lottieJson, lottieUrl]);

  const hasDynamicPlaceholders = Boolean(rawTemplate && PLACEHOLDER_REGEX.test(rawTemplate));
  const placeholderKey = hasDynamicPlaceholders
    ? `${placeholders?.agora || ""}|${placeholders?.aseguir || ""}|${placeholders?.canal || ""}`
    : "static";

  // Parse/inject placeholders only when raw template changes or when dynamic placeholders are actually present
  useEffect(() => {
    if (!rawTemplate) {
      setLoadedData(null);
      return;
    }
    const parsed = injectLottiePlaceholders(rawTemplate, placeholders);
    setLoadedData(parsed);
  }, [rawTemplate, placeholderKey]);

  const effectiveLoop = freezeOnLastFrame ? false : loop;

  useEffect(() => {
    setCompletedHidden(false);
    if (!containerRef.current || !loadedData) return;
    if (animRef.current) {
      animRef.current.destroy();
      animRef.current = null;
    }
    try {
      const anim = lottie.loadAnimation({
        container: containerRef.current,
        renderer: "svg",
        loop: effectiveLoop,
        autoplay: true,
        animationData: loadedData,
        rendererSettings: {
          preserveAspectRatio: "xMidYMid meet"
        }
      });

      if (!effectiveLoop) {
        anim.addEventListener("complete", () => {
          if (freezeOnLastFrame) {
            try {
              const lastFrame = Math.max(0, (anim.totalFrames || 1) - 1);
              anim.goToAndStop(lastFrame, true);
            } catch {}
          } else {
            setCompletedHidden(true);
          }
        });
      }

      animRef.current = anim;
    } catch {
      // ignore malformed json
    }
    return () => {
      if (animRef.current) {
        animRef.current.destroy();
        animRef.current = null;
      }
    };
  }, [loadedData, effectiveLoop, freezeOnLastFrame]);

  if (!loadedData || completedHidden) return null;

  return (
    <div
      className={`pointer-events-none absolute ${getOverlayPositionClasses(position)} ${className}`}
      style={{
        opacity: Math.max(0.1, Math.min(1, opacity || 1)),
        transform:
          position === "center"
            ? `translate(-50%, -50%) scale(${scale || 1})`
            : `scale(${scale || 1})`,
        transformOrigin: position === "fullscreen" ? "center center" : undefined
      }}
    >
      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
}
