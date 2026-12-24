/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from "react";
import { 
  X, Play, Pause, Scissors, Sparkles, AlertCircle, Bookmark, 
  CheckCircle, SkipForward, ArrowRight, Video, ListMusic, Check, Flame
} from "lucide-react";
import { Series, SeriesEpisode } from "../types.js";

interface EpisodeBreaksEditorProps {
  series: Series;
  episode: SeriesEpisode;
  onClose: () => void;
  onSaveSuccess: (updatedSeries: Series) => void;
}

export default function EpisodeBreaksEditor({ series, episode, onClose, onSaveSuccess }: EpisodeBreaksEditorProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  
  // Timer markers
  const [introStart, setIntroStart] = useState<number | "">("");
  const [introEnd, setIntroEnd] = useState<number | "">("");
  const [outroStart, setOutroStart] = useState<number | "">("");
  const [outroEnd, setOutroEnd] = useState<number | "">("");

  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(episode.duration || 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPropagating, setIsPropagating] = useState(false);
  const [isDetectingFfmpeg, setIsDetectingFfmpeg] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; type: "success" | "error" | "info" } | null>(null);

  // Smart Propagation Preview Mode
  const [showPropagatePreview, setShowPropagatePreview] = useState(false);

  // Initialize marker values from episode object
  useEffect(() => {
    setIntroStart(episode.introStart !== undefined ? episode.introStart : "");
    setIntroEnd(episode.introEnd !== undefined ? episode.introEnd : "");
    setOutroStart(episode.outroStart !== undefined ? episode.outroStart : "");
    setOutroEnd(episode.outroEnd !== undefined ? episode.outroEnd : "");
  }, [episode]);

  const handleDetectWithFfmpeg = async () => {
    setIsDetectingFfmpeg(true);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/series/${series.id}/episodes/${episode.id}/detect-ffmpeg`, {
        method: "POST"
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Falha na análise FFmpeg");
      }
      if (data.detection) {
        if (data.detection.intro?.start !== undefined) setIntroStart(data.detection.intro.start);
        if (data.detection.intro?.end !== undefined) setIntroEnd(data.detection.intro.end);
        if (data.detection.outro?.start !== undefined) setOutroStart(data.detection.outro.start);
        if (data.detection.outro?.end !== undefined) setOutroEnd(data.detection.outro.end);
        if (data.detection.duration && data.detection.duration > 0) setVideoDuration(data.detection.duration);

        setStatusMessage({
          text: data.message || `Detecção FFmpeg concluída com sucesso!`,
          type: "success"
        });
      }
    } catch (err: any) {
      console.error(err);
      setStatusMessage({ text: "Erro na detecção FFmpeg: " + err.message, type: "error" });
    } finally {
      setIsDetectingFfmpeg(false);
    }
  };

  // Video time update tracker
  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(videoRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setVideoDuration(videoRef.current.duration);
    }
  };

  // Human readable time formater
  const formatTime = (secondsNum: number) => {
    if (isNaN(secondsNum)) return "00:00";
    const hrs = Math.floor(secondsNum / 3600);
    const mins = Math.floor((secondsNum % 3600) / 60);
    const secs = Math.floor(secondsNum % 60);

    const pad = (n: number) => n.toString().padStart(2, "0");

    if (hrs > 0) {
      return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
  };

  // Seek video player to seconds
  const handleSeekTo = (seconds: number) => {
    if (videoRef.current) {
      videoRef.current.currentTime = seconds;
      videoRef.current.play().catch(() => {});
      setIsPlaying(true);
    }
  };

  // Set marks using current player head position
  const setMarkFromCurrent = (type: "introStart" | "introEnd" | "outroStart" | "outroEnd") => {
    const roundedSeconds = Math.round(currentTime);
    if (type === "introStart") setIntroStart(roundedSeconds);
    else if (type === "introEnd") setIntroEnd(roundedSeconds);
    else if (type === "outroStart") setOutroStart(roundedSeconds);
    else if (type === "outroEnd") setOutroEnd(roundedSeconds);
  };

  // Play/pause toggle
  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        videoRef.current.play().catch(() => {});
        setIsPlaying(true);
      }
    }
  };

  // Clear single category
  const handleClearMarkers = (category: "intro" | "outro" | "all") => {
    if (category === "intro" || category === "all") {
      setIntroStart("");
      setIntroEnd("");
    }
    if (category === "outro" || category === "all") {
      setOutroStart("");
      setOutroEnd("");
    }
  };

  // Save the custom markers for this episode
  const handleSaveOnlyThisEpisode = async () => {
    try {
      setIsSaving(true);
      setStatusMessage(null);

      const iStart = introStart === "" ? null : Number(introStart);
      const iEnd = introEnd === "" ? null : Number(introEnd);
      const oStart = outroStart === "" ? null : Number(outroStart);
      const oEnd = outroEnd === "" ? null : Number(outroEnd);

      // Simple validation
      if (iStart !== null && iEnd !== null && iStart >= iEnd) {
        setStatusMessage({ text: "O início da abertura deve ser anterior ao fim da abertura.", type: "error" });
        setIsSaving(false);
        return;
      }
      if (oStart !== null && oEnd !== null && oStart >= oEnd) {
        setStatusMessage({ text: "O início dos créditos deve ser anterior ao fim dos créditos.", type: "error" });
        setIsSaving(false);
        return;
      }

      const res = await fetch(`/api/series/${series.id}/episodes/${episode.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          introStart: iStart,
          introEnd: iEnd,
          outroStart: oStart,
          outroEnd: oEnd
        })
      });

      if (res.ok) {
        const data = await res.json();
        onSaveSuccess(data.series);
        setStatusMessage({ text: "Marcadores salvos com sucesso neste episódio!", type: "success" });
        setTimeout(() => setStatusMessage(null), 3000);
      } else {
        const err = await res.json();
        setStatusMessage({ text: err.error || "Erro ao salvar marcadores de vídeo.", type: "error" });
      }
    } catch (e) {
      console.error(e);
      setStatusMessage({ text: "Erro na conexão com o playout server.", type: "error" });
    } finally {
      setIsSaving(false);
    }
  };

  // Perform smart propagation/identification to all other episodes in the season
  const handlePropagateToOthers = async () => {
    try {
      setIsPropagating(true);
      setStatusMessage(null);

      // First save current episode to make sure the template data is persistent
      const iStart = introStart === "" ? null : Number(introStart);
      const iEnd = introEnd === "" ? null : Number(introEnd);
      const oStart = outroStart === "" ? null : Number(outroStart);
      const oEnd = outroEnd === "" ? null : Number(outroEnd);

      const saveRes = await fetch(`/api/series/${series.id}/episodes/${episode.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          introStart: iStart,
          introEnd: iEnd,
          outroStart: oStart,
          outroEnd: oEnd
        })
      });

      if (!saveRes.ok) {
        setStatusMessage({ text: "Falha ao salvar o template modelo antes de propagar.", type: "error" });
        setIsPropagating(false);
        return;
      }

      // Execute propagation call on backend
      const propRes = await fetch(`/api/series/${series.id}/episodes/${episode.id}/propagate`, {
        method: "POST"
      });

      if (propRes.ok) {
        const data = await propRes.json();
        onSaveSuccess(data.series);
        setShowPropagatePreview(false);
        setStatusMessage({ 
          text: `Varredura Inteligente concluída: marcadores identificados e replicados com sucesso para todos os outros ${data.count} episódios!`, 
          type: "success" 
        });
      } else {
        const err = await propRes.json();
        setStatusMessage({ text: err.error || "Erro ao propagar offsets.", type: "error" });
      }
    } catch (e) {
      console.error(e);
      setStatusMessage({ text: "Erro de varredura no servidor playout.", type: "error" });
    } finally {
      setIsPropagating(false);
    }
  };

  // Generate mapping preview data
  const hasIntroModel = introStart !== "" && introEnd !== "";
  const hasOutroModel = outroStart !== "" && outroEnd !== "";
  const modelIntroDur = hasIntroModel ? (Number(introEnd) - Number(introStart)) : 0;
  const modelOutroDur = hasOutroModel ? (Number(outroEnd) - Number(outroStart)) : 0;
  const modelOutroDeltaEnd = hasOutroModel ? (videoDuration - Number(outroEnd)) : 0;

  return (
    <div className="bg-slate-900/90 backdrop-blur-md rounded-xl border border-slate-800 p-5 space-y-6 shadow-2xl relative" id="ep-breaks-editor-container">
      {/* Target Content Header info */}
      <div className="flex justify-between items-center border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-indigo-950/80 rounded-lg border border-indigo-900 text-indigo-400">
            <Scissors className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm uppercase tracking-wider font-bold text-slate-100 font-mono">
              Editor de Comerciais e Créditos (Série FPlayout)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Defina a abertura/créditos de <span className="text-indigo-400 font-bold">{episode.title}</span> e aplique automaticamente ao resto do catálogo.
            </p>
          </div>
        </div>
        <button 
          onClick={onClose}
          className="p-1 px-2.5 rounded bg-slate-950 border border-slate-800 text-slate-400 hover:text-white transition flex items-center gap-1.5 text-xs font-mono"
        >
          <X className="w-3.5 h-3.5" /> FECHAR
        </button>
      </div>

      {statusMessage && (
        <div className={`p-3.5 rounded-lg border flex items-center gap-2.5 text-xs font-sans ${
          statusMessage.type === "success" 
            ? "bg-emerald-950/40 border-emerald-900/40 text-emerald-300" 
            : statusMessage.type === "info"
            ? "bg-indigo-950/40 border-indigo-900/40 text-indigo-300"
            : "bg-rose-950/40 border-rose-900/40 text-rose-300"
        }`}>
          {statusMessage.type === "success" ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Main Layout Area */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left Column: Player and current timeline info */}
        <div className="lg:col-span-7 space-y-4">
          <div className="aspect-video bg-black rounded-lg border border-slate-950 overflow-hidden relative flex items-center justify-center">
            <video 
              ref={videoRef}
              src={episode.url}
              className="w-full h-full object-contain"
              onTimeUpdate={handleTimeUpdate}
              onLoadedMetadata={handleLoadedMetadata}
              controls={false}
            />
            {/* Play overlay center indicator */}
            {!isPlaying && (
              <button 
                onClick={togglePlay}
                className="absolute p-4 rounded-full bg-slate-950/80 border border-slate-800 text-white/90 hover:scale-105 transition hover:text-indigo-400"
              >
                <Play className="w-6 h-6 fill-current ml-0.5" />
              </button>
            )}
          </div>

          {/* Simple Custom Player Seek Ribbon */}
          <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 flex items-center justify-between gap-4">
            <button 
              onClick={togglePlay}
              className="bg-indigo-600 hover:bg-indigo-600/80 p-2 text-white font-bold rounded flex items-center justify-center text-xs gap-1.5 transition select-none scroll-smooth shrink-0 px-3 cursor-pointer"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5 fill-current" /> PAUSAR
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" /> REPRODUZIR
                </>
              )}
            </button>

            <div className="flex-1 min-w-0 font-mono text-xs flex justify-between items-center text-slate-400">
              <span>Posição Atual: <strong className="text-white font-extrabold">{formatTime(currentTime)}</strong></span>
              <span className="text-slate-500">Duração: {formatTime(videoDuration)}</span>
            </div>
          </div>
        </div>

        {/* Right Column: Time markers manual and auto controls */}
        <div className="lg:col-span-5 space-y-4 flex flex-col justify-between">
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4.5 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h4 className="text-[10.5px] uppercase font-bold tracking-wider font-mono text-slate-300 flex items-center gap-1">
                <Bookmark className="w-3.5 h-3.5 text-indigo-400" /> MARCADORES DO EPISÓDIO
              </h4>
              <button
                type="button"
                onClick={handleDetectWithFfmpeg}
                disabled={isDetectingFfmpeg}
                className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[10px] font-mono font-bold px-2.5 py-1 rounded flex items-center gap-1.5 transition shadow"
                title="Detecta vinheta de abertura e créditos de encerramento via FFmpeg por silêncio e tela preta"
              >
                {isDetectingFfmpeg ? (
                  <>
                    <Sparkles className="w-3 h-3 animate-spin" />
                    <span>Analisando FFmpeg...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3 h-3 text-indigo-200" />
                    <span>Auto-Detectar FFmpeg ⚡</span>
                  </>
                )}
              </button>
            </div>

            {/* INTRO MARKERS (Abertura) */}
            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-xs uppercase tracking-wider font-bold text-slate-300 font-mono flex items-center gap-1.5">
                  🎬 Comercial de Abertura (Intro)
                </span>
                <button 
                  onClick={() => handleClearMarkers("intro")}
                  className="text-[9.5px] font-mono text-slate-600 hover:text-slate-400"
                >
                  [Limpar]
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3.5">
                {/* Intro Start */}
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-500 font-mono block">Tempo Início (s)</label>
                  <div className="flex gap-1.5">
                    <input 
                      type="number"
                      placeholder="Não marcado"
                      value={introStart}
                      onChange={e => setIntroStart(e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value) || 0))}
                      className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs text-white outline-none focus:border-indigo-500 w-full font-mono text-center"
                    />
                    <button 
                      onClick={() => setMarkFromCurrent("introStart")}
                      className="bg-slate-900 border border-slate-800 text-[10px] font-mono hover:bg-slate-800 rounded px-1.5 text-slate-300"
                      title="Salvar aqui"
                    >
                      [Fixar]
                    </button>
                  </div>
                </div>

                {/* Intro End */}
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-500 font-mono block">Tempo Fim (s)</label>
                  <div className="flex gap-1.5">
                    <input 
                      type="number"
                      placeholder="Não marcado"
                      value={introEnd}
                      onChange={e => setIntroEnd(e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value) || 0))}
                      className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs text-white outline-none focus:border-indigo-500 w-full font-mono text-center"
                    />
                    <button 
                      onClick={() => setMarkFromCurrent("introEnd")}
                      className="bg-slate-900 border border-slate-800 text-[10px] font-mono hover:bg-slate-800 rounded px-1.5 text-slate-300"
                      title="Salvar aqui"
                    >
                      [Fixar]
                    </button>
                  </div>
                </div>
              </div>

              {introStart !== "" && introEnd !== "" && (
                <div className="flex justify-between items-center bg-indigo-950/20 p-2 rounded border border-indigo-900/30 text-[10px] text-indigo-400 font-mono">
                  <span>Duração: {Math.max(0, Number(introEnd) - Number(introStart))} segundos</span>
                  <button 
                    onClick={() => handleSeekTo(Number(introStart))}
                    className="text-white font-bold bg-indigo-600 px-2 py-0.5 rounded text-[9px] uppercase hover:bg-indigo-500 transition"
                  >
                    Testar Trecho
                  </button>
                </div>
              )}
            </div>

            {/* OUTRO MARKERS (Créditos) */}
            <div className="space-y-3 pt-2.5">
              <div className="flex justify-between items-center">
                <span className="text-xs uppercase tracking-wider font-bold text-slate-300 font-mono flex items-center gap-1.5">
                  🎵 Créditos Finais (Outro)
                </span>
                <button 
                  onClick={() => handleClearMarkers("outro")}
                  className="text-[9.5px] font-mono text-slate-600 hover:text-slate-400"
                >
                  [Limpar]
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3.5">
                {/* Outro Start */}
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-500 font-mono block">Tempo Início (s)</label>
                  <div className="flex gap-1.5">
                    <input 
                      type="number"
                      placeholder="Não marcado"
                      value={outroStart}
                      onChange={e => setOutroStart(e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value) || 0))}
                      className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs text-white outline-none focus:border-indigo-500 w-full font-mono text-center"
                    />
                    <button 
                      onClick={() => setMarkFromCurrent("outroStart")}
                      className="bg-slate-900 border border-slate-800 text-[10px] font-mono hover:bg-slate-800 rounded px-1.5 text-slate-300"
                      title="Salvar aqui"
                    >
                      [Fixar]
                    </button>
                  </div>
                </div>

                {/* Outro End */}
                <div className="space-y-1.5">
                  <label className="text-[10px] text-slate-500 font-mono block">Tempo Fim (s)</label>
                  <div className="flex gap-1.5">
                    <input 
                      type="number"
                      placeholder="Não marcado"
                      value={outroEnd}
                      onChange={e => setOutroEnd(e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value) || 0))}
                      className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs text-white outline-none focus:border-indigo-500 w-full font-mono text-center"
                    />
                    <button 
                      onClick={() => setMarkFromCurrent("outroEnd")}
                      className="bg-slate-900 border border-slate-800 text-[10px] font-mono hover:bg-slate-800 rounded px-1.5 text-slate-300"
                      title="Salvar aqui"
                    >
                      [Fixar]
                    </button>
                  </div>
                </div>
              </div>

              {outroStart !== "" && outroEnd !== "" && (
                <div className="flex justify-between items-center bg-indigo-950/20 p-2 rounded border border-indigo-900/30 text-[10px] text-indigo-400 font-mono">
                  <span>Duração: {Math.max(0, Number(outroEnd) - Number(outroStart))} segundos</span>
                  <button 
                    onClick={() => handleSeekTo(Number(outroStart))}
                    className="text-white font-bold bg-indigo-600 px-2 py-0.5 rounded text-[9px] uppercase hover:bg-indigo-500 transition"
                  >
                    Testar Trecho
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Action Buttons Area */}
          <div className="flex flex-col sm:flex-row gap-3 pt-3">
            <button
              onClick={handleSaveOnlyThisEpisode}
              disabled={isSaving}
              className="flex-1 bg-indigo-600 hover:bg-indigo-600 disabled:opacity-50 text-white font-bold text-xs p-2.5 rounded-lg border border-indigo-805 flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              {isSaving ? <LoaderSpinner /> : <Check className="w-3.5 h-3.5" />}
              SALVAR APENAS ESTE EP
            </button>

            <button
              onClick={() => setShowPropagatePreview(true)}
              disabled={(!hasIntroModel && !hasOutroModel) || isSaving || isPropagating}
              className="flex-1 bg-indigo-950 text-indigo-300 border border-indigo-900/40 hover:bg-indigo-900 disabled:opacity-40 font-bold text-xs p-2.5 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-400 animate-pulse" />
              DETECÇÃO INTELIGENTE
            </button>
          </div>
        </div>
      </div>

      {/* MODAL PROPAGATE PREVIEW (VARREDURA INTELIGENTE DE CANAL) */}
      {showPropagatePreview && (
        <div className="absolute inset-0 bg-slate-950/95 z-20 rounded-xl p-5 overflow-y-auto space-y-6 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex justify-between items-start border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Flame className="w-5 h-5 text-indigo-400 animate-pulse" />
                <div>
                  <h4 className="font-mono font-bold text-slate-100 text-sm uppercase">Simulador de Detecção Inteligente e Propagação</h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Previsão matemática dos momentos exatos de abertura e créditos finais para todos os episódios inscritos na série.
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setShowPropagatePreview(false)}
                className="text-slate-500 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Model stats summary */}
            <div className="grid grid-cols-2 gap-4 bg-slate-900/50 p-3.5 rounded-lg border border-slate-800 font-mono text-[11px]">
              <div>
                <p className="text-slate-500 uppercase tracking-wider text-[10px] font-bold">Abertura Template ({episode.title})</p>
                {hasIntroModel ? (
                  <p className="text-slate-200 font-extrabold mt-1">
                    Inicia em {introStart}s • Fim em {introEnd}s (Dura {modelIntroDur}s)
                  </p>
                ) : (
                  <p className="text-slate-600 italic mt-1">Não configurada no template</p>
                )}
              </div>
              <div>
                <p className="text-slate-500 uppercase tracking-wider text-[10px] font-bold">Créditos Template ({episode.title})</p>
                {hasOutroModel ? (
                  <p className="text-slate-200 font-extrabold mt-1">
                    Começa a {modelOutroDeltaEnd}s do final • dura {modelOutroDur}s
                  </p>
                ) : (
                  <p className="text-slate-600 italic mt-1 font-bold">Não configurado no template</p>
                )}
              </div>
            </div>

            {/* Simulated List Scroll Table */}
            <div className="space-y-2">
              <p className="text-[10px] uppercase font-bold tracking-wider font-mono text-indigo-400">
                LISTAGEM PREVISTA DE EPISÓDIOS ({series.episodes.length - 1} OUTROS)
              </p>
              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                {series.episodes.map((ep, idx) => {
                  if (ep.id === episode.id) return null;

                  // Perform local UI prediction logic
                  const predictedIntroStart = hasIntroModel ? Math.round(Math.min(ep.duration, Number(introStart))) : null;
                  const predictedIntroEnd = hasIntroModel ? Math.round(Math.min(ep.duration, predictedIntroStart! + modelIntroDur)) : null;

                  const predictedOutroEnd = hasOutroModel ? Math.round(Math.max(0, ep.duration - modelOutroDeltaEnd)) : null;
                  const predictedOutroStart = hasOutroModel ? Math.round(Math.max(0, predictedOutroEnd! - modelOutroDur)) : null;

                  return (
                    <div key={ep.id} className="bg-slate-900/40 p-2.5 rounded border border-slate-800 flex items-center justify-between gap-4 font-mono text-[10.5px]">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {ep.episodeTag && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[9px] font-bold text-indigo-300 shrink-0">
                              {ep.episodeTag}
                            </span>
                          )}
                          <p className="text-slate-300 font-bold truncate">
                            {ep.episodeTitle || ep.title}
                          </p>
                        </div>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Organização interna (oculto no XML/API) · Duração: {formatTime(ep.duration)}
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-4 shrink-0 text-slate-400 whitespace-nowrap">
                        <div>
                          <p className="text-[9px] uppercase tracking-wider font-bold text-indigo-400">Abertura</p>
                          {hasIntroModel ? (
                            <p className="text-slate-205 font-bold mt-0.5">{predictedIntroStart}s - {predictedIntroEnd}s</p>
                          ) : (
                            <p className="text-slate-600 italic mt-0.5">N/A</p>
                          )}
                        </div>
                        <div>
                          <p className="text-[9px] uppercase tracking-wider font-bold text-indigo-400">Créditos</p>
                          {hasOutroModel ? (
                            <p className="text-slate-205 font-bold mt-0.5">{predictedOutroStart}s - {predictedOutroEnd}s</p>
                          ) : (
                            <p className="text-slate-600 italic mt-0.5">N/A</p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Prompt Dialog CTA Container */}
          <div className="bg-slate-900/80 p-4 rounded-xl border border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <h5 className="text-[12.5px] font-sans font-bold text-white flex items-center gap-1">
                <Sparkles className="w-4 h-4 text-indigo-400" /> Replicar marcadores para a temporada?
              </h5>
              <p className="text-[11px] text-slate-400 font-mono">
                A varredura aplicará as regras de tempo projetadas proporcionalmente em todos os episódios acima.
              </p>
            </div>

            <div className="flex gap-2">
              <button 
                onClick={() => setShowPropagatePreview(false)}
                className="bg-slate-950 border border-slate-800 text-slate-400 hover:text-white px-4 py-2 font-bold font-mono text-xs rounded-lg transition"
              >
                VOLTAR
              </button>
              <button 
                onClick={handlePropagateToOthers}
                disabled={isPropagating}
                className="bg-indigo-600 hover:bg-indigo-600/80 text-white font-extrabold px-5 py-2 text-xs rounded-lg flex items-center gap-1.5 transition cursor-pointer shadow-lg"
              >
                {isPropagating ? <LoaderSpinner /> : <Flame className="w-3.5 h-3.5" />}
                IDENTIFICAR ABERTURAS DE TODA CONFIG
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function LoaderSpinner() {
  return (
    <div className="w-3.5 h-3.5 border-2 border-white/20 border-t-white rounded-full animate-spin" />
  );
}
