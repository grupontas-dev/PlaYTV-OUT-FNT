/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, lazy } from "react";
import type { Asset, Content, NowPlayingState, PlaylistScheduleItem, Series } from "../../types.js";

const VtxTimeline24h = lazy(() => import("./VtxTimeline24h.js"));
const SchedulesGrid = lazy(() => import("../SchedulesGrid.js"));
const VisualScheduleGrid = lazy(() => import("../VisualScheduleGrid.js"));
const PlaylistsManager = lazy(() => import("../PlaylistsManager.js"));
const ProgramScheduler = lazy(() => import("../ProgramScheduler.js"));
const AssetsLibrary = lazy(() => import("../AssetsLibrary.js"));

type ScheduleTab = "timeline" | "queue" | "grid" | "playlists" | "rules" | "breaks";

interface VtxScheduleViewProps {
  schedules: (PlaylistScheduleItem & { content: Content | null; series?: Series | null })[];
  contents: Content[];
  assets: Asset[];
  nowPlaying: NowPlayingState | null;
  onRefresh: () => void;
}

export default function VtxScheduleView({
  schedules,
  contents,
  assets,
  nowPlaying,
  onRefresh,
}: VtxScheduleViewProps) {
  const [tab, setTab] = useState<ScheduleTab>("timeline");

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-5 border-b border-[#222732] overflow-x-auto">
        {(
          [
            { id: "timeline", label: "Timeline 24/7" },
            { id: "queue", label: "Fila imediata" },
            { id: "grid", label: "Grade horária" },
            { id: "playlists", label: "Playlists" },
            { id: "rules", label: "Regras" },
            { id: "breaks", label: "Comerciais" },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`pb-3 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap ${
                active ? "border-rose-600 text-slate-100" : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === "timeline" && (
        <VtxTimeline24h
          schedules={schedules}
          contents={contents}
          nowPlaying={nowPlaying}
          onRefresh={onRefresh}
        />
      )}
      {tab === "queue" && (
        <SchedulesGrid
          scheduleItems={schedules}
          contents={contents}
          onRefresh={onRefresh}
          nowPlaying={nowPlaying}
        />
      )}
      {tab === "grid" && <VisualScheduleGrid onRefreshAll={onRefresh} nowPlaying={nowPlaying} />}
      {tab === "playlists" && <PlaylistsManager onRefresh={onRefresh} />}
      {tab === "rules" && <ProgramScheduler onCompiled={onRefresh} />}
      {tab === "breaks" && (
        <AssetsLibrary assets={assets} onRefresh={onRefresh} onOpenGoogleAds={() => {}} />
      )}
    </div>
  );
}
