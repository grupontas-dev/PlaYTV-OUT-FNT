/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";

export interface LiquidsoapConfig {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  audioKbps: number;
  keyintSeconds: number;
  hlsDir: string;
  hlsPlaylistName: string;
  hlsListSize: number;
  overlayPath: string;
  slateImagePath: string | null;
  controlPort: number;
  harborPort: number;
  speedPreset: string;
}

export interface LiquidsoapStatus {
  available: boolean;
  running: boolean;
  binaryPath: string | null;
  version: string | null;
  pid: number | null;
  controlPort: number;
  harborPort: number;
  scriptPath: string;
  telnetConnected: boolean;
  activeMedia: string;
  lastError: string | null;
  installHint: string;
}

function escapeLiqString(value: string): string {
  return value.replace(/\\/g, "/").replace(/"/g, '\\"').replace(/[\r\n\0]/g, "");
}

function sanitizeTelnetInput(value: string): string {
  return String(value || "").replace(/[\r\n\0\x01-\x1f]/g, " ").trim();
}

export class LiquidsoapController {
  private proc: ChildProcess | null = null;
  private binaryPath: string | null = null;
  private version: string | null = null;
  private scriptDir: string;
  private scriptPath: string;
  private lastScript = "";
  private logs: string[] = [];
  private onLog?: (msg: string) => void;
  private onClosed?: (code: number | null) => void;

  private status: LiquidsoapStatus = {
    available: false,
    running: false,
    binaryPath: null,
    version: null,
    pid: null,
    controlPort: 1234,
    harborPort: 8085,
    scriptPath: "",
    telnetConnected: false,
    activeMedia: "",
    lastError: null,
    installHint:
      process.platform === "win32"
        ? "Baixe o Liquidsoap oficial para Windows em github.com/savonet/liquidsoap/releases e adicione ao PATH."
        : "No Linux (Debian/Ubuntu), execute instalar_linux.sh ou instale via OPAM: opam install liquidsoap.",
  };

  constructor(dataDir: string, callbacks?: { onLog?: (msg: string) => void; onClosed?: (code: number | null) => void }) {
    this.scriptDir = path.join(dataDir, "liquidsoap");
    this.scriptPath = path.join(this.scriptDir, "fplayout.liq");
    this.status.scriptPath = this.scriptPath;
    this.onLog = callbacks?.onLog;
    this.onClosed = callbacks?.onClosed;
    try {
      fs.mkdirSync(this.scriptDir, { recursive: true });
    } catch {}
    this.detectLiquidsoap();
  }

  public detectLiquidsoap(): boolean {
    const candidates: string[] = [];
    if (process.env.LIQUIDSOAP_PATH && process.env.LIQUIDSOAP_PATH.trim()) {
      candidates.push(process.env.LIQUIDSOAP_PATH.trim());
    }
    candidates.push("liquidsoap");
    if (process.platform !== "win32") {
      candidates.push("/usr/bin/liquidsoap", "/usr/local/bin/liquidsoap");
      const home = os.homedir();
      if (home) {
        candidates.push(path.join(home, ".opam", "default", "bin", "liquidsoap"));
      }
    }

    for (const candidate of candidates) {
      try {
        const res = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 2500 });
        if (res.status === 0) {
          const raw = (res.stdout || res.stderr || "").trim();
          const line = raw.split(/\r?\n/)[0] || raw;
          this.binaryPath = candidate;
          this.version = line.replace(/^Liquidsoap\s+/i, "").trim() || line;
          this.status.available = true;
          this.status.binaryPath = candidate;
          this.status.version = this.version;
          return true;
        }
      } catch {
        // try next
      }
    }

    this.binaryPath = null;
    this.version = null;
    this.status.available = false;
    this.status.binaryPath = null;
    this.status.version = null;
    return false;
  }

  public isAvailable(): boolean {
    return this.status.available && Boolean(this.binaryPath);
  }

  public isRunning(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
  }

  public getScriptPath(): string {
    return this.scriptPath;
  }

  public getLogs(): string[] {
    return [...this.logs];
  }

  public getStatus(): LiquidsoapStatus {
    return {
      ...this.status,
      running: this.isRunning(),
    };
  }

  private pushLog(line: string) {
    const clean = String(line || "").trim();
    if (!clean) return;
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    this.logs.push(`[${ts}] [Liquidsoap] ${clean.slice(0, 300)}`);
    if (this.logs.length > 80) this.logs.shift();
    this.onLog?.(clean.slice(0, 260));
  }

  public generateScript(cfg: LiquidsoapConfig): string {
    const width = Math.max(320, Math.round(cfg.width));
    const height = Math.max(240, Math.round(cfg.height));
    const fps = Math.max(15, Math.min(60, Math.round(cfg.fps)));
    const bitrateKbps = Math.max(800, Math.min(25000, Math.round(cfg.bitrateKbps)));
    const audioKbps = Math.max(64, Math.min(320, Math.round(cfg.audioKbps)));
    const gop = Math.max(fps, Math.round(cfg.keyintSeconds * fps));
    const segments = Math.max(45, Math.round(cfg.hlsListSize || 70));
    const controlPort = Math.max(1024, Math.min(65535, Math.round(cfg.controlPort || 1234)));
    const harborPort = Math.max(1024, Math.min(65535, Math.round(cfg.harborPort || 8085)));
    const preset = ["ultrafast", "veryfast", "fast", "medium"].includes(cfg.speedPreset)
      ? cfg.speedPreset
      : "ultrafast";

    const hlsDir = escapeLiqString(cfg.hlsDir);
    const overlayPath = escapeLiqString(cfg.overlayPath);
    const playlistName = escapeLiqString(cfg.hlsPlaylistName || "stream_gen_1.m3u8");
    const slateLine =
      cfg.slateImagePath && fs.existsSync(cfg.slateImagePath)
        ? `slate = mksafe(single(id="offline_slate", "${escapeLiqString(cfg.slateImagePath)}"))`
        : `slate = mksafe(blank(id="offline_blank"))`;

    const script = `# =============================================================================
# FPlayOut Web TV — Controlador Central Liquidsoap (Gerado Automaticamente)
# Resolução: ${width}x${height} @ ${fps}fps | Vídeo: ${bitrateKbps}kbps | Áudio: ${audioKbps}kbps
# Buffer HLS direto: ${segments * 2}s (${segments} segmentos de 2s) | Delay forçado: 0s
# Overlay HTML queimado via RAM-disk: ${overlayPath}
# =============================================================================

settings.log.stdout := true
settings.log.level := 3

# Servidor Telnet local (127.0.0.1 apenas — segurança)
settings.server.telnet := true
settings.server.telnet.bind_addr := "127.0.0.1"
settings.server.telnet.port := ${controlPort}

# Parâmetros globais do relógio de vídeo e áudio
settings.frame.video.width := ${width}
settings.frame.video.height := ${height}
settings.frame.video.framerate := ${fps}
settings.frame.audio.samplerate := 48000
settings.frame.audio.channels := 2

# Fila principal controlada pelo painel FPlayOut via Telnet:
# playout_queue.push /caminho/do/arquivo.mp4
playout_queue = request.queue(id="playout_queue")

# Sinal de contingência ("Fora do Ar") — sem interrupções de clock
${slateLine}

# Ingestão auxiliar Harbor (opcional para OBS / live externa)
# harbor_live = input.harbor("live", port=${harborPort}, password="changeme")

# Switch contínuo: se a fila esvaziar ou falhar, cai imediatamente no slate
program = fallback(track_sensitive=false, [playout_queue, slate])

# Normalização automática de loudness (EBU R128 suave)
program = normalize(target=-16.0, window=0.25, gain_min=-12.0, gain_max=8.0, program)

# Sobreposição HTML / Vinhetas / Logo / ClassInd queimada diretamente no sinal
# (lida atomicamente do arquivo PNG em RAM atualizado pelo compositor Chromium)
overlay_file = ref("${overlayPath}")
if file.exists(!overlay_file) then
  program = video.add_image(
    id="html_overlay",
    x=0,
    y=0,
    width=${width},
    height=${height},
    file=overlay_file(),
    program
  )
end

# Comandos Telnet customizados para integração com o FPlayOut
server.register(
  namespace="fplayout",
  description="Limpa fila e pula para a próxima mídia ou Fora do Ar",
  "clear",
  fun (_) -> begin
    playout_queue.flush_and_skip()
    "OK: fila limpa e skip executado"
  end
)

server.register(
  namespace="fplayout",
  description="Corte imediato para o slate Fora do Ar",
  "offline",
  fun (_) -> begin
    playout_queue.flush_and_skip()
    "OK: corte para Fora do Ar"
  end
)

server.register(
  namespace="fplayout",
  description="Atualiza caminho do overlay HTML em RAM",
  usage="overlay_path <caminho>",
  "overlay_path",
  fun (p) -> begin
    overlay_file := p
    "OK: overlay_path atualizado para #{p}"
  end
)

server.register(
  namespace="fplayout",
  description="Status básico do controlador Liquidsoap",
  "status",
  fun (_) -> "OK: running=${width}x${height}@${fps}fps"
)

# Saída HLS contínua (MPEG-TS / H.264 / AAC) sem #EXT-X-START e com buffer longo
hls_encoder = %ffmpeg(
  format="mpegts",
  %video(
    codec="libx264",
    width=${width},
    height=${height},
    pixel_format="yuv420p",
    preset="${preset}",
    tune="zerolatency",
    b="${bitrateKbps}k",
    maxrate="${Math.round(bitrateKbps * 1.15)}k",
    bufsize="${Math.round(bitrateKbps * 2)}k",
    g=${gop},
    keyint_min=${gop},
    sc_threshold=0
  ),
  %audio(
    codec="aac",
    samplerate=48000,
    channels=2,
    b="${audioKbps}k"
  )
)

output.file.hls(
  id="fplayout_hls",
  playlist="${playlistName}",
  segment_duration=2.0,
  segments=${segments},
  segments_overhead=12,
  persist_at="${hlsDir}/liquidsoap_hls.state",
  [("main", hls_encoder)],
  "${hlsDir}",
  mksafe(program)
)
`;

    this.lastScript = script;
    try {
      fs.mkdirSync(this.scriptDir, { recursive: true });
      fs.writeFileSync(this.scriptPath, script, "utf8");
    } catch (err: any) {
      this.status.lastError = `Erro ao salvar fplayout.liq: ${err?.message || err}`;
    }
    return script;
  }

  public getScript(cfg?: LiquidsoapConfig): string {
    if (cfg) {
      return this.generateScript(cfg);
    }
    if (this.lastScript) return this.lastScript;
    try {
      if (fs.existsSync(this.scriptPath)) {
        this.lastScript = fs.readFileSync(this.scriptPath, "utf8");
        return this.lastScript;
      }
    } catch {}
    return "";
  }

  public start(cfg: LiquidsoapConfig): boolean {
    this.status.controlPort = Math.max(1024, Math.min(65535, Math.round(cfg.controlPort || 1234)));
    this.status.harborPort = Math.max(1024, Math.min(65535, Math.round(cfg.harborPort || 8085)));
    this.generateScript(cfg);

    if (!this.isAvailable() || !this.binaryPath) {
      this.status.lastError = "Liquidsoap não está instalado neste sistema.";
      return false;
    }

    this.stop();
    try {
      const proc = spawn(this.binaryPath, [this.scriptPath], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.proc = proc;
      this.status.running = true;
      this.status.pid = proc.pid || null;
      this.status.lastError = null;
      this.pushLog(`Iniciado (${this.version || "Liquidsoap"}) — Telnet 127.0.0.1:${this.status.controlPort}`);

      proc.stdout?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8").trim();
        if (text) {
          for (const line of text.split(/\r?\n/).slice(-4)) {
            this.pushLog(line);
          }
        }
      });

      proc.stderr?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8").trim();
        if (text) {
          const lastLine = text.split(/\r?\n/).slice(-1)[0] || text;
          if (/error|fatal|exception/i.test(lastLine)) {
            this.status.lastError = lastLine.slice(0, 220);
          }
          this.pushLog(lastLine);
        }
      });

      proc.on("close", (code) => {
        if (this.proc === proc) {
          this.proc = null;
          this.status.running = false;
          this.status.pid = null;
          this.status.telnetConnected = false;
          this.pushLog(`Processo encerrado (code=${code})`);
          this.onClosed?.(code);
        }
      });

      return true;
    } catch (err: any) {
      this.status.lastError = err?.message || "Falha ao iniciar Liquidsoap.";
      this.pushLog(`ERRO: ${this.status.lastError}`);
      return false;
    }
  }

  public stop(): void {
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        proc.kill("SIGTERM");
      } catch {}
    }
    this.status.running = false;
    this.status.pid = null;
    this.status.telnetConnected = false;
  }

  public reload(cfg: LiquidsoapConfig): boolean {
    this.detectLiquidsoap();
    return this.start(cfg);
  }

  public sendTelnetCommand(command: string): Promise<string> {
    const safeCmd = sanitizeTelnetInput(command);
    if (!safeCmd) return Promise.resolve("");

    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port: this.status.controlPort });
      let output = "";
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        try {
          socket.destroy();
        } catch {}
        if (err) {
          this.status.telnetConnected = false;
          reject(err);
        } else {
          this.status.telnetConnected = true;
          resolve(output.trim());
        }
      };

      socket.setTimeout(2500, () => finish(new Error("Timeout na conexão Telnet com Liquidsoap.")));
      socket.on("error", (err) => finish(err));
      socket.on("connect", () => {
        socket.write(`${safeCmd}\nquit\n`);
      });
      socket.on("data", (chunk) => {
        output += chunk.toString("utf8");
      });
      socket.on("end", () => finish());
    });
  }

  public async pushMedia(filePath: string, title?: string): Promise<boolean> {
    if (!this.isRunning()) return false;
    const safePath = sanitizeTelnetInput(filePath);
    if (!safePath) return false;
    try {
      await this.sendTelnetCommand("fplayout.clear");
      const res = await this.sendTelnetCommand(`playout_queue.push ${safePath}`);
      this.status.activeMedia = title || path.basename(safePath);
      this.pushLog(`Mídia enviada via Telnet: ${this.status.activeMedia} (${res.slice(0, 60)})`);
      return true;
    } catch (err: any) {
      this.status.lastError = err?.message || "Falha ao enviar mídia ao Liquidsoap.";
      return false;
    }
  }

  public async skip(): Promise<boolean> {
    if (!this.isRunning()) return false;
    try {
      await this.sendTelnetCommand("playout_queue.skip");
      return true;
    } catch {
      return false;
    }
  }

  public async clearQueue(): Promise<boolean> {
    if (!this.isRunning()) return false;
    try {
      await this.sendTelnetCommand("fplayout.clear");
      this.status.activeMedia = "";
      return true;
    } catch {
      return false;
    }
  }

  public async setOffline(): Promise<boolean> {
    if (!this.isRunning()) return false;
    try {
      await this.sendTelnetCommand("fplayout.offline");
      this.status.activeMedia = "Fora do Ar";
      return true;
    } catch {
      return false;
    }
  }
}
