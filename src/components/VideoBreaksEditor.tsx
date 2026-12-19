import React, { useState, useEffect, useRef } from "react";
import { 
  Play, Pause, Plus, Trash2, Clock, Check, X, Scissors, 
  Volume2, RotateCcw, Sparkles, Save, Tv, HelpCircle, FastForward,
  AlertTriangle, ArrowRight, Compass
} from "lucide-react";
import { Content } from "../types.js";

interface VideoBreaksEditorProps {
  content: Content;
  onRefresh: () => void;
  onClose: () => void;
}

export default function VideoBreaksEditor({ content, onRefresh, onClose }: VideoBreaksEditorProps) {
  const [breaks, setBreaks] = useState<number[]>([]);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isDetectingScenes, setIsDetectingScenes] = useState<boolean>(false);
  const [videoError, setVideoError] = useState<boolean>(false);
  const [videoLoaded, setVideoLoaded] = useState<boolean>(false);

  const handleDetectScenes = async () => {
    setIsDetectingScenes(true);
    try {
      const res = await fetch(`/api/contents/${content.id}/detect-ffmpeg`, {
        method: "POST"
      });
      if (!res.ok) {
        throw new Error(await res.text());
      }
      const data = await res.json();
      if (data.breaks && Array.isArray(data.breaks)) {
        setBreaks(data.breaks.sort((a, b) => a - b));
        const introInfo = (data.detection?.intro?.start !== undefined) 
          ? ` • Vinheta: ${data.detection.intro.start}s a ${data.detection.intro.end}s` 
          : "";
        const outroInfo = (data.detection?.outro?.start !== undefined) 
          ? ` • Créditos: a partir de ${data.detection.outro.start}s` 
          : "";
        alert(`Sucesso! O motor FFmpeg identificou ${data.breaks.length} pontos de corte de intervalo comercial${introInfo}${outroInfo}.`);
        onRefresh();
      } else {
        alert(data.message || "Nenhum intervalo identificado pelo FFmpeg.");
      }
    } catch (err: any) {
      console.error("FFmpeg detection failed:", err);
      alert("Erro ao rodar detecção via FFmpeg: " + err.message);
    } finally {
      setIsDetectingScenes(false);
    }
  };
  
  // Manual input state
  const [inputHrs, setInputHrs] = useState<string>("");
  const [inputMin, setInputMin] = useState<string>("");
  const [inputSec, setInputSec] = useState<string>("");
  
  // Wizard state
  const [wizardInterval, setWizardInterval] = useState<number>(10); // minutes
  
  const videoRef = useRef<HTMLVideoElement>(null);
  const duration = content.duration || 300; // default duration

  // Sync initial breaks
  useEffect(() => {
    if (content.breaks) {
      // Sort breaks ascendently
      setBreaks([...content.breaks].sort((a, b) => a - b));
    } else {
      setBreaks([]);
    }
    setVideoError(false);
    setVideoLoaded(false);
    setCurrentTime(0);
    setIsPlaying(false);
  }, [content]);

  // Handle HTML5 video events
  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setCurrentTime(Math.round(videoRef.current.currentTime));
    }
  };

  const handleLoadedMetadata = () => {
    setVideoLoaded(true);
    setVideoError(false);
  };

  const handleVideoError = () => {
    // If external/CORS/MKV, show fallback player UI
    setVideoError(true);
  };

  // Trigger Play/Pause
  const togglePlay = () => {
    if (videoError) {
      // Simulate playback in fallback mode
      setIsPlaying(!isPlaying);
      return;
    }

    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        videoRef.current.play()
          .then(() => setIsPlaying(true))
          .catch(() => {
            setVideoError(true);
            setIsPlaying(true); // simulate fallback
          });
      }
    } else {
      setIsPlaying(!isPlaying);
    }
  };

  // Simulated ticker for fallback playback
  useEffect(() => {
    let interval: any = null;
    if (isPlaying && (videoError || !videoRef.current)) {
      interval = setInterval(() => {
        setCurrentTime(prev => {
          if (prev >= duration) {
            setIsPlaying(false);
            return 0;
          }
          return prev + 1;
        });
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isPlaying, videoError, duration]);

  // Seek video
  const seekTo = (seconds: number) => {
    const clamped = Math.max(0, Math.min(duration, seconds));
    setCurrentTime(clamped);
    if (videoRef.current && !videoError) {
      try {
        videoRef.current.currentTime = clamped;
      } catch (e) {
        console.warn("Seeking HTML5 player failed:", e);
      }
    }
  };

  // Convert seconds to HH:MM:SS format
  const formatTime = (totalSecs: number) => {
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    const s = totalSecs % 60;
    
    const hStr = h > 0 ? `${h.toString().padStart(2, "0")}:` : "";
    const mStr = m.toString().padStart(2, "0");
    const sStr = s.toString().padStart(2, "0");
    
    return `${hStr}${mStr}:${sStr}`;
  };

  // Add precise break point in seconds
  const addBreakPoint = (secs: number) => {
    const rSecs = Math.round(secs);
    if (rSecs <= 0 || rSecs >= duration) return;
    if (breaks.includes(rSecs)) return;

    const updated = [...breaks, rSecs].sort((a, b) => a - b);
    setBreaks(updated);
  };

  // Add break via manual clock inputs
  const handleAddManualBreak = (e: React.FormEvent) => {
    e.preventDefault();
    const h = parseInt(inputHrs) || 0;
    const m = parseInt(inputMin) || 0;
    const s = parseInt(inputSec) || 0;
    
    const totalSecs = (h * 3600) + (m * 60) + s;
    if (totalSecs > 0 && totalSecs < duration) {
      addBreakPoint(totalSecs);
      setInputHrs("");
      setInputMin("");
      setInputSec("");
    }
  };

  // Remove individual break point
  const removeBreakPoint = (secs: number) => {
    const updated = breaks.filter(b => b !== secs);
    setBreaks(updated);
  };

  // Clear all breaks
  const clearAllBreaks = () => {
    if (window.confirm("Deseja remover TODOS os intervalos deste vídeo?")) {
      setBreaks([]);
    }
  };

  // Auto distribute breaks every X minutes
  const applyAutoIntervals = () => {
    if (wizardInterval <= 0) return;
    const intervalSecs = wizardInterval * 60;
    const generatedBreaks: number[] = [];
    
    let nextBreak = intervalSecs;
    while (nextBreak < duration - 10) { // Keep at least 10 seconds boundary from the end
      generatedBreaks.push(nextBreak);
      nextBreak += intervalSecs;
    }

    if (generatedBreaks.length === 0) {
      alert("A duração do vídeo é menor que o intervalo de distribuição fornecido!");
      return;
    }

    if (window.confirm(`Isso irá definir ${generatedBreaks.length} intervalos automáticos (a cada ${wizardInterval} minutos). Continuar?`)) {
      setBreaks(generatedBreaks);
    }
  };

  // Save changes to database
  const handleSave = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(`/api/contents/${content.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          breaks: breaks
        })
      });

      if (res.ok) {
        onRefresh();
        onClose();
      } else {
        alert("Falha ao salvar as alterações.");
      }
    } catch (e) {
      console.error("Erro ao salvar intervalos:", e);
      alert("Erro ao comunicar com o playout.");
    } finally {
      setIsSaving(false);
    }
  };

  const sortedBreaks = [...breaks].sort((a, b) => a - b);

  // Calculate Chapter blocks from breaks
  // E.g. breaks = [600, 1200] for a 1800s video
  // block 1: 0 -> 600
  // block 2: 600 -> 1200
  // block 3: 1200 -> 1800
  const renderChapters = () => {
    const chaptersList: { index: number; start: number; end: number; dur: number }[] = [];
    let startLimit = 0;
    
    for (let i = 0; i <= sortedBreaks.length; i++) {
      const endLimit = i < sortedBreaks.length ? sortedBreaks[i] : duration;
      chaptersList.push({
        index: i + 1,
        start: startLimit,
        end: endLimit,
        dur: endLimit - startLimit
      });
      startLimit = endLimit;
    }

    return chaptersList;
  };

  const chapters = renderChapters();

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-2xl space-y-6 animate-fadeIn" id="video-breaks-editor-container">
      {/* HEADER BAR */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 bg-indigo-600/10 rounded-lg text-indigo-400 border border-indigo-500/10">
            <Scissors className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="bg-indigo-950 text-indigo-300 font-mono text-[9px] font-black px-1.5 py-0.5 rounded uppercase">
                {content.type}
              </span>
              <h2 className="text-sm font-extrabold text-white font-sans">{content.title}</h2>
            </div>
            <p className="text-xs text-slate-400 font-mono mt-0.5">
              Decore intervalos automáticos (breaks) navegando na linha do tempo do vídeo ou especificando timestamps.
            </p>
          </div>
        </div>
        
        <div className="flex items-center space-x-2 w-full md:w-auto justify-end">
          <button
            type="button"
            onClick={handleDetectScenes}
            disabled={isDetectingScenes}
            className="bg-amber-600/15 hover:bg-amber-600/30 text-amber-400 border border-amber-500/25 px-3 py-2 rounded font-mono text-xs font-bold transition flex items-center gap-1.5"
            title="Usa o sistema PySceneDetect em Python integrado para identificar mudanças bruscas de cena no vídeo, descobrindo os intervalos ideais de cortes de forma autônoma."
          >
            {isDetectingScenes ? (
              <>
                <span className="animate-spin text-amber-400">🌀</span>
                <span>Analisando Video...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
                <span>Detectar Cenas (Python)</span>
              </>
            )}
          </button>

          <button 
            type="button"
            onClick={onClose}
            className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-mono text-xs font-bold px-3 py-2 rounded border border-slate-700 transition"
          >
            Voltar à Biblioteca
          </button>
          
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-mono text-xs font-bold px-5.5 py-2 rounded flex items-center gap-1.5 transition shadow-lg shrink-0"
          >
            {isSaving ? (
              <>
                <span className="animate-spin text-white">🌀</span>
                <span>Salvando...</span>
              </>
            ) : (
              <>
                <Check className="w-4 h-4" />
                <span>Salvar Intervalos no Playout ({breaks.length})</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* CORE SPLIT VIEW: Media panel left, list & wizard right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* LEFT COLUMN: PLAYER AND TIMELINE (Col span 7) */}
        <div className="lg:col-span-7 space-y-4">
          
          {/* VIDEO CONTAINER */}
          <div className="relative bg-black rounded-lg aspect-video flex flex-col items-center justify-center overflow-hidden border border-slate-800 shadow-inner group">
            {videoError ? (
              <div className="absolute inset-0 bg-slate-950 p-6 flex flex-col justify-center items-center text-center space-y-3 z-10 selection:bg-indigo-950">
                <AlertTriangle className="w-12 h-12 text-amber-500 animate-bounce" />
                <div className="space-y-1 max-w-sm">
                  <h4 className="text-xs font-bold font-mono text-slate-200 uppercase">Preview de Vídeo Local (Simulador Ativo)</h4>
                  <p className="text-[10.5px] text-slate-500 leading-normal">
                    Este arquivo de vídeo está no PC local ou possui bloqueio de segurança CORS no navegador.
                    Abaixo você pode usar a <strong>Linha do Tempo Interativa</strong> e controles precisos para definir intervalos sem problemas!
                  </p>
                </div>
                
                {/* Fallback Display Current Time */}
                <div className="bg-slate-900 border border-slate-800/80 rounded px-6 py-2 shadow-md">
                  <div className="text-[10px] uppercase font-bold text-slate-500 font-mono tracking-widest">Tempo Marcado no Simulador</div>
                  <div className="text-xl font-black text-indigo-400 font-mono mt-0.5">{formatTime(currentTime)} / {formatTime(duration)}</div>
                </div>
              </div>
            ) : (
              <video
                ref={videoRef}
                src={content.url}
                className="w-full h-full object-contain"
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={handleLoadedMetadata}
                onError={handleVideoError}
                playsInline
                preload="metadata"
                controls={false} /* we provide high-fidelity customized overlays controllers */
              />
            )}

            {/* Custom Overlay Playing Watermark (Live styled text is nice) */}
            <div className="absolute top-3 left-3 bg-slate-950/80 backdrop-blur-md px-2 py-1 rounded text-[9px] font-mono text-indigo-400 border border-indigo-500/20 select-none pointer-events-none flex items-center gap-1">
              <Tv className="w-3 h-3 text-indigo-400" />
              <span>PREVIEW INTEGRADO - EXIBIÇÃO LINEAR</span>
            </div>
            
            {/* Play overlay hover button */}
            {!isPlaying && (
              <button 
                onClick={togglePlay}
                className="absolute inset-0 m-auto w-14 h-14 bg-indigo-600 hover:bg-indigo-600 border border-indigo-500 flex items-center justify-center rounded-full text-white shadow-xl hover:scale-105 active:scale-95 transition-transform duration-100"
              >
                <Play className="w-6 h-6 fill-white ml-0.5" />
              </button>
            )}
          </div>

          {/* CONTROLS BAR UNDER VIDEO */}
          <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center space-x-2">
              <button
                onClick={togglePlay}
                className={`p-2 rounded font-bold transition flex items-center justify-center ${
                  isPlaying 
                    ? "bg-amber-950 text-amber-400 border border-amber-900/40 hover:bg-amber-900/30" 
                    : "bg-indigo-950 text-indigo-400 border border-indigo-900/40 hover:bg-indigo-900/30"
                }`}
                title={isPlaying ? "Pausar" : "Reproduzir"}
              >
                {isPlaying ? <Pause className="w-4 h-4 fill-amber-400" /> : <Play className="w-4 h-4 fill-indigo-400" />}
              </button>
              
              <button
                onClick={() => seekTo(0)}
                className="p-2 rounded bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800 transition"
                title="Voltar para o começo"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <div className="font-mono text-xs text-slate-300 font-semibold px-2">
                {formatTime(currentTime)} <span className="text-slate-600">/</span> {formatTime(duration)}
              </div>
            </div>

            {/* QUICK BUTTON: ADD BREAK AT CURRENT POSITION */}
            <button
              onClick={() => addBreakPoint(currentTime)}
              className="bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-800 hover:border-indigo-500 font-mono text-[10.5px] font-extrabold px-3.5 py-1.5 rounded transition flex items-center gap-1.5 shadow"
              title="Cria uma marca de intervalo comercial exatamente neste segundo exibido na tela."
            >
              <Scissors className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>Girar Intervalo Aqui ({currentTime}s)</span>
            </button>
          </div>

          {/* VISUAL PROGRESS TIMELINE AND BREAK PIN ANCHORS */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono font-bold text-slate-500 uppercase tracking-wider">
              <span>Arraste ou clique para navegar</span>
              <span>Total: {duration} seg</span>
            </div>

            {/* TIMELINE TRACK */}
            <div className="relative pt-1.5 pb-2.5 select-none touch-none">
              
              {/* Break point Pin representations on top of track */}
              <div className="absolute top-0 left-0 w-full h-1.5 pointer-events-none">
                {breaks.map((bSeconds, index) => {
                  const percentage = (bSeconds / duration) * 100;
                  return (
                    <div 
                      key={index}
                      style={{ left: `${percentage}%` }}
                      className="absolute -translate-x-1/2 w-3 h-3 bg-amber-500 hover:bg-amber-400 border border-black rounded-sm shadow-md animate-pulse cursor-help group/pin"
                      title={`Intervalo Comercial em ${formatTime(bSeconds)} (${bSeconds}s)`}
                    >
                      <div className="hidden group-hover/pin:block absolute -top-8 left-1/2 -translate-x-1/2 bg-slate-950 text-white font-mono text-[9px] px-1.5 py-0.5 rounded border border-slate-700 shadow-xl whitespace-nowrap z-20">
                        {formatTime(bSeconds)}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Progress Seek Bar */}
              <div 
                className="relative h-2.5 bg-slate-800 rounded-full cursor-pointer overflow-hidden border border-slate-900"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left;
                  const pct = Math.max(0, Math.min(1, x / rect.width));
                  seekTo(Math.round(pct * duration));
                }}
              >
                {/* Active current color streak */}
                <div 
                  style={{ width: `${(currentTime / duration) * 100}%` }}
                  className="h-full bg-indigo-600 rounded-full transition-all duration-100"
                />
              </div>

              {/* Minute ruler guide ticks */}
              <div className="flex justify-between text-[8px] text-slate-600 font-mono mt-1 pt-0.5 px-0.5">
                <span>0s</span>
                <span>{formatTime(Math.round(duration * 0.25))}</span>
                <span>{formatTime(Math.round(duration * 0.5))}</span>
                <span>{formatTime(Math.round(duration * 0.75))}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>
          </div>

          {/* DYNAMIC SHOW SLICING PREVIEW: EXPLAINED ON THE TIMELINE */}
          <div className="bg-slate-950/60 p-4 border border-slate-800 rounded-lg">
            <h4 className="text-[10px] uppercase font-bold text-indigo-400 tracking-widest font-mono mb-2 flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-indigo-400" />
              <span>Esquema Linear Final do Vídeo e Blocos de Transmissão ({chapters.length})</span>
            </h4>
            <p className="text-[10px] text-slate-500 leading-normal font-mono mb-3.5">
              Veja como o FPlayout irá fatiar este vídeo para exibir comerciais. O playout salva o estado e sabe pausar/retomar de onde parou exatamente nessas marcas para exibir os blocos e trailers.
            </p>

            <div className="space-y-2">
              {chapters.map((ch, idx) => (
                <div key={idx} className="space-y-2">
                  <div className="flex items-center justify-between p-2.5 bg-slate-950 hover:bg-slate-900 rounded border border-slate-800/60 transition gap-4 text-xs">
                    <div className="flex items-center space-x-2.5">
                      <div className="w-5 h-5 bg-indigo-950/80 border border-indigo-900/60 font-mono font-bold text-[10px] rounded flex items-center justify-center text-indigo-400">
                        {ch.index}
                      </div>
                      <div>
                        <div className="font-bold text-slate-200">Bloco {ch.index} de Programa</div>
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                          Dos {formatTime(ch.start)} até {formatTime(ch.end)} ({formatTime(ch.dur)})
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-2 font-mono text-[10px]">
                      <span className="text-slate-500">Dur: {ch.dur}s</span>
                      <button
                        onClick={() => seekTo(ch.start)}
                        className="bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800 p-1 px-2 border border-slate-800 rounded transition text-[9px] font-bold"
                        title="Ir para o início deste bloco"
                      >
                        Ir ao início ⏱️
                      </button>
                    </div>
                  </div>

                  {idx < chapters.length - 1 && (
                    <div className="flex items-center justify-center py-1 bg-amber-950/25 border-y border-dashed border-amber-900/30 text-amber-400 font-mono text-[9px] font-bold uppercase select-none gap-2">
                      <Clock className="w-3 h-3 text-amber-500 animate-spin" />
                      <span>Intervalo comercial {idx + 1} em {formatTime(sortedBreaks[idx])} ({sortedBreaks[idx]} seg.)</span>
                      <ArrowRight className="w-3 h-3 text-amber-500" />
                      <span>Insere Bloco de Comerciais, Props & Promos</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: MANUAL CLOCK EDITOR & AUTO WIZARD (Col span 5) */}
        <div className="lg:col-span-5 space-y-5">
          
          {/* PASTA DE COMERCIAIS & WIZARD */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-400 animate-pulse" />
              <span>Gerador de Grade Automática</span>
            </h3>
            
            <p className="text-[10px] text-slate-400 font-mono leading-normal">
              Muito longo para configurar na unha? Defina uma frequência de tempo e deixe o editor de blocos linear gerar marcas automáticas para você instantaneamente.
            </p>

            <div className="flex gap-2.5 items-end">
              <div className="flex flex-col space-y-1 grow">
                <label className="text-[9.5px] uppercase font-bold text-slate-500 font-mono tracking-wider">Espaço entre Comerciais</label>
                <div className="flex items-center bg-slate-900 border border-slate-800 rounded px-2.5 py-1.5">
                  <input
                    type="number"
                    min="1"
                    max="180"
                    value={wizardInterval}
                    onChange={e => setWizardInterval(Math.max(1, parseInt(e.target.value) || 0))}
                    className="bg-transparent text-center w-full focus:outline-none text-slate-200 font-mono font-extrabold text-xs"
                  />
                  <span className="text-[9.5px] text-slate-500 font-mono uppercase pl-2 shrink-0">minutos</span>
                </div>
              </div>

              <button
                type="button"
                onClick={applyAutoIntervals}
                className="bg-indigo-600 hover:bg-indigo-600 border border-indigo-500 text-indigo-100 font-bold font-mono text-[11px] px-3.5 py-2.5 rounded transition shadow select-none flex items-center gap-1 shrink-0"
              >
                Gerar Grade
              </button>
            </div>
            
            <p className="text-[8.5px] text-slate-500 leading-relaxed font-mono">
              * Ex: Se o vídeo durar 60 minutos, e você escolher "10 minutos", marcas serão criadas aos 10, 20, 30, 40 e 50 minutos.
            </p>
          </div>

          {/* MANUAL TEXT ADDER */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-indigo-400" />
              <span>Inserir Break por Tempo Preciso</span>
            </h3>

            <form onSubmit={handleAddManualBreak} className="space-y-3">
              <div className="flex flex-col space-y-1">
                <label className="text-[9.5px] uppercase font-bold text-slate-500 font-mono tracking-wider">Relógio do Intervalo (HH : MM : SS)</label>
                
                <div className="grid grid-cols-3 gap-2">
                  <div className="flex items-center bg-slate-900 border border-slate-800 rounded px-2 py-1.5">
                    <input
                      type="number"
                      min="0"
                      max="23"
                      value={inputHrs}
                      onChange={e => setInputHrs(e.target.value)}
                      placeholder="00"
                      className="bg-transparent text-stone-200 font-mono text-center w-full focus:outline-none text-xs"
                    />
                    <span className="text-[8.5px] text-slate-500 pl-1">H</span>
                  </div>
                  
                  <div className="flex items-center bg-slate-900 border border-slate-800 rounded px-2 py-1.5">
                    <input
                      type="number"
                      min="0"
                      max="59"
                      value={inputMin}
                      onChange={e => setInputMin(e.target.value)}
                      placeholder="00"
                      className="bg-transparent text-stone-200 font-mono text-center w-full focus:outline-none text-xs"
                    />
                    <span className="text-[8.5px] text-slate-500 pl-1">M</span>
                  </div>

                  <div className="flex items-center bg-slate-900 border border-slate-800 rounded px-2 py-1.5">
                    <input
                      type="number"
                      min="0"
                      max="59"
                      value={inputSec}
                      onChange={e => setInputSec(e.target.value)}
                      placeholder="00"
                      className="bg-transparent text-stone-200 font-mono text-center w-full focus:outline-none text-xs"
                    />
                    <span className="text-[8.5px] text-slate-500 pl-1">S</span>
                  </div>
                </div>
              </div>

              <button
                type="submit"
                className="w-full text-center py-2 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800 hover:border-slate-700 rounded transition font-mono text-xs font-bold"
              >
                + Inserir na Linha de Reprodução
              </button>
            </form>
          </div>

          {/* ACTIVE BREAKS LIST TABLE/PANEL */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 flex flex-col space-y-3">
            <div className="flex justify-between items-center bg-slate-950 pb-2 border-b border-slate-800">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                Pontos de Intervalo Cadastrados ({breaks.length})
              </span>

              {breaks.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllBreaks}
                  className="text-[9.5px] text-amber-500 hover:text-red-400 font-mono border border-amber-950/40 hover:border-red-900/30 px-2 py-1 rounded transition"
                >
                  Limpar Todos
                </button>
              )}
            </div>

            {breaks.length === 0 ? (
              <div className="text-center py-8 text-slate-500 text-xs font-mono italic">
                Nenhum ponto registrado. <br /> Use a Linha do Tempo ao lado ou o Gerador Automático de grade!
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto pr-1 divide-y divide-slate-900 scrollbar-thin">
                {breaks.map((valSec, i) => (
                  <div key={i} className="py-2.5 flex items-center justify-between hover:bg-slate-900 rounded px-1.5 transition text-xs">
                    <div className="flex items-center space-x-2">
                      <span className="text-[10px] text-slate-500 font-mono font-bold w-4">#{i + 1}</span>
                      <span className="font-bold text-amber-400 font-mono">{formatTime(valSec)}</span>
                      <span className="text-[9.5px] text-slate-500 font-mono font-bold">({valSec} seg.)</span>
                    </div>

                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={() => seekTo(valSec)}
                        className="bg-slate-900 text-slate-400 hover:text-slate-200 p-1 px-1.5 border border-slate-800 rounded transition text-[10px]"
                        title="Seek no player"
                      >
                        Testar ⏱️
                      </button>
                      
                      <button
                        type="button"
                        onClick={() => removeBreakPoint(valSec)}
                        className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-950/20 rounded transition"
                        title="Remover intervalo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            
            <div className="bg-indigo-950/15 border border-indigo-900/30 py-2.5 px-3 rounded text-[9.5px] text-indigo-400 font-mono font-medium leading-relaxed">
              💡 <strong>Dica FPlayout:</strong> Quando você arrastar esse arquivo para a Grade Linear da programação, o Playout vai herdar e obedecer permanentemente esses pontos de interrupção, disparando os comerciais com precisão milimétrica!
            </div>
          </div>

        </div>

      </div>

    </div>
  );
}
