/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  Terminal,
  Play,
  Square,
  RotateCcw,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import AutoInstallCommandsCard from "./AutoInstallCommandsCard.js";

interface ServiceStatus {
  id: string;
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

interface LauncherResponse {
  platform: string;
  pythonBinary: string | null;
  ffmpegAvailable: boolean;
  services: ServiceStatus[];
}

export default function ServicesLauncherPanel() {
  const [data, setData] = useState<LauncherResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [argsByService, setArgsByService] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/launcher/status");
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const timer = setInterval(() => void fetchStatus(), 3000);
    return () => clearInterval(timer);
  }, [fetchStatus]);

  const showToast = (type: "ok" | "err", text: string) => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 5000);
  };

  const runAction = async (
    endpoint: string,
    payload: Record<string, any>,
    key: string
  ) => {
    setBusyId(key);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok !== false) {
        showToast("ok", json.message || "Comando executado.");
      } else {
        showToast("err", json.message || json.error || "Falha ao executar comando.");
      }
      await fetchStatus();
    } catch (err: any) {
      showToast("err", err?.message || "Erro de comunicação com o servidor.");
    } finally {
      setBusyId(null);
    }
  };

  const toggleAutoLaunch = async (id: string, enabled: boolean) => {
    setBusyId(`auto-${id}`);
    try {
      const res = await fetch("/api/launcher/auto-launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, enabled }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        showToast("err", json.error || "Não foi possível salvar auto-inicialização.");
      }
      await fetchStatus();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#252A33] pb-4">
          <div className="flex items-start gap-3">
            <Terminal className="w-5 h-5 text-rose-500 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Central de Serviços, Analisadores & CMD
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Inicie automaticamente ou sob demanda o FFmpeg Ao Vivo, worker de análise, scripts Python e daemon VLC.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => void runAction("/api/launcher/start-all", {}, "all-start")}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              Iniciar todos
            </button>
            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => void runAction("/api/launcher/stop-all", {}, "all-stop")}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <Square className="w-3.5 h-3.5" />
              Parar auxiliares
            </button>
            <button
              type="button"
              onClick={() => void fetchStatus()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Atualizar
            </button>
          </div>
        </div>

        {/* Runtime Detection */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-400">
          <span>
            Plataforma:{" "}
            <strong className="text-slate-200">
              {data?.platform === "win32" ? "Windows (CMD externo habilitado)" : data?.platform || "..."}
            </strong>
          </span>
          <span>
            FFmpeg:{" "}
            <strong className={data?.ffmpegAvailable ? "text-emerald-400" : "text-rose-400"}>
              {data?.ffmpegAvailable ? "Disponível" : "Ausente"}
            </strong>
          </span>
          <span>
            Python:{" "}
            <strong className={data?.pythonBinary ? "text-emerald-400" : "text-amber-400"}>
              {data?.pythonBinary || "Não detectado"}
            </strong>
          </span>
        </div>

        {feedback && (
          <div
            className={`flex items-center gap-2 p-3 rounded-lg text-xs border ${
              feedback.type === "ok"
                ? "bg-emerald-950/30 border-emerald-800/60 text-emerald-200"
                : "bg-rose-950/40 border-rose-800/60 text-rose-200"
            }`}
          >
            {feedback.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </div>

      {/* Services List */}
      <div className="grid grid-cols-1 gap-3">
        {(data?.services || []).map((svc) => {
          const isOpen = !!expandedLogs[svc.id];
          const isBusy = busyId === svc.id || busyId === `auto-${svc.id}`;
          const supportsAuto = svc.id !== "video_analyzer" && svc.id !== "chapter_detector";

          return (
            <div
              key={svc.id}
              className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3"
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-block w-2 h-2 rounded-full ${
                        svc.running
                          ? "bg-emerald-500"
                          : svc.available
                            ? "bg-slate-600"
                            : "bg-amber-500"
                      }`}
                    />
                    <h4 className="text-xs font-semibold text-slate-100">{svc.name}</h4>
                    <span
                      className={`text-[10px] font-mono uppercase ${
                        svc.running
                          ? "text-emerald-400"
                          : svc.available
                            ? "text-slate-500"
                            : "text-amber-400"
                      }`}
                    >
                      {svc.running
                        ? `ATIVO${svc.pid ? ` • PID ${svc.pid}` : ""}`
                        : svc.available
                          ? "PARADO"
                          : "INDISPONÍVEL"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">{svc.description}</p>
                  <p className="text-[10px] font-mono text-slate-500 truncate">
                    {svc.commandLabel}
                    {svc.unavailableReason ? ` — ${svc.unavailableReason}` : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {supportsAuto && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 pr-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={svc.autoLaunch}
                        disabled={isBusy}
                        onChange={(e) => void toggleAutoLaunch(svc.id, e.target.checked)}
                        className="w-3.5 h-3.5 accent-rose-600 rounded cursor-pointer"
                      />
                      Auto-iniciar
                    </label>
                  )}

                  <button
                    type="button"
                    disabled={isBusy || !svc.available}
                    onClick={() =>
                      void runAction(
                        "/api/launcher/start",
                        {
                          id: svc.id,
                          openExternalCmd: false,
                          targetArg: argsByService[svc.id] || undefined,
                        },
                        svc.id
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-md bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-40"
                  >
                    <Play className="w-3 h-3" />
                    Iniciar
                  </button>

                  <button
                    type="button"
                    disabled={isBusy || !svc.running}
                    onClick={() => void runAction("/api/launcher/stop", { id: svc.id }, svc.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                  >
                    <Square className="w-3 h-3" />
                    Parar
                  </button>

                  <button
                    type="button"
                    disabled={isBusy || !svc.available}
                    onClick={() =>
                      void runAction(
                        "/api/launcher/restart",
                        {
                          id: svc.id,
                          targetArg: argsByService[svc.id] || undefined,
                        },
                        svc.id
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reiniciar
                  </button>

                  {svc.supportsExternalCmd && (
                    <button
                      type="button"
                      disabled={isBusy || !svc.available}
                      onClick={() =>
                        void runAction(
                          "/api/launcher/start",
                          {
                            id: svc.id,
                            openExternalCmd: true,
                            targetArg: argsByService[svc.id] || undefined,
                          },
                          svc.id
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-indigo-700/60 bg-indigo-950/40 text-indigo-200 hover:bg-indigo-900/50 cursor-pointer disabled:opacity-40"
                    >
                      <Terminal className="w-3 h-3" />
                      Abrir CMD
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedLogs((prev) => ({ ...prev, [svc.id]: !prev[svc.id] }))
                    }
                    className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Logs
                    {isOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {svc.requiresArg && (
                <div className="pt-1">
                  <input
                    type="text"
                    value={argsByService[svc.id] || ""}
                    onChange={(e) =>
                      setArgsByService((prev) => ({ ...prev, [svc.id]: e.target.value }))
                    }
                    placeholder={svc.argPlaceholder || "Caminho do arquivo"}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0D0F12] border border-[#252A33] rounded-md text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-rose-500"
                  />
                </div>
              )}

              {svc.lastError && (
                <p className="text-[11px] font-mono text-rose-400 bg-rose-950/30 border border-rose-900/50 rounded-md px-3 py-1.5 truncate">
                  {svc.lastError}
                </p>
              )}

              {isOpen && (
                <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-3 max-h-48 overflow-y-auto font-mono text-[10px] leading-relaxed text-slate-400 space-y-0.5">
                  {svc.logs.length === 0 ? (
                    <span className="text-slate-600">Sem logs registrados ainda.</span>
                  ) : (
                    svc.logs.map((line, i) => (
                      <div key={i} className="break-all">
                        {line}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Auto Install & Boot Startup Commands */}
      <AutoInstallCommandsCard compact />
    </div>
  );
}
