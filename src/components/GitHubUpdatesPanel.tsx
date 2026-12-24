/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from "react";
import {
  GitBranch,
  RefreshCw,
  CheckCircle2,
  ArrowUpCircle,
  AlertCircle,
  ExternalLink,
  Save,
  Copy,
  Check,
  Tag,
} from "lucide-react";
import { GitHubUpdateStatus } from "../types.js";

interface GitHubUpdatesPanelProps {
  onConfigSaved?: () => void;
}

function formatDatePt(iso: string | null): string {
  if (!iso) return "Data não informada";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "Data não informada";
  return dt.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimeAgo(ts: number | null): string {
  if (!ts) return "Nunca verificado";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Agora mesmo";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `há ${mins} min`;
  const hours = Math.round(mins / 60);
  return `há ${hours} h`;
}

export default function GitHubUpdatesPanel({ onConfigSaved }: GitHubUpdatesPanelProps) {
  const [status, setStatus] = useState<GitHubUpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyLogs, setApplyLogs] = useState<string[]>([]);
  const [applySuccessMsg, setApplySuccessMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [repo, setRepo] = useState("");
  const [channel, setChannel] = useState<"stable" | "prerelease">("stable");
  const [autoCheck, setAutoCheck] = useState(false);

  const loadStatus = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/updates/status");
      if (!res.ok) throw new Error("Falha ao carregar status de atualizações.");
      const data: GitHubUpdateStatus = await res.json();
      setStatus(data);
      setRepo(data.repo || "");
      setChannel(data.channel === "prerelease" ? "prerelease" : "stable");
      setAutoCheck(Boolean(data.autoCheck));
      setLocalError(null);
    } catch (err: any) {
      setLocalError(err?.message || "Erro ao carregar configurações de atualização.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const handleSave = async (): Promise<boolean> => {
    try {
      setSaving(true);
      setSaveMessage(null);
      setLocalError(null);

      const res = await fetch("/api/controls/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          githubUpdateRepo: repo.trim(),
          githubUpdateChannel: channel,
          githubUpdateAutoCheck: autoCheck,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLocalError(data?.error || "Não foi possível salvar a configuração.");
        return false;
      }
      const savedRepo = String(data?.config?.githubUpdateRepo || "");
      setRepo(savedRepo);
      setSaveMessage("Configuração salva.");
      onConfigSaved?.();
      setTimeout(() => setSaveMessage(null), 3000);
      return true;
    } catch {
      setLocalError("Erro de rede ao salvar configuração.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleCheckNow = async () => {
    const trimmed = repo.trim();
    if (!trimmed) {
      setLocalError("Informe o repositório no formato usuario/repositorio ou cole a URL do GitHub.");
      return;
    }
    try {
      setChecking(true);
      setLocalError(null);
      const res = await fetch("/api/updates/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo: trimmed,
          channel,
          force: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data?.currentVersion) {
        setLocalError(data?.error || "Não foi possível consultar o GitHub.");
        return;
      }
      setStatus(data as GitHubUpdateStatus);
      if (data?.repo) setRepo(data.repo);
      if (data?.error) setLocalError(data.error);
    } catch {
      setLocalError("Falha de rede ao consultar o GitHub.");
    } finally {
      setChecking(false);
    }
  };

  const SAFE_UPDATE_CMD =
    "git checkout -- data/ && git pull --autostash && npm install && npm run build";

  const handleCopyUpdateCmd = () => {
    navigator.clipboard?.writeText(SAFE_UPDATE_CMD).then(() => {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    }).catch(() => {});
  };

  const handleApplyUpdate = async () => {
    try {
      setApplying(true);
      setLocalError(null);
      setApplySuccessMsg(null);
      setApplyLogs([]);
      const res = await fetch("/api/updates/apply", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data?.logs)) setApplyLogs(data.logs);
      if (!res.ok || !data?.success) {
        setLocalError(data?.error || "Erro ao aplicar atualização via Git.");
        return;
      }
      setApplySuccessMsg("Atualização aplicada e compilada! Reinicie o servidor para entrar na nova versão.");
      await loadStatus();
    } catch {
      setLocalError("Erro de rede ao executar atualização no servidor.");
    } finally {
      setApplying(false);
    }
  };

  const latest = status?.latest || null;
  const updateAvailable = Boolean(status?.updateAvailable);
  const upToDate = Boolean(status?.checkedAt && !status?.error && latest && !updateAvailable);

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-800/80 pb-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200 shrink-0">
              <GitBranch className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                Consulta de Atualizações via GitHub
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Compara a versão instalada com a última Release ou Tag publicada no repositório GitHub.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-mono text-slate-400 shrink-0">
            <span>Instalada:</span>
            <span className="text-slate-100 font-semibold tabular-nums">
              v{status?.currentVersion || (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "1.0.0")}
            </span>
          </div>
        </div>

        {/* Repository configuration */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2 space-y-1.5">
            <label htmlFor="github-repo-input" className="text-xs font-semibold text-slate-200 block">
              Repositório GitHub
            </label>
            <input
              id="github-repo-input"
              type="text"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="usuario/repositorio ou https://github.com/usuario/repositorio"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-rose-500"
            />
            <p className="text-[11px] text-slate-500">
              {status?.hasGithubToken
                ? "GITHUB_TOKEN configurado no servidor (suporta repositórios privados e limite maior de consultas)."
                : "Repositórios públicos funcionam sem token. Para repositórios privados, defina GITHUB_TOKEN no ambiente do servidor."}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="github-channel-select" className="text-xs font-semibold text-slate-200 block">
              Canal de versão
            </label>
            <select
              id="github-channel-select"
              value={channel}
              onChange={(e) => setChannel(e.target.value === "prerelease" ? "prerelease" : "stable")}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-rose-500 cursor-pointer"
            >
              <option value="stable">Estáveis (Releases oficiais)</option>
              <option value="prerelease">Incluir pré-lançamentos (beta/rc)</option>
            </select>
            <label className="flex items-center gap-2 text-[11px] text-slate-300 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoCheck}
                onChange={(e) => setAutoCheck(e.target.checked)}
                className="w-3.5 h-3.5 accent-rose-600 rounded cursor-pointer"
              />
              <span>Verificar automaticamente a cada 6h</span>
            </label>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCheckNow}
            disabled={checking || loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`} />
            <span>{checking ? "Consultando GitHub..." : "Verificar agora"}</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? "Salvando..." : "Salvar repositório"}</span>
          </button>

          {saveMessage && (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {saveMessage}
            </span>
          )}

          {status?.checkedAt && (
            <span className="text-[11px] text-slate-500 font-mono ml-auto">
              Última consulta: {formatTimeAgo(status.checkedAt)}
              {status.fromCache ? " (cache)" : ""}
            </span>
          )}
        </div>

        {localError && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-800/60 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{localError}</span>
          </div>
        )}
      </div>

      {/* Comparison result */}
      {latest && (
        <div
          className={`rounded-xl border p-5 space-y-4 ${
            updateAvailable
              ? "bg-amber-950/20 border-amber-700/50"
              : "bg-slate-900 border-slate-800/80"
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {updateAvailable ? (
                <ArrowUpCircle className="w-5 h-5 text-amber-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
              )}
              <div>
                <p className="text-sm font-bold text-slate-100">
                  {updateAvailable
                    ? `Nova versão disponível: v${latest.version}`
                    : upToDate
                      ? "Seu painel está na versão mais recente"
                      : `Versão encontrada: v${latest.version}`}
                </p>
                <p className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Tag className="w-3 h-3" />
                    {latest.tagName}
                  </span>
                  <span>·</span>
                  <span>{latest.source === "release" ? "Release oficial" : "Tag Git"}</span>
                  {latest.prerelease && (
                    <>
                      <span>·</span>
                      <span className="text-amber-300">Pré-lançamento</span>
                    </>
                  )}
                  {latest.publishedAt && (
                    <>
                      <span>·</span>
                      <span>{formatDatePt(latest.publishedAt)}</span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {latest.compareUrl && (
                <a
                  href={latest.compareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 transition"
                >
                  <span>Comparar</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {latest.htmlUrl && (
                <a
                  href={latest.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    updateAvailable
                      ? "bg-amber-500 hover:bg-amber-400 text-slate-950"
                      : "bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100"
                  }`}
                >
                  <span>Ver no GitHub</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono border-t border-slate-800/70 pt-3">
            <div>
              <span className="text-slate-500 block text-[10px]">VERSÃO LOCAL</span>
              <span className="text-slate-200 font-semibold tabular-nums">v{status?.currentVersion}</span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px]">NO GITHUB</span>
              <span className={`font-semibold tabular-nums ${updateAvailable ? "text-amber-300" : "text-emerald-300"}`}>
                v{latest.version}
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-slate-500 block text-[10px]">REPOSITÓRIO</span>
              <span className="text-slate-300 truncate block">{status?.repo}</span>
            </div>
          </div>

          {latest.body && (
            <div className="space-y-1.5 border-t border-slate-800/70 pt-3">
              <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                Notas da versão
              </p>
              <pre className="whitespace-pre-wrap font-sans text-xs text-slate-300 bg-slate-950/70 border border-slate-800 rounded-lg p-3 max-h-60 overflow-y-auto leading-relaxed">
                {latest.body}
              </pre>
            </div>
          )}

          {updateAvailable && (
            <div className="border-t border-amber-800/40 pt-3 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="text-xs text-slate-300">
                  <span className="text-slate-400 block text-[11px] mb-1">
                    Atualização segura (limpa bloqueios de arquivos em execução em <code className="font-mono text-amber-300">data/</code> antes do merge):
                  </span>
                  <code className="text-[11px] font-mono bg-slate-950 border border-slate-800 px-2.5 py-1 rounded text-emerald-300 inline-block break-all">
                    {SAFE_UPDATE_CMD}
                  </code>
                </div>
                <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                  <button
                    type="button"
                    onClick={handleApplyUpdate}
                    disabled={applying}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${applying ? "animate-spin" : ""}`} />
                    <span>{applying ? "Atualizando..." : "Atualizar agora"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyUpdateCmd}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCmd ? "Copiado" : "Copiar comando"}</span>
                  </button>
                </div>
              </div>

              {applySuccessMsg && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-700/50 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{applySuccessMsg}</span>
                </div>
              )}

              {applyLogs.length > 0 && (
                <pre className="text-[11px] font-mono bg-slate-950 border border-slate-800 rounded-lg p-3 text-slate-300 max-h-40 overflow-y-auto whitespace-pre-wrap">
                  {applyLogs.join("\n")}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
