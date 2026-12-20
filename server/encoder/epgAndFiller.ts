/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import type { PlayoutDatabase } from "../../src/serverDb.js";
import {
  AssetType,
  ContentCategory,
  type Asset,
  type Content,
  type PlaylistScheduleItem,
  type Series,
} from "../../src/types.js";

function escapeXml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatXmlTvDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())} +0000`
  );
}

function slugifyChannelId(name: string): string {
  const clean = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
  return clean || "fplayout.tv";
}

function resolveScheduleItemMeta(
  item: PlaylistScheduleItem,
  contents: Content[],
  assets: Asset[],
  allSeries: Series[]
): {
  title: string;
  desc: string;
  category: string;
  duration: number;
  icon?: string;
  rating?: string;
} {
  if (item.isBreakItem) {
    return {
      title: item.chapterName || "Intervalo Comercial",
      desc: "Bloco comercial e chamadas da programação.",
      category: "Comercial",
      duration: Math.max(15, Number(item.breakDuration) || 60),
    };
  }

  const direct = contents.find((c) => c.id === item.contentId);
  if (direct) {
    return {
      title: direct.title,
      desc: direct.description || `${direct.type} em exibição na emissora.`,
      category: direct.type || "Programa",
      duration: Math.max(10, Number(item.segmentEnd && item.segmentStart !== undefined ? item.segmentEnd - item.segmentStart : direct.duration) || 300),
      icon: direct.posterUrl || direct.backdropUrl,
      rating: direct.ratingTag,
    };
  }

  const asset = assets.find((a) => a.id === item.contentId);
  if (asset) {
    return {
      title: asset.title,
      desc: `${asset.type} institucional ou comercial.`,
      category: asset.type || "Comercial",
      duration: Math.max(5, Number(asset.duration) || 30),
    };
  }

  if (item.contentId.includes("_ep-")) {
    const [seriesId, epPart] = item.contentId.split("_ep-");
    const series = allSeries.find((s) => s.id === seriesId);
    const ep = series?.episodes?.find((e) => e.id === epPart);
    if (series) {
      return {
        title: ep ? `${series.title} - ${ep.title}` : series.title,
        desc: ep ? `Episódio de ${series.title}.` : `Série ${series.title}.`,
        category: ContentCategory.SERIE,
        duration: Math.max(60, Number(ep?.duration) || 1320),
        icon: series.posterUrl || series.backdropUrl,
      };
    }
  }

  return {
    title: item.chapterName || "Programação",
    desc: "Transmissão linear ao vivo.",
    category: "Programa",
    duration: 300,
  };
}

export interface GapFillReport {
  mode: "off" | "hour" | "half_hour";
  blocksClosed: number;
  insertedCount: number;
  filledSeconds: number;
  remainingGapSeconds: number;
}

export function applyGapFillerToSchedule(params: {
  schedules: PlaylistScheduleItem[];
  contents: Content[];
  assets: Asset[];
  allSeries: Series[];
  targetDate: string;
  startHour?: number;
  startMinute?: number;
  mode: "off" | "hour" | "half_hour";
  toleranceSeconds?: number;
  noRepeatIntervalMinutes?: number;
}): { schedules: PlaylistScheduleItem[]; report: GapFillReport } {
  const mode = params.mode;
  if (mode === "off" || params.schedules.length === 0) {
    return {
      schedules: params.schedules,
      report: { mode: "off", blocksClosed: 0, insertedCount: 0, filledSeconds: 0, remainingGapSeconds: 0 },
    };
  }

  const tolerance = Math.max(0, Math.min(120, Number(params.toleranceSeconds) || 15));
  const boundarySeconds = mode === "half_hour" ? 1800 : 3600;
  const noRepeatMs = Math.max(5, Number(params.noRepeatIntervalMinutes) || 30) * 60 * 1000;

  // Build filler pool prioritizing CALHAU, PROMO, INSTITUCIONAL, COMERCIAL
  const priorityOrder: Record<string, number> = {
    [AssetType.CALHAU]: 4,
    [AssetType.INSTITUCIONAL]: 3,
    [AssetType.PROMO]: 2,
    [AssetType.COMERCIAL]: 1,
    [AssetType.SELO]: 0,
  };

  const validAssets = params.assets
    .filter((a) => a.url && Number(a.duration) > 0 && Number(a.duration) <= 900)
    .sort((a, b) => (priorityOrder[b.type] || 0) - (priorityOrder[a.type] || 0) || (b.weight || 1) - (a.weight || 1));

  // Fallback short vinhetas from contents if no assets exist
  const vinhetaContents = params.contents.filter((c) => {
    const f = (c.folderPath || "").toLowerCase();
    return (
      (f.includes("vinheta") || f.includes("calhau") || c.type === ContentCategory.INSTITUCIONAL) &&
      Number(c.duration) > 0 &&
      Number(c.duration) <= 300
    );
  });

  if (validAssets.length === 0 && vinhetaContents.length === 0) {
    return {
      schedules: params.schedules,
      report: { mode, blocksClosed: 0, insertedCount: 0, filledSeconds: 0, remainingGapSeconds: 0 },
    };
  }

  let totalSeconds = 0;
  for (const s of params.schedules) {
    const meta = resolveScheduleItemMeta(s, params.contents, params.assets, params.allSeries);
    totalSeconds += meta.duration;
  }

  const startOffsetSeconds = (params.startHour ?? 0) * 3600 + (params.startMinute ?? 0) * 60;
  const currentClockSeconds = (startOffsetSeconds + totalSeconds) % 86400;
  const remainder = currentClockSeconds % boundarySeconds;
  let gapSeconds = remainder === 0 ? 0 : boundarySeconds - remainder;

  if (gapSeconds <= tolerance) {
    return {
      schedules: params.schedules,
      report: {
        mode,
        blocksClosed: remainder === 0 ? 1 : 0,
        insertedCount: 0,
        filledSeconds: 0,
        remainingGapSeconds: gapSeconds,
      },
    };
  }

  const now = Date.now();
  const usedAt = new Map<string, number>();
  const inserted: PlaylistScheduleItem[] = [];
  let filledSeconds = 0;
  let nextOrder = params.schedules.length + 1;
  let guard = 0;

  while (gapSeconds > tolerance && guard < 40) {
    guard += 1;
    const hourOfDay = Math.floor(((startOffsetSeconds + totalSeconds + filledSeconds) % 86400) / 3600);

    // Best-fit asset that fits inside gapSeconds + tolerance
    const candidateAssets = validAssets.filter((a) => {
      const dur = Math.max(1, Math.round(Number(a.duration)));
      if (dur > gapSeconds + tolerance) return false;
      const hStart = Number(a.activeHoursStart ?? 0);
      const hEnd = Number(a.activeHoursEnd ?? 23);
      const inHour = hStart <= hEnd ? hourOfDay >= hStart && hourOfDay <= hEnd : hourOfDay >= hStart || hourOfDay <= hEnd;
      if (!inHour) return false;
      const last = usedAt.get(a.id) || 0;
      if (now + filledSeconds * 1000 - last < noRepeatMs && validAssets.length > 2) return false;
      return true;
    });

    if (candidateAssets.length > 0) {
      // Sort by closest fit (prefer Calhau/larger fit when gap is big, exact fit when gap is small)
      candidateAssets.sort((a, b) => {
        const diffA = Math.abs(gapSeconds - a.duration);
        const diffB = Math.abs(gapSeconds - b.duration);
        if (Math.abs(diffA - diffB) < 10) {
          return (priorityOrder[b.type] || 0) - (priorityOrder[a.type] || 0) || (b.weight || 1) - (a.weight || 1);
        }
        return diffA - diffB;
      });
      const picked = candidateAssets[0];
      const dur = Math.max(1, Math.round(Number(picked.duration)));
      inserted.push({
        id: `s-gapfill-${Date.now()}-${guard}-${Math.random().toString(36).slice(2, 6)}`,
        contentId: picked.id,
        chapterName: `[Hora Cheia] ${picked.title}`,
        order: nextOrder++,
      });
      usedAt.set(picked.id, now + filledSeconds * 1000);
      filledSeconds += dur;
      gapSeconds -= dur;
      continue;
    }

    // Fallback to vinheta content
    const candidateVinhetas = vinhetaContents.filter((c) => Number(c.duration) <= gapSeconds + tolerance);
    if (candidateVinhetas.length > 0) {
      candidateVinhetas.sort((a, b) => Math.abs(gapSeconds - a.duration) - Math.abs(gapSeconds - b.duration));
      const picked = candidateVinhetas[0];
      const dur = Math.max(1, Math.round(Number(picked.duration)));
      inserted.push({
        id: `s-gapfill-v-${Date.now()}-${guard}-${Math.random().toString(36).slice(2, 6)}`,
        contentId: picked.id,
        chapterName: `[Hora Cheia] ${picked.title}`,
        order: nextOrder++,
      });
      filledSeconds += dur;
      gapSeconds -= dur;
      continue;
    }

    // Final fallback: repeat shortest valid asset if allowed by tolerance
    const shortestAsset = [...validAssets].sort((a, b) => a.duration - b.duration)[0];
    if (shortestAsset && shortestAsset.duration <= gapSeconds + tolerance) {
      const dur = Math.max(1, Math.round(Number(shortestAsset.duration)));
      inserted.push({
        id: `s-gapfill-r-${Date.now()}-${guard}-${Math.random().toString(36).slice(2, 6)}`,
        contentId: shortestAsset.id,
        chapterName: `[Hora Cheia] ${shortestAsset.title}`,
        order: nextOrder++,
      });
      filledSeconds += dur;
      gapSeconds -= dur;
      continue;
    }

    break;
  }

  return {
    schedules: [...params.schedules, ...inserted],
    report: {
      mode,
      blocksClosed: gapSeconds <= tolerance ? 1 : 0,
      insertedCount: inserted.length,
      filledSeconds,
      remainingGapSeconds: Math.max(0, Math.round(gapSeconds)),
    },
  };
}

export function registerEpgAndIptvRoutes(app: express.Express, db: PlayoutDatabase, port: number) {
  const getOrigin = (req: express.Request): string => {
    const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "http";
    const host = (req.headers["x-forwarded-host"] as string) || req.get("host") || `localhost:${port}`;
    return `${proto}://${host}`;
  };

  const serveXmlTv = (req: express.Request, res: express.Response) => {
    const cfg = db.getConfig();
    const origin = getOrigin(req);
    const stationName = (cfg.stationName || "FPlayout TV").trim();
    const channelId = slugifyChannelId(stationName);
    const daysParam = Math.max(1, Math.min(7, Number(req.query.days) || Number(cfg.epgDaysAhead) || 3));
    const endHorizonMs = Date.now() + daysParam * 24 * 3600 * 1000;
    const logoUrl = cfg.autoWatermarkImageUrl
      ? cfg.autoWatermarkImageUrl.startsWith("/")
        ? `${origin}${cfg.autoWatermarkImageUrl}`
        : cfg.autoWatermarkImageUrl
      : "";

    const contents = db.getContents();
    const assets = db.getAssets();
    const schedules = [...db.getSchedules()].sort((a, b) => a.order - b.order);
    const allSeries = db.getSeries() || [];
    const rules = db.getProgramSchedules() || [];
    const playlists = db.getPlaylists() || [];
    const np = db.getNowPlaying();

    const programmes: Array<{
      startMs: number;
      stopMs: number;
      title: string;
      desc: string;
      category: string;
      icon?: string;
      rating?: string;
    }> = [];

    let cursorMs = Date.now();

    // 1. Currently playing item
    if (np.currentContent) {
      const started = np.startedAt > 0 ? np.startedAt : Date.now() - (np.elapsedSeconds || 0) * 1000;
      const durMs = Math.max(30, Number(np.currentContent.duration) || 300) * 1000;
      const stopMs = Math.max(Date.now() + 10000, started + durMs);
      programmes.push({
        startMs: started,
        stopMs,
        title: np.currentContent.title,
        desc: np.currentContent.description || `${np.currentContent.type} ao vivo em ${stationName}.`,
        category: np.currentContent.type || "Programa",
        icon: np.currentContent.posterUrl || np.currentContent.backdropUrl,
        rating: np.currentContent.ratingTag,
      });
      cursorMs = stopMs;
    }

    // 2. Active playout queue
    for (const s of schedules) {
      if (cursorMs >= endHorizonMs) break;
      const meta = resolveScheduleItemMeta(s, contents, assets, allSeries);
      // Skip duplicating the exact currently playing schedule item
      if (np.currentScheduleItemId && s.id === np.currentScheduleItemId) continue;
      const stopMs = cursorMs + meta.duration * 1000;
      programmes.push({
        startMs: cursorMs,
        stopMs,
        title: meta.title,
        desc: meta.desc,
        category: meta.category,
        icon: meta.icon,
        rating: meta.rating,
      });
      cursorMs = stopMs;
    }

    // 3. Project programSchedule rules across daysAhead if queue doesn't cover the full horizon
    if (rules.length > 0 && cursorMs < endHorizonMs) {
      const baseDay = new Date();
      baseDay.setHours(0, 0, 0, 0);
      for (let d = 0; d < daysParam; d++) {
        const dayDate = new Date(baseDay.getTime() + d * 24 * 3600 * 1000);
        const weekday = dayDate.getDay();
        const yyyy = dayDate.getFullYear();
        const mm = String(dayDate.getMonth() + 1).padStart(2, "0");
        const dd = String(dayDate.getDate()).padStart(2, "0");
        const dateStr = `${yyyy}-${mm}-${dd}`;

        const dayRules = rules
          .filter((r) =>
            r.scheduleType === "event"
              ? r.specificDate === dateStr
              : Array.isArray(r.daysOfWeek) && r.daysOfWeek.includes(weekday)
          )
          .sort((a, b) => a.startTime.localeCompare(b.startTime));

        for (let i = 0; i < dayRules.length; i++) {
          const r = dayRules[i];
          const [sh, sm] = (r.startTime || "00:00").split(":").map(Number);
          const ruleStartMs = new Date(yyyy, dayDate.getMonth(), dayDate.getDate(), sh || 0, sm || 0, 0).getTime();
          if (ruleStartMs < cursorMs) continue;

          let ruleEndMs = ruleStartMs + 3600 * 1000;
          if (r.endTime) {
            const [eh, em] = r.endTime.split(":").map(Number);
            const candidateEnd = new Date(yyyy, dayDate.getMonth(), dayDate.getDate(), eh || 0, em || 0, 0).getTime();
            ruleEndMs = candidateEnd > ruleStartMs ? candidateEnd : candidateEnd + 24 * 3600 * 1000;
          } else if (dayRules[i + 1]) {
            const [nh, nm] = dayRules[i + 1].startTime.split(":").map(Number);
            const nextStart = new Date(yyyy, dayDate.getMonth(), dayDate.getDate(), nh || 0, nm || 0, 0).getTime();
            if (nextStart > ruleStartMs) ruleEndMs = nextStart;
          }

          const pl = r.playlistId ? playlists.find((p) => p.id === r.playlistId) : null;
          programmes.push({
            startMs: ruleStartMs,
            stopMs: Math.min(endHorizonMs, ruleEndMs),
            title: r.name,
            desc: pl
              ? `Bloco programado baseado na playlist "${pl.name}".`
              : `Bloco programado da pasta ${r.folderPath || "/"}.`,
            category: "Programação",
          });
        }
      }
    }

    // Fallback placeholder if nothing is queued so XMLTV remains valid
    if (programmes.length === 0) {
      programmes.push({
        startMs: Date.now(),
        stopMs: endHorizonMs,
        title: `${stationName} - Transmissão Ao Vivo`,
        desc: "Canal linear 24h.",
        category: "TV ao Vivo",
      });
    }

    const lines: string[] = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<!DOCTYPE tv SYSTEM "xmltv.dtd">`,
      `<tv generator-info-name="FPlayout TV" source-info-name="${escapeXml(stationName)}">`,
      `  <channel id="${escapeXml(channelId)}">`,
      `    <display-name lang="pt">${escapeXml(stationName)}</display-name>`,
      ...(logoUrl ? [`    <icon src="${escapeXml(logoUrl)}" />`] : []),
      `  </channel>`,
    ];

    for (const p of programmes.sort((a, b) => a.startMs - b.startMs)) {
      if (p.stopMs <= p.startMs) continue;
      lines.push(
        `  <programme start="${formatXmlTvDate(p.startMs)}" stop="${formatXmlTvDate(p.stopMs)}" channel="${escapeXml(channelId)}">`,
        `    <title lang="pt">${escapeXml(p.title)}</title>`,
        `    <desc lang="pt">${escapeXml(p.desc)}</desc>`,
        `    <category lang="pt">${escapeXml(p.category)}</category>`
      );
      if (p.icon) {
        const fullIcon = p.icon.startsWith("/") ? `${origin}${p.icon}` : p.icon;
        lines.push(`    <icon src="${escapeXml(fullIcon)}" />`);
      }
      if (p.rating) {
        lines.push(`    <rating><value>${escapeXml(p.rating)}</value></rating>`);
      }
      lines.push(`  </programme>`);
    }

    lines.push(`</tv>`, ``);

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=60");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.send(lines.join("\n"));
  };

  const serveIptvM3u = (req: express.Request, res: express.Response) => {
    const cfg = db.getConfig();
    const origin = getOrigin(req);
    const stationName = (cfg.stationName || "FPlayout TV").trim();
    const channelId = slugifyChannelId(stationName);
    const chno = Math.max(1, Number(cfg.iptvChannelNumber) || 1);
    const groupTitle = (cfg.iptvGroupTitle || "TV ao Vivo").trim();
    const logoUrl = cfg.autoWatermarkImageUrl
      ? cfg.autoWatermarkImageUrl.startsWith("/")
        ? `${origin}${cfg.autoWatermarkImageUrl}`
        : cfg.autoWatermarkImageUrl
      : "";
    const epgUrl = `${origin}/api/epg.xml`;
    const streamUrl = `${origin}/live/hls/stream.m3u8`;

    const lines = [
      `#EXTM3U x-tvg-url="${epgUrl}" url-tvg="${epgUrl}"`,
      `#EXTINF:-1 tvg-id="${channelId}" tvg-name="${stationName.replace(/"/g, "'")}" tvg-chno="${chno}" tvg-logo="${logoUrl}" group-title="${groupTitle.replace(/"/g, "'")}",${stationName}`,
      streamUrl,
      "",
    ];

    res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
    res.setHeader("Content-Disposition", `inline; filename="${channelId}.m3u"`);
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.send(lines.join("\n"));
  };

  app.get("/api/epg.xml", serveXmlTv);
  app.get("/epg.xml", serveXmlTv);
  app.get("/api/playlist.m3u", serveIptvM3u);
  app.get("/playlist.m3u", serveIptvM3u);
}
