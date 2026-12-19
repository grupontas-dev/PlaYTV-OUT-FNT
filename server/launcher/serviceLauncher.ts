/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import fs from "fs";
import path from "path";
import { spawn, spawnSync, type ChildProcess } from "child_process";
import type { PlayoutDatabase } from "../../src/serverDb.js";

export type LauncherServiceId =
  | "ffmpeg_live"
  | "worker"
  | "video_analyzer"
  | "chapter_detector"
  | "vlc_player"
  | "vlc_sync";

export interface ServiceDefinition {
  id: LauncherServiceId;
  name: string;
  description: string;
  commandLabel: string;
  scriptFile?: string;
  kind: "builtin_ffmpeg" | "node" | "python" | "tsx";
  supportsAutoLaunch: boolean;
  requiresArg?: boolean;
  argPlaceholder?: string;
}

export interface ServiceRuntimeStatus {
  id: LauncherServiceId;
  name: string;
  description: string;
  commandLabel: string;
  running: boolean;
  pid: number | null;
  startedAt: number | null;
  exitCode: number | null;
  lastError: string | null;
  autoLaunch: boolean;
  available: boolean;
  unavailableReason?: string;
  supportsExternalCmd: boolean;
  requiresArg?: boolean;
  argPlaceholder?: string;
  logs: string[];
}

export interface ServiceLauncherDeps {
  app: express.Express;
  db: PlayoutDatabase;
  broadcastControl: {
    isBroadcastActive: () => boolean;
    getBroadcastPid: () => number | null;
    startBroadcast: () => void;
    stopBroadcast: () => void;
    restartBroadcast: () => void;
    getRecentLogs: () => string[];
  };
}

interface ManagedProcess {
  proc: ChildProcess | null;
  pid: number | null;
  startedAt: number | null;
  exitCode: number | null;
  lastError: string | null;
  logs: string[];
  stoppedManually: boolean;
}

const SERVICE_DEFS: ServiceDefinition[] = [
  {
    id: "ffmpeg_live",
    name: "FFmpeg Ao Vivo (Encoder + Overlays)",
    description: "Codificador principal que junta mídia/imagem Fora do Ar + overlays HTML e transmite em HLS (.m3u8).",
    commandLabel: "FFmpeg Live Pipeline",
    kind: "builtin_ffmpeg",
    supportsAutoLaunch: true,
  },
  {
    id: "worker",
    name: "Analisador & Sync (Worker)",
    description: "Processo contínuo de análise de metadados, cache e sincronização de grade em segundo plano.",
    commandLabel: "data_worker.ts / dist/data_worker.cjs",
    scriptFile: "data_worker.ts",
    kind: "tsx",
    supportsAutoLaunch: true,
  },
  {
    id: "video_analyzer",
    name: "Analisador de Vídeo (Python)",
    description: "Executa analyze_video.py via FFprobe para detectar duração, capítulos, abertura e encerramento.",
    commandLabel: "python analyze_video.py <arquivo>",
    scriptFile: "analyze_video.py",
    kind: "python",
    supportsAutoLaunch: false,
    requiresArg: true,
    argPlaceholder: "Caminho do vídeo (opcional: deixa pronto em espera)",
  },
  {
    id: "chapter_detector",
    name: "Detector de Cenas/Capítulos (Python)",
    description: "Executa detect_chapters.py (PySceneDetect) para mapear cortes comerciais automáticos.",
    commandLabel: "python detect_chapters.py <arquivo>",
    scriptFile: "detect_chapters.py",
    kind: "python",
    supportsAutoLaunch: false,
    requiresArg: true,
    argPlaceholder: "Caminho do vídeo para detectar cenas",
  },
  {
    id: "vlc_player",
    name: "Player VLC Nativo (Python)",
    description: "Abre o reprodutor nativo vlc_player.py sincronizado ao vivo com o servidor FPlayout.",
    commandLabel: "python vlc_player.py",
    scriptFile: "vlc_player.py",
    kind: "python",
    supportsAutoLaunch: true,
  },
  {
    id: "vlc_sync",
    name: "Daemon VLC Sync (HTTP)",
    description: "Executa vlc-sync.js para comandar remotamente uma instância do VLC Media Player via HTTP.",
    commandLabel: "node vlc-sync.js",
    scriptFile: "vlc-sync.js",
    kind: "node",
    supportsAutoLaunch: true,
  },
];

function detectPythonBinary(): string | null {
  const candidates = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
  for (const bin of candidates) {
    try {
      const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 2500 });
      if (res.status === 0) return bin;
    } catch {}
  }
  return null;
}

function detectFfmpegAvailable(): boolean {
  try {
    const res = spawnSync("ffmpeg", ["-version"], { encoding: "utf8", timeout: 2500 });
    return res.status === 0;
  } catch {
    return false;
  }
}

export class ServiceLauncher {
  private readonly deps: ServiceLauncherDeps;
  private readonly managed = new Map<LauncherServiceId, ManagedProcess>();
  private readonly pythonBin: string | null;
  private readonly ffmpegOk: boolean;

  constructor(deps: ServiceLauncherDeps) {
    this.deps = deps;
    this.pythonBin = detectPythonBinary();
    this.ffmpegOk = detectFfmpegAvailable();

    for (const def of SERVICE_DEFS) {
      this.managed.set(def.id, {
        proc: null,
        pid: null,
        startedAt: null,
        exitCode: null,
        lastError: null,
        logs: [],
        stoppedManually: false,
      });
    }
  }

  public init() {
    this.registerRoutes();
    this.autoStartConfiguredServices();
    process.on("exit", () => this.shutdown());
  }

  public shutdown() {
    for (const [id, entry] of this.managed.entries()) {
      if (id === "ffmpeg_live") continue;
      if (entry.proc) {
        try {
          entry.proc.kill("SIGTERM");
        } catch {}
        entry.proc = null;
      }
    }
  }

  private getAutoLaunchMap(): Record<string, boolean> {
    const cfg = this.deps.db.getConfig();
    return {
      ffmpeg_live: true,
      worker: false,
      vlc_player: false,
      vlc_sync: false,
      ...(cfg.autoLaunchServices || {}),
    };
  }

  private setAutoLaunchFlag(id: LauncherServiceId, enabled: boolean) {
    const current = this.getAutoLaunchMap();
    current[id] = Boolean(enabled);
    this.deps.db.updateConfig({ autoLaunchServices: current });
  }

  private pushLog(id: LauncherServiceId, line: string) {
    const entry = this.managed.get(id);
    if (!entry) return;
    const clean = line.trim();
    if (!clean) return;
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    entry.logs.push(`[${ts}] ${clean.slice(0, 400)}`);
    if (entry.logs.length > 80) entry.logs.shift();
  }

  private checkAvailability(def: ServiceDefinition): { available: boolean; reason?: string } {
    const cwd = process.cwd();
    if (def.kind === "builtin_ffmpeg") {
      return this.ffmpegOk ? { available: true } : { available: false, reason: "FFmpeg não encontrado no PATH" };
    }
    if (def.id === "worker") {
      const hasProd = fs.existsSync(path.join(cwd, "dist", "data_worker.cjs"));
      const hasDev = fs.existsSync(path.join(cwd, "data_worker.ts"));
      return hasProd || hasDev ? { available: true } : { available: false, reason: "Arquivo data_worker não encontrado" };
    }
    if (def.scriptFile && !fs.existsSync(path.join(cwd, def.scriptFile))) {
      return { available: false, reason: `Arquivo ${def.scriptFile} ausente` };
    }
    if (def.kind === "python" && !this.pythonBin) {
      return { available: false, reason: "Python não encontrado no sistema" };
    }
    return { available: true };
  }

  private resolveCommand(def: ServiceDefinition, targetArg?: string): { bin: string; args: string[] } | null {
    const cwd = process.cwd();
    const safeArg =
      targetArg && typeof targetArg === "string" && targetArg.trim().length > 0 && targetArg.trim().length < 512
        ? targetArg.trim()
        : null;

    if (def.id === "worker") {
      const prodPath = path.join(cwd, "dist", "data_worker.cjs");
      if (fs.existsSync(prodPath)) {
        return { bin: process.execPath, args: [prodPath] };
      }
      const tsxBin = path.join(
        cwd,
        "node_modules",
        ".bin",
        process.platform === "win32" ? "tsx.cmd" : "tsx"
      );
      if (fs.existsSync(tsxBin)) {
        return { bin: tsxBin, args: [path.join(cwd, "data_worker.ts")] };
      }
      return { bin: process.platform === "win32" ? "npx.cmd" : "npx", args: ["tsx", "data_worker.ts"] };
    }

    if (def.id === "vlc_sync") {
      return { bin: process.execPath, args: [path.join(cwd, "vlc-sync.js")] };
    }

    if (def.kind === "python" && def.scriptFile) {
      if (!this.pythonBin) return null;
      const scriptPath = path.join(cwd, def.scriptFile);
      const args = [scriptPath];
      if (safeArg) {
        if (!fs.existsSync(safeArg) && !/^https?:\/\//i.test(safeArg)) {
          throw new Error("Caminho de vídeo informado não existe no servidor.");
        }
        args.push(safeArg);
      }
      return { bin: this.pythonBin, args };
    }

    return null;
  }

  private autoStartConfiguredServices() {
    const autoMap = this.getAutoLaunchMap();
    for (const def of SERVICE_DEFS) {
      if (!def.supportsAutoLaunch || !autoMap[def.id]) continue;
      if (def.id === "ffmpeg_live") {
        // BroadcastEngine auto-starts itself on boot; keep auto-start enforced
        continue;
      }
      const avail = this.checkAvailability(def);
      if (!avail.available) continue;
      setTimeout(() => {
        try {
          this.startService(def.id, { openExternalCmd: false });
        } catch (err: any) {
          this.pushLog(def.id, `Erro no auto-início: ${err?.message || err}`);
        }
      }, 2500);
    }
  }

  public startService(
    id: LauncherServiceId,
    options: { openExternalCmd?: boolean; targetArg?: string } = {}
  ): { ok: boolean; message: string; pid?: number | null } {
    const def = SERVICE_DEFS.find((d) => d.id === id);
    if (!def) {
      return { ok: false, message: "Serviço inválido." };
    }

    if (id === "ffmpeg_live") {
      if (options.openExternalCmd && process.platform === "win32") {
        const batPath = path.join(process.cwd(), "iniciar_playout.bat");
        if (fs.existsSync(batPath)) {
          spawn("cmd.exe", ["/c", "start", "FPlayout FFmpeg", batPath], {
            detached: true,
            stdio: "ignore",
          }).unref();
          return { ok: true, message: "Console externo do FPlayout/FFmpeg aberto." };
        }
      }
      this.deps.broadcastControl.restartBroadcast();
      this.pushLog(id, "Transmissão FFmpeg Ao Vivo iniciada/reiniciada.");
      return {
        ok: true,
        message: "Transmissão FFmpeg Ao Vivo iniciada com sucesso.",
        pid: this.deps.broadcastControl.getBroadcastPid(),
      };
    }

    const avail = this.checkAvailability(def);
    if (!avail.available) {
      return { ok: false, message: avail.reason || "Serviço indisponível." };
    }

    if (def.requiresArg && !options.targetArg && !options.openExternalCmd) {
      return {
        ok: false,
        message: "Informe o caminho do arquivo de vídeo antes de executar este script Python.",
      };
    }

    const entry = this.managed.get(id)!;
    if (entry.proc && !entry.proc.killed && !options.openExternalCmd) {
      return { ok: true, message: `${def.name} já está em execução.`, pid: entry.pid };
    }

    let resolved: { bin: string; args: string[] } | null = null;
    try {
      resolved = this.resolveCommand(def, options.targetArg);
    } catch (err: any) {
      return { ok: false, message: err?.message || "Argumento inválido." };
    }
    if (!resolved) {
      return { ok: false, message: "Não foi possível resolver o comando executável." };
    }

    if (options.openExternalCmd && process.platform === "win32") {
      // Safe Windows CMD launch without shell string interpolation
      const cmdArgs = ["/c", "start", `FPlayout - ${def.name}`, "cmd.exe", "/k", resolved.bin, ...resolved.args];
      const child = spawn("cmd.exe", cmdArgs, {
        cwd: process.cwd(),
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      this.pushLog(id, `CMD externo aberto: ${path.basename(resolved.bin)} ${resolved.args.join(" ")}`);
      return { ok: true, message: `Janela CMD de ${def.name} aberta.` };
    }

    this.stopService(id);
    entry.stoppedManually = false;
    entry.lastError = null;
    entry.exitCode = null;
    entry.startedAt = Date.now();
    this.pushLog(id, `Iniciando ${def.commandLabel}...`);

    try {
      const child = spawn(resolved.bin, resolved.args, {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      entry.proc = child;
      entry.pid = child.pid || null;

      child.stdout?.on("data", (buf: Buffer) => {
        for (const line of buf.toString("utf8").split(/\r?\n/)) {
          if (line.trim()) this.pushLog(id, line);
        }
      });

      child.stderr?.on("data", (buf: Buffer) => {
        const txt = buf.toString("utf8");
        for (const line of txt.split(/\r?\n/)) {
          const clean = line.trim();
          if (clean) {
            this.pushLog(id, `[stderr] ${clean}`);
            if (/error|exception|traceback|not found|failed/i.test(clean)) {
              entry.lastError = clean.slice(0, 200);
            }
          }
        }
      });

      child.on("error", (err) => {
        entry.lastError = err.message;
        this.pushLog(id, `Erro ao executar: ${err.message}`);
        if (entry.proc === child) {
          entry.proc = null;
          entry.pid = null;
        }
      });

      child.on("close", (code) => {
        entry.exitCode = code;
        this.pushLog(id, `Processo encerrado (código ${code ?? "desconhecido"}).`);
        if (entry.proc === child) {
          entry.proc = null;
          entry.pid = null;
        }
      });

      return {
        ok: true,
        message: `${def.name} iniciado (PID ${child.pid || "?"}).`,
        pid: child.pid || null,
      };
    } catch (err: any) {
      entry.lastError = err?.message || "Falha ao iniciar processo.";
      return { ok: false, message: entry.lastError };
    }
  }

  public stopService(id: LauncherServiceId): { ok: boolean; message: string } {
    if (id === "ffmpeg_live") {
      this.deps.broadcastControl.stopBroadcast();
      this.pushLog(id, "Transmissão FFmpeg Ao Vivo pausada.");
      return { ok: true, message: "Transmissão FFmpeg pausada." };
    }

    const entry = this.managed.get(id);
    if (!entry) return { ok: false, message: "Serviço inválido." };
    entry.stoppedManually = true;
    if (entry.proc) {
      try {
        entry.proc.kill("SIGTERM");
        const ref = entry.proc;
        const timer = setTimeout(() => {
          try {
            if (!ref.killed) ref.kill("SIGKILL");
          } catch {}
        }, 1200);
        timer.unref?.();
      } catch {}
      entry.proc = null;
      entry.pid = null;
      this.pushLog(id, "Processo interrompido manualmente.");
      return { ok: true, message: "Serviço encerrado." };
    }
    return { ok: true, message: "Serviço já estava parado." };
  }

  public getStatuses(): ServiceRuntimeStatus[] {
    const autoMap = this.getAutoLaunchMap();
    return SERVICE_DEFS.map((def) => {
      const entry = this.managed.get(def.id)!;
      const avail = this.checkAvailability(def);
      const isFfmpeg = def.id === "ffmpeg_live";
      const running = isFfmpeg
        ? this.deps.broadcastControl.isBroadcastActive()
        : Boolean(entry.proc && !entry.proc.killed);

      return {
        id: def.id,
        name: def.name,
        description: def.description,
        commandLabel: def.commandLabel,
        running,
        pid: isFfmpeg ? this.deps.broadcastControl.getBroadcastPid() : entry.pid,
        startedAt: entry.startedAt,
        exitCode: entry.exitCode,
        lastError: entry.lastError,
        autoLaunch: Boolean(autoMap[def.id]),
        available: avail.available,
        unavailableReason: avail.reason,
        supportsExternalCmd: process.platform === "win32",
        requiresArg: def.requiresArg,
        argPlaceholder: def.argPlaceholder,
        logs: isFfmpeg
          ? [...this.deps.broadcastControl.getRecentLogs(), ...entry.logs].slice(-60)
          : [...entry.logs].slice(-60),
      };
    });
  }

  private registerRoutes() {
    const app = this.deps.app;

    app.get("/api/launcher/status", (_req, res) => {
      res.json({
        platform: process.platform,
        pythonBinary: this.pythonBin,
        ffmpegAvailable: this.ffmpegOk,
        services: this.getStatuses(),
      });
    });

    app.post("/api/launcher/start", (req, res) => {
      const { id, openExternalCmd, targetArg } = req.body || {};
      const result = this.startService(id as LauncherServiceId, {
        openExternalCmd: Boolean(openExternalCmd),
        targetArg: typeof targetArg === "string" ? targetArg : undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    });

    app.post("/api/launcher/stop", (req, res) => {
      const { id } = req.body || {};
      const result = this.stopService(id as LauncherServiceId);
      res.status(result.ok ? 200 : 400).json(result);
    });

    app.post("/api/launcher/restart", (req, res) => {
      const { id, targetArg } = req.body || {};
      this.stopService(id as LauncherServiceId);
      const result = this.startService(id as LauncherServiceId, {
        openExternalCmd: false,
        targetArg: typeof targetArg === "string" ? targetArg : undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    });

    app.post("/api/launcher/auto-launch", (req, res) => {
      const { id, enabled } = req.body || {};
      const valid = SERVICE_DEFS.find((d) => d.id === id && d.supportsAutoLaunch);
      if (!valid) {
        res.status(400).json({ error: "Este serviço não suporta inicialização automática." });
        return;
      }
      this.setAutoLaunchFlag(id as LauncherServiceId, Boolean(enabled));
      res.json({ success: true, id, enabled: Boolean(enabled), autoLaunch: this.getAutoLaunchMap() });
    });

    app.post("/api/launcher/start-all", (_req, res) => {
      const results: Record<string, { ok: boolean; message: string }> = {};
      for (const def of SERVICE_DEFS) {
        if (!def.supportsAutoLaunch) continue;
        const avail = this.checkAvailability(def);
        if (!avail.available) {
          results[def.id] = { ok: false, message: avail.reason || "Indisponível" };
          continue;
        }
        results[def.id] = this.startService(def.id, { openExternalCmd: false });
      }
      res.json({ success: true, results, services: this.getStatuses() });
    });

    app.post("/api/launcher/stop-all", (_req, res) => {
      for (const def of SERVICE_DEFS) {
        if (def.id === "ffmpeg_live") continue;
        this.stopService(def.id);
      }
      res.json({ success: true, services: this.getStatuses() });
    });
  }
}
