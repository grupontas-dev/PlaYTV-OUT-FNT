/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from "react";
import { 
  Layers, Code, Plus, Trash2, Edit2, Check, X, Eye, EyeOff, 
  ChevronUp, ChevronDown, RefreshCw, FileCode, Play, Sparkles,
  FolderOpen, Upload, Zap, Film, Image as ImageIcon
} from "lucide-react";
import { CustomOverlay } from "../types.js";
import LottieOverlayPlayer, {
  SAMPLE_BREAK_LOTTIE_JSON,
  bakeLottieToWebm
} from "./LottieOverlayPlayer.js";

interface OverlaysManagerProps {
  onRefresh: () => void;
}

const TEMPLATE_MODELS = [
  {
    name: "Barra de Notícias com Relógio",
    description: "Excelente para letreiros e notícias urgentes no rodapé do vídeo com relógio digital integrado.",
    zIndex: 10,
    code: `<div style="position: absolute; bottom: 0; left: 0; right: 0; height: 50px; background: rgba(15, 23, 42, 0.95); border-top: 3px solid #3b82f6; display: flex; align-items: center; justify-content: space-between; padding: 0 20px; box-sizing: border-box; font-family: 'Inter', system-ui, sans-serif; z-index: 999; color: white;">
  <div style="background: #3b82f6; color: white; padding: 6px 12px; font-weight: 800; border-radius: 4px; font-size: 13px; margin-right: 15px; white-space: nowrap; box-shadow: 0 0 10px rgba(59, 130, 246, 0.5); letter-spacing: 1px;">FPLAYOUT NEWS</div>
  <marquee style="font-size: 14px; flex-grow: 1; font-weight: 500; letter-spacing: 0.5px;">URGENTE: FPLAYOUT AUTOMATIZADO EXIBE CAMADAS DE DESIGN OVERLAY CUSTOMIZADOS EM CÓDIGO HTML DIRETO NA TELA DO PLAYOUT!</marquee>
  <div id="ticker-clock-demo" style="background: rgba(30, 41, 59, 1); border: 1px solid rgba(255,255,255,0.15); padding: 6px 12px; font-weight: 700; font-family: monospace; font-size: 14px; border-radius: 4px; margin-left: 15px; white-space: nowrap; min-width: 80px; text-align: center; color: #60a5fa; box-shadow: inset 0 0 5px rgba(0,0,0,0.5);">00:00:00</div>
</div>
<script>
  (function() {
    function updateClock() {
      const el = document.getElementById('ticker-clock-demo');
      if (el) {
        const d = new Date();
        el.innerText = d.toLocaleTimeString('pt-BR');
      }
    }
    updateClock();
    setInterval(updateClock, 1000);
  })();
</script>`
  },
  {
    name: "Logo Marca D'água Animado",
    description: "Logo premium flutuante para o canto da tela com efeitos discretos de animação glowing.",
    zIndex: 30,
    code: `<div style="position: absolute; top: 40px; left: 40px; background: linear-gradient(135deg, #e11d48, #be123c); padding: 10px 18px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); box-shadow: 0 4px 20px rgba(225, 29, 72, 0.4); font-family: sans-serif; font-weight: 800; color: white; display: flex; align-items: center; gap: 10px; z-index: 1000; animation: floatAnim 4s ease-in-out infinite;">
  <div style="width: 8px; height: 8px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 8px #22c55e; animation: blinkDemo 1.2s infinite;"></div>
  <span style="font-size: 14px; letter-spacing: 2px;">FPLAYOUT HD</span>
</div>
<style>
  @keyframes floatAnim {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-6px); }
  }
  @keyframes blinkDemo {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 1; }
  }
</style>`
  },
  {
    name: "Chuva de Códigos (Estilo Matrix)",
    description: "Overlay de partículas digitais verdes em canvas operado via JS que dá suporte tecnológico ao vídeo.",
    zIndex: 5,
    code: `<canvas id="matrix-rain-demo" style="position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0.12; pointer-events: none; z-index: 5;"></canvas>
<script>
  (function() {
    const canvas = document.getElementById('matrix-rain-demo');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    
    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);
    
    const columns = Math.floor(canvas.width / 24);
    const yPositions = Array(columns).fill(0);
    
    function draw() {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.08)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#06b6d4'; // neon cyan
      ctx.font = '14px monospace';
      
      yPositions.forEach((y, index) => {
        const text = String.fromCharCode(48 + Math.floor(Math.random() * 40));
        const x = index * 24;
        ctx.fillText(text, x, y);
        if (y > canvas.height && Math.random() > 0.98) {
          yPositions[index] = 0;
        } else {
          yPositions[index] = y + 18;
        }
      });
    }
    
    const interval = setInterval(draw, 50);
    
    // Monitor de destruição para prevenir vazamento de memória se o canvas sumir do DOM
    const observer = new MutationObserver(() => {
      if (!document.body.contains(canvas)) {
        clearInterval(interval);
        window.removeEventListener('resize', resize);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  })();
</script>`
  },
  {
    name: "Relógio de Canto Moderno",
    description: "Letreiro elegante no topo direito mostrando data atualizada e hora do playout.",
    zIndex: 25,
    code: `<div style="position: absolute; top: 110px; right: 56px; font-family: 'JetBrains Mono', monospace; font-size: 13px; color: #10b981; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(16, 185, 129, 0.3); padding: 8px 16px; border-radius: 6px; box-shadow: 0 4px 15px rgba(0,0,0,0.5); z-index: 1000; display: flex; items-center: center; gap: 8px;">
  <span style="color: #64748b;">SINAL GMT:</span>
  <span id="cyber-clock-layer" style="font-weight: bold; text-shadow: 0 0 5px rgba(16, 185, 129, 0.5);">00:00:00</span>
</div>
<script>
  (function() {
    const el = document.getElementById('cyber-clock-layer');
    if (!el) return;
    function pulse() {
      const d = new Date();
      el.innerText = d.toLocaleTimeString('pt-BR');
    }
    pulse();
    setInterval(pulse, 1000);
  })();
</script>`
  },
  {
    name: "Logo em Slide Rotatório",
    description: "Overlay de logo rotatória com efeito neon e classificação livre fixa no canto inferior esquerdo.",
    zIndex: 20,
    code: `<div style="position: absolute; bottom: 80px; left: 40px; display: flex; align-items: center; gap: 10px; font-family: system-ui, sans-serif; z-index: 900;">
  <div style="background: rgba(15, 23, 42, 0.9); border: 2px solid #8b5cf6; padding: 10px 14px; border-radius: 8px; color: white; box-shadow: 0 4px 15px rgba(139, 92, 246, 0.3);">
    <div style="font-size: 11px; opacity: 0.7; font-weight: bold;">FPLAYOUT AUTOMAÇÃO</div>
    <div style="font-size: 15px; font-weight: 800; color: #a78bfa;">CANAL 10 - HD</div>
  </div>
  <div style="background: #22c55e; width: 38px; height: 38px; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-weight: 900; color: white; border: 2px solid rgba(255,255,255,0.2) ; font-size: 16px; box-shadow: 0 4px 10px rgba(34, 197, 94, 0.3);">
    L
  </div>
</div>`
  }
];

export default function OverlaysManager({ onRefresh }: OverlaysManagerProps) {
  const [overlays, setOverlays] = useState<CustomOverlay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<any>(null);

  // Editor modal/form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [zIndex, setZIndex] = useState(10);
  const [active, setActive] = useState(true);

  // Campos atualizados para tipo HTML, Lottie ou mídia FFmpeg
  const [overlayType, setOverlayType] = useState<"code" | "file" | "lottie" | "media">("code");
  const [htmlFilePath, setHtmlFilePath] = useState("");
  const [targetCategories, setTargetCategories] = useState<string[]>([]);

  // Campos de burn-in FFmpeg e Lottie dinâmico
  const [mediaUrl, setMediaUrl] = useState("");
  const [burnInFfmpeg, setBurnInFfmpeg] = useState(true);
  const [position, setPosition] = useState<"fullscreen" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center">("bottom-left");
  const [scale, setScale] = useState(1);
  const [opacity, setOpacity] = useState(1);
  const [lottieJson, setLottieJson] = useState("");
  const [lottieUrl, setLottieUrl] = useState("");
  const [lottieTrigger, setLottieTrigger] = useState<"always" | "break_all" | "break_start" | "break_end" | "manual">("break_start");
  const [lottieLoop, setLottieLoop] = useState(true);
  const [freezeOnLastFrame, setFreezeOnLastFrame] = useState(false);
  const [programOnly, setProgramOnly] = useState(false);
  const [previewReplayKey, setPreviewReplayKey] = useState(0);
  const [lottieDurationSeconds, setLottieDurationSeconds] = useState(6);
  const [bakedVideoPath, setBakedVideoPath] = useState("");

  // Estados de feedback visual de processamento
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [bakingOverlay, setBakingOverlay] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);

  // Estados para buscador local de arquivos .html no PC de playout ou upload
  const [showPicker, setShowPicker] = useState<"none" | "browse" | "upload">("none");
  const [folderPathInput, setFolderPathInput] = useState("");
  const [localFiles, setLocalFiles] = useState<any[]>([]);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);

  const handleScanLocalFolder = async () => {
    if (!folderPathInput.trim()) {
      setPickerError("Por favor, digite um caminho de pasta válido!");
      return;
    }
    setPickerError(null);
    setScanningFolder(true);
    try {
      const res = await fetch("/api/media/browse-directory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: folderPathInput, fileType: "html" })
      });
      if (res.ok) {
        const data = await res.json();
        setLocalFiles(data.files || []);
        if (!data.files || data.files.length === 0) {
          setPickerError("Nenhum arquivo HTML (.html, .htm) encontrado nesta pasta.");
        }
      } else {
        const errJson = await res.json().catch(() => ({ error: "Erro" }));
        setPickerError(errJson.error || "Esta pasta não existe ou não pôde ser lida.");
      }
    } catch (e) {
      console.error(e);
      setPickerError("Erro ao comunicar com o servidor.");
    } finally {
      setScanningFolder(false);
    }
  };

  const handleSelectLocalFile = async (absolutePath: string, mode: "inject" | "link") => {
    setPickerError(null);
    if (mode === "link") {
      // Vincula o arquivo para leitura dinâmica no sinal ao vivo
      setHtmlFilePath(absolutePath);
      setOverlayType("file");
      setShowPicker("none");
    } else {
      // Injeta o conteúdo do arquivo uma única vez no editor
      setScanningFolder(true);
      try {
        const encoded = encodeURIComponent(absolutePath);
        const res = await fetch(`/api/media/read-html?path=${encoded}`);
        if (res.ok) {
          const data = await res.json();
          if (data.success && data.content) {
            setCode(data.content);
            setOverlayType("code");
            setShowPicker("none");
          } else {
            setPickerError("Estrutura inválida ao processar retorno do arquivo.");
          }
        } else {
          const errText = await res.text();
          setPickerError(`Erro do servidor de playout: ${errText || "Não foi possível carregar."}`);
        }
      } catch (err: any) {
        setPickerError(`Erro ao ler arquivo: ${err.message}`);
      } finally {
        setScanningFolder(false);
      }
    }
  };

  // Faz o upload de um arquivo .html local do navegador do usuário e popula o editor
  const handlePhysicalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploadProgress("Lendo arquivo .html...");
      setPickerError(null);
      
      const fileReader = new FileReader();
      fileReader.onload = (event) => {
        const content = event.target?.result as string;
        if (content) {
          setCode(content);
          setOverlayType("code");
          setShowPicker("none");
        } else {
          setPickerError("O arquivo .html enviado está vazio.");
        }
        setUploadProgress(null);
      };
      fileReader.onerror = () => {
        setPickerError("Erro ao ler o arquivo no navegador.");
        setUploadProgress(null);
      };
      fileReader.readAsText(file);
    } catch (err: any) {
      console.error(err);
      setPickerError(`Falha ao ler arquivo: ${err.message}`);
      setUploadProgress(null);
    }
  };

  const fetchConfig = async () => {
    try {
      const res = await fetch("/api/status");
      if (res.ok) {
        const json = await res.json();
        setConfig(json.config);
      }
    } catch (err) {
      console.error("Erro ao carregar configurações de playout no OverlaysManager:", err);
    }
  };

  const fetchOverlays = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/custom-overlays");
      if (res.ok) {
        const json = await res.json();
        setOverlays(json);
      } else {
        setError("Não foi possível carregar os overlays personalizados.");
      }
    } catch (err) {
      setError("Erro ao ler dados da API de overlays.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverlays();
    fetchConfig();
  }, []);

  const handleToggleAutoOverlay = async (key: string, currentValue: boolean) => {
    try {
      const res = await fetch("/api/controls/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          [key]: !currentValue
        })
      });
      if (res.ok) {
        const updatedConfig = await res.json();
        setConfig(updatedConfig);
        onRefresh();
      }
    } catch (err) {
      console.error("Erro ao atualizar overlay automático:", err);
    }
  };

  const handleToggleActive = async (item: CustomOverlay) => {
    try {
      const res = await fetch(`/api/custom-overlays/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !item.active })
      });
      if (res.ok) {
        fetchOverlays();
        onRefresh();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const resetEditorFields = () => {
    setName("");
    setCode("");
    setHtmlFilePath("");
    setOverlayType("code");
    setZIndex(10);
    setActive(true);
    setEditingId(null);
    setIsCreating(false);
    setTargetCategories([]);
    setMediaUrl("");
    setBurnInFfmpeg(true);
    setPosition("bottom-left");
    setScale(1);
    setOpacity(1);
    setLottieJson("");
    setLottieUrl("");
    setLottieTrigger("break_start");
    setLottieLoop(true);
    setFreezeOnLastFrame(false);
    setProgramOnly(false);
    setLottieDurationSeconds(6);
    setBakedVideoPath("");
    setSaveError(null);
    setActionMessage(null);
  };

  const buildOverlayPayload = (overrideId?: string) => ({
    id: overrideId || editingId || "o-" + Math.random().toString(36).substring(2, 9),
    name,
    code: overlayType === "code" ? code : "",
    active,
    zIndex: Number(zIndex),
    overlayType,
    htmlFilePath: overlayType === "file" ? htmlFilePath : "",
    targetCategories,
    mediaUrl: overlayType === "media" ? mediaUrl : (mediaUrl || bakedVideoPath),
    burnInFfmpeg:
      overlayType === "media" ||
      overlayType === "lottie" ||
      (overlayType === "file" && /\.(mov|webm|mp4|png|webp|gif|jpe?g)(\?.*)?$/i.test(htmlFilePath.trim()))
        ? burnInFfmpeg
        : false,
    position,
    scale: Number(scale) || 1,
    opacity: Number(opacity) || 1,
    lottieJson: overlayType === "lottie" ? lottieJson : "",
    lottieUrl: overlayType === "lottie" ? lottieUrl : "",
    lottieTrigger,
    lottieLoop: freezeOnLastFrame ? false : lottieLoop,
    freezeOnLastFrame,
    programOnly,
    lottieDurationSeconds: Number(lottieDurationSeconds) || 6,
    bakedVideoPath
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setSaveLoading(true);
    setSaveError(null);
    setActionMessage(null);

    try {
      const endpoint = editingId ? `/api/custom-overlays/${editingId}` : "/api/custom-overlays";
      const method = editingId ? "PUT" : "POST";

      if (overlayType === "file" && !htmlFilePath.trim()) {
        setSaveError("Por favor, preencha o caminho local do arquivo (.html, .mov, .webm ou .mp4)!");
        setSaveLoading(false);
        return;
      }

      if (overlayType === "lottie" && !lottieJson.trim() && !lottieUrl.trim()) {
        setSaveError("Carregue um arquivo Lottie (.json), cole o JSON ou use o modelo pronto de intervalo.");
        setSaveLoading(false);
        return;
      }

      if (overlayType === "media" && !mediaUrl.trim()) {
        setSaveError("Envie um arquivo (PNG, WebP, GIF, WebM, MP4 ou MOV) ou informe a URL/caminho local da mídia.");
        setSaveLoading(false);
        return;
      }

      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildOverlayPayload())
      });

      if (res.ok) {
        resetEditorFields();
        fetchOverlays();
        onRefresh();
      } else {
        const errorJson = await res.json().catch(() => ({ error: "Erro interno no servidor de playout" }));
        setSaveError(errorJson.error || "O servidor recusou a requisição de gravação.");
      }
    } catch (err) {
      console.error(err);
      setSaveError("Erro de comunicação com as rotas do playout.");
    } finally {
      setSaveLoading(false);
    }
  };

  const handleUploadOverlayMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    setSaveError(null);
    setActionMessage(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/custom-overlays/upload-media", {
        method: "POST",
        body: formData
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.url) {
        setSaveError(json.error || "Falha ao enviar mídia de overlay.");
        return;
      }
      setMediaUrl(json.url);
      setBurnInFfmpeg(true);
      if (!name.trim()) {
        setName(file.name.replace(/\.[^.]+$/, ""));
      }
      setActionMessage("Arquivo enviado e pronto para queimar no FFmpeg.");
    } catch (err: any) {
      setSaveError(err.message || "Erro ao enviar mídia.");
    } finally {
      setUploadingMedia(false);
      e.target.value = "";
    }
  };

  const handleUploadLottieJsonFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSaveError(null);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = String(ev.target?.result || "");
      try {
        JSON.parse(text);
        setLottieJson(text);
        setOverlayType("lottie");
        if (!name.trim()) {
          setName(file.name.replace(/\.json$/i, ""));
        }
        setActionMessage("Arquivo Lottie carregado com sucesso.");
      } catch {
        setSaveError("O arquivo selecionado não é um JSON Lottie válido.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleBakeLottieToFfmpeg = async () => {
    setSaveError(null);
    setActionMessage(null);
    let sourceJson: string | object = lottieJson.trim();

    if (!sourceJson && lottieUrl.trim()) {
      try {
        const resUrl = await fetch(lottieUrl.trim());
        if (!resUrl.ok) throw new Error("Não foi possível baixar o JSON da URL.");
        sourceJson = await resUrl.json();
      } catch (err: any) {
        setSaveError(err.message || "Erro ao buscar Lottie pela URL.");
        return;
      }
    }

    if (!sourceJson) {
      setSaveError("Adicione um JSON Lottie (ou clique em 'Usar modelo de intervalo') antes de gerar o vídeo.");
      return;
    }

    if (!name.trim()) {
      setSaveError("Preencha o nome da camada antes de gerar o vídeo para o FFmpeg.");
      return;
    }

    setBakingOverlay(true);
    try {
      // Ensure overlay exists in DB first so we can attach the baked WebM to its ID
      let targetId = editingId;
      if (!targetId) {
        const newId = "o-" + Math.random().toString(36).substring(2, 9);
        const createRes = await fetch("/api/custom-overlays", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildOverlayPayload(newId))
        });
        if (!createRes.ok) {
          const errJson = await createRes.json().catch(() => ({}));
          throw new Error(errJson.error || "Não foi possível salvar a camada antes de renderizar.");
        }
        const created = await createRes.json();
        targetId = created.id;
        setEditingId(created.id);
        setIsCreating(false);
      } else {
        await fetch(`/api/custom-overlays/${targetId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildOverlayPayload(targetId))
        });
      }

      const blob = await bakeLottieToWebm(sourceJson, {
        durationSeconds: Math.min(12, Math.max(2, Number(lottieDurationSeconds) || 5)),
        fps: 60,
        maxWidth: 960,
        loop: freezeOnLastFrame ? false : lottieLoop,
        freezeOnLastFrame,
        placeholders: {
          agora: "Programação",
          aseguir: "Próxima atração",
          canal: config?.stationName || "Web TV",
          hora: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
        }
      });

      const formData = new FormData();
      formData.append("file", new File([blob], `${targetId}.webm`, { type: "video/webm" }));
      const uploadRes = await fetch(`/api/custom-overlays/${targetId}/upload-baked`, {
        method: "POST",
        body: formData
      });
      const uploadJson = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok || !uploadJson.bakedVideoPath) {
        throw new Error(uploadJson.error || "Falha ao enviar vídeo WebM para o servidor.");
      }

      setBakedVideoPath(uploadJson.bakedVideoPath);
      setMediaUrl(uploadJson.bakedVideoPath);
      setBurnInFfmpeg(true);
      setActionMessage("Vídeo transparente .webm gerado e ativado no FFmpeg (.m3u8)!");
      fetchOverlays();
      onRefresh();
    } catch (err: any) {
      setSaveError(err.message || "Erro ao gerar vídeo transparente do Lottie.");
    } finally {
      setBakingOverlay(false);
    }
  };

  const handleTriggerOverlay = async (item: CustomOverlay) => {
    setTriggeringId(item.id);
    try {
      const res = await fetch(`/api/custom-overlays/${item.id}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ durationSeconds: item.lottieDurationSeconds || 8 })
      });
      if (res.ok) {
        setActionMessage(`Chamada "${item.name}" disparada no ar!`);
        onRefresh();
        setTimeout(() => setActionMessage((prev) => (prev?.includes(item.name) ? null : prev)), 4000);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setTriggeringId(null);
    }
  };

  const handleEdit = (item: CustomOverlay) => {
    setEditingId(item.id);
    setIsCreating(false);
    setName(item.name);
    setCode(item.code || "");
    setZIndex(item.zIndex || 10);
    setActive(item.active);
    setOverlayType(item.overlayType || "code");
    setHtmlFilePath(item.htmlFilePath || "");
    setTargetCategories(item.targetCategories || []);
    setMediaUrl(item.mediaUrl || "");
    setBurnInFfmpeg(item.burnInFfmpeg !== false);
    setPosition(item.position || "bottom-left");
    setScale(Number(item.scale) || 1);
    setOpacity(Number(item.opacity) || 1);
    setLottieJson(item.lottieJson || "");
    setLottieUrl(item.lottieUrl || "");
    setLottieTrigger(item.lottieTrigger || "break_start");
    setLottieLoop(Boolean(item.freezeOnLastFrame) ? false : item.lottieLoop !== false);
    setFreezeOnLastFrame(Boolean(item.freezeOnLastFrame));
    setProgramOnly(Boolean(item.programOnly));
    setLottieDurationSeconds(Number(item.lottieDurationSeconds) || 6);
    setBakedVideoPath(item.bakedVideoPath || "");
    setSaveError(null);
    setActionMessage(null);
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Deseja realmente excluir este overlay?")) return;
    try {
      const res = await fetch(`/api/custom-overlays/${id}`, {
        method: "DELETE"
      });
      if (res.ok) {
        fetchOverlays();
        onRefresh();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const loadTemplate = (tmpl: typeof TEMPLATE_MODELS[0]) => {
    setName(tmpl.name);
    setCode(tmpl.code);
    setZIndex(tmpl.zIndex);
    setOverlayType("code");
    setHtmlFilePath("");
  };

  // Adjust layer priority (Z-Index + 10 or - 10)
  const adjustZIndex = async (item: CustomOverlay, increment: number) => {
    const nextZ = Math.max(0, (item.zIndex || 0) + increment);
    try {
      const res = await fetch(`/api/custom-overlays/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ zIndex: nextZ })
      });
      if (res.ok) {
        fetchOverlays();
        onRefresh();
      }
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="space-y-6 relative" id="overlays-manager-root">
      
      {/* HEADER EXPLANATORY CARD */}
      <div className="bg-slate-900/60 backdrop-blur-md border border-slate-800/80 rounded-xl p-6 shadow-2xl space-y-4">
        <div className="flex items-center space-x-3.5">
          <div className="p-3 bg-indigo-600/10 rounded-xl text-indigo-400 border border-indigo-500/20 shadow-md">
            <Layers className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <h2 className="text-lg font-extrabold text-white font-sans tracking-tight">Estúdio de Camadas de Overlays Dinâmicos</h2>
            <p className="text-slate-400 text-[10px] font-mono uppercase tracking-widest leading-none mt-1.5">INSIRA SEUS PRÓPRIOS CÓDIGOS HTML, CSS E JAVASCRIPT EM TEMPO REAL NO STREAMING</p>
          </div>
        </div>
        
        <p className="text-slate-300 text-xs leading-relaxed max-w-4xl">
          Desenhe e programe seus próprios grafismos utilizando código web puro. Crie logomarcas animados, placares esportivos, letreiros deslizantes, banners informativos ou relógios personalizados. O playout possui um <strong>sistema de empilhamento inteligente</strong> onde cada overlay obedece a uma <strong>Prioridade de Camada (Z-Index)</strong>. Todos os grafismos ativos são renderizados em tempo de execução pelo compositor de vídeo do servidor e queimados diretamente no sinal ao vivo .m3u8.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* LEFT COLUMN: LIST OF LAYERS */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 rounded-xl overflow-hidden shadow-xl">
            
            <div className="px-5 py-4 bg-slate-900/80 border-b border-slate-800/80 flex items-center justify-between">
              <span className="font-mono text-xs uppercase tracking-widest font-extrabold text-slate-305">
                Camadas Grafismos Cadastradas ({overlays.length})
              </span>
              <button 
                onClick={() => {
                  resetEditorFields();
                  setIsCreating(true);
                }}
                className="bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs py-2 px-4 rounded-lg flex items-center space-x-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Nova Camada</span>
              </button>
            </div>

            {actionMessage && (
              <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-emerald-300 text-xs">
                {actionMessage}
              </div>
            )}

            {loading ? (
              <div className="p-16 text-center font-mono text-xs text-slate-400 space-y-3">
                <RefreshCw className="w-6 h-6 mx-auto animate-spin text-indigo-405" />
                <p className="uppercase tracking-wider">Lendo banco de overlays...</p>
              </div>
            ) : overlays.length === 0 ? (
              <div className="p-16 text-center font-sans text-xs text-slate-405 max-w-md mx-auto space-y-3">
                <FileCode className="w-12 h-12 mx-auto text-slate-600 animate-pulse" />
                <p className="text-slate-400">Nenhuma camada de overlay cadastrada.</p>
                <button 
                  onClick={() => setIsCreating(true)}
                  className="text-rose-400 font-bold hover:text-rose-300 underline inline-block cursor-pointer"
                >
                  Criar primeiro overlay agora mesmo
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#252A33]">
                {[...overlays]
                  .sort((a,b) => (b.zIndex || 0) - (a.zIndex || 0))
                  .map((item) => {
                    const isLottie = item.overlayType === "lottie";
                    const isMedia = item.overlayType === "media";
                    const isFileMediaBurn =
                      item.overlayType === "file" &&
                      Boolean(item.htmlFilePath && /\.(mov|webm|mp4|png|webp|gif|jpe?g)(\?.*)?$/i.test(item.htmlFilePath));
                    const isBurned =
                      item.burnInFfmpeg !== false &&
                      Boolean(item.bakedVideoPath || item.mediaUrl || item.videoUrl || isFileMediaBurn);
                    const triggerMap: Record<string, string> = {
                      always: "Sempre no ar",
                      break_all: "Intervalo inteiro",
                      break_start: "Início do intervalo",
                      break_end: "Fim do intervalo",
                      manual: "Disparo manual"
                    };
                    return (
                    <div 
                      key={item.id} 
                      className={`p-4 transition flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                        item.active ? "bg-[#13161B]" : "bg-[#0D0F12]/60 opacity-75"
                      }`}
                    >
                      
                      {/* Name and z-index indication */}
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex items-center space-x-2 flex-wrap">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] uppercase font-mono font-bold ${
                            item.active ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-slate-800 text-slate-400 border border-slate-700"
                          }`}>
                            {item.active ? "Ativo" : "Oculto"}
                          </span>
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            isBurned
                              ? "bg-rose-500/10 text-rose-300 border-rose-500/25"
                              : isLottie
                                ? "bg-amber-500/10 text-amber-300 border-amber-500/25"
                                : "bg-[#1B1F26] text-slate-400 border-[#252A33]"
                          }`}>
                            {isBurned ? "FFmpeg ativo" : isLottie ? "Lottie (gerar .webm)" : isMedia ? "Mídia" : "HTML"}
                          </span>
                          <h4 className="text-xs font-semibold text-white truncate max-w-[200px] sm:max-w-xs">{item.name}</h4>
                        </div>
                        <div className="font-mono text-[10px] text-slate-400 flex items-center gap-2.5 flex-wrap">
                          <span>Camada {item.zIndex}</span>
                          {(isLottie || isMedia) && (
                            <span className="text-slate-300">
                              {item.programOnly && (item.lottieTrigger === "always" || !item.lottieTrigger)
                                ? "Somente programas"
                                : triggerMap[item.lottieTrigger || (isLottie ? "break_start" : "always")] || "Sempre no ar"}
                            </span>
                          )}
                          {item.programOnly && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/25">
                              Somente Programas
                            </span>
                          )}
                          {item.freezeOnLastFrame && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">
                              Trava último frame
                            </span>
                          )}
                          {item.targetCategories && item.targetCategories.length > 0 && (
                            <span className="text-emerald-400">
                              Auto: {item.targetCategories.join(", ")}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Controls and Actions */}
                      <div className="flex items-center space-x-2 shrink-0">
                        {(isLottie || isMedia) && item.active && (
                          <button
                            type="button"
                            disabled={triggeringId === item.id}
                            onClick={() => handleTriggerOverlay(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-200 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
                            title="Disparar chamada dinâmica agora"
                          >
                            <Zap className="w-3 h-3" />
                            <span>{triggeringId === item.id ? "..." : "Disparar agora"}</span>
                          </button>
                        )}
                        
                        {/* Up / Down layer priority buttons */}
                        <div className="flex flex-col bg-[#0D0F12] p-0.5 rounded border border-[#252A33]">
                          <button 
                            onClick={() => adjustZIndex(item, 5)}
                            className="p-1 hover:text-rose-400 text-slate-500 transition cursor-pointer"
                            title="Subir Camada"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button 
                            onClick={() => adjustZIndex(item, -5)}
                            className="p-1 hover:text-rose-400 text-slate-500 transition cursor-pointer"
                            title="Descer Camada"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Visibility toggler button */}
                        <button
                          onClick={() => handleToggleActive(item)}
                          className={`p-2 rounded-lg border transition cursor-pointer ${
                            item.active 
                              ? "bg-[#0D0F12] border-[#252A33] text-emerald-400 hover:bg-[#1B1F26]"
                              : "bg-[#0D0F12] border-[#252A33] text-slate-500 hover:bg-[#1B1F26]"
                          }`}
                          title={item.active ? "Ocultar camada do feed" : "Ativar camada no feed"}
                        >
                          {item.active ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>

                        {/* Edit button */}
                        <button
                          onClick={() => handleEdit(item)}
                          className="bg-[#0D0F12] hover:bg-[#1B1F26] border border-[#252A33] text-slate-200 p-2 rounded-lg transition cursor-pointer"
                          title="Editar Camada"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>

                        {/* Delete button */}
                        <button
                          onClick={() => handleDelete(item.id)}
                          className="bg-[#0D0F12] hover:bg-red-950/75 border border-[#252A33] text-red-400 hover:border-red-900 p-2 rounded-lg transition cursor-pointer"
                          title="Excluir"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                      </div>

                    </div>
                    );
                  })}
              </div>
            )}
          </div>

          {/* SEÇÃO DE OVERLAYS AUTOMÁTICOS DO SISTEMA (PLUG-AND-PLAY) */}
          <div className="bg-slate-900/40 backdrop-blur-md border border-slate-800/80 rounded-xl overflow-hidden shadow-xl p-5 space-y-4">
            <div className="flex items-center space-x-2 border-b border-slate-800/50 pb-3">
              <Sparkles className="w-4 h-4 text-emerald-400 text-indigo-400" />
              <h3 className="font-mono text-xs uppercase tracking-widest font-extrabold text-slate-200">
                Overlays Automáticos do Playout (Integrados)
              </h3>
            </div>
            
            <p className="text-slate-400 text-[11px] leading-relaxed">
              Estes overlays são gerados e estilizados no padrão profissional de televisão pelo próprio motor do playout utilizando os dados e metadados TMDB das mídias ativas, sem precisar programar nada.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              
              {/* 1. MARCA D'ÁGUA CANAL */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[9px] bg-slate-900 border border-slate-800 text-slate-400 py-0.5 px-2 rounded-full font-mono font-bold">Z-INDEX: 40</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shadow-[0_0_8px_#6366f1]"></span>
                  </div>
                  <h4 className="text-xs font-bold text-slate-200 mt-1">Logo / Marca d'Água</h4>
                  <p className="text-[10px] text-slate-400">Exibe uma marca d'água discreta de canto do transmissor para criar um logo fixo de canal.</p>
                </div>
                <div className="space-y-2 pt-2 border-t border-slate-900">
                  <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                    <span className="text-[10px] text-slate-400">Somente sobre programas</span>
                    <input
                      type="checkbox"
                      checked={Boolean(config?.autoWatermarkProgramOnly)}
                      onChange={() => handleToggleAutoOverlay("autoWatermarkProgramOnly", Boolean(config?.autoWatermarkProgramOnly))}
                      className="w-3.5 h-3.5 accent-indigo-600 rounded cursor-pointer"
                    />
                  </label>
                  <div className="flex items-center justify-between">
                    <span className="text-[9px] font-mono font-semibold text-slate-500 uppercase">Sinal no Ar</span>
                    <button
                      type="button"
                      onClick={() => handleToggleAutoOverlay("showAutoWatermark", config?.showAutoWatermark ?? true)}
                      className={`px-2.5 py-1 rounded text-[9.5px] font-bold font-mono transition shadow-sm ${
                        (config?.showAutoWatermark ?? true)
                          ? "bg-indigo-950/40 text-indigo-300 border border-indigo-900/60 hover:bg-slate-900"
                          : "bg-slate-900 text-slate-500 border border-slate-800 hover:bg-slate-800"
                      }`}
                    >
                      {(config?.showAutoWatermark ?? true) ? "ATIVADO" : "DESATIVADO"}
                    </button>
                  </div>
                </div>
              </div>

              {/* 2. LOWER THIRD DE SÉRIES/FILMES */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[9px] bg-slate-900 border border-slate-800 text-slate-400 py-0.5 px-2 rounded-full font-mono font-bold">Z-INDEX: 45</span>
                    <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse shadow-[0_0_8px_#10b981]"></span>
                  </div>
                  <h4 className="text-xs font-bold text-slate-200 mt-1">Lower Third Dinâmico</h4>
                  <p className="text-[10px] text-slate-400">Banner com efeito de transição exibindo as informações da atração atual ("No Ar") e o título do próximo programa no ar.</p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-900">
                  <span className="text-[9px] font-mono font-semibold text-slate-500 uppercase">Sinal no Ar</span>
                  <button
                    type="button"
                    onClick={() => handleToggleAutoOverlay("showAutoLowerThird", config?.showAutoLowerThird ?? true)}
                    className={`px-2.5 py-1 rounded text-[9.5px] font-bold font-mono transition shadow-sm ${
                      (config?.showAutoLowerThird ?? true)
                        ? "bg-indigo-950/40 text-indigo-300 border border-indigo-900/60 hover:bg-slate-900"
                        : "bg-slate-900 text-slate-500 border border-slate-800 hover:bg-slate-800"
                    }`}
                  >
                    {(config?.showAutoLowerThird ?? true) ? "ATIVADO" : "DESATIVADO"}
                  </button>
                </div>
              </div>

              {/* 3. CLASSIFICAÇÃO INDICATIVA */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[9px] bg-slate-900 border border-slate-800 text-slate-400 py-0.5 px-2 rounded-full font-mono font-bold">Z-INDEX: 45</span>
                    <span className="w-3.5 h-3.5 rounded bg-yellow-500 text-[9px] flex items-center justify-center font-black text-slate-950 select-none font-sans">12</span>
                  </div>
                  <h4 className="text-xs font-bold text-slate-200 mt-1">Classificação Indicativa</h4>
                  <p className="text-[10px] text-slate-400">Letreiro visual de faixa etária e guia educativo com exibição automática nos segundos iniciais de cada atração.</p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-900">
                  <span className="text-[9px] font-mono font-semibold text-slate-500 uppercase">Sinal No Ar</span>
                  <button
                    type="button"
                    onClick={() => handleToggleAutoOverlay("showAutoRatingBadge", config?.showAutoRatingBadge ?? true)}
                    className={`px-2.5 py-1 rounded text-[9.5px] font-bold font-mono transition shadow-sm ${
                      (config?.showAutoRatingBadge ?? true)
                        ? "bg-indigo-950/40 text-indigo-300 border border-indigo-900/60 hover:bg-slate-900"
                        : "bg-slate-900 text-slate-500 border border-slate-800 hover:bg-slate-800"
                    }`}
                  >
                    {(config?.showAutoRatingBadge ?? true) ? "ATIVADO" : "DESATIVADO"}
                  </button>
                </div>
              </div>

            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: CODE WRITER & EDIT PANEL */}
        <div className="space-y-4">
          
          {(isCreating || editingId) ? (
            <form onSubmit={handleSave} className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-xl space-y-4">
              
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center space-x-2 text-indigo-400">
                  <Code className="w-4 h-4" />
                  <span className="font-mono text-xs uppercase tracking-wider font-extrabold text-slate-200">
                    {editingId ? "Editar Código Camada" : "Criar Nova Camada"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreating(false);
                    setEditingId(null);
                  }}
                  className="text-slate-400 hover:text-white p-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Quick Template picker inside creator */}
              {!editingId && (
                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400 block">
                    ⚡ Carregar Modelos Prontos
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {TEMPLATE_MODELS.map((tmpl) => (
                      <button
                        type="button"
                        key={tmpl.name}
                        onClick={() => loadTemplate(tmpl)}
                        className="p-1 px-2.5 bg-slate-950 hover:bg-indigo-950/40 border border-slate-800 hover:border-indigo-900 text-left rounded text-[10px] text-slate-300 font-semibold truncate transition"
                        title={tmpl.description}
                      >
                        {tmpl.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Form Input Variables */}
              <div className="space-y-4 pt-2">
                
                <div className="space-y-1">
                  <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400">
                    Nome da Camada
                  </label>
                  <input 
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex: Minha Vinheta Alfa, Logo de Canto"
                    className="w-full bg-slate-950 border border-slate-800 rounded px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 font-sans"
                  />
                </div>

                {/* Seleção de Tipo de Overlay */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400 block pb-1">
                    Tipo de Camada
                  </label>
                  <div className="grid grid-cols-2 gap-1.5 bg-[#0D0F12] p-1 rounded-lg border border-[#252A33]">
                    <button
                      type="button"
                      onClick={() => setOverlayType("lottie")}
                      className={`py-1.5 rounded-md text-[11px] font-semibold transition flex items-center justify-center space-x-1 cursor-pointer ${
                        overlayType === "lottie"
                          ? "bg-rose-600 text-white"
                          : "text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26]"
                      }`}
                    >
                      <Zap className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Lottie / Chamada</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOverlayType("media");
                        if (!editingId && lottieTrigger === "break_start") {
                          setLottieTrigger("always");
                        }
                      }}
                      className={`py-1.5 rounded-md text-[11px] font-semibold transition flex items-center justify-center space-x-1 cursor-pointer ${
                        overlayType === "media"
                          ? "bg-rose-600 text-white"
                          : "text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26]"
                      }`}
                    >
                      <ImageIcon className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Imagem / Vídeo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOverlayType("code")}
                      className={`py-1.5 rounded-md text-[11px] font-semibold transition flex items-center justify-center space-x-1 cursor-pointer ${
                        overlayType === "code"
                          ? "bg-[#1B1F26] text-white border border-[#252A33]"
                          : "text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26]"
                      }`}
                    >
                      <Code className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Código HTML</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOverlayType("file")}
                      className={`py-1.5 rounded-md text-[11px] font-semibold transition flex items-center justify-center space-x-1 cursor-pointer ${
                        overlayType === "file"
                          ? "bg-[#1B1F26] text-white border border-[#252A33]"
                          : "text-slate-400 hover:text-slate-100 hover:bg-[#1B1F26]"
                      }`}
                    >
                      <FileCode className="w-3.5 h-3.5 flex-shrink-0" />
                      <span>Arq. HTML</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400">
                      Prioridade (Z-INDEX)
                    </label>
                    <input 
                      type="number"
                      required
                      value={zIndex}
                      onChange={(e) => setZIndex(Number(e.target.value))}
                      placeholder="Ex: 10"
                      className="w-full bg-slate-950 border border-slate-800 rounded px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                    />
                  </div>
                  
                  <div className="space-y-1 flex flex-col justify-end">
                    <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400 mb-2">
                      Estado Inicial
                    </label>
                    <label className="flex items-center space-x-2 cursor-pointer select-none">
                      <input 
                        type="checkbox"
                        checked={active}
                        onChange={(e) => setActive(e.target.checked)}
                        className="rounded border-slate-800 text-indigo-500 bg-slate-950 focus:ring-0 active:ring-0 h-4 w-4"
                      />
                      <span className="text-xs text-slate-300 font-semibold">Iniciar Ativo</span>
                    </label>
                  </div>
                </div>

                {/* Categorias de Marcas (Brand Categories) Multiselect Dropdown */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400 block pb-1">
                    Exibir Automaticamente em (Marca/Categorias)
                  </label>
                  <div className="space-y-1.5 bg-slate-950 p-3 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block mb-1">
                      Este grafismo entrará no ar de forma automática baseada no tipo de arquivo de mídia que estiver em exibição:
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {["Filmes", "Séries", "Musica", "Padrão"].map((cat) => {
                        const isSelected = targetCategories.includes(cat);
                        return (
                          <button
                            type="button"
                            key={cat}
                            onClick={() => {
                              if (isSelected) {
                                setTargetCategories(targetCategories.filter(c => c !== cat));
                              } else {
                                setTargetCategories([...targetCategories, cat]);
                              }
                            }}
                            className={`py-1.5 px-3 rounded text-xs font-semibold flex items-center justify-between border transition ${
                              isSelected 
                                ? "bg-indigo-600/25 border-indigo-500 text-indigo-300" 
                                : "bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                            }`}
                          >
                            <span>{cat}</span>
                            <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? "bg-indigo-400" : "bg-transparent border border-slate-600"}`}></span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Escopo de exibição: somente sobre programas */}
                <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 space-y-1.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                    <div>
                      <span className="text-xs font-semibold text-slate-200 block">
                        Exibir somente sobre programas
                      </span>
                      <span className="text-[10px] text-slate-400 block mt-0.5">
                        Aparece apenas em filmes, séries e programas; fica oculto automaticamente em comerciais, promos, vinhetas e calhaus.
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={programOnly}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setProgramOnly(checked);
                        if (checked && (lottieTrigger === "break_start" || lottieTrigger === "break_end" || lottieTrigger === "break_all")) {
                          setLottieTrigger("always");
                        }
                      }}
                      className="w-4 h-4 accent-indigo-500 rounded cursor-pointer shrink-0"
                    />
                  </label>
                </div>

                {/* AUXILIARY MEDIA CONTROLLERS TOOLBAR FOR QUICK SELECT / UPLOAD */}
                <div className="bg-slate-950/60 p-2.5 border border-slate-800 rounded-lg space-y-2">
                  <div className="flex items-center space-x-2">
                    <span className="text-[9px] font-mono font-bold text-slate-500 uppercase">Auxiliares:</span>
                    
                    <button
                      type="button"
                      onClick={() => setShowPicker(showPicker === "browse" ? "none" : "browse")}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono transition flex items-center space-x-1 ${
                        showPicker === "browse" 
                          ? "bg-indigo-600 text-white" 
                          : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
                      }`}
                    >
                      <FolderOpen className="w-2.5 h-2.5" />
                      <span>📂 Escanear PC</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowPicker(showPicker === "upload" ? "none" : "upload")}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono transition flex items-center space-x-1 ${
                        showPicker === "upload" 
                          ? "bg-indigo-600 text-white" 
                          : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
                      }`}
                    >
                      <Upload className="w-2.5 h-2.5" />
                      <span>Importar do PC</span>
                    </button>

                    {showPicker !== "none" && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowPicker("none");
                          setPickerError(null);
                        }}
                        className="text-[9px] text-slate-500 hover:text-slate-300 ml-auto"
                      >
                        [X] Fechar
                      </button>
                    )}
                  </div>

                  {/* SELECTOR PANELS */}
                  {showPicker === "browse" && (
                    <div className="bg-slate-900 p-2.5 rounded border border-slate-800 space-y-2.5 animate-fadeIn">
                      <span className="text-[8.5px] font-bold font-mono text-indigo-400 uppercase tracking-widest block">
                        📂 Escanear Pasta de Overlays HTML no Playout
                      </span>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          placeholder="Ex: C:\FPlayout_Overlays ou /home/overlays"
                          value={folderPathInput}
                          onChange={e => setFolderPathInput(e.target.value)}
                          className="bg-slate-950 border border-slate-800 text-slate-200 text-[10px] rounded px-2 py-1 outline-none focus:border-indigo-500 font-mono grow"
                        />
                        <button
                          type="button"
                          onClick={handleScanLocalFolder}
                          disabled={scanningFolder}
                          className="bg-indigo-600 hover:bg-indigo-600 px-2.5 rounded text-[10px] font-mono font-bold text-white transition whitespace-nowrap"
                        >
                          {scanningFolder ? "Lendo..." : "Escanear"}
                        </button>
                      </div>

                      {pickerError && (
                        <div className="p-1 px-2 bg-red-950/40 border border-red-500/20 text-red-400 text-[9.5px] rounded">
                          ⚠️ {pickerError}
                        </div>
                      )}

                      {localFiles.length > 0 && (
                        <div className="max-h-36 overflow-y-auto rounded border border-slate-800 bg-slate-950 divide-y divide-slate-800 scrollbar-thin">
                          {localFiles.map((f, i) => {
                            const isVideo = f.name.toLowerCase().endsWith(".webm") || f.name.toLowerCase().endsWith(".mp4") || f.name.toLowerCase().endsWith(".mov");
                            return (
                              <div key={i} className="p-1.5 flex items-center justify-between hover:bg-slate-900 transition text-[10.5px]">
                                <div className="min-w-0 pr-1.5">
                                  <span className="font-bold text-slate-200 truncate block font-mono">
                                    {isVideo ? "🎥 " : "📄 "}{f.name}
                                  </span>
                                  <span className="text-[8px] text-slate-500 font-mono block truncate">{f.absolutePath}</span>
                                </div>
                                <div className="flex space-x-1 shrink-0">
                                  {!isVideo && (
                                    <button
                                      type="button"
                                      onClick={() => handleSelectLocalFile(f.absolutePath, "inject")}
                                      className="bg-emerald-950 hover:bg-emerald-900 text-emerald-300 font-bold text-[8.5px] px-1.5 py-0.5 rounded border border-emerald-900"
                                      title="Carrega o código do arquivo para o editor de texto atual para salvar estático"
                                    >
                                      Injetar Código
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleSelectLocalFile(f.absolutePath, "link")}
                                    className="bg-indigo-950 hover:bg-indigo-900 text-indigo-300 font-bold text-[8.5px] px-1.5 py-0.5 rounded border border-indigo-900"
                                    title="Vincular diretamente para sincronizar em tempo real na transmissão"
                                  >
                                    Vincular Arquivo
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {showPicker === "upload" && (
                    <div className="bg-slate-900 p-2.5 rounded border border-slate-800 text-center animate-fadeIn">
                      {uploadProgress ? (
                        <div className="p-2 font-mono text-[9px] text-indigo-400 animate-pulse flex flex-col items-center">
                          <RefreshCw className="w-4 h-4 animate-spin mb-1" />
                          <span>{uploadProgress}</span>
                        </div>
                      ) : (
                        <label className="w-full flex flex-col items-center justify-center p-3.5 bg-slate-950 hover:bg-slate-950/50 border border-slate-800 border-dashed hover:border-indigo-500 rounded cursor-pointer transition select-none">
                          <Upload className="w-4 h-4 text-indigo-400 mb-1" />
                          <span className="text-[10px] text-slate-300 font-bold">
                            Selecionar arquivo .html local
                          </span>
                          <input 
                            type="file" 
                            accept=".html,.htm" 
                            onChange={handlePhysicalUpload}
                            className="hidden" 
                          />
                        </label>
                      )}

                      {pickerError && (
                        <div className="p-1 px-2 bg-red-950/40 border border-red-500/20 text-red-500 text-[10px] rounded mt-1.5">
                          ⚠️ {pickerError}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* CONDITIONAL RENDERING ON OVERLAY TYPE */}
                {(overlayType === "lottie" ||
                  overlayType === "media" ||
                  (overlayType === "file" && /\.(mov|webm|mp4|png|webp|gif|jpe?g)(\?.*)?$/i.test(htmlFilePath.trim()))) && (
                  <div className="space-y-3 bg-[#0D0F12] border border-[#252A33] rounded-lg p-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          Quando exibir
                        </label>
                        <select
                          value={lottieTrigger}
                          onChange={(e) => {
                            const nextTrigger = e.target.value as any;
                            setLottieTrigger(nextTrigger);
                            if (nextTrigger === "break_start" || nextTrigger === "break_end" || nextTrigger === "break_all") {
                              setProgramOnly(false);
                            }
                          }}
                          className="w-full bg-[#13161B] border border-[#252A33] rounded px-2 py-1.5 text-xs text-slate-100"
                        >
                          <option value="always">{programOnly ? "Sempre nos programas" : "Sempre no ar"}</option>
                          <option value="break_start" disabled={programOnly}>Início do intervalo</option>
                          <option value="break_end" disabled={programOnly}>Fim do intervalo</option>
                          <option value="break_all" disabled={programOnly}>Durante todo o intervalo</option>
                          <option value="manual">Somente disparo manual</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          Posição na tela
                        </label>
                        <select
                          value={position}
                          onChange={(e) => setPosition(e.target.value as any)}
                          className="w-full bg-[#13161B] border border-[#252A33] rounded px-2 py-1.5 text-xs text-slate-100"
                        >
                          <option value="bottom-left">Inferior esquerda</option>
                          <option value="bottom-right">Inferior direita</option>
                          <option value="top-left">Superior esquerda</option>
                          <option value="top-right">Superior direita</option>
                          <option value="center">Centro</option>
                          <option value="fullscreen">Tela cheia</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-400">Escala ({scale.toFixed(1)}x)</label>
                        <input
                          type="range"
                          min="0.3"
                          max="1.4"
                          step="0.1"
                          value={scale}
                          onChange={(e) => setScale(Number(e.target.value))}
                          className="w-full accent-rose-600"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-400">Opacidade ({Math.round(opacity * 100)}%)</label>
                        <input
                          type="range"
                          min="0.2"
                          max="1"
                          step="0.1"
                          value={opacity}
                          onChange={(e) => setOpacity(Number(e.target.value))}
                          className="w-full accent-rose-600"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-400">Duração (s)</label>
                        <input
                          type="number"
                          min="2"
                          max="60"
                          value={lottieDurationSeconds}
                          onChange={(e) => setLottieDurationSeconds(Number(e.target.value))}
                          className="w-full bg-[#13161B] border border-[#252A33] rounded px-2 py-1 text-xs text-slate-100 font-mono"
                        />
                      </div>
                    </div>

                    <div className="space-y-2 pt-1 border-t border-[#252A33]">
                      <div className="space-y-1">
                        <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 block">
                          Reprodução de Vídeo / Lottie
                        </label>
                        <div className="grid grid-cols-3 gap-1.5 bg-[#13161B] p-1 rounded-lg border border-[#252A33]">
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(false);
                              setLottieLoop(true);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              !freezeOnLastFrame && lottieLoop
                                ? "bg-indigo-600 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Repetir em loop
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(true);
                              setLottieLoop(false);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              freezeOnLastFrame
                                ? "bg-amber-600 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Travar último frame
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(false);
                              setLottieLoop(false);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              !freezeOnLastFrame && !lottieLoop
                                ? "bg-rose-600 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Tocar 1x e ocultar
                          </button>
                        </div>
                        {freezeOnLastFrame && (
                          <p className="text-[10px] text-amber-300/90 leading-snug pt-0.5">
                            Executa a animação de entrada da logo uma única vez e mantém o último frame visível e travado na tela.
                          </p>
                        )}
                      </div>

                      <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={burnInFfmpeg}
                          onChange={(e) => setBurnInFfmpeg(e.target.checked)}
                          className="accent-rose-600"
                        />
                        <span>Queimar direto no vídeo (.m3u8 / FFmpeg)</span>
                      </label>
                    </div>
                  </div>
                )}

                {overlayType === "lottie" && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          setLottieJson(SAMPLE_BREAK_LOTTIE_JSON);
                          if (!name.trim()) setName("Chamada de intervalo");
                          setPosition("bottom-left");
                          setLottieTrigger("break_start");
                          setLottieDurationSeconds(6);
                        }}
                        className="px-2.5 py-1.5 rounded-md bg-[#1B1F26] hover:bg-[#252A33] text-xs font-medium text-slate-100 cursor-pointer"
                      >
                        Usar modelo de intervalo
                      </button>
                      <label className="px-2.5 py-1.5 rounded-md bg-[#1B1F26] hover:bg-[#252A33] text-xs font-medium text-slate-100 cursor-pointer inline-flex items-center gap-1">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Carregar .json</span>
                        <input
                          type="file"
                          accept=".json,application/json"
                          onChange={handleUploadLottieJsonFile}
                          className="hidden"
                        />
                      </label>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        URL Lottie (.json) opcional
                      </label>
                      <input
                        type="text"
                        value={lottieUrl}
                        onChange={(e) => setLottieUrl(e.target.value)}
                        placeholder="https://exemplo.com/animacao.json"
                        className="w-full bg-[#0D0F12] border border-[#252A33] rounded px-3 py-1.5 text-xs text-slate-100 font-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        JSON Lottie (aceita {`{agora}`}, {`{aseguir}`}, {`{canal}`}, {`{hora}`})
                      </label>
                      <textarea
                        value={lottieJson}
                        onChange={(e) => setLottieJson(e.target.value)}
                        rows={5}
                        placeholder='{"v":"5.7.4","fr":25,...}'
                        className="w-full bg-[#0D0F12] border border-[#252A33] rounded p-2 text-[11px] text-emerald-300 font-mono"
                      />
                    </div>

                    {(lottieJson.trim() || lottieUrl.trim()) && (
                      <div className="relative h-36 rounded-lg border border-[#252A33] bg-[#0D0F12] overflow-hidden">
                        <LottieOverlayPlayer
                          key={`lottie-prev-${previewReplayKey}-${freezeOnLastFrame}-${lottieLoop}`}
                          lottieJson={lottieJson}
                          lottieUrl={lottieUrl}
                          loop={freezeOnLastFrame ? false : lottieLoop}
                          freezeOnLastFrame={freezeOnLastFrame}
                          scale={Math.min(1, scale)}
                          opacity={opacity}
                          position={position}
                          placeholders={{
                            agora: "Filme Atual",
                            aseguir: "Próxima Atração",
                            canal: config?.stationName || "Web TV",
                            hora: "20:00"
                          }}
                        />
                        <div className="absolute top-1.5 right-2 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPreviewReplayKey((k) => k + 1)}
                            className="px-2 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[10px] text-slate-300 hover:text-white cursor-pointer"
                          >
                            Reiniciar prévia
                          </button>
                          <span className="text-[10px] text-slate-500 font-mono">
                            Prévia
                          </span>
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={bakingOverlay}
                      onClick={handleBakeLottieToFfmpeg}
                      className="w-full py-2 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {bakingOverlay ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Film className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {bakingOverlay
                          ? "Renderizando vídeo transparente (.webm)..."
                          : bakedVideoPath
                            ? "Regerar vídeo p/ FFmpeg (.webm)"
                            : "Gerar vídeo p/ FFmpeg (.webm)"}
                      </span>
                    </button>

                    {bakedVideoPath && (
                      <p className="text-[11px] text-emerald-400">
                        Pronto para queima no sinal .m3u8: <span className="font-mono">{bakedVideoPath}</span>
                      </p>
                    )}
                  </div>
                )}

                {overlayType === "media" && (
                  <div className="space-y-2.5">
                    <label className="w-full flex flex-col items-center justify-center p-4 bg-[#0D0F12] border border-dashed border-[#252A33] hover:border-rose-500 rounded-lg cursor-pointer transition">
                      {uploadingMedia ? (
                        <RefreshCw className="w-4 h-4 animate-spin text-rose-400 mb-1" />
                      ) : (
                        <Upload className="w-4 h-4 text-slate-300 mb-1" />
                      )}
                      <span className="text-xs font-medium text-slate-200">
                        {uploadingMedia
                          ? "Enviando arquivo..."
                          : "Enviar PNG, WebP, GIF, WebM, MOV (ProRes/Alpha) ou MP4"}
                      </span>
                      <input
                        type="file"
                        accept=".png,.webp,.gif,.jpg,.jpeg,.webm,.mp4,.mov"
                        onChange={handleUploadOverlayMedia}
                        className="hidden"
                      />
                    </label>

                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        URL ou caminho no servidor
                      </label>
                      <input
                        type="text"
                        value={mediaUrl}
                        onChange={(e) => setMediaUrl(e.target.value)}
                        placeholder="/overlay-media/logo.png"
                        className="w-full bg-[#0D0F12] border border-[#252A33] rounded px-3 py-1.5 text-xs text-slate-100 font-mono"
                      />
                    </div>

                    {mediaUrl && (
                      <div className="relative h-32 rounded-lg border border-[#252A33] bg-[#0D0F12] flex items-center justify-center overflow-hidden">
                        {/\.(webm|mp4|mov)(\?.*)?$/i.test(mediaUrl) ? (
                          <>
                            <video
                              key={`media-prev-${previewReplayKey}-${freezeOnLastFrame}-${lottieLoop}`}
                              src={mediaUrl}
                              autoPlay
                              loop={freezeOnLastFrame ? false : lottieLoop}
                              muted
                              playsInline
                              onEnded={(e) => {
                                if (freezeOnLastFrame) {
                                  const el = e.currentTarget;
                                  if (Number.isFinite(el.duration) && el.duration > 0) {
                                    try {
                                      el.currentTime = Math.max(0, el.duration - 0.01);
                                    } catch {}
                                  }
                                  el.pause();
                                }
                              }}
                              className="max-h-full max-w-full object-contain"
                            />
                            <button
                              type="button"
                              onClick={() => setPreviewReplayKey((k) => k + 1)}
                              className="absolute top-1.5 right-2 px-2 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[10px] text-slate-300 hover:text-white cursor-pointer"
                            >
                              Reiniciar prévia
                            </button>
                          </>
                        ) : (
                          <img src={mediaUrl} alt="Prévia do overlay" className="max-h-full max-w-full object-contain" />
                        )}
                      </div>
                    )}
                  </div>
                )}

                {overlayType === "file" && (
                  <div className="space-y-2">
                    <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400 block">
                      Caminho Absoluto do arquivo HTML ou Vídeo local (.html, .mov, .webm, .mp4)
                    </label>
                    <input 
                      type="text"
                      required={overlayType === "file"}
                      value={htmlFilePath}
                      onChange={(e) => setHtmlFilePath(e.target.value)}
                      placeholder="Ex: C:\FPlayout_Overlays\logo_alpha.mov ou /home/overlay.mov"
                      className="w-full bg-slate-950 border border-slate-800 rounded px-3 py-2 text-xs text-indigo-400 focus:outline-none focus:border-indigo-500 font-mono"
                    />
                    {/\.mov(\?.*)?$/i.test(htmlFilePath.trim()) && (
                      <p className="text-[10px] text-emerald-300/90 leading-snug">
                        Camada local .MOV detectada (ProRes 4444, Animation/qtrle ou PNG com transparência): será queimada diretamente pelo FFmpeg no sinal .m3u8 preservando o canal alpha.
                      </p>
                    )}
                    {/\.(webm|mp4|mov)(\?.*)?$/i.test(htmlFilePath.trim()) && (
                      <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-2.5 space-y-1.5">
                        <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 block">
                          Reprodução do Vídeo
                        </label>
                        <div className="grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(false);
                              setLottieLoop(true);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              !freezeOnLastFrame && lottieLoop
                                ? "bg-indigo-600 text-white"
                                : "bg-[#13161B] text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Repetir em loop
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(true);
                              setLottieLoop(false);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              freezeOnLastFrame
                                ? "bg-amber-600 text-white"
                                : "bg-[#13161B] text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Travar último frame
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFreezeOnLastFrame(false);
                              setLottieLoop(false);
                            }}
                            className={`py-1.5 px-2 rounded text-[10.5px] font-semibold transition cursor-pointer ${
                              !freezeOnLastFrame && !lottieLoop
                                ? "bg-rose-600 text-white"
                                : "bg-[#13161B] text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Tocar 1x e ocultar
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="p-2 bg-indigo-950/20 border border-indigo-900/30 rounded text-[10px] text-slate-300 leading-normal font-sans">
                      💡 <strong>Sincronização ao Vivo:</strong> Com este método, o playout lerá este arquivo diretamente do seu computador em tempo real. Sempre que você editar e salvar o arquivo .html fora do painel, o sinal ao vivo se atualizará instantaneamente sem precisar reiniciar nada!
                    </div>
                  </div>
                )}

                {overlayType === "code" && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold font-mono uppercase tracking-wider text-slate-400">
                        Código Customizado (HTML / CSS / JS)
                      </label>
                      <span className="text-[9px] text-slate-500 font-mono">SUPORTA &lt;script&gt; E &lt;style&gt;</span>
                    </div>
                    <textarea 
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      rows={12}
                      placeholder="<!-- Escreva seu código de overlay em HTML aqui -->&#10;<div style='position:absolute; bottom: 50px; left: 50px; ...'>Olá mundo</div>"
                      className="w-full bg-slate-950 border border-slate-800 rounded p-3 text-[11px] text-emerald-400 focus:outline-none focus:border-indigo-500 font-mono leading-relaxed"
                    />
                    
                    {/* CHEATSHEET SHORTCUTS INSIDE THE EDITOR */}
                    <div className="bg-slate-950/80 border border-slate-800/80 rounded-lg p-3 space-y-2 font-sans">
                      <span className="text-[9.5px] font-bold font-mono text-indigo-400 uppercase tracking-wider block">
                        🏷️ ATALHOS DINÂMICOS DISPONÍVEIS
                      </span>
                      <p className="text-[10px] text-slate-400 leading-normal">
                        O Playout substituirá estes atalhos automaticamente no seu HTML/JS com os dados do Playout em tempo real:
                      </p>
                      <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                        <div className="bg-slate-900 p-1.5 rounded border border-slate-800/60 flex flex-col">
                          <span className="text-emerald-400 font-bold">{`{agora}`} <span className="text-slate-500 font-normal">ou</span> {`{now}`}</span>
                          <span className="text-[9.5px] text-slate-400 mt-0.5">Título do programa atual no ar</span>
                        </div>
                        <div className="bg-slate-900 p-1.5 rounded border border-slate-800/60 flex flex-col">
                          <span className="text-cyan-400 font-bold">{`{aseguir}`} <span className="text-slate-500 font-normal">ou</span> {`{next}`}</span>
                          <span className="text-[9.5px] text-slate-400 mt-0.5">Título do próximo programa</span>
                        </div>
                        <div className="bg-slate-900 p-1.5 rounded border border-slate-800/60 flex flex-col">
                          <span className="text-indigo-400 font-bold">{`{depois}`} <span className="text-slate-500 font-normal">ou</span> {`{later}`}</span>
                          <span className="text-[9.5px] text-slate-400 mt-0.5">Título do programa seguinte</span>
                        </div>
                        <div className="bg-slate-900 p-1.5 rounded border border-slate-800/60 flex flex-col">
                          <span className="text-amber-400 font-bold">{`{hashtag}`}</span>
                          <span className="text-[9.5px] text-slate-400 mt-0.5">Hashtag do filme (ex: #TitanicNaVTX)</span>
                        </div>
                      </div>
                    </div>

                    <p className="text-[10px] text-slate-500 leading-normal">
                      * Use posicionamento absoluto (ex: <code>position: absolute; bottom: 40px;</code>) e garanta que o resto do background seja transparente para ver a transmissão atrás!
                    </p>
                  </div>
                )}

                {saveError && (
                  <div className="p-3 bg-red-950/40 border border-red-500/20 text-red-400 text-xs rounded-lg font-semibold whitespace-pre-line animate-pulse">
                    ⚠️ {saveError}
                  </div>
                )}

              </div>

              {/* SAVE ACTION BUTTONS */}
              <div className="pt-3 border-t border-slate-800/40 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreating(false);
                    setEditingId(null);
                  }}
                  className="bg-slate-950 hover:bg-slate-800 px-3 py-2 rounded text-xs font-semibold text-slate-400 hover:text-white transition"
                  disabled={saveLoading}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saveLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-800/80 text-white font-semibold text-xs px-4 py-2 rounded flex items-center space-x-1.5 transition select-none disabled:cursor-not-allowed"
                >
                  {saveLoading ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  <span>{saveLoading ? "Salvando..." : "Salvar Camada"}</span>
                </button>
              </div>

            </form>
          ) : (
            <div className="space-y-4">
              {/* CHEATSHEET SHORTCUTS CARD */}
              <div className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-xl space-y-4">
                <div className="flex items-center space-x-2 text-indigo-400 border-b border-slate-800 pb-3">
                  <Layers className="w-4 h-4 text-emerald-400" />
                  <h3 className="font-mono text-xs uppercase tracking-wider font-extrabold text-slate-200">Tags e Atalhos HTML</h3>
                </div>
                <p className="text-slate-400 text-xs leading-normal">
                  Insira estes códigos no HTML ou Javascript do seu overlay. O playout substituirá automaticamente no ar:
                </p>
                <div className="space-y-2.5 font-mono text-xs">
                  <div className="bg-slate-950 p-2.5 rounded border border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-emerald-400 font-bold select-all">{`{agora}`}</span>
                      <span className="text-[10px] text-slate-500">ou {`{now}`}</span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-sans">Exibe o título da atração que está NO AR neste momento.</span>
                  </div>

                  <div className="bg-slate-950 p-2.5 rounded border border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-cyan-400 font-bold select-all">{`{aseguir}`}</span>
                      <span className="text-[10px] text-slate-500">ou {`{next}`}</span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-sans">Exibe o título da próxima atração da grade.</span>
                  </div>

                  <div className="bg-slate-950 p-2.5 rounded border border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-indigo-400 font-bold select-all">{`{depois}`}</span>
                      <span className="text-[10px] text-slate-500">ou {`{later}`}</span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-sans">Exibe o título do programa que virá depois do próximo.</span>
                  </div>

                  <div className="bg-slate-950 p-2.5 rounded border border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-amber-400 font-bold select-all">{`{hashtag}`}</span>
                      <span className="text-[10px] text-slate-500">Automático</span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-sans">Gera uma hashtag limpa do título atual (ex: <code>#TitanicNaVTX</code>).</span>
                  </div>
                </div>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-lg p-5 shadow-xl space-y-4">
                <div className="flex items-center space-x-2 text-indigo-400 border-b border-slate-800 pb-3">
                  <Sparkles className="w-4 h-4" />
                  <h3 className="font-mono text-xs uppercase tracking-wider font-extrabold text-slate-200">Inspiração de Modelos</h3>
                </div>
              
              <div className="space-y-3.5 divide-y divide-slate-800">
                {TEMPLATE_MODELS.map((model) => (
                  <div key={model.name} className="pt-3 first:pt-0 space-y-1.5">
                    <h4 className="text-xs font-bold text-slate-200">{model.name}</h4>
                    <p className="text-[11px] text-slate-400 leading-normal">{model.description}</p>
                    <button 
                      onClick={() => {
                        setIsCreating(true);
                        loadTemplate(model);
                      }}
                      className="text-[10.5px] font-mono text-indigo-400 hover:text-indigo-300 flex items-center space-x-1"
                    >
                      <span>Usar este modelo como base</span>
                      <span>→</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
          )}

        </div>

      </div>

    </div>
  );
}
