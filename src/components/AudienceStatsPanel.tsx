/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from "react";
import { Activity, RotateCcw, Users, TrendingUp, Clock, HardDrive, Download } from "lucide-react";
import type { AudienceMinuteBucket, AudienceSourceKind, AudienceStatsSnapshot } from "../types.js";

interface PlayoutReportEntry {
  id: string;
  playedAt: number;
  title: string;
  type: "program" | "commercial";
  category: string;
  durationSeconds: number;
  audiencePeak: number | null;
  audienceAvg: number | null;
}

interface PlayoutReportResponse {
  summary: {
    period: string;
    totalItems: number;
    programsCount: number;
    commercialsCount: number;
    totalDurationSeconds: number;
    sessionPeakViewers: number;
  };
  entries: PlayoutReportEntry[];
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  if (mb >= 0.1) return `${mb.toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDurationShort(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  if (safe < 60) return `${safe}s`;
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  }
  return s > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${m}m`;
}

function sourceLabel(source: AudienceSourceKind): string {
  if (source === "obs_live") return "OBS ao vivo";
  if (source === "break") return "Intervalo";
  if (source === "playout") return "Playout";
  return "Fora do ar";
}

function sourceTextClass(source: AudienceSourceKind): string {
  if (source === "obs_live") return "text-sky-400";
  if (source === "break") return "text-amber-400";
  if (source === "playout") return "text-emerald-400";
  return "text-slate-500";
}

function sourceBarColor(source: AudienceSourceKind, isActiveMinute: boolean): string {
  if (isActiveMinute) return "#E11D48";
  if (source === "obs_live") return "#0EA5E9";
  if (source === "break") return "#F59E0B";
  return "#FB7185";
}

export default function AudienceStatsPanel() {
  const [minutes, setMinutes] = useState<15 | 30 | 60>(30);
  const [data, setData] = useState<AudienceStatsSnapshot | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [reportPeriod, setReportPeriod] = useState<"today" | "7d" | "30d">("7d");
  const [reportType, setReportType] = useState<"all" | "program" | "commercial">("all");
  const [reportData, setReportData] = useState<PlayoutReportResponse | null>(null);

  const fetchAudience = async (win = minutes) => {
    try {
      const res = await fetch(`/api/live/audience?minutes=${win}`);
      if (!res.ok) return;
      const json: AudienceStatsSnapshot = await res.json();
      setData(json);
    } catch {
      // ignore transient network errors
    }
  };

  const fetchReport = async (period = reportPeriod, type = reportType) => {
    try {
      const res = await fetch(`/api/analytics/playout?period=${period}&type=${type}`);
      if (!res.ok) return;
      const json: PlayoutReportResponse = await res.json();
      setReportData(json);
    } catch {
      // ignore transient network errors
    }
  };

  useEffect(() => {
    fetchAudience(minutes);
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchAudience(minutes);
    }, 3000);
    return () => clearInterval(timer);
  }, [minutes]);

  useEffect(() => {
    fetchReport(reportPeriod, reportType);
  }, [reportPeriod, reportType]);

  const handleReset = async () => {
    setResetting(true);
    try {
      const res = await fetch("/api/live/audience/reset", { method: "POST" });
      if (res.ok) {
        setConfirmReset(false);
        setHoveredIdx(null);
        await fetchAudience(minutes);
      }
    } finally {
      setResetting(false);
    }
  };

  const series = data?.series || [];
  const maxPeak = useMemo(() => {
    const raw = series.reduce((acc, b) => Math.max(acc, b.peakViewers, b.activeViewers), 0);
    if (raw <= 4) return 4;
    return Math.ceil(raw * 1.15);
  }, [series]);

  const hasAnyTraffic = useMemo(
    () =>
      (data?.summary.totalRequests || 0) > 0 ||
      series.some((b) => b.peakViewers > 0 || b.requests > 0),
    [data, series]
  );

  const W = 760;
  const H = 190;
  const padL = 34;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const count = Math.max(1, series.length);
  const slotW = innerW / count;
  const barW = Math.max(3, Math.min(22, slotW * 0.62));

  const yTicks = useMemo(() => {
    const step = Math.max(1, Math.ceil(maxPeak / 4));
    const vals: number[] = [];
    for (let v = 0; v <= maxPeak; v += step) vals.push(v);
    if (vals[vals.length - 1] < maxPeak) vals.push(maxPeak);
    return vals;
  }, [maxPeak]);

  const peakPolyline = useMemo(() => {
    if (series.length === 0) return "";
    return series
      .map((b, i) => {
        const x = padL + i * slotW + slotW / 2;
        const y = padT + innerH - (Math.min(b.peakViewers, maxPeak) / maxPeak) * innerH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [series, slotW, innerH, maxPeak]);

  const xLabelStep = count <= 15 ? 2 : count <= 30 ? 5 : 10;
  const hoveredBucket: AudienceMinuteBucket | null =
    hoveredIdx !== null && series[hoveredIdx] ? series[hoveredIdx] : null;

  const recentMinutes = useMemo(
    () => [...series].reverse().filter((b) => b.requests > 0 || b.peakViewers > 0).slice(0, 6),
    [series]
  );

  const windowPeakTime = data?.summary.windowPeakAt
    ? new Date(data.summary.windowPeakAt).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "--:--";

  return (
    <section className="bg-[#13161B] border border-[#252A33] rounded-xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#252A33]">
        <div className="flex items-center gap-2.5 min-w-0">
          <Activity className="w-4 h-4 text-rose-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 leading-tight">
              Audiência em tempo real (Ibope)
            </h2>
            <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
              Medição real minuto a minuto pelo tráfego de vídeo HLS (.m3u8)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg bg-[#0D0F12] border border-[#252A33] p-0.5">
            {([15, 30, 60] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setMinutes(opt)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  minutes === opt
                    ? "bg-[#1B1F26] text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {opt}m
              </button>
            ))}
          </div>

          {confirmReset ? (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={resetting}
                onClick={handleReset}
                className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {resetting ? "Limpando..." : "Confirmar"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2 py-1.5 rounded-lg bg-[#1B1F26] text-slate-300 hover:text-slate-100 text-xs font-medium cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0D0F12] border border-[#252A33] hover:bg-[#1B1F26] text-slate-400 hover:text-slate-200 text-xs font-medium cursor-pointer"
              title="Zerar histórico de audiência"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Zerar</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-[#252A33] border-b border-[#252A33]">
        <div className="px-4 py-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Audiência agora</span>
            <Users className="w-3.5 h-3.5 text-rose-400" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-100 font-mono tabular-nums">
              {data?.live.totalViewers ?? 0}
            </span>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              HLS {data?.live.hlsViewers ?? 0}
            </span>
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Pico ({minutes}m)</span>
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-100 font-mono tabular-nums">
              {data?.summary.windowPeakViewers ?? 0}
            </span>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              às {windowPeakTime}
            </span>
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Média / minuto</span>
            <Clock className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-100 font-mono tabular-nums">
              {(data?.summary.avgViewersWindow ?? 0).toFixed(1)}
            </span>
            <span className="text-[11px] text-slate-400 tabular-nums">
              t. médio {formatDurationShort(data?.summary.avgWatchSeconds ?? 0)}
            </span>
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Únicos ({minutes}m)</span>
            <HardDrive className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-100 font-mono tabular-nums">
              {data?.summary.uniqueInWindow ?? 0}
            </span>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              {formatBytes(data?.summary.bytesServedWindow ?? 0)}
            </span>
          </div>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-600 inline-block" />
              <span>Minuto atual / Playout</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-sky-500 inline-block" />
              <span>OBS ao vivo</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
              <span>Intervalo</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-emerald-400 inline-block" />
              <span>Linha de pico</span>
            </span>
          </div>

          {hoveredBucket ? (
            <div className="font-mono text-[11px] text-slate-200 tabular-nums bg-[#0D0F12] border border-[#252A33] rounded-md px-2.5 py-1">
              <span className="text-slate-400">{hoveredBucket.label}</span>
              {" · "}
              <span>Pico {hoveredBucket.peakViewers}</span>
              {" · "}
              <span>Média {hoveredBucket.avgViewers.toFixed(1)}</span>
              {" · "}
              <span>{formatBytes(hoveredBucket.bytesServed)}</span>
              {hoveredBucket.programTitle && (
                <>
                  {" · "}
                  <span className={sourceTextClass(hoveredBucket.source)}>
                    {hoveredBucket.programTitle.slice(0, 34)}
                  </span>
                </>
              )}
            </div>
          ) : (
            <span className="text-[11px] text-slate-500 tabular-nums">
              {hasAnyTraffic
                ? `${data?.summary.totalRequests ?? 0} requisições de vídeo nos últimos ${minutes} min`
                : "Aguardando conexões reais no player HLS (.m3u8)"}
            </span>
          )}
        </div>

        <div className="relative bg-[#0D0F12] border border-[#252A33] rounded-lg p-2">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-44 select-none overflow-visible"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {yTicks.map((tick) => {
              const y = padT + innerH - (tick / maxPeak) * innerH;
              return (
                <g key={tick}>
                  <line
                    x1={padL}
                    x2={W - padR}
                    y1={y}
                    y2={y}
                    stroke="#252A33"
                    strokeWidth="1"
                    strokeDasharray={tick === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padL - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px] font-mono"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {series.map((bucket, idx) => {
              const isLast = idx === series.length - 1;
              const val = isLast ? Math.max(bucket.avgViewers, bucket.activeViewers) : bucket.avgViewers;
              const barH = val > 0 ? Math.max(3, (Math.min(val, maxPeak) / maxPeak) * innerH) : 1.5;
              const x = padL + idx * slotW + (slotW - barW) / 2;
              const y = padT + innerH - barH;
              const isHovered = hoveredIdx === idx;
              const color = val > 0 ? sourceBarColor(bucket.source, isLast) : "#1B1F26";
              return (
                <g
                  key={bucket.minuteTs}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  className="cursor-pointer"
                >
                  <rect
                    x={padL + idx * slotW}
                    y={padT}
                    width={slotW}
                    height={innerH}
                    fill={isHovered ? "rgba(255,255,255,0.04)" : "transparent"}
                  />
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={2}
                    fill={color}
                    opacity={isHovered ? 1 : val > 0 ? 0.85 : 0.7}
                  />
                  {(idx % xLabelStep === 0 || isLast) && (
                    <text
                      x={padL + idx * slotW + slotW / 2}
                      y={H - 8}
                      textAnchor="middle"
                      className="fill-slate-500 text-[9.5px] font-mono"
                    >
                      {bucket.label}
                    </text>
                  )}
                </g>
              );
            })}

            {peakPolyline && hasAnyTraffic && (
              <polyline
                fill="none"
                stroke="#34D399"
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={peakPolyline}
                pointerEvents="none"
              />
            )}

            {hoveredBucket && hoveredIdx !== null && (
              <circle
                cx={padL + hoveredIdx * slotW + slotW / 2}
                cy={
                  padT +
                  innerH -
                  (Math.min(hoveredBucket.peakViewers, maxPeak) / maxPeak) * innerH
                }
                r={3.5}
                fill="#34D399"
                stroke="#0D0F12"
                strokeWidth="1.5"
                pointerEvents="none"
              />
            )}
          </svg>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
          <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg overflow-hidden">
            <div className="px-3 py-2 border-b border-[#252A33] text-xs font-medium text-slate-300">
              Audiência por programa ({minutes}m)
            </div>
            {!data || data.programRanking.length === 0 ? (
              <div className="px-3 py-4 text-xs text-slate-500">
                Sem dados consolidados ainda.
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 border-b border-[#252A33]">
                    <th className="px-3 py-1.5 font-medium">Programa</th>
                    <th className="px-2 py-1.5 font-medium w-20">Fonte</th>
                    <th className="px-2 py-1.5 font-medium text-right w-14">Pico</th>
                    <th className="px-3 py-1.5 font-medium text-right w-16">Média</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252A33]">
                  {data.programRanking.slice(0, 5).map((p, idx) => (
                    <tr key={`${p.source}-${p.title}-${idx}`} className="text-slate-200">
                      <td className="px-3 py-1.5 truncate max-w-[190px]" title={p.title}>
                        {p.title}
                      </td>
                      <td className={`px-2 py-1.5 text-[11px] whitespace-nowrap ${sourceTextClass(p.source)}`}>
                        {sourceLabel(p.source)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {p.peakViewers}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-400">
                        {p.avgViewers.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg overflow-hidden">
            <div className="px-3 py-2 border-b border-[#252A33] text-xs font-medium text-slate-300">
              Registro minuto a minuto
            </div>
            {recentMinutes.length === 0 ? (
              <div className="px-3 py-4 text-xs text-slate-500">
                Nenhum acesso ao fluxo de vídeo registrado neste período.
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 border-b border-[#252A33]">
                    <th className="px-3 py-1.5 font-medium w-16">Hora</th>
                    <th className="px-2 py-1.5 font-medium">No ar</th>
                    <th className="px-2 py-1.5 font-medium text-right w-14">Únicos</th>
                    <th className="px-3 py-1.5 font-medium text-right w-20">Tráfego</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252A33]">
                  {recentMinutes.map((row) => (
                    <tr key={row.minuteTs} className="text-slate-200">
                      <td className="px-3 py-1.5 font-mono text-slate-400 tabular-nums">
                        {row.label}
                      </td>
                      <td className="px-2 py-1.5 truncate max-w-[180px]" title={row.programTitle}>
                        <span className={`mr-1.5 text-[10px] ${sourceTextClass(row.source)}`}>●</span>
                        {row.programTitle || "Aguardando"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                        {row.uniqueViewers}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-400">
                        {formatBytes(row.bytesServed)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Consolidated Playout & Commercial As-Run Report */}
        <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg overflow-hidden">
          <div className="px-3 py-2.5 border-b border-[#252A33] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-slate-200">
                Relatório de Exibição e Audiência
              </div>
              {reportData && (
                <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  {reportData.summary.programsCount} programas · {reportData.summary.commercialsCount} comerciais · {formatDurationShort(reportData.summary.totalDurationSeconds)} exibidos
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-[#13161B] border border-[#252A33]">
                {(["today", "7d", "30d"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReportPeriod(p)}
                    className={`px-2 py-1 text-[11px] rounded cursor-pointer transition-colors ${
                      reportPeriod === p
                        ? "bg-[#252A33] text-slate-100 font-medium"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {p === "today" ? "Hoje" : p === "7d" ? "7 dias" : "30 dias"}
                  </button>
                ))}
              </div>
              <select
                value={reportType}
                onChange={(e) => setReportType(e.target.value as "all" | "program" | "commercial")}
                className="bg-[#13161B] border border-[#252A33] rounded-md px-2 py-1 text-[11px] text-slate-200 outline-none"
              >
                <option value="all">Todos</option>
                <option value="program">Programas</option>
                <option value="commercial">Comerciais</option>
              </select>
              <a
                href={`/api/analytics/playout?period=${reportPeriod}&type=${reportType}&format=csv`}
                download
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1B1F26] hover:bg-[#252A33] border border-[#252A33] text-[11px] text-slate-200"
              >
                <Download className="w-3 h-3" />
                <span>CSV</span>
              </a>
            </div>
          </div>

          {!reportData || reportData.entries.length === 0 ? (
            <div className="px-3 py-5 text-xs text-slate-500">
              Nenhuma exibição registrada para este filtro.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 border-b border-[#252A33]">
                    <th className="px-3 py-1.5 font-medium w-32">Data/Hora</th>
                    <th className="px-2 py-1.5 font-medium">Título</th>
                    <th className="px-2 py-1.5 font-medium w-24">Tipo</th>
                    <th className="px-2 py-1.5 font-medium text-right w-20">Duração</th>
                    <th className="px-3 py-1.5 font-medium text-right w-24">Pico</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#252A33]">
                  {reportData.entries.slice(0, 15).map((item) => (
                    <tr key={item.id} className="text-slate-200">
                      <td className="px-3 py-1.5 font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                        {new Date(item.playedAt).toLocaleString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-2 py-1.5 truncate max-w-[260px]" title={item.title}>
                        {item.title}
                      </td>
                      <td className={`px-2 py-1.5 text-[11px] ${item.type === "commercial" ? "text-amber-400" : "text-emerald-400"}`}>
                        {item.type === "commercial" ? "Comercial" : item.category}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums text-slate-400">
                        {formatDurationShort(item.durationSeconds)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-300">
                        {item.audiencePeak !== null ? item.audiencePeak : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
