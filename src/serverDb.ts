/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as fs from "fs";
import * as path from "path";
import { Content, Asset, PlaylistScheduleItem, PlayoutConfig, NowPlayingState, PlayoutLog, ContentCategory, AssetType, CustomOverlay, Series, ShortcutFolder, ProgramSchedule, Playlist } from "./types.js";

const DB_DIR = process.env.USER_DATA_PATH 
  ? path.join(process.env.USER_DATA_PATH, "data")
  : path.join(process.cwd(), "data");
const DB_FILE = path.join(DB_DIR, "database.json");

export interface DatabaseSchema {
  contents: Content[];
  assets: Asset[];
  schedules: PlaylistScheduleItem[];
  config: PlayoutConfig;
  nowPlaying: NowPlayingState;
  logs: PlayoutLog[];
  customOverlays: CustomOverlay[];
  series?: Series[];
  folders?: ShortcutFolder[];
  programSchedules?: ProgramSchedule[];
  playlists?: Playlist[];
}

const DEFAULT_CONTENTS: Content[] = [];

const DEFAULT_ASSETS: Asset[] = [];

const DEFAULT_SCHEDULES: PlaylistScheduleItem[] = [];

const DEFAULT_CONFIG: PlayoutConfig = {
  stationName: "FPlayout TV",
  operatorName: "Operador MCR",
  operatorPin: "",
  noRepeatIntervalMinutes: 30,
  playoutMode: "continuous",
  emergencyActive: false,
  emergencyText: "SINAL TEMPORARIAMENTE FORA DO AR - FPLAYOUT",
  autoSkipIntroOutro: false,
  hideBreaksFromApi: false,
  showAutoWatermark: true,
  showAutoLowerThird: true,
  stremioAddons: [],
  showAutoRatingBadge: true,
  autoWatermarkText: "FPLAYOUT",
  autoWatermarkImageUrl: "",
  autoWatermarkPosition: "top-right",
  autoWatermarkColor: "#6366f1",
  autoWatermarkOpacity: 0.9,
  autoWatermarkProgramOnly: false,
  autoLowerThirdNowLabel: "NO AR",
  autoLowerThirdNextLabel: "A SEGUIR",
  autoLowerThirdAccentColor: "#6366f1",
  autoLowerThirdPosition: "bottom-left",
  autoLowerThirdMode: "always",
  autoRatingPosition: "bottom-right",
  autoRatingDurationSeconds: 15,
  autoRatingDefault: "L",
  vpsEcoMode: true,
  vpsPollIntervalMs: 2000,
  vpsMaxCacheMB: 3072,
  vpsHardwareProfile: "vps_basic",
  webTvAutoBroadcast: true,
  webTvPreset: "720p",
  webTvWidth: 1280,
  webTvHeight: 720,
  webTvBitrateKbps: 4200,
  webTvFps: 30,
  webTvAudioKbps: 192,
  webTvKeyintSeconds: 2,
  hlsDelaySeconds: 0,
  renderBufferSeconds: 2,
  ffplayoutLiteInitialized: false,
  playoutEngine: "auto",
  liquidsoapControlPort: 1234,
  liquidsoapHarborPort: 8085,
  liquidsoapNormalizeAudio: true,
  liquidsoapTargetLufs: -16,
  liquidsoapSegmentDuration: 2,
  liquidsoapSegments: 70,
  liquidsoapUseOverlay: true,
  liquidsoapUseCustomScript: false,
  encoderHardware: "auto",
  encoderPreset: "ultrafast",
  rtmpPushUrl: "",
  rtmpPushPreset: "720p",
  rtmpIngestEnabled: true,
  rtmpIngestPort: 1935,
  rtmpIngestKey: "",
  rtmpAutoTakeover: true,
  debridSyncUrl: "",
  subtitlesBurnForced: true,
  subtitlesBurnAllDialogue: false,
  subtitlesCcInM3u8: true,
  subtitlesPreferredLang: "por,pt,pob,pt-br",
  subtitlesFontSize: 22
};

const DEFAULT_NOW_PLAYING: NowPlayingState = {
  isPlaying: true,
  currentContent: null,
  startedAt: 0,
  elapsedSeconds: 0,
  isBreakActive: false,
  currentBreakAsset: null,
  breakQueue: [],
  breakElapsedSeconds: 0,
  nextContent: null,
  afterContent: null,
  emergencyActive: false,
  emergencyText: "SINAL TEMPORARIAMENTE FORA DO AR - FPLAYOUT",
  serverTime: Date.now()
};

const DEFAULT_CUSTOM_OVERLAYS: CustomOverlay[] = [
  {
    id: "o-1",
    name: "Barra Dinâmica de Notícias (Ticker)",
    active: true,
    zIndex: 10,
    createdAt: Date.now() - 50000,
    code: `<div style="position: absolute; bottom: 0; left: 0; right: 0; height: 50px; background: rgba(15, 23, 42, 0.95); border-top: 3px solid #3b82f6; display: flex; align-items: center; justify-content: space-between; padding: 0 20px; box-sizing: border-box; font-family: 'Inter', system-ui, sans-serif; z-index: 999; color: white;">
  <div style="background: #3b82f6; color: white; padding: 6px 12px; font-weight: 800; border-radius: 4px; font-size: 13px; margin-right: 15px; white-space: nowrap; box-shadow: 0 0 10px rgba(59, 130, 246, 0.5); letter-spacing: 1px;">FPLAYOUT NEWS</div>
  <marquee style="font-size: 14px; flex-grow: 1; font-weight: 500; letter-spacing: 0.5px;">CANAL FPLAYOUT EXIBINDO PROGRAMAÇÃO LINEAR AUTOMÁTICA • TRANSMISSÃO PROFISSIONAL EM HLS (.M3U8), M3U E EPG • AUTOMAÇÃO DE BREAKS E OVERLAYS EM TEMPO REAL!</marquee>
  <div id="overlay-clock-layer" style="background: rgba(30, 41, 59, 1); border: 1px solid rgba(255,255,255,0.15); padding: 6px 12px; font-weight: 700; font-family: monospace; font-size: 14px; border-radius: 4px; margin-left: 15px; white-space: nowrap; min-width: 80px; text-align: center; color: #60a5fa; box-shadow: inset 0 0 5px rgba(0,0,0,0.5);">00:00:00</div>
</div>
<script>
  (function() {
    function updateClock() {
      const el = document.getElementById('overlay-clock-layer');
      if (el) {
        const d = new Date();
        el.innerText = d.toLocaleTimeString('pt-BR');
      }
    }
    updateClock();
    setInterval(updateClock, 1000);
  })();
</script>`
  },
  {
    id: "o-2",
    name: "Letreiro Glowing Transmissão",
    active: false,
    zIndex: 20,
    createdAt: Date.now() - 40000,
    code: `<div style="position: absolute; top: 110px; right: 56px; background: rgba(0,0,0,0.85); border: 2px solid #6366f1; color: #818cf8; padding: 8px 16px; font-family: 'Inter', sans-serif; font-size: 11px; font-weight: 800; border-radius: 6px; box-shadow: 0 0 15px rgba(99, 102, 241, 0.4); text-transform: uppercase; letter-spacing: 2px; animation: glowPulse 2.5s infinite; z-index: 1000;">
  Sinal Digital • FPLAYOUT HD
</div>
<style>
  @keyframes glowPulse {
    0% { opacity: 0.9; transform: scale(1); box-shadow: 0 0 15px rgba(99, 102, 241, 0.4); }
    50% { opacity: 1; transform: scale(1.03); box-shadow: 0 0 25px rgba(99, 102, 241, 0.8); }
    100% { opacity: 0.9; transform: scale(1); box-shadow: 0 0 15px rgba(99, 102, 241, 0.4); }
  }
</style>`
  },
  {
    id: "o-3",
    name: "Logomarca (Watermark Canal)",
    active: true,
    zIndex: 30,
    createdAt: Date.now() - 30000,
    code: `<div style="position: absolute; top: 40px; right: 56px; display: flex; align-items: center; gap: 8px; background: rgba(0,0,0,0.45); backdrop-filter: blur(8px); padding: 8px 16px; border-radius: 99px; border: 1px solid rgba(255,255,255,0.15); font-family: 'Inter', sans-serif; box-shadow: 0 4px 15px rgba(0,0,0,0.3); z-index: 80;">
  <span style="width: 7px; height: 7px; background: #6366f1; border-radius: 50%; box-shadow: 0 0 8px #6366f1; animation: watermarkPulse 2s infinite;"></span>
  <span style="font-size: 10px; font-weight: 900; letter-spacing: 2px; color: rgba(255,255,255,0.9); font-family: monospace;">FPLAYOUT</span>
</div>
<style>
  @keyframes watermarkPulse {
    0%, 100% { opacity: 0.6; }
    50% { opacity: 1; }
  }
</style>`
  },
  {
    id: "o-4-lt",
    name: "Lower Third Dinâmico (No Ar / A Seguir)",
    active: true,
    zIndex: 40,
    createdAt: Date.now() - 25000,
    code: `<div id="custom-lower-third" style="position: absolute; bottom: 48px; left: 56px; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(255, 255, 255, 0.12); border-left: 5px solid #6366f1; font-family: 'Inter', sans-serif; padding: 16px; border-radius: 12px; width: 340px; color: white; display: none; transition: all 0.5s ease; opacity: 0; transform: translateX(-30px); z-index: 90; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="font-size: 9px; text-transform: uppercase; background: rgba(99, 102, 241, 0.25); color: #818cf8; font-weight: 800; padding: 2px 8px; border-radius: 4px; display: inline-block; margin-bottom: 8px; letter-spacing: 1px;">NO AR</div>
  <div id="lower-third-show-title" style="font-size: 14px; font-weight: 800; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">Carregando...</div>
  
  <div id="lower-third-next-container" style="border-top: 1px solid rgba(255,255,255,0.1); margin-top: 8px; padding-top: 8px; display: none;">
    <div style="font-size: 8px; color: rgba(255,255,255,0.4); text-transform: uppercase; font-family: monospace; letter-spacing: 1px;">A SEGUIR</div>
    <div id="lower-third-next-title" style="font-size: 11px; color: rgba(255,255,255,0.8); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">-</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('custom-lower-third');
    const titleEl = document.getElementById('lower-third-show-title');
    const nextBox = document.getElementById('lower-third-next-container');
    const nextTitle = document.getElementById('lower-third-next-title');
    
    function checkStatus() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(-30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          titleEl.innerText = data.currentContent.title;
          
          if (data.nextContent) {
            nextBox.style.display = 'block';
            nextTitle.innerText = data.nextContent.title;
          } else {
            nextBox.style.display = 'none';
          }
          
          const elapsed = data.elapsedSeconds || 0;
          
          // Show on first 12s, then 12s every 5 minutes (300s)
          const shouldShow = (elapsed >= 1 && elapsed <= 12) || (elapsed > 12 && elapsed % 300 >= 1 && elapsed % 300 <= 12);
          
          if (shouldShow) {
            el.style.display = 'block';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(-30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkStatus, 3000);
    checkStatus();
  })();
</script>`
  },
  {
    id: "o-5-classind-l",
    name: "Selo - Classificação Livre (L)",
    active: true,
    zIndex: 50,
    createdAt: Date.now() - 20000,
    code: `<div id="selo-classind-l" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="width: 44px; height: 44px; background: #10b981; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: white; box-shadow: inset 0 0 10px rgba(0,0,0,0.2);">L</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #34d399; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase; tracking-wide: 0.5px;">Livre para todos os públicos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-l');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === 'L' || rating === 'G' || rating === '' || rating === 'LIVRE';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-6-classind-10",
    name: "Selo - Classificação 10 Anos",
    active: true,
    zIndex: 51,
    createdAt: Date.now() - 19000,
    code: `<div id="selo-classind-10" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="width: 44px; height: 44px; background: #3b82f6; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: white; box-shadow: inset 0 0 10px rgba(0,0,0,0.2);">10</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #60a5fa; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase;">Não recomendado para menores de 10 anos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-10');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === '10' || rating === 'PG';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-7-classind-12",
    name: "Selo - Classificação 12 Anos",
    active: true,
    zIndex: 52,
    createdAt: Date.now() - 18000,
    code: `<div id="selo-classind-12" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="width: 44px; height: 44px; background: #eab308; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: #020617; box-shadow: inset 0 0 10px rgba(0,0,0,0.15);">12</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #facc15; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase;">Não recomendado para menores de 12 anos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-12');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === '12';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-8-classind-14",
    name: "Selo - Classificação 14 Anos",
    active: true,
    zIndex: 53,
    createdAt: Date.now() - 17000,
    code: `<div id="selo-classind-14" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="width: 44px; height: 44px; background: #f97316; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: white; box-shadow: inset 0 0 10px rgba(0,0,0,0.2);">14</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #fb923c; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase;">Não recomendado para menores de 14 anos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-14');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === '14' || rating === 'PG-13';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-9-classind-16",
    name: "Selo - Classificação 16 Anos",
    active: true,
    zIndex: 54,
    createdAt: Date.now() - 16000,
    code: `<div id="selo-classind-16" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="width: 44px; height: 44px; background: #ef4444; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: white; box-shadow: inset 0 0 10px rgba(0,0,0,0.2);">16</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #f87171; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase;">Não recomendado para menores de 16 anos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-16');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === '16';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-10-classind-18",
    name: "Selo - Classificação 18 Anos",
    active: true,
    zIndex: 55,
    createdAt: Date.now() - 15000,
    code: `<div id="selo-classind-18" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15,23,42,0.95); border: 1px solid #dc2626; border-radius: 12px; padding: 12px 16px; display: none; align-items: center; gap: 12px; font-family: 'Inter', sans-serif; transition: all 0.5s ease; opacity: 0; transform: translateX(30px); z-index: 95; box-shadow: 0 10px 25px rgba(0,0,0,0.6);">
  <div style="width: 44px; height: 44px; background: #000000; border: 2px solid #dc2626; border-radius: 8px; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 900; color: #dc2626; box-shadow: inset 0 0 10px rgba(220,38,38,0.2);">18</div>
  <div style="display: flex; flex-direction: column;">
    <div style="font-size: 9px; font-weight: 700; color: #ef4444; font-family: monospace; letter-spacing: 1px;">CLASSIFICAÇÃO</div>
    <div style="font-size: 11px; font-weight: 800; color: rgba(255,255,255,0.9); text-transform: uppercase;">Não recomendado para menores de 18 anos</div>
  </div>
</div>

<script>
  (function() {
    const el = document.getElementById('selo-classind-18');
    
    function checkClassind() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive) {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 500);
            return;
          }
          
          const rating = String(data.currentContent.ratingTag || '').trim().toUpperCase();
          const elapsed = data.elapsedSeconds || 0;
          
          const isMatch = rating === '18' || rating === 'R' || rating === 'NC-17';
          const shouldShow = isMatch && (elapsed >= 2 && elapsed <= 14);
          
          if (shouldShow) {
            el.style.display = 'flex';
            setTimeout(() => {
              el.style.opacity = '1';
              el.style.transform = 'translateX(0)';
            }, 50);
          } else {
            el.style.opacity = '0';
            el.style.transform = 'translateX(30px)';
            setTimeout(() => { el.style.display = 'none'; }, 505);
          }
        })
        .catch(err => console.error(err));
    }
    
    setInterval(checkClassind, 2500);
    checkClassind();
  })();
</script>`
  },
  {
    id: "o-ecp",
    name: "Overlay ECP (A Seguir - Faltando 30s-10s)",
    active: true,
    zIndex: 90,
    createdAt: Date.now() - 5000,
    code: `<div id="ecp-overlay-container" style="position: absolute; bottom: 48px; right: 56px; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(255, 255, 255, 0.15); border-left: 5px solid #10b981; font-family: 'Inter', sans-serif; padding: 18px; border-radius: 12px; width: 320px; color: white; transition: all 0.5s cubic-bezier(0.16, 1, 0.3, 1); opacity: 0; transform: translateY(30px); z-index: 95; box-shadow: 0 10px 30px rgba(0,0,0,0.6); display: none;">
  <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
    <div style="font-size: 9px; text-transform: uppercase; background: rgba(16, 185, 129, 0.2); color: #34d399; font-weight: 800; padding: 2px 8px; border-radius: 4px; letter-spacing: 1px;">A SEGUIR</div>
    <div style="font-size: 9px; color: rgba(255, 255, 255, 0.4); font-family: monospace;" id="ecp-countdown">30s</div>
  </div>
  <div id="ecp-next-title" style="font-size: 14px; font-weight: 800; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #f8fafc; margin-bottom: 4px;">Carregando...</div>
  <div id="ecp-next-details" style="font-size: 10px; color: rgba(255, 255, 255, 0.5); font-weight: 500; font-family: monospace;">Aguarde o início automático.</div>
</div>

<script>
  (function() {
    const el = document.getElementById('ecp-overlay-container');
    const titleEl = document.getElementById('ecp-next-title');
    const countdownEl = document.getElementById('ecp-countdown');
    const detailsEl = document.getElementById('ecp-next-details');
    
    let isShowing = false;

    function checkStatus() {
      fetch('/api/overlays')
        .then(res => res.json())
        .then(data => {
          if (!data || !data.currentContent || data.isBreakActive || data.emergencyActive || !data.isPlaying) {
            hideEcp();
            return;
          }

          const duration = data.duration || 0;
          const elapsed = data.elapsedSeconds || 0;
          const remaining = duration - elapsed;

          const shouldShow = remaining <= 30 && remaining >= 0;

          if (shouldShow && data.nextContent) {
            titleEl.innerText = data.nextContent.title;
            countdownEl.innerText = Math.max(0, Math.round(remaining)) + 's';
            
            const nextType = data.nextContent.type || 'Programa';
            detailsEl.innerText = 'CATEGORIA: ' + nextType.toUpperCase();

            showEcp();
          } else {
            hideEcp();
          }
        })
        .catch(err => console.error(err));
    }

    function showEcp() {
      if (isShowing) return;
      isShowing = true;
      el.style.display = 'block';
      setTimeout(() => {
        el.style.opacity = '1';
        el.style.transform = 'translateY(0)';
      }, 50);
    }

    function hideEcp() {
      if (!isShowing) return;
      isShowing = false;
      el.style.opacity = '0';
      el.style.transform = 'translateY(30px)';
      setTimeout(() => {
        if (!isShowing) el.style.display = 'none';
      }, 500);
    }

    setInterval(checkStatus, 1000);
    checkStatus();
  })();
</script>`
  },
  {
    id: "o-filme",
    name: "Overlay Padrão: Filmes",
    active: true,
    zIndex: 15,
    createdAt: Date.now() - 5000,
    targetCategories: ["filmes"],
    code: `<div style="position: absolute; top: 40px; left: 40px; background: rgba(0, 0, 0, 0.7); padding: 10px 20px; border-radius: 8px; border-left: 4px solid #f59e0b; color: white; font-family: 'Inter', sans-serif;">
  <div style="font-size: 12px; color: #f59e0b; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">Sessão de Filmes</div>
  <div style="font-size: 24px; font-weight: 800; margin-top: 4px;">{agora}</div>
</div>`
  },
  {
    id: "o-serie",
    name: "Overlay Padrão: Séries",
    active: true,
    zIndex: 15,
    createdAt: Date.now() - 4000,
    targetCategories: ["series"],
    code: `<div style="position: absolute; top: 40px; left: 40px; background: rgba(0, 0, 0, 0.7); padding: 10px 20px; border-radius: 8px; border-left: 4px solid #8b5cf6; color: white; font-family: 'Inter', sans-serif;">
  <div style="font-size: 12px; color: #8b5cf6; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">Séries</div>
  <div style="font-size: 24px; font-weight: 800; margin-top: 4px;">{agora}</div>
</div>`
  },
  {
    id: "o-news",
    name: "Overlay Padrão: Jornalismo",
    active: true,
    zIndex: 15,
    createdAt: Date.now() - 3000,
    targetCategories: ["news"],
    code: `<div style="position: absolute; bottom: 80px; left: 40px; background: rgba(185, 28, 28, 0.9); padding: 15px 25px; border-radius: 4px; color: white; font-family: 'Inter', sans-serif; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
  <div style="font-size: 14px; font-weight: bold; text-transform: uppercase; letter-spacing: 2px; opacity: 0.9;">AO VIVO • JORNALISMO</div>
  <div style="font-size: 28px; font-weight: 900; margin-top: 5px;">{agora}</div>
</div>`
  }
];

export class PlayoutDatabase {
  private data: DatabaseSchema;

  constructor() {
    this.data = this.load();
  }

  private load(): DatabaseSchema {
    if (!fs.existsSync(DB_DIR)) {
      try {
        fs.mkdirSync(DB_DIR, { recursive: true });
      } catch (err) {
        console.error("Erro criando diretório de dados", err);
      }
    }

    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = fs.readFileSync(DB_FILE, "utf-8");
        const parsed = JSON.parse(raw) as DatabaseSchema;
        const sanitizedConfig: any = { ...DEFAULT_CONFIG, ...(parsed.config || {}) };
        for (const legacyKey of [
          "obsHost",
          "obsPort",
          "obsPassword",
          "obsEnabled",
          "obsPlayoutSceneName",
          "pauseOnNonPlayoutScene",
          "vpsFpsLimit",
          "vpsDisableOverlaysBlur"
        ]) {
          delete sanitizedConfig[legacyKey];
        }
        const sanitizedNowPlaying: any = { ...DEFAULT_NOW_PLAYING, ...(parsed.nowPlaying || {}) };
        for (const legacyNpKey of [
          "currentObsScene",
          "isHeldByObsScene",
          "obsHoldReason",
          "isObsConnected"
        ]) {
          delete sanitizedNowPlaying[legacyNpKey];
        }
        // Make sure fields exist
        return {
          contents: parsed.contents || DEFAULT_CONTENTS,
          assets: parsed.assets || DEFAULT_ASSETS,
          schedules: parsed.schedules || DEFAULT_SCHEDULES,
          config: sanitizedConfig,
          nowPlaying: sanitizedNowPlaying,
          logs: parsed.logs || [],
          customOverlays: (() => {
            const list = parsed.customOverlays || [...DEFAULT_CUSTOM_OVERLAYS];
            ["o-ecp", "o-filme", "o-serie", "o-news"].forEach(defaultId => {
              if (!list.some(o => o.id === defaultId)) {
                const defaultItem = DEFAULT_CUSTOM_OVERLAYS.find(o => o.id === defaultId);
                if (defaultItem) {
                  list.push(defaultItem);
                }
              }
            });
            return list;
          })(),
          series: parsed.series || [],
          folders: parsed.folders || [],
          programSchedules: parsed.programSchedules || [],
          playlists: parsed.playlists || []
        };
      } catch (e) {
        console.error("Erro lendo banco de dados. Recriando padrão...", e);
        return this.getDefaultSchema();
      }
    } else {
      const defaultValue = this.getDefaultSchema();
      this.save(defaultValue);
      return defaultValue;
    }
  }

  private getDefaultSchema(): DatabaseSchema {
    return {
      contents: [...DEFAULT_CONTENTS],
      assets: [...DEFAULT_ASSETS],
      schedules: [...DEFAULT_SCHEDULES],
      config: { ...DEFAULT_CONFIG },
      nowPlaying: { ...DEFAULT_NOW_PLAYING },
      logs: [],
      customOverlays: [...DEFAULT_CUSTOM_OVERLAYS],
      series: [],
      folders: [],
      programSchedules: [],
      playlists: []
    };
  }

  private throttleTimeout: NodeJS.Timeout | null = null;
  private lastWriteTime: number = 0;
  private readonly THROTTLE_MS = 10000; // write to disk at most every 10 seconds

  public save(dataToSave?: DatabaseSchema) {
    if (dataToSave) {
      this.data = dataToSave;
    }
    if (this.throttleTimeout) {
      clearTimeout(this.throttleTimeout);
      this.throttleTimeout = null;
    }
    this.lastWriteTime = Date.now();
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(this.data, null, 2), "utf-8");
    } catch (err) {
      console.error("Erro escrevendo banco de dados", err);
    }
  }

  public saveThrottled() {
    const now = Date.now();
    const timeSinceLastWrite = now - this.lastWriteTime;

    if (timeSinceLastWrite >= this.THROTTLE_MS) {
      this.save();
    } else {
      if (!this.throttleTimeout) {
        const delay = this.THROTTLE_MS - timeSinceLastWrite;
        this.throttleTimeout = setTimeout(() => {
          this.throttleTimeout = null;
          this.save();
        }, delay);
      }
    }
  }

  // Contents
  public getContents(): Content[] {
    return this.data.contents;
  }

  public addContent(content: Content) {
    this.data.contents.push(content);
    this.save();
  }

  public updateContent(content: Content) {
    this.data.contents = this.data.contents.map(c => c.id === content.id ? content : c);
    this.save();
  }

  public deleteContent(id: string) {
    this.data.contents = this.data.contents.filter(c => c.id !== id);
    // Also remove from schedules
    this.data.schedules = this.data.schedules.filter(s => s.contentId !== id);
    this.reorderSchedules();
    this.save();
  }

  public deleteMultipleContents(ids: string[]) {
    this.data.contents = this.data.contents.filter(c => !ids.includes(c.id));
    this.data.schedules = this.data.schedules.filter(s => !ids.includes(s.contentId));
    this.reorderSchedules();
    this.save();
  }

  public clearAllContents() {
    this.data.contents = [];
    this.data.schedules = [];
    this.save();
  }

  // Assets
  public getAssets(): Asset[] {
    return this.data.assets;
  }

  public addAsset(asset: Asset) {
    this.data.assets.push(asset);
    this.save();
  }

  public updateAsset(asset: Asset) {
    this.data.assets = this.data.assets.map(a => a.id === asset.id ? asset : a);
    this.save();
  }

  public deleteAsset(id: string) {
    this.data.assets = this.data.assets.filter(a => a.id !== id);
    this.save();
  }

  // Schedules
  public getSchedules(): PlaylistScheduleItem[] {
    return this.data.schedules.sort((a,b) => a.order - b.order);
  }

  public setSchedules(schedules: PlaylistScheduleItem[]) {
    this.data.schedules = schedules;
    this.reorderSchedules();
    this.save();
  }

  private reorderSchedules() {
    this.data.schedules = this.data.schedules
      .sort((a,b) => a.order - b.order)
      .map((item, idx) => ({ ...item, order: idx + 1 }));
  }

  // Config
  public getConfig(): PlayoutConfig {
    return this.data.config;
  }

  public updateConfig(config: Partial<PlayoutConfig>) {
    const cleanUpdates: any = {};
    for (const key of Object.keys(config)) {
      const val = (config as any)[key];
      if (val !== undefined) {
        cleanUpdates[key] = val;
      }
    }
    this.data.config = { ...this.data.config, ...cleanUpdates };
    this.save();
  }

  // Now Playing State
  public getNowPlaying(): NowPlayingState {
    return this.data.nowPlaying;
  }

  public updateNowPlaying(state: Partial<NowPlayingState>, forceSaveImmediately: boolean = false) {
    this.data.nowPlaying = { ...this.data.nowPlaying, ...state, serverTime: Date.now() };
    if (forceSaveImmediately) {
      this.save();
    } else {
      this.saveThrottled();
    }
  }

  // Logs
  public getLogs(): PlayoutLog[] {
    return Array.isArray(this.data.logs) ? [...this.data.logs] : [];
  }

  public addLog(log: PlayoutLog) {
    if (!Array.isArray(this.data.logs)) {
      this.data.logs = [];
    }
    this.data.logs.push(log);
    // Rotate safely: keep max 500 entries so database.json stays lightweight
    if (this.data.logs.length > 500) {
      this.data.logs = this.data.logs.slice(-500);
    }
    this.save();
  }

  // Custom Overlays
  public getCustomOverlays(): CustomOverlay[] {
    if (!this.data.customOverlays) {
      this.data.customOverlays = [];
    }
    return this.data.customOverlays;
  }

  public addCustomOverlay(overlay: CustomOverlay) {
    if (!this.data.customOverlays) {
      this.data.customOverlays = [];
    }
    this.data.customOverlays.push(overlay);
    this.save();
  }

  public updateCustomOverlay(overlay: CustomOverlay) {
    if (!this.data.customOverlays) {
      this.data.customOverlays = [];
    }
    this.data.customOverlays = this.data.customOverlays.map(o => o.id === overlay.id ? overlay : o);
    this.save();
  }

  public deleteCustomOverlay(id: string) {
    if (!this.data.customOverlays) {
      this.data.customOverlays = [];
    }
    this.data.customOverlays = this.data.customOverlays.filter(o => o.id !== id);
    this.save();
  }

  // Series CRUD
  public getSeries(): Series[] {
    if (!this.data.series) {
      this.data.series = [];
    }
    return this.data.series;
  }

  public addSeries(series: Series) {
    if (!this.data.series) {
      this.data.series = [];
    }
    this.data.series.push(series);
    this.save();
  }

  public updateSeries(series: Series) {
    if (!this.data.series) {
      this.data.series = [];
    }
    this.data.series = this.data.series.map(s => s.id === series.id ? series : s);
    this.save();
  }

  public deleteSeries(id: string) {
    if (!this.data.series) {
      this.data.series = [];
    }
    this.data.series = this.data.series.filter(s => s.id !== id);
    this.save();
  }

  // Folders CRUD
  public getFolders(): ShortcutFolder[] {
    if (!this.data.folders) {
      this.data.folders = [];
    }
    return this.data.folders;
  }

  public addFolder(folder: ShortcutFolder) {
    if (!this.data.folders) {
      this.data.folders = [];
    }
    if (!this.data.folders.some(f => f.id === folder.id)) {
      this.data.folders.push(folder);
    }
    this.save();
  }

  public updateFolder(folder: ShortcutFolder) {
    if (!this.data.folders) {
      this.data.folders = [];
    }
    this.data.folders = this.data.folders.map(f => f.id === folder.id ? folder : f);
    this.save();
  }

  public deleteFolder(id: string) {
    if (!this.data.folders) {
      this.data.folders = [];
    }
    this.data.folders = this.data.folders.filter(f => f.id !== id);
    this.save();
  }

  // ProgramSchedules CRUD
  public getProgramSchedules(): ProgramSchedule[] {
    if (!this.data.programSchedules) {
      this.data.programSchedules = [];
    }
    return this.data.programSchedules;
  }

  public addProgramSchedule(ps: ProgramSchedule) {
    if (!this.data.programSchedules) {
      this.data.programSchedules = [];
    }
    this.data.programSchedules.push(ps);
    this.save();
  }

  public updateProgramSchedule(ps: ProgramSchedule) {
    if (!this.data.programSchedules) {
      this.data.programSchedules = [];
    }
    this.data.programSchedules = this.data.programSchedules.map(i => i.id === ps.id ? ps : i);
    this.save();
  }

  public deleteProgramSchedule(id: string) {
    if (!this.data.programSchedules) {
      this.data.programSchedules = [];
    }
    this.data.programSchedules = this.data.programSchedules.filter(i => i.id !== id);
    this.save();
  }

  // Playlists CRUD
  public getPlaylists(): Playlist[] {
    if (!this.data.playlists) {
      this.data.playlists = [];
    }
    return this.data.playlists;
  }

  public addPlaylist(p: Playlist) {
    if (!this.data.playlists) {
      this.data.playlists = [];
    }
    this.data.playlists.push(p);
    this.save();
  }

  public updatePlaylist(p: Playlist) {
    if (!this.data.playlists) {
      this.data.playlists = [];
    }
    this.data.playlists = this.data.playlists.map(i => i.id === p.id ? p : i);
    this.save();
  }

  public deletePlaylist(id: string) {
    if (!this.data.playlists) {
      this.data.playlists = [];
    }
    this.data.playlists = this.data.playlists.filter(i => i.id !== id);
    this.save();
  }
}
