/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import Hls from "hls.js";
import { Radio, Volume2, VolumeX, RefreshCw, Subtitles } from "lucide-react";

export interface LiveHlsPlayerHandle {
  jumpToLiveEdge: () => void;
  jumpToTimestamp: (timestampMs: number) => void;
  reloadStream: () => void;
}

export interface LiveHlsPlayerProps {
  generation: number;
  hlsReady: boolean;
  broadcastActive: boolean;
  hlsDelaySeconds?: number;
  muted?: boolean;
  onMutedChange?: (muted: boolean) => void;
  onBehindLiveChange?: (seconds: number) => void;
  streamInfoText?: string;
  lastError?: string | null;
  minimal?: boolean;
  hideControls?: boolean;
  className?: string;
  aspectVideo?: boolean;
  hasCc?: boolean;
  ccLabel?: string | null;
}

const LiveHlsPlayer = forwardRef<LiveHlsPlayerHandle, LiveHlsPlayerProps>(
  function LiveHlsPlayer(
    {
      generation,
      hlsReady,
      broadcastActive,
      hlsDelaySeconds = 0,
      muted = true,
      onMutedChange,
      onBehindLiveChange,
      streamInfoText,
      lastError,
      minimal = false,
      hideControls = false,
      className = "",
      aspectVideo = true,
      hasCc = false,
      ccLabel = null,
    },
    ref
  ) {
    const safeDelaySeconds = Math.max(0, Math.round(Number(hlsDelaySeconds) || 0));
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const hlsRef = useRef<Hls | null>(null);
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastStallRecoveryRef = useRef<number>(0);

    const [localMuted, setLocalMuted] = useState(muted);
    const [ccAvailable, setCcAvailable] = useState(false);
    const [ccEnabled, setCcEnabled] = useState(false);
    const ccEnabledRef = useRef(false);
    const [behindLiveSeconds, setBehindLiveSeconds] = useState(safeDelaySeconds);
    const [bufferedAheadSeconds, setBufferedAheadSeconds] = useState(0);
    const [playerState, setPlayerState] = useState<
      "idle" | "connecting" | "playing" | "restarting"
    >(broadcastActive ? "connecting" : "idle");
    const [reloadNonce, setReloadNonce] = useState(0);

    useEffect(() => {
      ccEnabledRef.current = ccEnabled;
    }, [ccEnabled]);

    useEffect(() => {
      setLocalMuted(muted);
      if (videoRef.current) {
        videoRef.current.muted = muted;
      }
    }, [muted]);

    const applyCcState = (enabled: boolean) => {
      setCcEnabled(enabled);
      ccEnabledRef.current = enabled;
      const hls = hlsRef.current;
      const video = videoRef.current;
      if (hls) {
        if (enabled && hls.subtitleTracks.length > 0) {
          hls.subtitleTrack = 0;
          hls.subtitleDisplay = true;
        } else {
          hls.subtitleTrack = -1;
          hls.subtitleDisplay = false;
        }
      }
      if (video?.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          video.textTracks[i].mode = enabled ? "showing" : "disabled";
        }
      }
    };

    const updateMuted = (nextMuted: boolean) => {
      setLocalMuted(nextMuted);
      if (videoRef.current) {
        videoRef.current.muted = nextMuted;
      }
      onMutedChange?.(nextMuted);
    };

    const jumpToLiveEdge = () => {
      const video = videoRef.current;
      const hls = hlsRef.current;
      if (!video) return;
      if (
        hls &&
        typeof hls.liveSyncPosition === "number" &&
        hls.liveSyncPosition > 0
      ) {
        video.currentTime = hls.liveSyncPosition;
      } else if (video.seekable.length > 0) {
        const minSeek = video.seekable.start(0);
        const maxSeek = video.seekable.end(video.seekable.length - 1);
        video.currentTime = Math.max(minSeek, maxSeek - safeDelaySeconds);
      }
      setBehindLiveSeconds(safeDelaySeconds);
      onBehindLiveChange?.(safeDelaySeconds);
      video.play().catch(() => {});
    };

    const jumpToTimestamp = (timestampMs: number) => {
      const video = videoRef.current;
      const hls = hlsRef.current;
      if (!video) return;
      const secondsAgo = Math.max(0, (Date.now() - timestampMs) / 1000);
      const liveEdge =
        hls &&
        typeof hls.liveSyncPosition === "number" &&
        hls.liveSyncPosition > 0
          ? hls.liveSyncPosition
          : video.seekable.length > 0
            ? video.seekable.end(video.seekable.length - 1)
            : 0;
      const minSeekable = video.seekable.length > 0 ? video.seekable.start(0) : 0;
      const target = Math.max(minSeekable, liveEdge - secondsAgo);
      video.currentTime = target;
      video.play().catch(() => {});
    };

    useImperativeHandle(ref, () => ({
      jumpToLiveEdge,
      jumpToTimestamp,
      reloadStream: () => setReloadNonce((n) => n + 1),
    }));

    // Real HLS attachment with >=15s safety buffer cushion
    useEffect(() => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }

      const video = videoRef.current;
      if (!video || !broadcastActive) {
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
        setCcAvailable(false);
        setPlayerState("idle");
        setBehindLiveSeconds(0);
        setBufferedAheadSeconds(0);
        onBehindLiveChange?.(0);
        return;
      }

      if (!hlsReady) {
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
        setCcAvailable(false);
        setPlayerState("restarting");
        setBehindLiveSeconds(0);
        setBufferedAheadSeconds(0);
        onBehindLiveChange?.(0);
        return;
      }

      let viewerId = "";
      try {
        viewerId = window.sessionStorage.getItem("fplayout_vid") || "";
        if (!viewerId) {
          viewerId = `v_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
          window.sessionStorage.setItem("fplayout_vid", viewerId);
        }
      } catch {
        viewerId = "";
      }
      const vidQuery = viewerId ? `&vid=${encodeURIComponent(viewerId)}` : "";
      const hlsUrl = `/live/hls/stream.m3u8?gen=${generation}&r=${reloadNonce}${vidQuery}`;
      setPlayerState("connecting");

      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          enableWebVTT: true,
          lowLatencyMode: false,
          startPosition: -1,
          ...(safeDelaySeconds > 0
            ? {
                liveSyncDuration: safeDelaySeconds,
                liveMaxLatencyDuration: safeDelaySeconds + 24,
              }
            : {
                liveSyncDurationCount: 3,
                liveMaxLatencyDurationCount: 15,
              }),
          maxBufferLength: 60,
          maxMaxBufferLength: 120,
          maxBufferSize: 90 * 1000 * 1000,
          maxBufferHole: 2.5,
          maxFragLookUpTolerance: 0.25,
          nudgeOffset: 0.3,
          nudgeMaxRetry: 12,
          highBufferWatchdogPeriod: 2,
          backBufferLength: 45,
          manifestLoadingMaxRetry: 12,
          manifestLoadingRetryDelay: 500,
          levelLoadingMaxRetry: 12,
          levelLoadingRetryDelay: 500,
          fragLoadingMaxRetry: 12,
          fragLoadingRetryDelay: 400,
        });
        hlsRef.current = hls;
        hls.loadSource(hlsUrl);
        hls.attachMedia(video);

        const syncCcTracks = () => {
          const hasSubs = Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0;
          setCcAvailable(hasSubs);
          if (ccEnabledRef.current && hasSubs) {
            hls.subtitleTrack = 0;
            hls.subtitleDisplay = true;
          } else {
            hls.subtitleTrack = -1;
            hls.subtitleDisplay = false;
          }
          if (video.textTracks) {
            for (let i = 0; i < video.textTracks.length; i++) {
              video.textTracks[i].mode = ccEnabledRef.current ? "showing" : "disabled";
            }
          }
        };

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          video.muted = localMuted;
          syncCcTracks();
          if (safeDelaySeconds > 0) {
            if (
              typeof hls.liveSyncPosition === "number" &&
              hls.liveSyncPosition > 0
            ) {
              video.currentTime = hls.liveSyncPosition;
            } else if (video.seekable.length > 0) {
              const minSeek = video.seekable.start(0);
              const maxSeek = video.seekable.end(video.seekable.length - 1);
              if (maxSeek - minSeek > safeDelaySeconds) {
                video.currentTime = maxSeek - safeDelaySeconds;
              }
            }
          }
          setPlayerState("playing");
          video.play().catch(() => {
            video.muted = true;
            updateMuted(true);
            video.play().catch(() => {});
          });
        });

        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
          syncCcTracks();
        });

        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          setPlayerState("playing");
        });

        hls.on(Hls.Events.ERROR, (_, data) => {
          if (!data.fatal) {
            if (
              data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
              data.details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL
            ) {
              const now = Date.now();
              if (now - lastStallRecoveryRef.current > 4000) {
                lastStallRecoveryRef.current = now;
                if (
                  typeof hls.liveSyncPosition === "number" &&
                  hls.liveSyncPosition > 0 &&
                  Math.abs(hls.liveSyncPosition - video.currentTime) > 8
                ) {
                  video.currentTime = hls.liveSyncPosition;
                } else if (video.buffered.length > 0) {
                  const bufEnd = video.buffered.end(video.buffered.length - 1);
                  if (bufEnd > video.currentTime + 0.4) {
                    video.currentTime = Math.min(bufEnd - 0.1, video.currentTime + 0.35);
                  }
                }
                video.play().catch(() => {});
              }
            }
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            setPlayerState("restarting");
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
            retryTimerRef.current = setTimeout(() => {
              try {
                hls.loadSource(`/live/hls/stream.m3u8?gen=${generation}&t=${Date.now()}${vidQuery}`);
                hls.startLoad();
              } catch {
                setReloadNonce((n) => n + 1);
              }
            }, 900);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setPlayerState("restarting");
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
            retryTimerRef.current = setTimeout(() => {
              setReloadNonce((n) => n + 1);
            }, 1000);
          }
        });

        return () => {
          if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
          hls.destroy();
          hlsRef.current = null;
        };
      }

      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = hlsUrl;
        video.muted = localMuted;
        const onLoadedMetadata = () => {
          const count = video.textTracks?.length || 0;
          setCcAvailable(count > 0);
          if (video.textTracks) {
            for (let i = 0; i < video.textTracks.length; i++) {
              video.textTracks[i].mode = ccEnabledRef.current ? "showing" : "disabled";
            }
          }
          if (safeDelaySeconds > 0 && video.seekable.length > 0) {
            const minSeek = video.seekable.start(0);
            const maxSeek = video.seekable.end(video.seekable.length - 1);
            if (maxSeek - minSeek > safeDelaySeconds) {
              video.currentTime = maxSeek - safeDelaySeconds;
            }
          }
        };
        video.addEventListener("loadedmetadata", onLoadedMetadata);
        setPlayerState("playing");
        video.play().catch(() => {
          video.muted = true;
          updateMuted(true);
          video.play().catch(() => {});
        });
        return () => {
          video.removeEventListener("loadedmetadata", onLoadedMetadata);
        };
      }
    }, [broadcastActive, hlsReady, generation, reloadNonce, safeDelaySeconds]);

    // Track distance from live edge and active buffered ahead cushion
    useEffect(() => {
      if (!broadcastActive || !hlsReady) return;
      const timer = setInterval(() => {
        const video = videoRef.current;
        const hls = hlsRef.current;
        if (!video) return;

        let ahead = 0;
        if (video.buffered.length > 0) {
          for (let i = 0; i < video.buffered.length; i++) {
            const s = video.buffered.start(i);
            const e = video.buffered.end(i);
            if (video.currentTime >= s - 0.5 && video.currentTime <= e + 0.5) {
              ahead = Math.max(0, e - video.currentTime);
              break;
            }
          }
          if (ahead === 0) {
            ahead = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
          }
        }
        setBufferedAheadSeconds(ahead);

        if (hls && typeof hls.liveSyncPosition === "number" && hls.liveSyncPosition > 0) {
          const edgeDelta = Math.max(0, Math.round(hls.liveSyncPosition - video.currentTime + safeDelaySeconds));
          setBehindLiveSeconds(edgeDelta);
          onBehindLiveChange?.(edgeDelta);
        } else {
          setBehindLiveSeconds(safeDelaySeconds);
          onBehindLiveChange?.(safeDelaySeconds);
        }
      }, 1000);
      return () => clearInterval(timer);
    }, [broadcastActive, hlsReady, generation, safeDelaySeconds]);

    const showStandbyOverlay = !broadcastActive || !hlsReady || playerState === "restarting";

    return (
      <div
        className={`relative bg-black w-full overflow-hidden ${
          aspectVideo ? "aspect-video" : "h-full"
        } ${className}`}
      >
        <video
          ref={videoRef}
          muted={localMuted}
          autoPlay
          playsInline
          crossOrigin="anonymous"
          className="w-full h-full object-contain bg-black"
        />

        {showStandbyOverlay && (
          <div className="absolute inset-0 bg-[#0A0C10]/90 flex flex-col items-center justify-center text-center px-6 gap-2.5">
            {broadcastActive ? (
              <>
                <RefreshCw className="w-7 h-7 text-rose-500 animate-spin" />
                <p className="text-sm font-medium text-slate-100">
                  {playerState === "restarting"
                    ? "Reiniciando codificador FFmpeg e gerando segmentos .m3u8..."
                    : "Carregando buffer reforçado do sinal .m3u8..."}
                </p>
                {lastError && (
                  <p className="text-xs text-amber-300 max-w-md">{lastError}</p>
                )}
              </>
            ) : (
              <>
                <Radio className="w-7 h-7 text-slate-600" />
                <p className="text-sm font-medium text-slate-200">
                  Codificador FFmpeg parado
                </p>
                <p className="text-xs text-slate-500 max-w-sm">
                  Inicie a transmissão para gerar o sinal único .m3u8 ao vivo.
                </p>
              </>
            )}
          </div>
        )}

        {!hideControls && (
          <>
            {!minimal && streamInfoText && (
              <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded bg-black/80 border border-white/10 text-[11px] font-mono text-slate-200 tabular-nums pointer-events-none">
                {streamInfoText}
              </div>
            )}

            {hlsReady && broadcastActive && (
              <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded bg-black/80 border border-white/10 text-[11px] font-mono text-slate-300 tabular-nums pointer-events-none">
                {safeDelaySeconds > 0
                  ? `Delay ${safeDelaySeconds}s · Buffer ${bufferedAheadSeconds.toFixed(0)}s`
                  : `Buffer ${bufferedAheadSeconds.toFixed(0)}s (.m3u8)`}
              </div>
            )}

            <div className="absolute top-3 right-3 flex items-center gap-2 z-20">
              {!minimal && behindLiveSeconds > Math.max(20, safeDelaySeconds + 15) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    jumpToLiveEdge();
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap tabular-nums"
                >
                  Sincronizar (-{behindLiveSeconds}s)
                </button>
              )}

              {(ccAvailable || hasCc) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    applyCcState(!ccEnabled);
                  }}
                  title={
                    ccEnabled
                      ? `Desativar ${ccLabel || "Closed Captions (CC)"}`
                      : `Ativar ${ccLabel || "Closed Captions (CC)"} do .m3u8`
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap border transition ${
                    ccEnabled
                      ? "bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-400"
                      : "bg-black/75 hover:bg-black text-slate-200 border-white/10"
                  }`}
                >
                  <Subtitles className={`w-3.5 h-3.5 ${ccEnabled ? "text-white" : "text-slate-400"}`} />
                  <span>{ccEnabled ? "CC Ativo" : "CC"}</span>
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  updateMuted(!localMuted);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/75 hover:bg-black text-white text-xs font-medium cursor-pointer whitespace-nowrap border border-white/10"
              >
                {localMuted ? (
                  <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                )}
                <span>{localMuted ? "Ativar som" : "Som ativo"}</span>
              </button>
            </div>
          </>
        )}
      </div>
    );
  }
);

export default LiveHlsPlayer;

