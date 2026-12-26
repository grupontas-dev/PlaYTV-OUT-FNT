/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import os from "os";
import path from "path";
import net from "net";
import crypto from "crypto";
import { spawn, execSync, ChildProcess } from "child_process";
import WebSocket from "ws";

// Valid 1x1 fully transparent RGBA PNG fallback so FFmpeg image2pipe never stalls
const TRANSPARENT_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

export interface CompositorStatus {
  available: boolean;
  active: boolean;
  mode: "chromium" | "fallback";
  captureMode?: "screencast" | "screenshot";
  browserPath: string | null;
  width: number;
  height: number;
  targetFps: number;
  actualFps: number;
  frameBytes: number;
  lastError: string | null;
}

export function findBrowserExecutable(): { path: string; isHeadlessShell: boolean } | null {
  const envPath = process.env.CHROME_PATH || process.env.PLAYWRIGHT_EXECUTABLE_PATH || process.env.BROWSER_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return { path: envPath, isHeadlessShell: envPath.toLowerCase().includes("headless-shell") };
  }

  const candidates: string[] = [];

  if (process.platform === "win32") {
    const pf = process.env.PROGRAMFILES || "C:\\Program Files";
    const pf86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localApp = process.env.LOCALAPPDATA || "";
    candidates.push(
      path.join(pf, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(localApp, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(pf, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
      path.join(pf86, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
    );
  } else {
    candidates.push(
      "/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/microsoft-edge"
    );
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      return { path: p, isHeadlessShell: p.toLowerCase().includes("headless-shell") };
    }
  }

  // Dynamic fallback scan on Linux /ms-playwright
  if (process.platform !== "win32" && fs.existsSync("/ms-playwright")) {
    try {
      const found = execSync(
        "find /ms-playwright -maxdepth 4 -type f \\( -name 'chrome-headless-shell' -o -name 'chrome' \\) 2>/dev/null | head -n 1",
        { encoding: "utf8", timeout: 3000 }
      ).trim();
      if (found && fs.existsSync(found)) {
        return { path: found, isHeadlessShell: found.toLowerCase().includes("headless-shell") };
      }
    } catch {}
  }

  // PATH lookup via which/where
  try {
    const cmd = process.platform === "win32"
      ? "where chrome msedge 2>nul"
      : "which chromium chromium-browser google-chrome microsoft-edge 2>/dev/null";
    const lines = execSync(cmd, { encoding: "utf8", timeout: 2000 })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (fs.existsSync(line)) {
        return { path: line, isHeadlessShell: line.toLowerCase().includes("headless-shell") };
      }
    }
  } catch {}

  return null;
}

export function resolveOverlayRamPath(): string {
  if (process.platform === "linux" && fs.existsSync("/dev/shm")) {
    try {
      fs.accessSync("/dev/shm", fs.constants.W_OK);
      return "/dev/shm/fplayout_overlay.png";
    } catch {
      // fall through to tmpdir
    }
  }
  return path.join(os.tmpdir(), "fplayout_overlay.png");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error("Não foi possível alocar porta para o compositor HTML.")));
      }
    });
  });
}

/**
 * Renders the live HTML/CSS/JS/Banner/Ticker/Alert/Lottie overlay page (`/?overlay=true`)
 * directly via Chrome/Edge DevTools Protocol (CDP over `ws`) with ZERO Playwright dependency.
 * Works out of the box with preinstalled Chrome/Edge on Windows/macOS and Chromium on Linux.
 */
export class HtmlOverlayCompositor {
  private proc: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private userDataDir: string | null = null;
  private pending = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  private msgSeq = 1;

  private loopTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private running = false;
  private connected = false;
  private capturing = false;

  private port = 3000;
  private width = 1280;
  private height = 720;
  private targetFps = 60;
  private pipeFps = 60;
  private idleMode = false;
  private captureMode: "screencast" | "screenshot" = "screencast";
  private screencastActive = false;
  private screencastSawFrame = false;
  private screencastWatchdog: NodeJS.Timeout | null = null;
  private actualFps = 0;
  private frameCounter = 0;
  private lastFpsTick = performance.now();
  private lastFrameAt = 0;
  private latestPng: Buffer = TRANSPARENT_1X1_PNG;
  private latestPngWidth = 1;
  private latestPngHeight = 1;
  private latestPngHash = "";
  private overlayShmPath: string;
  private overlayVersion = 0;
  private lastError: string | null = null;
  private readonly PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  private readonly browserInfo: { path: string; isHeadlessShell: boolean } | null;

  constructor() {
    this.browserInfo = findBrowserExecutable();
    this.overlayShmPath = resolveOverlayRamPath();
  }

  public isAvailable(): boolean {
    return Boolean(this.browserInfo);
  }

  public isActive(): boolean {
    return this.running && this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public getLatestFrame(): Buffer {
    const cap = this.getCaptureDimensions();
    if (this.latestPngWidth !== cap.width || this.latestPngHeight !== cap.height) {
      return TRANSPARENT_1X1_PNG;
    }
    return this.latestPng;
  }

  public getOverlayFilePath(): string {
    return this.overlayShmPath;
  }

  public getOverlayVersion(): number {
    return this.overlayVersion;
  }

  public getTargetFps(): number {
    return this.pipeFps;
  }

  public setIdleMode(idle: boolean): void {
    if (this.idleMode === idle) return;
    this.idleMode = idle;
    if (this.isActive()) {
      void this.applyCaptureMode();
    }
  }

  public getCaptureDimensions(): { width: number; height: number } {
    const { maxWidth, maxHeight } = this.getScreencastDimensions();
    return { width: maxWidth, height: maxHeight };
  }

  public getStatus(): CompositorStatus {
    return {
      available: this.isAvailable(),
      active: this.isActive(),
      mode: this.isActive() ? "chromium" : "fallback",
      captureMode: this.captureMode,
      browserPath: this.browserInfo?.path || null,
      width: this.width,
      height: this.height,
      targetFps: this.targetFps,
      actualFps: this.actualFps,
      frameBytes: this.latestPng.length,
      lastError: this.lastError
    };
  }

  public async start(port: number, width: number, height: number, targetFps = 60): Promise<boolean> {
    this.port = port;
    const reqW = Math.max(320, Math.min(1920, Math.round(width)));
    const reqH = Math.max(180, Math.min(1080, Math.round(height)));
    const nextFps = Math.max(2, Math.min(60, Math.round(targetFps)));
    const fpsChanged = nextFps !== this.targetFps;
    this.targetFps = nextFps;
    this.pipeFps = nextFps;

    if (!this.browserInfo) {
      this.lastError = "Nenhum navegador Chrome, Edge ou Chromium encontrado no sistema.";
      console.warn("[Overlay HTML -> FFmpeg]", this.lastError);
      return false;
    }

    if (this.isActive()) {
      await this.resize(reqW, reqH);
      if (fpsChanged) void this.applyCaptureMode();
      return true;
    }

    this.width = reqW;
    this.height = reqH;
    this.running = true;
    this.lastError = null;
    try {
      await this.launchBrowser();
      await this.applyCaptureMode();
      console.log(
        `[Overlay HTML -> FFmpeg] Ativo via CDP nativo (${path.basename(this.browserInfo.path)} · ${this.captureMode}) · ${this.width}x${this.height} @ ${this.targetFps}fps`
      );
      return true;
    } catch (err: any) {
      this.lastError = err?.message || "Falha ao iniciar compositor HTML via CDP.";
      console.error("[Overlay HTML -> FFmpeg] Erro:", this.lastError);
      await this.cleanup();
      if (this.running) {
        this.scheduleRestart();
      }
      return false;
    }
  }

  public async resize(width: number, height: number) {
    const nextW = Math.max(320, Math.min(1920, Math.round(width)));
    const nextH = Math.max(180, Math.min(1080, Math.round(height)));
    if (nextW === this.width && nextH === this.height) return;
    this.width = nextW;
    this.height = nextH;
    // Drop old-resolution frame immediately so FFmpeg pipe never receives mixed PNG dimensions
    this.latestPng = TRANSPARENT_1X1_PNG;
    this.latestPngWidth = 1;
    this.latestPngHeight = 1;
    this.latestPngHash = "";
    const cap = this.getCaptureDimensions();
    if (this.isActive()) {
      try {
        await this.sendCdp("Emulation.setDeviceMetricsOverride", {
          width: cap.width,
          height: cap.height,
          deviceScaleFactor: 1,
          mobile: false
        });
        if (this.screencastActive) {
          await this.restartScreencast();
        } else {
          await this.captureOneFrame();
        }
      } catch (err: any) {
        this.lastError = err?.message || "Falha ao redimensionar viewport HTML.";
      }
    }
  }

  public async captureOneShotUrl(targetUrl: string, width = 1280, height = 720): Promise<Buffer | null> {
    if (!this.browserInfo) return null;
    let oneShotProc: ChildProcess | null = null;
    let oneShotWs: WebSocket | null = null;
    let tmpDir: string | null = null;
    try {
      const debugPort = await getFreePort();
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fplayout_shot_"));
      const args = [
        this.browserInfo.isHeadlessShell ? "--headless" : "--headless=new",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        ...(process.platform === "linux" ? ["--disable-gpu", "--disable-gpu-sandbox"] : []),
        "--mute-audio",
        "--hide-scrollbars",
        `--user-data-dir=${tmpDir}`,
        `--window-size=${width},${height}`,
        `--remote-debugging-port=${debugPort}`,
        "about:blank"
      ];
      oneShotProc = spawn(this.browserInfo.path, args, {
        stdio: ["ignore", "ignore", "ignore"],
        windowsHide: true
      });
      let wsUrl = "";
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
          if (r.ok) {
            const list: any[] = await r.json();
            const t = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl) || list[0];
            if (t?.webSocketDebuggerUrl) {
              wsUrl = t.webSocketDebuggerUrl;
              break;
            }
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      if (!wsUrl) return null;

      oneShotWs = await new Promise<WebSocket>((resolve, reject) => {
        const s = new WebSocket(wsUrl);
        const timer = setTimeout(() => { s.terminate(); reject(new Error("timeout")); }, 4000);
        s.once("open", () => { clearTimeout(timer); resolve(s); });
        s.once("error", (err) => { clearTimeout(timer); reject(err); });
      });

      let seq = 1;
      const call = (method: string, params: Record<string, any> = {}) =>
        new Promise<any>((resolve, reject) => {
          const id = seq++;
          const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 8000);
          const handler = (raw: WebSocket.RawData) => {
            try {
              const msg = JSON.parse(raw.toString());
              if (msg.id === id) {
                oneShotWs?.off("message", handler);
                clearTimeout(timer);
                if (msg.error) reject(new Error(msg.error.message));
                else resolve(msg.result);
              }
            } catch {}
          };
          oneShotWs!.on("message", handler);
          oneShotWs!.send(JSON.stringify({ id, method, params }));
        });

      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await call("Page.navigate", { url: targetUrl });
      await new Promise((r) => setTimeout(r, 2200));
      const shot = await call("Page.captureScreenshot", { format: "png", fromSurface: true });
      if (shot?.data) return Buffer.from(shot.data, "base64");
      return null;
    } catch {
      return null;
    } finally {
      try { oneShotWs?.close(); } catch {}
      try { oneShotProc?.kill("SIGKILL"); } catch {}
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
    }
  }

  public async stop() {
    this.running = false;
    this.stopPollingLoop();
    this.clearScreencastWatchdog();
    this.screencastActive = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    await this.cleanup();
    this.actualFps = 0;
  }

  private scheduleRestart() {
    if (this.restartTimer || !this.running) return;
    this.restartTimer = setTimeout(async () => {
      this.restartTimer = null;
      if (!this.running) return;
      try {
        await this.launchBrowser();
        await this.applyCaptureMode();
      } catch (err: any) {
        this.lastError = err?.message || "Erro ao reiniciar compositor HTML.";
        this.scheduleRestart();
      }
    }, 5000);
  }

  private async cleanup() {
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Compositor encerrado."));
    }
    this.pending.clear();

    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {}
      this.ws = null;
    }

    if (this.proc) {
      try {
        this.proc.removeAllListeners();
        this.proc.kill("SIGKILL");
      } catch {}
      this.proc = null;
    }

    if (this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {}
      this.userDataDir = null;
    }
  }

  private sendCdp(method: string, params: Record<string, any> = {}, timeoutMs = 5000): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("WebSocket CDP desconectado."));
    }
    const id = this.msgSeq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout CDP em ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ id, method, params }));
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  private async launchBrowser() {
    await this.cleanup();
    if (!this.browserInfo) {
      throw new Error("Nenhum navegador compatível encontrado.");
    }

    const debugPort = await getFreePort();
    this.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fplayout_cdp_"));

    const rasterThreads = Math.max(2, Math.min(4, os.cpus().length || 2));
    const forceLinuxGpu = process.env.OVERLAY_ENABLE_GPU === "true";
    const useSoftwareGpu = process.platform === "linux" && !forceLinuxGpu;

    const cap = this.getCaptureDimensions();
    const args = [
      this.browserInfo.isHeadlessShell ? "--headless" : "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      ...(useSoftwareGpu
        ? ["--disable-gpu", "--disable-gpu-sandbox"]
        : ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--enable-zero-copy"]),
      `--num-raster-threads=${rasterThreads}`,
      "--disable-extensions",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-frame-rate-limit",
      "--disable-gpu-vsync",
      "--disable-features=TranslateUI",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--hide-scrollbars",
      `--user-data-dir=${this.userDataDir}`,
      `--window-size=${cap.width},${cap.height}`,
      `--remote-debugging-port=${debugPort}`,
      "about:blank"
    ];

    this.proc = spawn(this.browserInfo.path, args, {
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true
    });

    this.proc.on("exit", () => {
      if (this.running && this.connected) {
        this.connected = false;
        this.lastError = "Navegador do compositor encerrou; reiniciando...";
        this.scheduleRestart();
      }
    });

    // Wait for DevTools HTTP endpoint to respond (max 10s)
    let wsUrl = "";
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (!this.running) throw new Error("Compositor cancelado.");
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (res.ok) {
          const list: any[] = await res.json();
          const pageTarget = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) || list.find((t) => t.webSocketDebuggerUrl);
          if (pageTarget?.webSocketDebuggerUrl) {
            wsUrl = pageTarget.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }

    if (!wsUrl) {
      throw new Error("Não foi possível conectar ao DevTools do navegador (CDP).");
    }

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      const t = setTimeout(() => {
        socket.terminate();
        reject(new Error("Timeout ao abrir WebSocket CDP."));
      }, 5000);
      socket.once("open", () => {
        clearTimeout(t);
        this.ws = socket;
        resolve();
      });
      socket.once("error", (err) => {
        clearTimeout(t);
        reject(err);
      });
    });

    this.ws!.on("message", (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.method === "Page.screencastFrame" && msg.params) {
          this.handleScreencastFrame(msg.params);
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) {
            p.reject(new Error(msg.error.message || "Erro CDP"));
          } else {
            p.resolve(msg.result);
          }
        }
      } catch {}
    });

    this.ws!.on("close", () => {
      this.screencastActive = false;
      this.clearScreencastWatchdog();
      if (this.connected) {
        this.connected = false;
        if (this.running) {
          this.lastError = "Conexão CDP perdida; reiniciando...";
          this.scheduleRestart();
        }
      }
    });

    this.connected = true;

    // Always match viewport metrics to capture dimensions so screencast and captureScreenshot
    // emit identical PNG sizes and OverlaysHtml scales the 1920x1080 virtual canvas edge-to-edge.
    await this.sendCdp("Emulation.setDeviceMetricsOverride", {
      width: cap.width,
      height: cap.height,
      deviceScaleFactor: 1,
      mobile: false
    });
    // Force 100% transparent alpha background so only overlay graphics sit over FFmpeg video
    await this.sendCdp("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 }
    });
    await this.sendCdp("Page.navigate", {
      url: `http://127.0.0.1:${this.port}/?overlay=true&compositor=true`
    });

    await new Promise((r) => setTimeout(r, 900));

    // Grab first frame immediately so FFmpeg initializes cleanly at cap.width x cap.height RGBA
    try {
      const shot = await this.sendCdp("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        optimizeForSpeed: true
      });
      if (shot?.data) {
        const buf = Buffer.from(shot.data, "base64");
        this.recordAcceptedFrame(buf);
      }
    } catch {}
  }

  private stopPollingLoop() {
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private clearScreencastWatchdog() {
    if (this.screencastWatchdog) {
      clearTimeout(this.screencastWatchdog);
      this.screencastWatchdog = null;
    }
  }

  private readPngSize(buf: Buffer): { width: number; height: number } | null {
    if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(this.PNG_SIGNATURE)) return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width < 16 || height < 16) return null;
    return { width, height };
  }

  private persistOverlayAtomically(buf: Buffer) {
    try {
      const tmpPath = `${this.overlayShmPath}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, this.overlayShmPath);
      this.overlayVersion += 1;
    } catch {
      // ignore transient RAM disk write race
    }
  }

  private recordAcceptedFrame(buf: Buffer) {
    const size = this.readPngSize(buf);
    if (!size) return;
    const cap = this.getCaptureDimensions();
    if (size.width !== cap.width || size.height !== cap.height) {
      // Ignore mismatched mid-resize frame so FFmpeg overlay never shifts or locks to wrong coordinates
      return;
    }
    const hash = crypto.createHash("sha1").update(buf).digest("hex");
    if (hash !== this.latestPngHash) {
      this.latestPngHash = hash;
      this.latestPng = buf;
      this.latestPngWidth = size.width;
      this.latestPngHeight = size.height;
      this.persistOverlayAtomically(buf);
    }
    this.lastError = null;
    this.lastFrameAt = performance.now();
    this.frameCounter++;
    const now = this.lastFrameAt;
    if (now - this.lastFpsTick >= 1000) {
      this.actualFps = Number(((this.frameCounter * 1000) / (now - this.lastFpsTick)).toFixed(1));
      this.frameCounter = 0;
      this.lastFpsTick = now;
    }
  }

  private getScreencastDimensions(): { maxWidth: number; maxHeight: number } {
    // On CPU-only Linux hosts, cap screencast encode to 1280x720 (55% fewer pixels, much higher overlay FPS);
    // FFmpeg scales the RGBA alpha canvas cleanly to output resolution. GPU hosts keep full native resolution.
    const forceLinuxGpu = process.env.OVERLAY_ENABLE_GPU === "true";
    if (process.platform === "linux" && !forceLinuxGpu && this.width > 1280) {
      const ratio = this.height / Math.max(1, this.width);
      return {
        maxWidth: 1280,
        maxHeight: Math.max(180, Math.round(1280 * ratio))
      };
    }
    return { maxWidth: this.width, maxHeight: this.height };
  }

  private handleScreencastFrame(params: { data?: string; sessionId?: number }) {
    // ACK immediately BEFORE decoding base64 so Chromium renders the next frame in parallel
    if (params.sessionId !== undefined && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        const ackId = this.msgSeq++;
        this.ws.send(
          JSON.stringify({
            id: ackId,
            method: "Page.screencastFrameAck",
            params: { sessionId: params.sessionId }
          })
        );
      } catch {}
    }

    if (!params.data) return;
    this.screencastSawFrame = true;
    this.clearScreencastWatchdog();
    try {
      const buf = Buffer.from(params.data, "base64");
      if (buf.length > 64 && buf.subarray(0, 8).equals(this.PNG_SIGNATURE)) {
        this.recordAcceptedFrame(buf);
      }
    } catch {}
  }

  private async stopScreencastQuietly() {
    this.clearScreencastWatchdog();
    if (!this.screencastActive) return;
    this.screencastActive = false;
    try {
      if (this.isActive()) {
        await this.sendCdp("Page.stopScreencast", {}, 2000);
      }
    } catch {}
  }

  private async restartScreencast() {
    await this.stopScreencastQuietly();
    await this.startScreencast();
  }

  private async startScreencast(): Promise<boolean> {
    if (!this.isActive()) return false;
    this.stopPollingLoop();
    this.screencastSawFrame = false;
    const { maxWidth, maxHeight } = this.getScreencastDimensions();
    try {
      await this.sendCdp(
        "Page.startScreencast",
        {
          format: "png",
          everyNthFrame: this.idleMode ? 4 : 1,
          maxWidth,
          maxHeight
        },
        3000
      );
      this.screencastActive = true;
      this.captureMode = "screencast";
      // Grab an immediate initial frame so latestPng is fresh right away;
      // after that Page.startScreencast pushes frames ONLY on DOM repaints (~0% CPU when static!)
      void this.captureOneFrame();
      this.clearScreencastWatchdog();
      return true;
    } catch {
      this.screencastActive = false;
      this.captureMode = "screenshot";
      return false;
    }
  }

  private async applyCaptureMode() {
    if (!this.running || !this.isActive()) return;
    if (this.idleMode) {
      await this.stopScreencastQuietly();
      this.captureMode = "screenshot";
      this.startCaptureLoop();
      return;
    }
    const ok = await this.startScreencast();
    if (!ok) {
      this.startCaptureLoop();
    }
  }

  private startCaptureLoop() {
    this.stopPollingLoop();
    let nextTickAt = performance.now();
    const tick = async () => {
      if (!this.running || this.screencastActive) return;
      const forceLinuxGpu = process.env.OVERLAY_ENABLE_GPU === "true";
      const isCpuLinux = process.platform === "linux" && !forceLinuxGpu;
      const effectiveFps = this.idleMode ? 0.25 : isCpuLinux ? Math.min(6, this.targetFps) : Math.min(15, this.targetFps);
      const intervalMs = 1000 / Math.max(0.2, effectiveFps);
      nextTickAt += intervalMs;

      const t0 = performance.now();
      await this.captureOneFrame();
      if (!this.running || this.screencastActive) return;

      const now = performance.now();
      const elapsed = Math.max(0, now - t0);
      if (nextTickAt < now - intervalMs) {
        nextTickAt = now;
      }

      let delay: number;
      if (this.idleMode) {
        delay = Math.max(3000, Math.round(nextTickAt - now));
      } else if (elapsed <= intervalMs * 0.85) {
        delay = Math.max(16, Math.round(nextTickAt - now));
      } else {
        delay = isCpuLinux ? 60 : 12;
        nextTickAt = now + delay;
      }

      this.loopTimer = setTimeout(() => {
        void tick();
      }, delay);
      this.loopTimer.unref?.();
    };
    this.loopTimer = setTimeout(() => {
      void tick();
    }, 50);
    this.loopTimer.unref?.();
  }

  private async captureOneFrame() {
    if (!this.isActive() || this.capturing) return;
    this.capturing = true;
    try {
      const shot = await this.sendCdp(
        "Page.captureScreenshot",
        {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: false,
          optimizeForSpeed: true
        },
        4000
      );
      if (shot?.data) {
        const buf = Buffer.from(shot.data, "base64");
        if (buf.length > 64 && buf.subarray(0, 8).equals(this.PNG_SIGNATURE)) {
          this.recordAcceptedFrame(buf);
        }
      }
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("desconectado") || msg.includes("closed")) {
        this.connected = false;
        this.screencastActive = false;
        if (this.running) this.scheduleRestart();
      } else {
        this.lastError = msg.slice(0, 140) || "Erro ao capturar frame HTML.";
      }
    } finally {
      this.capturing = false;
    }
  }
}
