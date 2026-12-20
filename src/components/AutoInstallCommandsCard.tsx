import React, { useState } from "react";
import {
  Terminal,
  Copy,
  Check,
  Download,
  Server,
  Monitor,
  Power,
  ShieldCheck,
} from "lucide-react";

interface AutoInstallCommandsCardProps {
  compact?: boolean;
}

export default function AutoInstallCommandsCard({ compact = false }: AutoInstallCommandsCardProps) {
  const [osTab, setOsTab] = useState<"linux" | "windows">("linux");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const originUrl =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  const copyCmd = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 2000);
  };

  const linuxLocalCmd = `chmod +x instalar_linux.sh && sudo bash instalar_linux.sh`;
  const linuxRemoteCmd = `curl -sSL "${originUrl}/api/system/installer/instalar_linux.sh" -o instalar_linux.sh && sudo bash instalar_linux.sh`;
  const linuxOneLinerSystemd = `sudo bash -c 'apt-get update -y && apt-get install -y curl ffmpeg chromium python3 python3-pip vlc fonts-dejavu-core && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs && npm install && npm run build && cat > /etc/systemd/system/fplayout.service <<EOF
[Unit]
Description=FPlayout MCR 24/7
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$(pwd)
Environment=NODE_ENV=production
Environment=PORT=3000
ExecStart=$(command -v node) $(pwd)/dist/server.cjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now fplayout'`;

  const linuxManageCmds = `# Ver status da inicialização automática e do serviço
sudo systemctl status fplayout

# Ver logs ao vivo no terminal
sudo journalctl -u fplayout -f

# Reiniciar / Parar / Remover inicialização automática
sudo systemctl restart fplayout
sudo systemctl stop fplayout
sudo systemctl disable fplayout`;

  const windowsPsLocalCmd = `powershell -NoProfile -ExecutionPolicy Bypass -File .\\instalar_windows.ps1`;
  const windowsPsRemoteCmd = `irm "${originUrl}/api/system/installer/instalar_windows.ps1" -OutFile instalar_windows.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File .\\instalar_windows.ps1`;
  const windowsAutoStartCmd = `# Registrar inicialização automática na pasta atual (CMD como Administrador)
schtasks /Create /TN "FPlayoutMCR_AutoStart" /TR "\\"%CD%\\iniciar_playout.bat\\" --autostart" /SC ONSTART /RU SYSTEM /RL HIGHEST /F

# Iniciar imediatamente / Verificar / Remover do boot
schtasks /Run /TN "FPlayoutMCR_AutoStart"
schtasks /Query /TN "FPlayoutMCR_AutoStart"
schtasks /Delete /TN "FPlayoutMCR_AutoStart" /F`;

  const renderCodeBlock = (title: string, cmd: string, id: string, badge?: string) => (
    <div className="bg-[#0A0A0A] border border-[#252A33] rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 bg-[#13161B] border-b border-[#252A33]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-mono font-semibold text-slate-200 truncate">
            {title}
          </span>
          {badge && (
            <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-800/50 shrink-0">
              {badge}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => copyCmd(cmd, id)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1B1F26] hover:bg-[#252A33] text-[10px] font-mono text-slate-200 transition cursor-pointer shrink-0"
        >
          {copiedKey === id ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-400">Copiado</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3 text-slate-400" />
              <span>Copiar</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3.5 text-[11px] font-mono text-emerald-300/95 overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
        {cmd}
      </pre>
    </div>
  );

  return (
    <div
      className={`bg-[#111111] border border-[#222222] rounded-2xl ${
        compact ? "p-5 space-y-4" : "p-6 sm:p-8 space-y-6 shadow-2xl"
      }`}
    >
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#222222] pb-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-950/70 border border-emerald-800/60 flex items-center justify-center text-emerald-400 shrink-0">
            <Terminal className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-100 flex flex-wrap items-center gap-2">
              Instalação Automática &amp; Inicialização no Boot
              <span className="text-[10px] font-mono uppercase bg-indigo-950/80 text-indigo-300 px-2 py-0.5 rounded border border-indigo-800/60 inline-flex items-center gap-1">
                <Power className="w-3 h-3" /> Auto-Start 24/7
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Instala Node.js 22 LTS, FFmpeg, Chromium, Python, VLC, compila o painel, libera a porta 3000 e configura inicialização automática após reiniciar o sistema.
            </p>
          </div>
        </div>

        {/* OS Switcher */}
        <div className="inline-flex items-center bg-[#0A0A0A] p-1 rounded-xl border border-[#252A33] self-start shrink-0">
          <button
            type="button"
            onClick={() => setOsTab("linux")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              osTab === "linux"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            <span>Linux (Systemd)</span>
          </button>
          <button
            type="button"
            onClick={() => setOsTab("windows")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              osTab === "windows"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>Windows (Auto-Start)</span>
          </button>
        </div>
      </div>

      {osTab === "linux" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {renderCodeBlock(
              "1. Na pasta do projeto (Ubuntu / Debian / CentOS / Arch)",
              linuxLocalCmd,
              "linux-local",
              "Recomendado"
            )}
            {renderCodeBlock(
              "2. Baixar script deste servidor e instalar automaticamente",
              linuxRemoteCmd,
              "linux-remote",
              "Via cURL"
            )}
          </div>

          {!compact &&
            renderCodeBlock(
              "3. Comando Único Direto (Apt + Node 22 + FFmpeg + Chromium + Serviço Systemd)",
              linuxOneLinerSystemd,
              "linux-oneliner",
              "Tudo em 1"
            )}

          {renderCodeBlock(
            "Gerenciamento do Serviço Automático no Linux (systemd)",
            linuxManageCmds,
            "linux-manage"
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Cria <code className="text-slate-200 font-mono">/etc/systemd/system/fplayout.service</code> com reinício automático (<code className="text-emerald-400 font-mono">Restart=always</code>) e boot habilitado.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/system/installer/instalar_linux.sh?download=1"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-xs font-medium text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                <span>Baixar instalar_linux.sh</span>
              </a>
              <a
                href="/api/system/installer/iniciar_linux.sh?download=1"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-xs font-medium text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-indigo-400" />
                <span>Baixar iniciar_linux.sh</span>
              </a>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {renderCodeBlock(
              "1. PowerShell na pasta do projeto (Instala tudo + Auto-Start)",
              windowsPsLocalCmd,
              "win-ps-local",
              "Recomendado"
            )}
            {renderCodeBlock(
              "2. Baixar instalador PowerShell deste servidor e executar",
              windowsPsRemoteCmd,
              "win-ps-remote",
              "Via IRM"
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="bg-[#0A0A0A] p-3.5 rounded-xl border border-[#252A33]">
              <span className="font-mono text-amber-400 font-bold block mb-1">
                instalar_dependencias.bat (Duplo clique)
              </span>
              <span className="text-slate-400 text-[11px] leading-relaxed block">
                Instala automaticamente Node.js LTS, FFmpeg, Python 3.12 (+ bibliotecas), VLC 64-bit, compila o sistema, libera a porta 3000 e registra o serviço no Agendador de Tarefas do Windows.
              </span>
            </div>
            <div className="bg-[#0A0A0A] p-3.5 rounded-xl border border-[#252A33]">
              <span className="font-mono text-emerald-400 font-bold block mb-1">
                iniciar_playout.bat --autostart
              </span>
              <span className="text-slate-400 text-[11px] leading-relaxed block">
                Inicia em segundo plano sem travar o boot, com reinício automático em 5s caso ocorra falha. Sem o parâmetro, abre o navegador automaticamente em <code className="text-slate-200">localhost:3000</code>.
              </span>
            </div>
          </div>

          {renderCodeBlock(
            "Comandos do Agendador de Tarefas do Windows (Inicialização Automática)",
            windowsAutoStartCmd,
            "win-schtasks"
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Registra a tarefa <code className="text-slate-200 font-mono">FPlayoutMCR_AutoStart</code> (<code className="text-emerald-400 font-mono">ONSTART / SYSTEM</code>) para subir junto com o Windows.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/system/installer/instalar_windows.ps1?download=1"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-xs font-medium text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-indigo-400" />
                <span>Baixar instalar_windows.ps1</span>
              </a>
              <a
                href="/api/system/installer/instalar_dependencias.bat?download=1"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-xs font-medium text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                <span>Baixar instalar_dependencias.bat</span>
              </a>
              <a
                href="/api/system/installer/iniciar_playout.bat?download=1"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#2E3540] text-xs font-medium text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                <span>Baixar iniciar_playout.bat</span>
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
