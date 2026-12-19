/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from "react";
import { 
  Save, 
  Database, 
  Download, 
  Upload, 
  Check, 
  Trash2, 
  History, 
  RefreshCw, 
  Sparkles, 
  Key, 
  Cpu, 
  Monitor, 
  ShieldAlert, 
  Eye, 
  EyeOff, 
  Radio, 
  Tv, 
  Palette, 
  Layers, 
  Terminal, 
  Copy, 
  SkipForward, 
  Server, 
  Activity, 
  AlertTriangle,
  UserCheck,
  Film,
  Zap,
  Sliders,
  Cloud
} from "lucide-react";
import { PlayoutConfig } from "../types.js";
import EncoderSettingsPanel from "./EncoderSettingsPanel.js";
import ServicesLauncherPanel from "./ServicesLauncherPanel.js";
import CloudSyncPanel from "./CloudSyncPanel.js";
import OfflineSlateCard from "./OfflineSlateCard.js";

interface SystemSettingsProps {
  config: PlayoutConfig | null;
  onRefresh: () => void;
}

interface SnapshotItem {
  filename: string;
  displayName: string;
  dateString: string;
  size: number;
  createdAt: number;
}

type SettingsTab = "credentials" | "encoder" | "services" | "cloud" | "automation" | "graphics" | "backups" | "diagnostics" | "vps";

export default function SystemSettings({ config, onRefresh }: SystemSettingsProps) {
  // Active Tab
  const [activeTab, setActiveTab] = useState<SettingsTab>("credentials");

  // Form states - Station & Local Operator
  const [stationName, setStationName] = useState("FPlayout TV");
  const [operatorName, setOperatorName] = useState("Operador MCR");
  const [operatorPin, setOperatorPin] = useState("");
  const [showOperatorPin, setShowOperatorPin] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");

  // Form states - OBS Studio WebSocket
  const [obsHost, setObsHost] = useState("localhost");
  const [obsPort, setObsPort] = useState(4455);
  const [obsPassword, setObsPassword] = useState("");
  const [showObsPassword, setShowObsPassword] = useState(false);
  const [obsEnabled, setObsEnabled] = useState(false);
  const [obsPlayoutSceneName, setObsPlayoutSceneName] = useState("Playout");
  const [pauseOnNonPlayoutScene, setPauseOnNonPlayoutScene] = useState(true);
  const [obsActionLoading, setObsActionLoading] = useState(false);
  const [obsActionMessage, setObsActionMessage] = useState<string | null>(null);

  // Form states - API Keys & Tokens
  const [tmdbApiKey, setTmdbApiKey] = useState("");
  const [showTmdbKey, setShowTmdbKey] = useState(false);
  const [realDebridApiKey, setRealDebridApiKey] = useState("");
  const [showRealDebridKey, setShowRealDebridKey] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [stremioAddonsRaw, setStremioAddonsRaw] = useState("");

  // Form states - Playout & Automation Rules
  const [noRepeatMinutes, setNoRepeatMinutes] = useState(30);
  const [autoSkipIntroOutro, setAutoSkipIntroOutro] = useState(false);
  const [hideBreaksFromApi, setHideBreaksFromApi] = useState(false);
  const [emergencyText, setEmergencyText] = useState("SINAL TEMPORARIAMENTE FORA DO AR - FPLAYOUT");

  // Form states - Auto Graphics
  const [showAutoWatermark, setShowAutoWatermark] = useState(true);
  const [showAutoLowerThird, setShowAutoLowerThird] = useState(true);
  const [showAutoRatingBadge, setShowAutoRatingBadge] = useState(true);

  // Form states - VPS & Low-Resource Optimization
  const [vpsEcoMode, setVpsEcoMode] = useState(true);
  const [vpsFpsLimit, setVpsFpsLimit] = useState<24 | 30 | 60>(30);
  const [vpsPollIntervalMs, setVpsPollIntervalMs] = useState(2000);
  const [vpsMaxCacheMB, setVpsMaxCacheMB] = useState(3072);
  const [vpsDisableOverlaysBlur, setVpsDisableOverlaysBlur] = useState(true);
  const [vpsHardwareProfile, setVpsHardwareProfile] = useState<"vps_basic" | "vps_standard" | "dedicated">("vps_basic");
  const [vpsCleaningCache, setVpsCleaningCache] = useState(false);
  const [vpsCleanMessage, setVpsCleanMessage] = useState<string | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  // System actions & feedback
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Backup & Snapshots
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [isLoadingSnaps, setIsLoadingSnaps] = useState(false);
  const [newSnapName, setNewSnapName] = useState("");
  const [snapActionMessage, setSnapActionMessage] = useState<string | null>(null);
  const [bkUploadLoading, setBkUploadLoading] = useState(false);

  // Diagnostics & Status
  const [systemStatus, setSystemStatus] = useState<any>(null);
  const [showVlcCode, setShowVlcCode] = useState(false);
  const [copiedVlcCode, setCopiedVlcCode] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  // Initialize from props
  const [isInitialized, setIsInitialized] = useState(false);

  useEffect(() => {
    if (config && !isInitialized) {
      setStationName(config.stationName || "FPlayout TV");
      setOperatorName(config.operatorName || "Operador MCR");
      setOperatorPin(config.operatorPin || "");
      setWebhookUrl(config.webhookUrl || "");
      setNoRepeatMinutes(config.noRepeatIntervalMinutes || 30);
      setObsHost(config.obsHost || "localhost");
      setObsPort(config.obsPort || 4455);
      setObsPassword(config.obsPassword || "");
      setObsEnabled(!!config.obsEnabled);
      setObsPlayoutSceneName(config.obsPlayoutSceneName || "Playout");
      setPauseOnNonPlayoutScene(config.pauseOnNonPlayoutScene !== false);
      setEmergencyText(config.emergencyText || "SINAL TEMPORARIAMENTE FORA DO AR - FPLAYOUT");
      setAutoSkipIntroOutro(!!config.autoSkipIntroOutro);
      setHideBreaksFromApi(!!config.hideBreaksFromApi);
      setShowAutoWatermark(config.showAutoWatermark !== false);
      setShowAutoLowerThird(config.showAutoLowerThird !== false);
      setShowAutoRatingBadge(config.showAutoRatingBadge !== false);
      setTmdbApiKey(config.tmdbApiKey || "");
      setRealDebridApiKey(config.realDebridApiKey || "");
      setGeminiApiKey(config.geminiApiKey || "");
      setStremioAddonsRaw((config.stremioAddons || []).join("\n"));
      setVpsEcoMode(config.vpsEcoMode !== false);
      setVpsFpsLimit(config.vpsFpsLimit || 30);
      setVpsPollIntervalMs(config.vpsPollIntervalMs || 2000);
      setVpsMaxCacheMB(config.vpsMaxCacheMB || 3072);
      setVpsDisableOverlaysBlur(config.vpsDisableOverlaysBlur !== false);
      setVpsHardwareProfile(config.vpsHardwareProfile || "vps_basic");
      setIsInitialized(true);
    }
  }, [config, isInitialized]);

  // Fetch telemetry / status
  const fetchStatus = async () => {
    try {
      const res = await fetch("/api/status");
      if (res.ok) {
        const data = await res.json();
        setSystemStatus(data);
      }
    } catch (_) {}
  };

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(fetchStatus, 4000);
    return () => clearInterval(interval);
  }, []);

  // Fetch snapshots list
  const fetchSnapshots = async () => {
    try {
      setIsLoadingSnaps(true);
      const res = await fetch("/api/backup/snapshots");
      if (res.ok) {
        const data = await res.json();
        setSnapshots(data.snapshots || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoadingSnaps(false);
    }
  };

  useEffect(() => {
    if (activeTab === "backups") {
      fetchSnapshots();
    }
  }, [activeTab]);

  // OBS Remote Actions
  const handleSwitchToPlayoutScene = async () => {
    try {
      setObsActionLoading(true);
      const res = await fetch("/api/obs/set-scene", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneName: obsPlayoutSceneName || "Playout" })
      });
      if (res.ok) {
        setObsActionMessage(`Cena alterada no OBS para "${obsPlayoutSceneName || 'Playout'}"!`);
        fetchStatus();
        onRefresh();
      } else {
        const data = await res.json();
        setObsActionMessage(`Erro: ${data.error || 'Falha ao mudar cena'}`);
      }
    } catch (e: any) {
      setObsActionMessage(`Erro: ${e.message}`);
    } finally {
      setObsActionLoading(false);
      setTimeout(() => setObsActionMessage(null), 4000);
    }
  };

  const handleReconnectObs = async () => {
    try {
      setObsActionLoading(true);
      const res = await fetch("/api/obs/reconnect", { method: "POST" });
      if (res.ok) {
        setObsActionMessage("Tentativa de reconexão disparada.");
        setTimeout(() => { fetchStatus(); onRefresh(); }, 1000);
      }
    } catch (e: any) {
      setObsActionMessage(`Erro: ${e.message}`);
    } finally {
      setObsActionLoading(false);
      setTimeout(() => setObsActionMessage(null), 4000);
    }
  };

  const handleOverrideObsHold = async () => {
    try {
      setObsActionLoading(true);
      const res = await fetch("/api/obs/override-hold", { method: "POST" });
      if (res.ok) {
        setObsActionMessage("Espera liberada manualmente. Playout retomado!");
        fetchStatus();
        onRefresh();
      }
    } catch (e: any) {
      setObsActionMessage(`Erro: ${e.message}`);
    } finally {
      setObsActionLoading(false);
      setTimeout(() => setObsActionMessage(null), 4000);
    }
  };

  // Handle Save All Settings
  const handleSaveConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      setSaving(true);
      setErrorMessage(null);
      setSaveSuccess(false);

      const addonsList = stremioAddonsRaw
        .split("\n")
        .map(l => l.trim())
        .filter(Boolean);

      const res = await fetch("/api/controls/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stationName: stationName.trim(),
          operatorName: operatorName.trim(),
          operatorPin: operatorPin.trim(),
          webhookUrl: webhookUrl.trim(),
          noRepeatIntervalMinutes: noRepeatMinutes,
          obsHost: obsHost.trim(),
          obsPort: obsPort,
          obsPassword: obsPassword,
          obsEnabled: obsEnabled,
          obsPlayoutSceneName: obsPlayoutSceneName.trim(),
          pauseOnNonPlayoutScene: pauseOnNonPlayoutScene,
          emergencyText: emergencyText.trim(),
          autoSkipIntroOutro: autoSkipIntroOutro,
          hideBreaksFromApi: hideBreaksFromApi,
          showAutoWatermark: showAutoWatermark,
          showAutoLowerThird: showAutoLowerThird,
          showAutoRatingBadge: showAutoRatingBadge,
          tmdbApiKey: tmdbApiKey.trim(),
          realDebridApiKey: realDebridApiKey.trim(),
          geminiApiKey: geminiApiKey.trim(),
          stremioAddons: addonsList,
          vpsEcoMode: vpsEcoMode,
          vpsFpsLimit: vpsFpsLimit,
          vpsPollIntervalMs: vpsPollIntervalMs,
          vpsMaxCacheMB: vpsMaxCacheMB,
          vpsDisableOverlaysBlur: vpsDisableOverlaysBlur,
          vpsHardwareProfile: vpsHardwareProfile
        })
      });

      if (res.ok) {
        setSaveSuccess(true);
        onRefresh();
        fetchStatus();
        setTimeout(() => setSaveSuccess(false), 4000);
      } else {
        setErrorMessage("Erro ao gravar dados no servidor local.");
      }
    } catch (err) {
      console.error(err);
      setErrorMessage("Falha de conexão com o backend local.");
    } finally {
      setSaving(false);
    }
  };

  // Hardware Profile 1-Click Presets
  const applyHardwareProfile = (profile: "vps_basic" | "vps_standard" | "dedicated") => {
    setVpsHardwareProfile(profile);
    if (profile === "vps_basic") {
      setVpsEcoMode(true);
      setVpsFpsLimit(30);
      setVpsPollIntervalMs(2500);
      setVpsDisableOverlaysBlur(true);
      setVpsMaxCacheMB(2048);
    } else if (profile === "vps_standard") {
      setVpsEcoMode(true);
      setVpsFpsLimit(30);
      setVpsPollIntervalMs(2000);
      setVpsDisableOverlaysBlur(true);
      setVpsMaxCacheMB(4096);
    } else {
      setVpsEcoMode(false);
      setVpsFpsLimit(60);
      setVpsPollIntervalMs(1000);
      setVpsDisableOverlaysBlur(false);
      setVpsMaxCacheMB(8192);
    }
  };

  // Clean VPS cache files
  const handleCleanVpsCache = async () => {
    try {
      setVpsCleaningCache(true);
      const res = await fetch("/api/vps/clean-cache", { method: "POST" });
      const data = await res.json();
      setVpsCleanMessage(data.message || "Cache liberado com sucesso!");
      fetchStatus();
      onRefresh();
    } catch (e: any) {
      setVpsCleanMessage(`Erro ao limpar cache: ${e.message}`);
    } finally {
      setVpsCleaningCache(false);
      setTimeout(() => setVpsCleanMessage(null), 5000);
    }
  };

  // Export Full JSON Backup
  const handleExportBackup = () => {
    window.open("/api/backup/export", "_blank");
  };

  // Create Snapshot
  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSnapName.trim()) return;
    try {
      setSnapActionMessage("Gravando ponto de restauração...");
      const res = await fetch("/api/backup/snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newSnapName.trim() })
      });
      const data = await res.json();
      if (res.ok) {
        setSnapActionMessage(`Snapshot "${newSnapName}" criado com sucesso!`);
        setNewSnapName("");
        fetchSnapshots();
        setTimeout(() => setSnapActionMessage(null), 3500);
      } else {
        setSnapActionMessage(`Erro: ${data.error || "Não foi possível criar o snapshot"}`);
      }
    } catch (err) {
      console.error(err);
      setSnapActionMessage("Erro ao comunicar com o servidor.");
    }
  };

  // Restore Snapshot
  const handleRestoreSnapshot = async (filename: string) => {
    if (!confirm(`Deseja restaurar o playout para o ponto de recuperação "${filename}"? Todos os dados atuais serão substituídos.`)) {
      return;
    }
    try {
      setSnapActionMessage("Restaurando snapshot no disco...");
      const res = await fetch("/api/backup/restore-snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename })
      });
      const data = await res.json();
      if (res.ok) {
        setSnapActionMessage("Snapshot restaurado! Atualizando dados da grade...");
        onRefresh();
        setTimeout(() => setSnapActionMessage(null), 4000);
      } else {
        setSnapActionMessage(`Erro: ${data.error || "Falha ao restaurar"}`);
      }
    } catch (err) {
      console.error(err);
      setSnapActionMessage("Erro ao comunicar com o servidor.");
    }
  };

  // Delete Snapshot
  const handleDeleteSnapshot = async (filename: string) => {
    if (!confirm(`Remover permanentemente a cópia "${filename}"?`)) return;
    try {
      const res = await fetch(`/api/backup/snapshot/${encodeURIComponent(filename)}`, { method: "DELETE" });
      if (res.ok) {
        fetchSnapshots();
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Upload and Restore Backup File
  const handleUploadBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!confirm("Restaurar este arquivo .json substituirá o banco de dados atual do FPlayout. Deseja continuar?")) {
      e.target.value = "";
      return;
    }

    try {
      setBkUploadLoading(true);
      setSnapActionMessage("Enviando e validando arquivo de backup...");
      const formData = new FormData();
      formData.append("backupFile", file);

      const res = await fetch("/api/backup/import", {
        method: "POST",
        body: formData
      });

      const data = await res.json();
      if (res.ok) {
        setSnapActionMessage("Backup importado com sucesso! Dados recarregados.");
        onRefresh();
        setTimeout(() => setSnapActionMessage(null), 4000);
      } else {
        setSnapActionMessage(`Erro no backup: ${data.error || "Arquivo inválido"}`);
      }
    } catch (err) {
      console.error(err);
      setSnapActionMessage("Erro de rede no upload do backup.");
    } finally {
      setBkUploadLoading(false);
      e.target.value = "";
    }
  };

  const copyToClipboard = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(id);
      setTimeout(() => setCopiedCmd(null), 2500);
    } catch (_) {}
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6" id="fplayout-settings-container">
      
      {/* HEADER & BRANDING BAR */}
      <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-5 shadow-xl flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center space-x-3.5">
          <div className="w-11 h-11 rounded-xl bg-indigo-600/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0 shadow-inner">
            <Radio className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-black text-slate-100 font-mono tracking-wide">
                FPLAYOUT • PAINEL DE CONTROLE LOCAL
              </h2>
              <span className="text-[9px] bg-emerald-950/60 border border-emerald-800/50 text-emerald-300 font-mono font-bold px-2 py-0.5 rounded-full">
                LOCAL PERSISTENCE
              </span>
            </div>
            <p className="text-xs text-slate-400 font-sans mt-0.5">
              Gerencie credenciais, integrações OBS, chaves de API, regras de transmissão e segurança.
            </p>
          </div>
        </div>

        {/* Global Save Button */}
        <div className="flex items-center gap-3">
          {saveSuccess && (
            <div className="flex items-center gap-1.5 text-xs font-mono text-emerald-400 bg-emerald-950/50 border border-emerald-800/50 px-3 py-1.5 rounded-lg animate-fadeIn">
              <Check className="w-4 h-4" />
              <span>Salvo no disco com sucesso!</span>
            </div>
          )}
          {errorMessage && (
            <div className="flex items-center gap-1.5 text-xs font-mono text-red-400 bg-red-950/50 border border-red-800/50 px-3 py-1.5 rounded-lg">
              <AlertTriangle className="w-4 h-4" />
              <span>{errorMessage}</span>
            </div>
          )}
          <button
            type="button"
            onClick={() => handleSaveConfig()}
            disabled={saving}
            className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-5 py-2.5 rounded-lg shadow-lg shadow-indigo-600/20 transition flex items-center space-x-2 cursor-pointer disabled:opacity-50"
            id="btn-save-all-settings"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? "Salvando no Disco..." : "Salvar Configurações"}</span>
          </button>
        </div>
      </div>

      {/* NAVIGATION TABS */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#252A33]">
        {[
          { id: "credentials", label: "Credenciais", icon: Key },
          { id: "encoder", label: "Codificador FFmpeg", icon: Sliders },
          { id: "services", label: "Serviços & CMD", icon: Terminal },
          { id: "cloud", label: "Nuvem Firebase", icon: Cloud },
          { id: "automation", label: "Automação", icon: Cpu },
          { id: "graphics", label: "Grafismos", icon: Palette },
          { id: "backups", label: "Backups", icon: Database },
          { id: "diagnostics", label: "Diagnóstico", icon: Activity },
          { id: "vps", label: "Desempenho", icon: Zap }
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as SettingsTab)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors whitespace-nowrap cursor-pointer ${
                isActive
                  ? "border-rose-600 text-slate-100"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB CONTENT 0: CODIFICADOR FFMPEG */}
      {activeTab === "encoder" && (
        <div className="space-y-6 animate-fadeIn" id="tab-encoder-content">
          <EncoderSettingsPanel onApplied={() => onRefresh()} />
          <OfflineSlateCard />
        </div>
      )}

      {/* TAB CONTENT: SERVIÇOS & CMD */}
      {activeTab === "services" && (
        <div className="space-y-6 animate-fadeIn" id="tab-services-content">
          <ServicesLauncherPanel />
        </div>
      )}

      {/* TAB CONTENT: NUVEM FIREBASE */}
      {activeTab === "cloud" && (
        <div className="space-y-6 animate-fadeIn" id="tab-cloud-content">
          <CloudSyncPanel onRestored={() => onRefresh()} />
        </div>
      )}

      {/* TAB CONTENT 1: CREDENCIAIS & LOGINS LOCAIS */}
      {activeTab === "credentials" && (
        <div className="space-y-6 animate-fadeIn" id="tab-credentials-content">
          
          {/* SECTION 1: ESTAÇÃO & OPERADOR LOCAL */}
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <UserCheck className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  Identificação da Emissora & Operador MCR Local
                </h3>
              </div>
              <span className="text-[10px] text-slate-500 font-mono">Controle Local</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  Nome da Estação / Emissora
                </label>
                <input
                  type="text"
                  value={stationName}
                  onChange={e => setStationName(e.target.value)}
                  placeholder="Ex: FPlayout TV, Cine Canal HD"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-indigo-500 font-medium"
                />
                <p className="text-[10px] text-slate-500 font-sans leading-tight">
                  Exibido na barra superior, no EPG XML e no identificador de transmissão.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  Operador Responsável MCR
                </label>
                <input
                  type="text"
                  value={operatorName}
                  onChange={e => setOperatorName(e.target.value)}
                  placeholder="Ex: Operador MCR, Luiz Silva"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-indigo-500 font-medium"
                />
                <p className="text-[10px] text-slate-500 font-sans leading-tight">
                  Nome registrado nos relatórios de logs de exibição e trocas manuais.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  PIN / Senha de Acesso Local
                </label>
                <div className="relative">
                  <input
                    type={showOperatorPin ? "text" : "password"}
                    value={operatorPin}
                    onChange={e => setOperatorPin(e.target.value)}
                    placeholder="Opcional: PIN de 4 a 8 dígitos"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 pr-10 text-sm text-slate-100 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOperatorPin(!showOperatorPin)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                    title={showOperatorPin ? "Ocultar" : "Exibir"}
                  >
                    {showOperatorPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 font-sans leading-tight">
                  PIN local para travar comandos críticos de interrupção emergencial.
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-800/60">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono block mb-1">
                Webhook de Notificações & Alertas (Discord / Slack / Telegram)
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={e => setWebhookUrl(e.target.value)}
                placeholder="https://discord.com/api/webhooks/... ou https://hooks.slack.com/services/..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
              />
              <p className="text-[10px] text-slate-500 font-sans mt-1">
                Receba alertas automáticos quando um filme iniciar, terminar ou caso o sinal de emergência seja disparado.
              </p>
            </div>
          </div>

          {/* SECTION 2: OBS STUDIO WEBSOCKET CONNECTION */}
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <Monitor className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  OBS Studio • Integração WebSocket v5 (Controle de Cenas & Automação)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {systemStatus?.obsConnected ? (
                  <span className="text-[10px] font-bold font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-800/60 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> CONECTADO
                  </span>
                ) : (
                  <span className="text-[10px] font-bold font-mono text-slate-400 bg-slate-950 border border-slate-800 px-2.5 py-0.5 rounded-full">
                    {obsEnabled ? "TENTANDO CONEXÃO..." : "DESATIVADO"}
                  </span>
                )}
              </div>
            </div>

            <div className="bg-slate-950 p-4 rounded-lg border border-slate-800/80 flex items-center justify-between">
              <div className="space-y-0.5">
                <label htmlFor="obsEnabledToggle" className="text-xs font-bold text-slate-200 font-mono uppercase tracking-wide cursor-pointer flex items-center gap-2">
                  <span>Habilitar Controle Remoto do OBS Studio via WebSocket</span>
                </label>
                <p className="text-[11px] text-slate-400 font-sans">
                  Conecta ao OBS Studio para monitorar cenas e pausar/retomar a exibição linear de forma síncrona.
                </p>
              </div>
              <input
                type="checkbox"
                id="obsEnabledToggle"
                checked={obsEnabled}
                onChange={e => setObsEnabled(e.target.checked)}
                className="w-5 h-5 accent-indigo-600 rounded cursor-pointer shrink-0"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  Endereço IP / Host do OBS
                </label>
                <input
                  type="text"
                  value={obsHost}
                  onChange={e => setObsHost(e.target.value)}
                  placeholder="localhost ou 127.0.0.1"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-indigo-500 font-mono"
                />
                <p className="text-[10px] text-slate-500 font-sans">
                  Use "localhost" se o OBS estiver na mesma máquina ou o IP da rede local.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  Porta WebSocket
                </label>
                <input
                  type="number"
                  value={obsPort}
                  onChange={e => setObsPort(parseInt(e.target.value) || 4455)}
                  placeholder="4455"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-indigo-500 font-mono"
                />
                <p className="text-[10px] text-slate-500 font-sans">
                  Porta padrão do OBS v28+: <strong>4455</strong> (Configurações &gt; Servidor WebSocket).
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                  Senha de Autenticação do OBS
                </label>
                <div className="relative">
                  <input
                    type={showObsPassword ? "text" : "password"}
                    value={obsPassword}
                    onChange={e => setObsPassword(e.target.value)}
                    placeholder="Senha definida no OBS"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 pr-10 text-sm text-slate-100 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowObsPassword(!showObsPassword)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                    title={showObsPassword ? "Ocultar" : "Exibir"}
                  >
                    {showObsPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 font-sans">
                  Deixe vazio caso a autenticação por senha esteja desativada no OBS.
                </p>
              </div>
            </div>

            {/* ADAPTAÇÃO INTELIGENTE POR CENA OBS (AO VIVO & PROGRAMAS) */}
            <div className="p-4 bg-slate-950/80 rounded-lg border border-slate-800 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Radio className="w-4 h-4 text-amber-400" />
                    <span className="text-xs font-bold text-slate-100 font-mono uppercase tracking-wider">
                      Detecção de Cena e Adaptação Dinâmica a Transmissões Ao Vivo
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Se o operador no OBS alternar para uma cena ao vivo externa (ex: culto, transmissão, jornalismo), o sistema congela e espera a volta para a cena Playout.
                  </p>
                </div>
                <input
                  type="checkbox"
                  id="pauseOnNonPlayoutToggle"
                  checked={pauseOnNonPlayoutScene}
                  onChange={e => setPauseOnNonPlayoutScene(e.target.checked)}
                  className="w-5 h-5 accent-amber-500 rounded cursor-pointer shrink-0"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                    Nome da Cena Playout no OBS
                  </label>
                  <input
                    type="text"
                    value={obsPlayoutSceneName}
                    onChange={e => setObsPlayoutSceneName(e.target.value)}
                    placeholder="Playout"
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3.5 py-2 text-sm text-slate-100 outline-none focus:border-amber-500 font-mono"
                  />
                  <p className="text-[10px] text-slate-500 font-sans">
                    Nome exato da cena no OBS onde o sinal de TV do Playout é exibido (padrão: <strong>Playout</strong>).
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                    Como funciona na prática?
                  </label>
                  <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800/60 text-[11px] text-slate-300 space-y-1">
                    <p>
                      • Ao mudar para qualquer cena diferente de <span className="text-amber-300 font-mono">"{obsPlayoutSceneName || 'Playout'}"</span> (ex: <em>Ao Vivo</em>), o playout entra em pausa automática.
                    </p>
                    <p>
                      • <strong>Exemplo:</strong> Se você programou um Ao Vivo de 1h30 mas ele durou 1h40, a grade espera os 10min excedentes e retoma exatamente no momento em que você cortar para a cena Playout!
                    </p>
                  </div>
                </div>
              </div>

              {/* LIVE OBS STATUS BAR */}
              <div className="pt-2 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 bg-slate-900/40 p-3 rounded-lg border border-slate-800/60 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400 font-mono text-[11px]">CENA ATIVA NO OBS:</span>
                  <span className={`px-2.5 py-0.5 rounded font-mono font-bold text-xs ${
                    systemStatus?.obsCurrentScene 
                      ? (systemStatus?.isHeldByObsScene ? "bg-amber-500/20 text-amber-300 border border-amber-500/30" : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30") 
                      : "bg-slate-800 text-slate-400"
                  }`}>
                    {systemStatus?.obsCurrentScene || "Não detectada"}
                  </span>

                  {systemStatus?.isHeldByObsScene && (
                    <span className="px-2 py-0.5 bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded text-[10px] font-bold font-mono animate-pulse">
                      PAUSADO EM ESPERA DA CENA PLAYOUT
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {systemStatus?.obsConnected && (
                    <button
                      type="button"
                      onClick={handleSwitchToPlayoutScene}
                      disabled={obsActionLoading}
                      className="px-3 py-1 bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 text-indigo-200 rounded text-[11px] font-bold font-mono transition-colors"
                      title="Muda a cena do OBS para a cena Playout configurada"
                    >
                      Cortar para Cena Playout
                    </button>
                  )}

                  {systemStatus?.isHeldByObsScene && (
                    <button
                      type="button"
                      onClick={handleOverrideObsHold}
                      disabled={obsActionLoading}
                      className="px-3 py-1 bg-amber-600/30 hover:bg-amber-600/50 border border-amber-500/40 text-amber-200 rounded text-[11px] font-bold font-mono transition-colors"
                      title="Força a retomada do playout sem alterar a cena do OBS"
                    >
                      Liberar Espera
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleReconnectObs}
                    disabled={obsActionLoading}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[11px] font-mono flex items-center gap-1 transition-colors"
                  >
                    <RefreshCw className={`w-3 h-3 ${obsActionLoading ? 'animate-spin' : ''}`} />
                    Reconectar
                  </button>
                </div>
              </div>

              {obsActionMessage && (
                <div className="text-[11px] font-mono text-indigo-400 bg-indigo-950/40 border border-indigo-800/40 px-3 py-1.5 rounded">
                  {obsActionMessage}
                </div>
              )}
            </div>
          </div>

          {/* SECTION 3: APIS & TOKENS DE PROVEDORES */}
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <Key className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  Chaves de API & Tokens de Provedores
                </h3>
              </div>
              <span className="text-[10px] text-slate-500 font-mono">APIs Externas</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              
              {/* TMDB */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200 font-mono flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-indigo-400" /> TMDB API Key (v3)
                  </span>
                  {tmdbApiKey ? (
                    <span className="text-[9px] font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-800/50 px-1.5 py-0.5 rounded">CONFIGURADA</span>
                  ) : (
                    <span className="text-[9px] font-bold text-slate-500 bg-slate-900 px-1.5 py-0.5 rounded">NÃO DEFINIDA</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showTmdbKey ? "text" : "password"}
                    value={tmdbApiKey}
                    onChange={e => setTmdbApiKey(e.target.value)}
                    placeholder="Cole sua chave TMDB..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 pr-9 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTmdbKey(!showTmdbKey)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                  >
                    {showTmdbKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 leading-normal">
                  Busca capas em alta definição, sinopses, duração real e classificação indicativa automática para a programação.
                </p>
              </div>

              {/* Real-Debrid */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200 font-mono flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-amber-400" /> Real-Debrid API Token
                  </span>
                  {realDebridApiKey ? (
                    <span className="text-[9px] font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-800/50 px-1.5 py-0.5 rounded">CONFIGURADO</span>
                  ) : (
                    <span className="text-[9px] font-bold text-slate-500 bg-slate-900 px-1.5 py-0.5 rounded">NÃO DEFINIDO</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showRealDebridKey ? "text" : "password"}
                    value={realDebridApiKey}
                    onChange={e => setRealDebridApiKey(e.target.value)}
                    placeholder="Cole seu token Real-Debrid..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 pr-9 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRealDebridKey(!showRealDebridKey)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                  >
                    {showRealDebridKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 leading-normal">
                  Permite streaming direto e downloads locais ultrarrápidos em alta velocidade sem buffering.
                </p>
              </div>

              {/* Gemini AI */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200 font-mono flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-400" /> Gemini AI API Key
                  </span>
                  {geminiApiKey ? (
                    <span className="text-[9px] font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-800/50 px-1.5 py-0.5 rounded">CONFIGURADA</span>
                  ) : (
                    <span className="text-[9px] font-bold text-slate-500 bg-slate-900 px-1.5 py-0.5 rounded">NÃO DEFINIDA</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showGeminiKey ? "text" : "password"}
                    value={geminiApiKey}
                    onChange={e => setGeminiApiKey(e.target.value)}
                    placeholder="Cole sua chave Google Gemini..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 pr-9 text-xs text-slate-200 outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGeminiKey(!showGeminiKey)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1"
                  >
                    {showGeminiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 leading-normal">
                  Utilizada para análise inteligente de cenas, detecção de capítulos e categorização automática de comerciais.
                </p>
              </div>

            </div>

            {/* STREMIO ADDONS */}
            <div className="pt-3 border-t border-slate-800/60 space-y-2">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono block">
                Manifests de Addons Stremio (Uma URL por linha)
              </label>
              <textarea
                value={stremioAddonsRaw}
                onChange={e => setStremioAddonsRaw(e.target.value)}
                placeholder="https://torrentio.strem.fun/.../manifest.json&#10;https://94c8cb9f702d-brazuca-torrents.../manifest.json"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-xs text-slate-200 font-mono outline-none focus:border-indigo-500 min-h-[90px] leading-relaxed"
              />
              <p className="text-[10px] text-slate-500 font-sans">
                URLs completas com protocolo <strong>https://</strong> para catálogo e streaming.
              </p>
            </div>

          </div>

        </div>
      )}

      {/* TAB CONTENT 2: AUTOMAÇÃO & PLAYOUT */}
      {activeTab === "automation" && (
        <div className="space-y-6 animate-fadeIn" id="tab-automation-content">
          
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <Cpu className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  Regras do Motor de Intervalos Comerciais & Repetição
                </h3>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono">
                Bloquear Repetição de Comerciais/Promos por (Minutos)
              </label>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  min="1"
                  max="720"
                  value={noRepeatMinutes}
                  onChange={e => setNoRepeatMinutes(Math.max(1, parseInt(e.target.value) || 10))}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2 text-sm text-slate-100 outline-none focus:border-indigo-500 font-mono w-32"
                />
                <span className="text-xs text-slate-400 font-mono">Minutos de intervalo de resfriamento</span>
              </div>
              <p className="text-[10px] text-slate-500 font-sans">
                Garante que os mesmos comerciais não sejam repetidos em sequência em múltiplos blocos seguidos.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/60">
              
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex items-start space-x-3">
                <input
                  type="checkbox"
                  id="chkAutoSkip"
                  checked={autoSkipIntroOutro}
                  onChange={e => setAutoSkipIntroOutro(e.target.checked)}
                  className="mt-1 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0"
                />
                <div className="space-y-1">
                  <label htmlFor="chkAutoSkip" className="text-xs font-bold text-slate-200 font-mono uppercase tracking-wide cursor-pointer flex items-center gap-1.5">
                    <SkipForward className="w-3.5 h-3.5 text-indigo-400" /> Pular Aberturas & Créditos de Séries
                  </label>
                  <p className="text-[11px] text-slate-400 font-sans leading-normal">
                    O servidor pulará automaticamente trechos marcados de abertura (intro) e créditos (outro) configurados nas séries.
                  </p>
                </div>
              </div>

              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex items-start space-x-3">
                <input
                  type="checkbox"
                  id="chkHideBreaks"
                  checked={hideBreaksFromApi}
                  onChange={e => setHideBreaksFromApi(e.target.checked)}
                  className="mt-1 w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0"
                />
                <div className="space-y-1">
                  <label htmlFor="chkHideBreaks" className="text-xs font-bold text-slate-200 font-mono uppercase tracking-wide cursor-pointer flex items-center gap-1.5">
                    <EyeOff className="w-3.5 h-3.5 text-indigo-400" /> Ocultar Comerciais em Players Externos (VLC)
                  </label>
                  <p className="text-[11px] text-slate-400 font-sans leading-normal">
                    Durante os comerciais, o player externo manterá a tela do filme principal em pause, sem exibir arquivos de intervalo.
                  </p>
                </div>
              </div>

            </div>

            {/* EMERGENCY SLATE */}
            <div className="pt-3 border-t border-slate-800/60 space-y-2">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-300 font-mono flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-red-400" /> Texto do Sinal de Emergência (Off-Air Slate)
              </label>
              <input
                type="text"
                value={emergencyText}
                onChange={e => setEmergencyText(e.target.value)}
                placeholder="Ex: SINAL TEMPORARIAMENTE FORA DO AR - FPLAYOUT"
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-indigo-500 font-medium"
              />
              <p className="text-[10px] text-slate-500 font-sans">
                Mensagem exibida na tela de standby quando o sinal de emergência é ativado.
              </p>
            </div>

          </div>

        </div>
      )}

      {/* TAB CONTENT 3: GRAFISMOS AUTOMÁTICOS */}
      {activeTab === "graphics" && (
        <div className="space-y-6 animate-fadeIn" id="tab-graphics-content">
          
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <Palette className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  Identidade Visual Automática & Grafismos Integrados
                </h3>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              
              {/* WATERMARK */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200 font-mono">Marca d'Água (Watermark)</span>
                    <input
                      type="checkbox"
                      checked={showAutoWatermark}
                      onChange={e => setShowAutoWatermark(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 font-sans leading-normal">
                    Logotipo discreto e animado exibido no canto superior direito do vídeo transmitido.
                  </p>
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800/80 flex items-center justify-between text-xs font-mono">
                  <span className="text-indigo-400 font-bold">● {stationName || "FPLAYOUT"}</span>
                  <span className="text-[9px] text-slate-500">SUPERIOR DIR.</span>
                </div>
              </div>

              {/* LOWER THIRD */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200 font-mono">Lower Third Dinâmico</span>
                    <input
                      type="checkbox"
                      checked={showAutoLowerThird}
                      onChange={e => setShowAutoLowerThird(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 font-sans leading-normal">
                    Letreiro elegante exibindo "NO AR" e "A SEGUIR" com o título da atração e progresso no canto inferior.
                  </p>
                </div>
                <div className="p-2.5 bg-slate-900/80 rounded border border-slate-800/80 text-[10px] font-mono text-slate-400 truncate">
                  NO AR: <span className="text-slate-200 font-bold">Título do Programa Atual</span>
                </div>
              </div>

              {/* RATING BADGE */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200 font-mono">Classificação Indicativa</span>
                    <input
                      type="checkbox"
                      checked={showAutoRatingBadge}
                      onChange={e => setShowAutoRatingBadge(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 font-sans leading-normal">
                    Selo de faixa etária oficial (L, 10, 12, 14, 16, 18) puxado automaticamente da base do TMDB.
                  </p>
                </div>
                <div className="p-2 bg-slate-900/80 rounded border border-slate-800/80 flex items-center justify-between">
                  <div className="flex gap-1">
                    <span className="px-1.5 py-0.5 bg-emerald-600 text-white font-black text-[9px] rounded">L</span>
                    <span className="px-1.5 py-0.5 bg-amber-600 text-white font-black text-[9px] rounded">12</span>
                    <span className="px-1.5 py-0.5 bg-red-600 text-white font-black text-[9px] rounded">16</span>
                  </div>
                  <span className="text-[9px] font-mono text-slate-500">INÍCIO DO PROGRAMA</span>
                </div>
              </div>

            </div>
          </div>

          <OfflineSlateCard />

        </div>
      )}

      {/* TAB CONTENT 4: BACKUPS & SNAPSHOTS */}
      {activeTab === "backups" && (
        <div className="space-y-6 animate-fadeIn" id="tab-backups-content">
          
          <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-6">
            
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <div className="flex items-center space-x-2.5">
                <Database className="w-4 h-4 text-indigo-400" />
                <h3 className="text-xs uppercase tracking-wider font-bold text-slate-200 font-mono">
                  Preservação de Dados, Snapshots & Backups Locais
                </h3>
              </div>
            </div>

            {snapActionMessage && (
              <div className="p-3.5 bg-indigo-950/50 border border-indigo-500/40 rounded-xl text-xs font-mono text-indigo-300 flex items-center gap-2 animate-fadeIn">
                <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
                <span>{snapActionMessage}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              
              {/* EXPORT / IMPORT FILE */}
              <div className="p-5 bg-slate-950 rounded-xl border border-slate-800 space-y-4">
                <div className="flex items-center space-x-2 text-indigo-400">
                  <Download className="w-4 h-4" />
                  <h4 className="text-xs font-bold uppercase tracking-wider font-mono">Arquivo de Backup (.json)</h4>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Exporte todo o banco do FPlayout (grade de horários, filmes, overlays e configurações) para um arquivo seguro no seu computador.
                </p>

                <div className="space-y-3 pt-1">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-2.5 px-4 rounded-lg transition flex items-center justify-center space-x-2 shadow-md"
                  >
                    <Download className="w-4 h-4" />
                    <span>Baixar Backup Completo (.json)</span>
                  </button>

                  <div className="pt-2">
                    <label className="w-full flex flex-col items-center justify-center p-3.5 bg-slate-900 border border-slate-800 border-dashed hover:border-indigo-500 rounded-lg cursor-pointer transition select-none">
                      <Upload className="w-4 h-4 text-indigo-400 mb-1" />
                      <span className="text-xs text-slate-300 font-semibold">
                        {bkUploadLoading ? "Importando dados..." : "Restaurar Backup do Computador (.json)"}
                      </span>
                      <input
                        type="file"
                        accept=".json"
                        disabled={bkUploadLoading}
                        onChange={handleUploadBackupFile}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* INSTANT SNAPSHOTS */}
              <div className="p-5 bg-slate-950 rounded-xl border border-slate-800 space-y-4">
                <div className="flex items-center space-x-2 text-emerald-400">
                  <History className="w-4 h-4" />
                  <h4 className="text-xs font-bold uppercase tracking-wider font-mono">Criar Ponto de Restauração Local</h4>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Salve snapshots instantâneos diretamente no disco do servidor antes de realizar grandes mudanças na grade linear.
                </p>

                <form onSubmit={handleCreateSnapshot} className="flex gap-2 pt-1">
                  <input
                    type="text"
                    required
                    placeholder="Ex: antes_da_live_de_sexta"
                    value={newSnapName}
                    onChange={e => setNewSnapName(e.target.value)}
                    className="bg-slate-900 border border-slate-800 text-slate-200 text-xs rounded-lg px-3 py-2.5 placeholder-slate-500 grow outline-none focus:border-indigo-500 font-mono"
                  />
                  <button
                    type="submit"
                    className="bg-emerald-600 hover:bg-emerald-500 font-bold text-xs px-4 rounded-lg text-white flex items-center space-x-1.5 whitespace-nowrap shadow-md"
                  >
                    <span>Criar Snapshot</span>
                  </button>
                </form>
              </div>

            </div>

            {/* SNAPSHOT LIST */}
            <div className="space-y-3 pt-2 border-t border-slate-800/60">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold font-mono text-slate-400 uppercase tracking-widest">
                  Snapshots Disponíveis no Servidor ({snapshots.length})
                </span>
                <button
                  type="button"
                  onClick={fetchSnapshots}
                  className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center space-x-1 font-mono"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSnaps ? "animate-spin" : ""}`} />
                  <span>Recarregar Lista</span>
                </button>
              </div>

              {isLoadingSnaps ? (
                <div className="py-8 text-center text-xs font-mono text-slate-500 animate-pulse">
                  Carregando lista de snapshots do disco...
                </div>
              ) : snapshots.length === 0 ? (
                <div className="p-6 bg-slate-950 rounded-xl border border-slate-800/60 text-center text-xs text-slate-500">
                  Nenhum snapshot criado ainda. Digite um nome acima para salvar seu primeiro ponto de restauração!
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto border border-slate-800 rounded-xl divide-y divide-slate-800 bg-slate-950 scrollbar-thin">
                  {snapshots.map(snap => (
                    <div key={snap.filename} className="p-3.5 flex items-center justify-between hover:bg-slate-900/50 transition">
                      <div className="min-w-0 pr-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-slate-200 font-mono">{snap.displayName}</span>
                          <span className="text-[9px] font-mono text-indigo-400 bg-indigo-950/60 border border-indigo-900/40 rounded px-1.5 py-0.5">
                            {snap.dateString || "Data salva"}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono mt-1 flex items-center gap-3">
                          <span>Tamanho: <strong className="text-slate-400">{(snap.size / 1024).toFixed(1)} KB</strong></span>
                          <span>Arquivo: <code className="text-slate-400">{snap.filename}</code></span>
                        </div>
                      </div>

                      <div className="flex items-center space-x-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRestoreSnapshot(snap.filename)}
                          className="bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-800/80 font-bold text-xs px-3 py-1.5 rounded-lg transition shadow-sm"
                          title="Restaurar este ponto"
                        >
                          Restaurar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSnapshot(snap.filename)}
                          className="bg-slate-900 hover:bg-red-950/50 text-slate-500 hover:text-red-400 border border-slate-800 hover:border-red-900 p-1.5 rounded-lg transition"
                          title="Excluir"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>

        </div>
      )}

      {/* TAB CONTENT 5: DIAGNÓSTICO & OBS / LibVLC */}
      {activeTab === "diagnostics" && (
        <div className="space-y-6 animate-fadeIn" id="tab-diagnostics-content">
          
          {/* TELEMETRY CARDS */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            
            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-4 shadow-xl space-y-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">OBS WebSocket Status</span>
              <div className="flex items-center justify-between">
                {systemStatus?.obsConnected ? (
                  <span className="text-xs font-bold text-emerald-400 font-mono flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> CONECTADO
                  </span>
                ) : (
                  <span className="text-xs font-bold text-red-400 font-mono flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-red-400"></span> DESCONECTADO
                  </span>
                )}
                <span className="text-[10px] font-mono text-slate-400">Porta {obsPort}</span>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-4 shadow-xl space-y-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">Memória RAM do Servidor</span>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 font-mono">
                  {systemStatus?.system?.memoryHeapUsedMB || 0} MB / {systemStatus?.system?.memoryRssMB || 0} MB
                </span>
                <span className="text-[10px] font-mono text-indigo-400">Node {systemStatus?.system?.nodeVersion || ""}</span>
              </div>
              <div className="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden">
                <div 
                  className="bg-indigo-500 h-full rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(5, ((systemStatus?.system?.memoryHeapUsedMB || 20) / 256) * 100))}%` }}
                />
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-4 shadow-xl space-y-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">Cache Local de Mídia</span>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 font-mono">
                  {systemStatus?.cache?.fileCount || 0} arquivos
                </span>
                <span className="text-[10px] font-mono text-emerald-400">
                  {systemStatus?.cache?.totalSizeMB || 0} MB
                </span>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-4 shadow-xl space-y-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500">Uptime do Playout</span>
              <div className="text-xs font-bold text-slate-200 font-mono">
                {systemStatus?.system?.uptimeSeconds 
                  ? `${Math.floor(systemStatus.system.uptimeSeconds / 3600)}h ${Math.floor((systemStatus.system.uptimeSeconds % 3600) / 60)}m ${systemStatus.system.uptimeSeconds % 60}s`
                  : "0s"}
              </div>
            </div>

          </div>

          {/* OBS BROWSER SOURCE & VLC INTEGRATION */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            
            {/* OBS Browser Source */}
            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-4">
              <div className="flex items-center space-x-2 text-indigo-400">
                <Monitor className="w-4 h-4" />
                <h4 className="text-xs font-bold uppercase tracking-wider font-mono">OBS Studio • Browser Source URL</h4>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Adicione esta URL no OBS como uma <strong>Fonte de Navegador (Browser Source)</strong> com resolução 1920x1080 para receber todos os grafismos com transparência nativa:
              </p>
              
              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 flex items-center justify-between gap-2">
                <code className="text-xs font-mono text-indigo-300 truncate">
                  {typeof window !== "undefined" ? window.location.origin : "http://localhost:3000"}/?overlay=true
                </code>
                <button
                  type="button"
                  onClick={() => copyToClipboard(`${typeof window !== "undefined" ? window.location.origin : "http://localhost:3000"}/?overlay=true`, "obs-url")}
                  className="text-xs text-indigo-400 hover:text-white font-mono font-bold shrink-0 px-2 py-1 bg-slate-900 rounded border border-slate-800"
                >
                  {copiedCmd === "obs-url" ? "Copiado!" : "Copiar"}
                </button>
              </div>

              <div className="space-y-1.5 text-xs text-slate-400 font-sans border-t border-slate-800/60 pt-3">
                <span className="font-bold text-slate-300 font-mono text-[10px] uppercase">Parâmetros recomendados para o OBS:</span>
                <ul className="list-disc list-inside space-y-1 text-[11px] text-slate-400">
                  <li>Largura: <strong className="text-slate-300 font-mono">1920</strong> | Altura: <strong className="text-slate-300 font-mono">1080</strong></li>
                  <li>FPS: <strong className="text-slate-300 font-mono">60</strong></li>
                  <li>Desativar quando invisível: <strong className="text-slate-300 font-mono">Inativo</strong></li>
                </ul>
              </div>
            </div>

            {/* Python LibVLC Native Player */}
            <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-6 shadow-xl space-y-4">
              <div className="flex items-center space-x-2 text-emerald-400">
                <Tv className="w-4 h-4" />
                <h4 className="text-xs font-bold uppercase tracking-wider font-mono">Player Nativo de TV (LibVLC Python)</h4>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Para exibição em tela cheia na TV ou monitor secundário sem travamentos de navegadores:
              </p>

              <div className="space-y-2">
                <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800 flex items-center justify-between">
                  <code className="text-xs font-mono text-emerald-400">pip install python-vlc</code>
                  <button
                    type="button"
                    onClick={() => copyToClipboard("pip install python-vlc", "pip-cmd")}
                    className="text-[10px] text-slate-400 hover:text-white font-mono font-bold px-2 py-0.5 bg-slate-900 rounded border border-slate-800"
                  >
                    {copiedCmd === "pip-cmd" ? "Copiado!" : "Copiar"}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowVlcCode(!showVlcCode)}
                  className="w-full bg-slate-950 hover:bg-slate-800 text-slate-300 text-xs font-mono font-bold py-2 px-3 rounded-lg border border-slate-800 transition flex items-center justify-center gap-1.5"
                >
                  <Terminal className="w-3.5 h-3.5 text-indigo-400" />
                  <span>{showVlcCode ? "Ocultar Código do Script" : "Visualizar Código do vlc_player.py"}</span>
                </button>
              </div>

              {showVlcCode && (
                <div className="space-y-2 animate-fadeIn">
                  <div className="flex justify-between items-center text-[10px] font-mono text-slate-500">
                    <span>vlc_player.py • FPlayout Native</span>
                    <button
                      type="button"
                      onClick={async () => {
                        const code = `import os, sys, time, json, urllib.request

try:
    import vlc
except ImportError:
    print("\\n⚠️ Biblioteca 'python-vlc' não encontrada. Execute: pip install python-vlc\\n")
    sys.exit(1)

SERVER_URL = "${typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'}"

def get_playout_state():
    try:
        req = urllib.request.Request(f"{SERVER_URL}/api/overlays", headers={"User-Agent": "FPlayout-LibVLC/1.0"})
        with urllib.request.urlopen(req, timeout=3) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None

def main():
    print("📺 FPLAYOUT LIBVLC NATIVE SYNCHRONIZER")
    print(f"🔌 Monitorando: {SERVER_URL}")
    vlc_instance = vlc.Instance("--no-video-title-show", "--quiet")
    player = vlc_instance.media_player_new()
    current_video_url = None

    while True:
        state = get_playout_state()
        if not state:
            time.sleep(1.5)
            continue
        
        is_break = state.get("isBreakActive", False)
        video_url = None
        if state.get("emergencyActive"):
            video_url = "emergency"
        elif is_break and state.get("currentBreakAsset"):
            video_url = state["currentBreakAsset"].get("url")
        elif state.get("currentContent"):
            video_url = state["currentContent"].get("url")
        
        elapsed = state.get("elapsedSeconds", 0)
        
        if not video_url:
            player.stop()
            current_video_url = None
            time.sleep(1.0)
            continue
            
        if video_url != current_video_url:
            current_video_url = video_url
            if video_url == "emergency":
                player.stop()
            else:
                media = vlc_instance.media_new(video_url)
                player.set_media(media)
                player.play()
                time.sleep(0.5)
                player.set_time(int(elapsed * 1000))
        else:
            if video_url != "emergency":
                v_state = player.get_state()
                if state.get("isPlaying", True):
                    if v_state in [vlc.State.Paused, vlc.State.Stopped]:
                        player.play()
                else:
                    if v_state == vlc.State.Playing:
                        player.pause()
                if v_state == vlc.State.Playing:
                    diff = abs(player.get_time() - (elapsed * 1000))
                    if diff > 1500:
                        player.set_time(int(elapsed * 1000))
                        
        time.sleep(0.5)

if __name__ == "__main__":
    main()`;
                        await navigator.clipboard.writeText(code);
                        setCopiedVlcCode(true);
                        setTimeout(() => setCopiedVlcCode(false), 2000);
                      }}
                      className="text-xs text-indigo-400 hover:text-white font-bold flex items-center gap-1"
                    >
                      {copiedVlcCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedVlcCode ? "Copiado!" : "Copiar Script"}</span>
                    </button>
                  </div>
                  <pre className="bg-slate-950 p-3 rounded-lg text-[9.5px] font-mono text-slate-300 border border-slate-800 overflow-x-auto max-h-48 scrollbar-thin">
{`# vlc_player.py - FPlayout Native TV Playout
import os, sys, time, json, urllib.request
# pip install python-vlc
# Sincroniza áudio e vídeo em janela nativa dedicada`}
                  </pre>
                </div>
              )}
            </div>

          </div>

        </div>
      )}

      {/* TAB CONTENT 6: OTIMIZAÇÃO VPS BÁSICA & OBS STUDIO */}
      {activeTab === "vps" && (
        <div className="space-y-6 animate-fadeIn" id="tab-vps-content">
          
          {/* HEADER HERO */}
          <div className="bg-gradient-to-r from-amber-950/40 via-slate-900 to-slate-900 border border-amber-900/40 rounded-xl p-6 shadow-xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-lg bg-amber-950/80 border border-amber-700/60 flex items-center justify-center text-amber-400">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                    Otimizador para VPS Básica & OBS Studio
                    <span className="text-[10px] font-mono uppercase bg-amber-950/80 border border-amber-700/60 text-amber-300 px-2 py-0.5 rounded">
                      1-2 vCPU • 2-4GB RAM
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Configure o FPlayout para operar com consumo ultra-baixo de CPU e memória, permitindo rodar o OBS Studio na mesma máquina sem travamentos.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleCleanVpsCache}
                  disabled={vpsCleaningCache}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-mono text-slate-200 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  title="Apaga arquivos de vídeo temporários no disco"
                >
                  <Trash2 className="w-3.5 h-3.5 text-amber-400" />
                  <span>{vpsCleaningCache ? "Limpando..." : "Limpar Cache de Vídeo"}</span>
                </button>
              </div>
            </div>

            {vpsCleanMessage && (
              <div className="bg-emerald-950/60 border border-emerald-800/60 text-emerald-200 text-xs font-mono p-3 rounded-lg flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{vpsCleanMessage}</span>
              </div>
            )}
          </div>

          {/* TELEMETRIA EM TEMPO REAL DA VPS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* CPU GAUGE */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-indigo-400" /> CPU da VPS
                </span>
                <span className={`font-bold ${
                  (systemStatus?.vps?.cpuPercent || 0) > 80 
                    ? "text-red-400" 
                    : (systemStatus?.vps?.cpuPercent || 0) > 50 
                    ? "text-amber-400" 
                    : "text-emerald-400"
                }`}>
                  {systemStatus?.vps?.cpuPercent || 0}%
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div 
                  className={`h-full transition-all duration-500 ${
                    (systemStatus?.vps?.cpuPercent || 0) > 80 
                      ? "bg-red-500" 
                      : (systemStatus?.vps?.cpuPercent || 0) > 50 
                      ? "bg-amber-500" 
                      : "bg-emerald-500"
                  }`} 
                  style={{ width: `${Math.min(100, systemStatus?.vps?.cpuPercent || 5)}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500">
                <span>Load 1m: {systemStatus?.vps?.cpuLoad1m || "0.10"}</span>
                <span>{systemStatus?.vps?.cpuCores || 1} Núcleo(s)</span>
              </div>
            </div>

            {/* RAM GAUGE */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-emerald-400" /> RAM Total
                </span>
                <span className="font-bold text-slate-200">
                  {systemStatus?.vps?.usedMemPercent || 0}%
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div 
                  className="bg-emerald-500 h-full transition-all duration-500" 
                  style={{ width: `${Math.min(100, systemStatus?.vps?.usedMemPercent || 10)}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500">
                <span>{systemStatus?.vps?.usedMemMB || 0} MB usados</span>
                <span>{systemStatus?.vps?.totalMemMB || 0} MB total</span>
              </div>
            </div>

            {/* NODE.JS PROCESS */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-blue-400" /> Processo Node.js
                </span>
                <span className="font-bold text-blue-400 font-mono">
                  {systemStatus?.system?.memoryHeapUsedMB || 0} MB Heap
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div 
                  className="bg-blue-500 h-full transition-all duration-500" 
                  style={{ width: `${Math.min(100, ((systemStatus?.system?.memoryHeapUsedMB || 20) / 512) * 100)}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500">
                <span>RSS: {systemStatus?.system?.memoryRssMB || 0} MB</span>
                <span>Uptime: {Math.round((systemStatus?.system?.uptimeSeconds || 0) / 60)} min</span>
              </div>
            </div>

            {/* DISK CACHE */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-400 uppercase font-bold flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-amber-400" /> Cache em Disco
                </span>
                <span className="font-bold text-amber-400">
                  {systemStatus?.cache?.totalSizeMB || 0} MB
                </span>
              </div>
              <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                <div 
                  className="bg-amber-500 h-full transition-all duration-500" 
                  style={{ width: `${Math.min(100, ((systemStatus?.cache?.totalSizeMB || 0) / vpsMaxCacheMB) * 100)}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500">
                <span>{systemStatus?.cache?.fileCount || 0} arquivos</span>
                <span>Limite: {vpsMaxCacheMB} MB</span>
              </div>
            </div>
          </div>

          {/* PERFIS PRÉ-CONFIGURADOS (1-CLIQUE) */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
            <div>
              <h4 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-bold flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400" />
                Perfis Rápidos de Otimização de Hardware
              </h4>
              <p className="text-xs text-slate-400 mt-1">
                Selecione o perfil que corresponde ao seu ambiente para aplicar os limites recomendados de FPS, polling e consumo de CPU:
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
              {/* Profile 1: VPS Básica */}
              <button
                type="button"
                onClick={() => applyHardwareProfile("vps_basic")}
                className={`p-4 rounded-xl border text-left transition relative cursor-pointer ${
                  vpsHardwareProfile === "vps_basic"
                    ? "bg-amber-950/40 border-amber-500/80 shadow-lg shadow-amber-950/50"
                    : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                }`}
              >
                {vpsHardwareProfile === "vps_basic" && (
                  <span className="absolute top-3 right-3 text-[9px] font-mono bg-amber-500 text-slate-950 font-black px-2 py-0.5 rounded-full uppercase">
                    ATIVO
                  </span>
                )}
                <div className="font-bold text-slate-200 text-sm">VPS Básica (Econômica)</div>
                <div className="text-[11px] font-mono text-amber-400 mt-0.5">1 a 2 vCPUs • 2GB RAM</div>
                <ul className="text-xs text-slate-400 mt-3 space-y-1 list-disc list-inside">
                  <li>Overlays travados em <strong className="text-slate-200">30 FPS</strong></li>
                  <li>Blur CSS desativado (economiza 50% CPU no CEF)</li>
                  <li>Sincronia a cada <strong className="text-slate-200">2.5s</strong></li>
                  <li>Cache máx: 2.048 MB (2 GB)</li>
                  <li>OBS Encoder: <code className="text-amber-400 font-mono">x264 ultrafast</code></li>
                </ul>
              </button>

              {/* Profile 2: VPS Média */}
              <button
                type="button"
                onClick={() => applyHardwareProfile("vps_standard")}
                className={`p-4 rounded-xl border text-left transition relative cursor-pointer ${
                  vpsHardwareProfile === "vps_standard"
                    ? "bg-indigo-950/40 border-indigo-500/80 shadow-lg shadow-indigo-950/50"
                    : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                }`}
              >
                {vpsHardwareProfile === "vps_standard" && (
                  <span className="absolute top-3 right-3 text-[9px] font-mono bg-indigo-500 text-white font-black px-2 py-0.5 rounded-full uppercase">
                    ATIVO
                  </span>
                )}
                <div className="font-bold text-slate-200 text-sm">VPS Standard (Equilibrada)</div>
                <div className="text-[11px] font-mono text-indigo-400 mt-0.5">2 a 4 vCPUs • 4GB RAM</div>
                <ul className="text-xs text-slate-400 mt-3 space-y-1 list-disc list-inside">
                  <li>Overlays em <strong className="text-slate-200">30 FPS</strong></li>
                  <li>Filtros pesados desligados</li>
                  <li>Sincronia a cada <strong className="text-slate-200">2.0s</strong></li>
                  <li>Cache máx: 4.096 MB (4 GB)</li>
                  <li>OBS Encoder: <code className="text-indigo-400 font-mono">x264 veryfast</code></li>
                </ul>
              </button>

              {/* Profile 3: Dedicado / PC Físico */}
              <button
                type="button"
                onClick={() => applyHardwareProfile("dedicated")}
                className={`p-4 rounded-xl border text-left transition relative cursor-pointer ${
                  vpsHardwareProfile === "dedicated"
                    ? "bg-emerald-950/40 border-emerald-500/80 shadow-lg shadow-emerald-950/50"
                    : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                }`}
              >
                {vpsHardwareProfile === "dedicated" && (
                  <span className="absolute top-3 right-3 text-[9px] font-mono bg-emerald-500 text-slate-950 font-black px-2 py-0.5 rounded-full uppercase">
                    ATIVO
                  </span>
                )}
                <div className="font-bold text-slate-200 text-sm">Servidor Dedicado / PC Físico</div>
                <div className="text-[11px] font-mono text-emerald-400 mt-0.5">4+ Núcleos • GPU Dedicada</div>
                <ul className="text-xs text-slate-400 mt-3 space-y-1 list-disc list-inside">
                  <li>Overlays em <strong className="text-slate-200">60 FPS</strong> nativos</li>
                  <li>Glassmorphism e blur ativados</li>
                  <li>Sincronia em tempo real (1.0s)</li>
                  <li>Cache máx: 8.192 MB (8 GB)</li>
                  <li>OBS Encoder: <code className="text-emerald-400 font-mono">NVENC / QSV / x264</code></li>
                </ul>
              </button>
            </div>
          </div>

          {/* AJUSTES FINOS MANUAIS */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
            <h4 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-bold border-b border-slate-800 pb-3">
              Configurações Detalhadas de Performance
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Switch 1: Eco Mode */}
              <div className="flex items-start justify-between space-x-4 bg-slate-950/50 p-4 rounded-xl border border-slate-800/80">
                <div className="space-y-1">
                  <label htmlFor="vps-eco-mode-toggle" className="text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer">
                    <Zap className="w-3.5 h-3.5 text-amber-400" />
                    Modo VPS Econômico (Eco Mode)
                  </label>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Ativa automaticamente estratégias de baixo consumo no player, overlays e rotas REST para evitar picos de CPU.
                  </p>
                </div>
                <input
                  id="vps-eco-mode-toggle"
                  type="checkbox"
                  checked={vpsEcoMode}
                  onChange={(e) => setVpsEcoMode(e.target.checked)}
                  className="w-5 h-5 accent-amber-500 rounded cursor-pointer shrink-0 mt-1"
                />
              </div>

              {/* Switch 2: Disable Blur */}
              <div className="flex items-start justify-between space-x-4 bg-slate-950/50 p-4 rounded-xl border border-slate-800/80">
                <div className="space-y-1">
                  <label htmlFor="vps-blur-toggle" className="text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer">
                    <Palette className="w-3.5 h-3.5 text-indigo-400" />
                    Desativar Backdrop Blur nos Overlays
                  </label>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Remove sombras e o efeito <code className="text-indigo-300 font-mono">backdrop-filter: blur()</code>, reduzindo drasticamente o consumo do Chromium CEF no OBS sem placa de vídeo.
                  </p>
                </div>
                <input
                  id="vps-blur-toggle"
                  type="checkbox"
                  checked={vpsDisableOverlaysBlur}
                  onChange={(e) => setVpsDisableOverlaysBlur(e.target.checked)}
                  className="w-5 h-5 accent-indigo-500 rounded cursor-pointer shrink-0 mt-1"
                />
              </div>

              {/* Select: FPS Limit */}
              <div className="space-y-1.5 bg-slate-950/50 p-4 rounded-xl border border-slate-800/80">
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <Monitor className="w-3.5 h-3.5 text-emerald-400" />
                  Taxa de Quadros (FPS) do Browser Source
                </label>
                <select
                  value={vpsFpsLimit}
                  onChange={(e) => setVpsFpsLimit(Number(e.target.value) as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-slate-200 font-mono focus:border-indigo-500"
                >
                  <option value={24}>24 FPS (Consumo Mínimo de CPU)</option>
                  <option value={30}>30 FPS (Recomendado para VPS Básica)</option>
                  <option value={60}>60 FPS (Apenas para Máquinas com GPU)</option>
                </select>
                <p className="text-[10px] text-slate-500">
                  Definir 30 FPS no OBS Browser Source reduz o uso de CPU pela metade em comparação com 60 FPS.
                </p>
              </div>

              {/* Number: Poll Interval */}
              <div className="space-y-1.5 bg-slate-950/50 p-4 rounded-xl border border-slate-800/80">
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-blue-400" />
                  Intervalo de Sincronia da Interface (ms)
                </label>
                <input
                  type="number"
                  min={1000}
                  max={5000}
                  step={500}
                  value={vpsPollIntervalMs}
                  onChange={(e) => setVpsPollIntervalMs(Number(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-slate-200 font-mono focus:border-indigo-500"
                />
                <p className="text-[10px] text-slate-500">
                  Tempo entre chamadas de sincronia do painel. 2000ms poupa ciclos de CPU sem afetar a precisão visual.
                </p>
              </div>

              {/* Number: Max Cache MB */}
              <div className="space-y-1.5 bg-slate-950/50 p-4 rounded-xl border border-slate-800/80 md:col-span-2">
                <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-amber-400" />
                  Limite Máximo de Armazenamento de Cache em Disco (MB)
                </label>
                <div className="flex gap-3 items-center">
                  <input
                    type="number"
                    min={512}
                    max={32768}
                    step={512}
                    value={vpsMaxCacheMB}
                    onChange={(e) => setVpsMaxCacheMB(Number(e.target.value))}
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-slate-200 font-mono focus:border-indigo-500"
                  />
                  <span className="text-xs text-slate-400 font-mono">
                    = {(vpsMaxCacheMB / 1024).toFixed(1)} GB
                  </span>
                </div>
                <p className="text-[10px] text-slate-500">
                  Evita que a VPS fique sem espaço em disco caso você utilize discos SSD pequenos (ex: 20GB ou 40GB).
                </p>
              </div>
            </div>
          </div>

          {/* SCRIPT SHELL DE INSTALAÇÃO DO OBS STUDIO HEADLESS EM LINUX */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h4 className="text-xs font-mono uppercase tracking-wider text-slate-300 font-bold flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-emerald-400" />
                  Script de Instalação Headless OBS Studio no Linux (Ubuntu / Debian)
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Execute este script no terminal da sua VPS para configurar tela virtual (Xvfb), áudio virtual e OBS Studio rodando em segundo plano.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await fetch("/api/vps/obs-script");
                      const text = await res.text();
                      await navigator.clipboard.writeText(text);
                      setCopiedScript(true);
                      setTimeout(() => setCopiedScript(false), 2000);
                    } catch (_) {}
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-mono text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-md"
                >
                  {copiedScript ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedScript ? "Script Copiado!" : "Copiar Script .sh"}</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-mono text-slate-400">
                Comando rápido de 1 linha para baixar e rodar na sua VPS:
              </div>
              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 flex items-center justify-between font-mono text-xs text-amber-400 select-all overflow-x-auto">
                <code>curl -sSL {typeof window !== "undefined" ? window.location.origin : "http://localhost:3000"}/api/vps/obs-script | bash</code>
              </div>
            </div>

            <div className="bg-slate-950/60 p-4 rounded-xl border border-slate-800/80 space-y-3">
              <div className="text-xs font-bold text-slate-200">
                Checklist de Parâmetros do OBS Studio para VPS Básica (Sem GPU):
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 text-xs font-mono">
                <div className="bg-slate-900 p-2.5 rounded border border-slate-800">
                  <span className="text-slate-500 block text-[10px]">ENCODER DE VÍDEO</span>
                  <span className="text-emerald-400 font-bold">x264 (Software)</span>
                </div>
                <div className="bg-slate-900 p-2.5 rounded border border-slate-800">
                  <span className="text-slate-500 block text-[10px]">PRESET DE CPU</span>
                  <span className="text-amber-400 font-bold">ultrafast</span>
                </div>
                <div className="bg-slate-900 p-2.5 rounded border border-slate-800">
                  <span className="text-slate-500 block text-[10px]">RESOLUÇÃO / FPS</span>
                  <span className="text-blue-400 font-bold">1280x720 @ 30 FPS</span>
                </div>
                <div className="bg-slate-900 p-2.5 rounded border border-slate-800">
                  <span className="text-slate-500 block text-[10px]">TAXA DE BITS (BITRATE)</span>
                  <span className="text-indigo-400 font-bold">2500 - 3500 Kbps</span>
                </div>
              </div>
            </div>
          </div>

        </div>
      )}

    </div>
  );
}
