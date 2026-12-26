/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import path from "path";
import readline from "readline";
import { spawn, spawnSync, ChildProcess } from "child_process";

export interface PythonPlayoutStatus {
  available: boolean;
  running: boolean;
  pythonBinary: string | null;
  pythonVersion: string | null;
  masterRunning: boolean;
  masterPid: number | null;
  fps: string;
  bitrate: string;
  speed: string;
  feederMode: "slate" | "copy" | "transcode" | "obs";
  feederRestarts: number;
  overlayUpdates: number;
  bytesPushed: number;
  activeTitle: string;
  activeSourceKey: string;
  lastError: string | null;
}

export interface PythonMasterConfig {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  audioKbps: number;
  keyintSeconds: number;
  hlsListSize: number;
  hlsPlaylistPath: string;
  hlsSegmentPattern: string;
  encoderPreInputArgs: string[];
  encoderArgs: string[];
  encoderPostFilterSuffix: string;
  codecName: string;
  useOverlayPipe: boolean;
  overlayPath: string;
  overlayWidth: number;
  overlayHeight: number;
  slateImagePath: string | null;
  cacheDir: string;
}

export interface PythonMediaCommand {
  sourceKey: string;
  title: string;
  input: string;
  isLocal: boolean;
  seekSeconds: number;
  audioPreferredIndex: number;
  hasAudio: boolean;
  audioUnknown?: boolean;
  burnSubtitleFilter?: string;
  aspectChainParts: string[];
}

export class PythonPlayoutController {
  private proc: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private scriptPath: string;
  private pythonBin: string | null = null;
  private pythonVersion: string | null = null;
  private logs: string[] = [];
  private configureSentAt = 0;

  private status: PythonPlayoutStatus = {
    available: false,
    running: false,
    pythonBinary: null,
    pythonVersion: null,
    masterRunning: false,
    masterPid: null,
    fps: "0",
    bitrate: "0kbits/s",
    speed: "0x",
    feederMode: "slate",
    feederRestarts: 0,
    overlayUpdates: 0,
    bytesPushed: 0,
    activeTitle: "Fora do Ar",
    activeSourceKey: "",
    lastError: null,
  };

  private onEof?: (sourceKey: string, code: number | null) => void;
  private onMasterClosed?: (code: number | null, stderr: string) => void;
  private onLog?: (msg: string) => void;

  constructor(callbacks?: {
    onEof?: (sourceKey: string, code: number | null) => void;
    onMasterClosed?: (code: number | null, stderr: string) => void;
    onLog?: (msg: string) => void;
  }) {
    this.scriptPath = path.join(process.cwd(), "server", "scripts", "python_playout_daemon.py");
    this.onEof = callbacks?.onEof;
    this.onMasterClosed = callbacks?.onMasterClosed;
    this.onLog = callbacks?.onLog;
    this.detectPython();
  }

  public detectPython(): boolean {
    const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
    for (const bin of candidates) {
      try {
        const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 2500 });
        if (res.status === 0) {
          const raw = (res.stdout || res.stderr || "").trim();
          const ver = raw.replace(/^Python\s+/i, "") || raw;
          this.pythonBin = bin;
          this.pythonVersion = ver;
          this.status.pythonBinary = bin;
          this.status.pythonVersion = ver;
          this.status.available = fs.existsSync(this.scriptPath);
          return this.status.available;
        }
      } catch {
        // try next
      }
    }
    this.status.available = false;
    return false;
  }

  public isAvailable(): boolean {
    return this.status.available && Boolean(this.pythonBin);
  }

  public isRunning(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
  }

  public isActiveOrStarting(): boolean {
    if (this.status.masterRunning) return true;
    if (this.isRunning() && this.configureSentAt > 0 && Date.now() - this.configureSentAt < 6000) {
      return true;
    }
    return false;
  }

  public getStatus(): PythonPlayoutStatus {
    return { ...this.status, running: this.isRunning() };
  }

  public getLogs(): string[] {
    return [...this.logs];
  }

  private pushLog(line: string) {
    const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    const formatted = `[${ts}] [Python] ${line}`;
    this.logs.push(formatted);
    if (this.logs.length > 60) this.logs.shift();
    this.onLog?.(line);
  }

  private ensureSpawned(): boolean {
    if (this.isRunning()) return true;
    if (!this.isAvailable() || !this.pythonBin) return false;

    try {
      const proc = spawn(this.pythonBin, ["-u", this.scriptPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.proc = proc;
      this.status.running = true;

      proc.stdin?.on("error", () => {});

      const rl = readline.createInterface({ input: proc.stdout! });
      this.rl = rl;
      rl.on("line", (line) => {
        if (!line.trim()) return;
        try {
          const evt = JSON.parse(line);
          this.handleEvent(evt);
        } catch {
          // ignore non-json noise
        }
      });

      proc.stderr?.on("data", (chunk: Buffer) => {
        const msg = chunk.toString("utf8").trim();
        if (msg) {
          this.status.lastError = msg.slice(0, 220);
          this.pushLog(`STDERR: ${msg.slice(0, 200)}`);
        }
      });

      proc.on("close", (code) => {
        if (this.proc === proc) {
          this.proc = null;
          this.status.running = false;
          this.status.masterRunning = false;
          this.status.masterPid = null;
          this.pushLog(`Daemon encerrado (code=${code})`);
        }
      });

      return true;
    } catch (err: any) {
      this.status.lastError = err?.message || "Falha ao iniciar daemon Python.";
      return false;
    }
  }

  private handleEvent(evt: any) {
    if (!evt || typeof evt !== "object") return;
    switch (evt.type) {
      case "ready":
        this.pushLog(`Daemon pronto (Python ${evt.pythonVersion || this.pythonVersion || "3"})`);
        break;
      case "started":
        this.status.masterRunning = true;
        this.status.masterPid = evt.pid || null;
        this.status.lastError = null;
        break;
      case "status":
        this.status.fps = String(evt.fps ?? this.status.fps);
        this.status.bitrate = String(evt.bitrate ?? this.status.bitrate);
        this.status.speed = String(evt.speed ?? this.status.speed);
        this.status.feederMode = evt.feederMode || this.status.feederMode;
        this.status.feederRestarts = Number(evt.feederRestarts ?? this.status.feederRestarts);
        this.status.overlayUpdates = Number(evt.overlayUpdates ?? this.status.overlayUpdates);
        this.status.bytesPushed = Number(evt.bytesPushed ?? this.status.bytesPushed);
        this.status.masterRunning = Boolean(evt.masterRunning);
        this.status.masterPid = evt.masterPid ?? null;
        this.status.activeTitle = String(evt.activeTitle ?? this.status.activeTitle);
        this.status.activeSourceKey = String(evt.activeSourceKey ?? this.status.activeSourceKey);
        if (evt.lastError !== undefined) this.status.lastError = evt.lastError;
        break;
      case "log":
        if (evt.message) this.pushLog(String(evt.message));
        break;
      case "error":
        this.status.lastError = String(evt.message || "Erro no daemon Python").slice(0, 220);
        this.pushLog(`ERRO: ${this.status.lastError}`);
        break;
      case "eof":
        this.onEof?.(String(evt.sourceKey || ""), typeof evt.code === "number" ? evt.code : null);
        break;
      case "master_closed":
        this.status.masterRunning = false;
        this.status.masterPid = null;
        this.onMasterClosed?.(
          typeof evt.code === "number" ? evt.code : null,
          String(evt.stderr || "")
        );
        break;
    }
  }

  private send(payload: Record<string, any>): boolean {
    if (!this.ensureSpawned() || !this.proc?.stdin || this.proc.stdin.destroyed) return false;
    try {
      this.proc.stdin.write(JSON.stringify(payload) + "\n");
      return true;
    } catch {
      return false;
    }
  }

  public configureAndStart(cfg: PythonMasterConfig): boolean {
    this.configureSentAt = Date.now();
    return this.send({ cmd: "configure", ...cfg });
  }

  public playMedia(media: PythonMediaCommand): boolean {
    return this.send({ cmd: "play_media", ...media });
  }

  public preloadNext(media: PythonMediaCommand): boolean {
    return this.send({ cmd: "preload_next", ...media });
  }

  public clearPreload(): boolean {
    return this.send({ cmd: "clear_preload" });
  }

  public setOffline(): boolean {
    return this.send({ cmd: "set_offline" });
  }

  public setOverlayPath(overlayPath: string, width: number, height: number): boolean {
    if (!this.isRunning()) return false;
    return this.send({ cmd: "set_overlay_path", overlayPath, overlayWidth: width, overlayHeight: height });
  }

  public stop(): void {
    const proc = this.proc;
    this.proc = null;
    if (this.rl) {
      try {
        this.rl.close();
      } catch {}
      this.rl = null;
    }
    if (proc) {
      try {
        proc.stdin?.write(JSON.stringify({ cmd: "stop" }) + "\n");
      } catch {}
      try {
        proc.kill("SIGKILL");
      } catch {}
    }
    this.configureSentAt = 0;
    this.status.running = false;
    this.status.masterRunning = false;
    this.status.masterPid = null;
  }
}
