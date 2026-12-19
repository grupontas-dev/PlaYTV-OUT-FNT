/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export enum ContentCategory {
  FILME = "Filme",
  SERIE = "Série",
  ANIME = "Anime",
  JORNAL = "Jornal",
  PROGRAMA = "Programa",
  EVENTO_AO_VIVO = "Evento Ao Vivo",
  INSTITUCIONAL = "Institucional",
  MUSICA = "Música"
}

export enum AssetType {
  COMERCIAL = "Comercial",
  PROMO = "Promo",
  SELO = "Selo",
  INSTITUCIONAL = "Institucional",
  CALHAU = "Calhau"
}

export interface Content {
  id: string;
  title: string;
  type: ContentCategory;
  url: string;
  duration: number; // in seconds
  overlay: string;  // e.g., "filme", "serie", "anime", "news", "off"
  breaks: number[]; // point of breaks in seconds (e.g., [435, 870])
  createdAt: number;
  overlayIds?: string[];
  introStart?: number;
  introEnd?: number;
  outroStart?: number;
  outroEnd?: number;
  tmdbId?: string;
  backdropUrl?: string;
  posterUrl?: string;
  folderPath?: string;
  description?: string;
  ratingTag?: string; // Classificação indicativa (e.g. "L", "10", "12", "14", "16", "18")
  tmdbRating?: number; // TMDB rating score
  durationNeedsAttention?: boolean; // Flag to indicate if human attention is needed for duration
  originalFilename?: string; // Real-Debrid original filename to prevent duplicates
}

export interface Asset {
  id: string;
  title: string;
  type: AssetType;
  url: string;
  duration: number; // in seconds
  weight: number;   // weight (e.g., 1 to 10)
  activeHoursStart: number; // 0-23
  activeHoursEnd: number;   // 0-23
  activeDateStart?: string; // e.g. "2026-12-01"
  activeDateEnd?: string;   // e.g. "2026-12-25"
  lastPlayed: number;       // timestamp of last playback
  createdAt: number;
  overlayIds?: string[];
}

export interface PlaylistScheduleItem {
  id: string;
  contentId: string;
  order: number;
  segmentStart?: number;
  segmentEnd?: number;
  chapterName?: string;
  overlayOverride?: string;
  overlayIds?: string[];
  seriesId?: string; // If set, maps dynamically to a Series next/shuffled episode
  isBreakItem?: boolean;
  breakDuration?: number; // duration in seconds
}

export interface PlayoutConfig {
  stationName?: string;
  operatorName?: string;
  operatorPin?: string;
  noRepeatIntervalMinutes: number;
  obsHost: string;
  obsPort: number;
  obsPassword: string;
  obsEnabled: boolean;
  playoutMode: "continuous" | "paused";
  emergencyActive: boolean;
  emergencyText: string;
  tmdbApiKey?: string;
  realDebridApiKey?: string;
  geminiApiKey?: string;
  webhookUrl?: string;
  stremioAddons?: string[];
  autoSkipIntroOutro?: boolean;
  hideBreaksFromApi?: boolean;
  showAutoWatermark?: boolean;   // Logotipo de Marca d'água automática (FPlayout TV)
  showAutoLowerThird?: boolean;  // Nome do programa no canto inferior (No Ar / A Seguir)
  showAutoRatingBadge?: boolean; // Classificação Indicativa de faixa etária baseada no TMDB
  obsPlayoutSceneName?: string;  // Nome da cena de exibição no OBS (padrão: "Playout")
  pauseOnNonPlayoutScene?: boolean; // Pausar/esperar automaticamente se o OBS estiver em outra cena (ex: Ao Vivo)

  // Otimização para VPS Básica & OBS Studio
  vpsEcoMode?: boolean; // Modo econômico de baixo consumo de CPU/RAM para VPS básica (1-2 vCPU, 2-4GB RAM)
  vpsFpsLimit?: 24 | 30 | 60; // Limite de FPS dos Overlays no Browser Source (30 FPS economiza 50% CPU do CEF)
  vpsPollIntervalMs?: number; // Intervalo de sincronização da interface (ms, padrão 2000ms para poupar CPU)
  vpsMaxCacheMB?: number; // Limite máximo de cache em disco local (padrão 3072 MB = 3GB)
  vpsDisableOverlaysBlur?: boolean; // Desativa backdrop-filter blur nos grafismos do OBS para não sobrecarregar CPU sem GPU
  vpsHardwareProfile?: "vps_basic" | "vps_standard" | "dedicated"; // Perfil rápido de hardware

  // Web TV Autônoma, Codificador FFmpeg & Entrada RTMP (OBS Studio)
  webTvAutoBroadcast?: boolean;
  webTvPreset?: "360p" | "480p" | "720p" | "1080p" | "custom";
  webTvWidth?: number;
  webTvHeight?: number;
  webTvBitrateKbps?: number;
  webTvFps?: 24 | 30 | 60;
  webTvAudioKbps?: 128 | 192 | 256;
  webTvKeyintSeconds?: 1 | 2 | 3 | 4;
  encoderHardware?: "auto" | "cpu" | "nvenc" | "qsv" | "amf" | "vaapi" | "videotoolbox";
  encoderPreset?: "ultrafast" | "veryfast" | "fast" | "medium";
  rtmpIngestEnabled?: boolean;
  rtmpIngestPort?: number;
  rtmpIngestKey?: string;
  rtmpAutoTakeover?: boolean;
  rtmpPushUrl?: string;
  rtmpPushPreset?: "480p" | "720p" | "1080p";
  autoBroadcastOnBoot?: boolean;
  autoLaunchServices?: Record<string, boolean>;
  offlineSlateUpdatedAt?: number;
}

export interface NowPlayingState {
  isPlaying: boolean;
  currentContent: Content | null;
  startedAt: number; // timestamp
  elapsedSeconds: number;
  
  isBreakActive: boolean;
  currentBreakAsset: Asset | null;
  breakQueue: Asset[];
  breakElapsedSeconds: number;
  
  nextContent: Content | null;
  afterContent: Content | null;
  
  emergencyActive: boolean;
  emergencyText: string;
  
  serverTime: number;

  // OBS Studio Live Scene Integration
  currentObsScene?: string;
  isHeldByObsScene?: boolean;
  obsHoldReason?: string;
  isObsConnected?: boolean;

  // Real-time chapter and segment tracking
  currentScheduleItemId?: string;
  currentChapterName?: string;
  currentSegmentStart?: number;
  currentSegmentEnd?: number;
  currentOverlayType?: string;
  currentOverlayIds?: string[];
  nextOverlayIds?: string[];
}

export interface PlayoutLog {
  id: string;
  title: string;
  type: string; // "Content" or "Asset"
  categoryOrType: string; // e.g. "Série" or "Comercial"
  playedAt: number;
  duration: number;
}

export interface CustomOverlay {
  id: string;
  name: string;
  code: string; // custom HTML / CSS / JS code
  active: boolean;
  zIndex: number; // Layer position order
  createdAt: number;
  overlayType?: "code" | "file" | "lottie" | "media";
  htmlFilePath?: string;
  targetCategories?: string[]; // Brand categories (e.g. "Filmes", "Séries", "Musica", "Padrão")
  isVideo?: boolean;
  videoUrl?: string;
  // FFmpeg Burn-in Media Overlay settings
  mediaUrl?: string; // /overlay-media/... or external URL (PNG, WebP, GIF, WebM, MP4)
  burnInFfmpeg?: boolean;
  position?: "fullscreen" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";
  scale?: number; // 0.25 - 1.5
  opacity?: number; // 0.1 - 1.0
  // Lottie dynamic callout settings (for breaks & live triggers)
  lottieJson?: string;
  lottieUrl?: string;
  lottieTrigger?: "always" | "break_all" | "break_start" | "break_end" | "manual";
  lottieLoop?: boolean;
  lottieDurationSeconds?: number;
  bakedVideoPath?: string; // /overlay-media/... transparent WebM baked from Lottie for FFmpeg burn-in
}

export interface SeriesEpisode {
  id: string;
  filename: string;
  title: string;
  url: string;
  duration: number; // in seconds
  introStart?: number; // in seconds
  introEnd?: number;   // in seconds
  outroStart?: number; // in seconds
  outroEnd?: number;   // in seconds
  breaks?: number[];   // commercial break points in seconds
}

export interface Series {
  id: string;
  title: string;
  folderName: string;
  mode: "shuffled" | "sequential";
  nextEpisodeIndex: number; // Index of next episode to play for sequential series
  episodes: SeriesEpisode[];
  createdAt: number;
  tmdbId?: string;
  backdropUrl?: string;
  posterUrl?: string;
  folderPath?: string; // Coupled link to disk explorer folder
}

export interface ProgramSchedule {
  id: string;
  name: string;
  folderPath: string; // File explorer folder path
  playlistId?: string; // Associated playlist ID
  useGeminiAI?: boolean; // Choose content via Gemini AI
  scheduleType: "weekly" | "event";
  daysOfWeek?: number[]; // [0 = Dom, 1 = Seg, 2 = Ter, etc.]
  specificDate?: string; // "YYYY-MM-DD"
  startTime: string; // "HH:MM"
  endTime?: string; // "HH:MM"
  priority: number; // Hierarchy level (Higher number plays first)
  createdAt: number;
  playbackMode?: "shuffled" | "sequential"; // Playback mode (sequential or random)
}

export interface ShortcutFolder {
  id: string;
  name: string;
  itemIds: string[]; // references Content.id or Series.id
  createdAt: number;
}

export interface Playlist {
  id: string;
  name: string;
  priority: number; // Priority level from 1 to 10
  itemIds: string[]; // Specific file/content IDs
  folderPaths: string[]; // Virtual folder paths included in the playlist
  createdAt: number;
}

export interface GoogleAdsAdvertiser {
  id: string;
  name: string;
  country?: string;
  adsCount?: number;
  domain?: string;
}

export interface GoogleAdsCreative {
  id: string;
  advertiserId: string;
  advertiserName: string;
  format: "IMAGE" | "VIDEO" | "TEXT";
  formatCode?: number;
  imageUrl?: string;
  videoUrl?: string;
  youtubeVideoId?: string;
  htmlPreviewUrl?: string;
  previewUrl?: string;
  transparencyUrl: string;
  firstShown?: string;
  lastShown?: string;
  width?: number;
  height?: number;
  dimensions?: string;
  resolvedFromPreview?: boolean;
}

export type EncoderHardwareId = "auto" | "cpu" | "nvenc" | "qsv" | "amf" | "vaapi" | "videotoolbox";

export interface EncoderHardwareOption {
  id: EncoderHardwareId;
  label: string;
  codec: string;
  available: boolean;
  compiledInFfmpeg: boolean;
  reason?: string;
}

export interface EncoderConfigSnapshot {
  preset: "360p" | "480p" | "720p" | "1080p" | "custom";
  width: number;
  height: number;
  bitrateKbps: number;
  fps: 24 | 30 | 60;
  audioKbps: 128 | 192 | 256;
  keyintSeconds: 1 | 2 | 3 | 4;
  hardware: EncoderHardwareId;
  activeCodec: string;
  speedPreset: "ultrafast" | "veryfast" | "fast" | "medium";
}


