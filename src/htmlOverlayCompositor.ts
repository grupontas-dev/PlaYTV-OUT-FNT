/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "fs";
import os from "os";
import path from "path";
import net from "net";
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
  private actualFps = 0;
  private frameCounter = 0;
  private lastFpsTick = performance.now();
  private latestPng: Buffer = TRANSPARENT_1X1_PNG;
  private lastError: string | null = null;
  private readonly PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  private readonly browserInfo: { path: string; isHeadlessShell: boolean } | null;

  constructor() {
    this.browserInfo = findBrowserExecutable();
  }

  public isAvailable(): boolean {
    return Boolean(this.browserInfo);
  }

  public isActive(): boolean {
    return this.running && this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public getLatestFrame(): Buffer {
    return this.latestPng;
  }

  public getTargetFps(): number {
    return this.pipeFps;
  }

  public setIdleMode(idle: boolean): void {
    if (this.idleMode === idle) return;
    this.idleMode = idle;
    if (this.isActive()) {
      this.startCaptureLoop();
    }
  }

  public getStatus(): CompositorStatus {
    return {
      available: this.isAvailable(),
      active: this.isActive(),
      mode: this.isActive() ? "chromium" : "fallback",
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
    this.width = Math.max(320, Math.min(1920, Math.round(width)));
    this.height = Math.max(180, Math.min(1080, Math.round(height)));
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
      await this.resize(this.width, this.height);
      if (fpsChanged) this.startCaptureLoop();
      return true;
    }

    this.running = true;
    this.lastError = null;
    try {
      await this.launchBrowser();
      this.startCaptureLoop();
      console.log(
        `[Overlay HTML -> FFmpeg] Ativo via CDP nativo (${path.basename(this.browserInfo.path)}) · ${this.width}x${this.height} @ ${this.targetFps}fps`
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
    if (this.isActive()) {
      try {
        await this.sendCdp("Emulation.setDeviceMetricsOverride", {
          width: this.width,
          height: this.height,
          deviceScaleFactor: 1,
          mobile: false
        });
        await this.captureOneFrame();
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
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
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
        this.startCaptureLoop();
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

    const args = [
      this.browserInfo.isHeadlessShell ? "--headless" : "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      ...(process.platform === "linux" ? ["--disable-gpu", "--disable-gpu-sandbox"] : []),
      "--disable-extensions",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      ...(process.platform !== "linux" ? ["--disable-frame-rate-limit", "--disable-gpu-vsync"] : []),
      "--disable-features=TranslateUI",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--hide-scrollbars",
      `--user-data-dir=${this.userDataDir}`,
      `--window-size=${this.width},${this.height}`,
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
      if (this.connected) {
        this.connected = false;
        if (this.running) {
          this.lastError = "Conexão CDP perdida; reiniciando...";
          this.scheduleRestart();
        }
      }
    });

    this.connected = true;

    await this.sendCdp("Emulation.setDeviceMetricsOverride", {
      width: this.width,
      height: this.height,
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

    // Grab first frame immediately so FFmpeg initializes cleanly at WxH RGBA
    try {
      const shot = await this.sendCdp("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        optimizeForSpeed: true
      });
      if (shot?.data) {
        const buf = Buffer.from(shot.data, "base64");
        if (buf.length > 64 && buf.subarray(0, 8).equals(this.PNG_SIGNATURE)) {
          this.latestPng = buf;
        }
      }
    } catch {}
  }

  private startCaptureLoop() {
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    let nextTickAt = performance.now();
    const tick = async () => {
      if (!this.running) return;
      const effectiveFps = this.idleMode ? 1 : this.targetFps;
      const intervalMs = 1000 / Math.max(1, effectiveFps);
      nextTickAt += intervalMs;

      const t0 = performance.now();
      await this.captureOneFrame();
      if (!this.running) return;

      const now = performance.now();
      const elapsed = Math.max(0, now - t0);
      if (nextTickAt < now - intervalMs) {
        nextTickAt = now;
      }

      // Adaptive breather: lock straight onto 60fps when frames render quickly,
      // and yield proportionally on CPU-only software renderers so FFmpeg/HTTP never starve.
      let delay: number;
      if (this.idleMode) {
        delay = Math.max(500, Math.round(nextTickAt - now));
      } else if (elapsed <= intervalMs * 0.75) {
        delay = Math.max(2, Math.round(nextTickAt - now));
      } else {
        const breather =
          process.platform === "linux"
            ? Math.max(18, Math.min(80, Math.round(elapsed * 0.45)))
            : Math.max(4, Math.min(40, Math.round(elapsed * 0.2)));
        delay = breather;
        nextTickAt = now + breather;
      }

      this.loopTimer = setTimeout(() => {
        void tick();
      }, delay);
    };
    this.loopTimer = setTimeout(() => {
      void tick();
    }, 50);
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
          this.latestPng = buf;
          this.lastError = null;
          this.frameCounter++;
          const now = performance.now();
          if (now - this.lastFpsTick >= 1000) {
            this.actualFps = Number(((this.frameCounter * 1000) / (now - this.lastFpsTick)).toFixed(1));
            this.frameCounter = 0;
            this.lastFpsTick = now;
          }
        }
      }
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("desconectado") || msg.includes("closed")) {
        this.connected = false;
        if (this.running) this.scheduleRestart();
      } else {
        this.lastError = msg.slice(0, 140) || "Erro ao capturar frame HTML.";
      }
    } finally {
      this.capturing = false;
    }
  }
}
