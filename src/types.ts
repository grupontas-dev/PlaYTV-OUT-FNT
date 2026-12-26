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
  metadataJsonPath?: string; // Path to generated .json metadata file
  subtitleUrl?: string; // Optional external subtitle (.ass/.srt) to burn onto video
  subtitleCcUrl?: string; // Optional external Closed Captions (.srt/.vtt) for .m3u8 track
  subtitleMode?: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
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
  overlay?: string;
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
  playoutMode: "continuous" | "paused";
  emergencyActive: boolean;
  emergencyText: string;
  tmdbApiKey?: string;
  realDebridApiKey?: string;
  debridSyncUrl?: string;
  geminiApiKey?: string;
  webhookUrl?: string;
  stremioAddons?: string[];
  autoSkipIntroOutro?: boolean;
  hideBreaksFromApi?: boolean;
  showAutoWatermark?: boolean;   // Logotipo de Marca d'água automática (FPlayout TV)
  showAutoLowerThird?: boolean;  // Nome do programa no canto inferior (No Ar / A Seguir)
  showAutoRatingBadge?: boolean; // Classificação Indicativa de faixa etária baseada no TMDB
  autoWatermarkText?: string;
  autoWatermarkImageUrl?: string;
  autoWatermarkPosition?: "top-right" | "top-left" | "bottom-right" | "bottom-left";
  autoWatermarkColor?: string;
  autoWatermarkOpacity?: number;
  autoWatermarkProgramOnly?: boolean;
  autoLowerThirdNowLabel?: string;
  autoLowerThirdNextLabel?: string;
  autoLowerThirdAccentColor?: string;
  autoLowerThirdPosition?: "bottom-left" | "bottom-right";
  autoLowerThirdMode?: "always" | "start_end";
  autoRatingPosition?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  autoRatingDurationSeconds?: number;
  autoRatingDefault?: string;

  // Otimização de Recursos & Servidor (VPS)
  vpsEcoMode?: boolean; // Modo econômico de baixo consumo de CPU/RAM para VPS básica (1-2 vCPU, 2-4GB RAM)
  vpsPollIntervalMs?: number; // Intervalo de sincronização da interface (ms, padrão 2000ms para poupar CPU)
  vpsMaxCacheMB?: number; // Limite máximo de cache em disco local (padrão 3072 MB = 3GB)
  vpsHardwareProfile?: "vps_basic" | "vps_standard" | "dedicated"; // Perfil rápido de hardware

  // Web TV Autônoma, Codificador FFmpeg & Retransmissão RTMP
  webTvAutoBroadcast?: boolean;
  webTvPreset?: "360p" | "480p" | "720p" | "1080p" | "custom";
  webTvWidth?: number;
  webTvHeight?: number;
  webTvBitrateKbps?: number;
  webTvFps?: 24 | 30 | 60;
  webTvAudioKbps?: 128 | 192 | 256;
  webTvKeyintSeconds?: 1 | 2 | 3 | 4;
  hlsDelaySeconds?: number;
  renderBufferSeconds?: number;
  encoderHardware?: "auto" | "cpu" | "nvenc" | "qsv" | "amf" | "vaapi" | "videotoolbox";
  encoderPreset?: "ultrafast" | "veryfast" | "fast" | "medium";
  rtmpPushUrl?: string;
  rtmpPushPreset?: "480p" | "720p" | "1080p";
  rtmpIngestEnabled?: boolean;
  rtmpIngestPort?: number;
  rtmpIngestKey?: string;
  rtmpAutoTakeover?: boolean;
  autoBroadcastOnBoot?: boolean;
  autoLaunchServices?: Record<string, boolean>;
  offlineSlateUpdatedAt?: number;
  ffplayoutLiteInitialized?: boolean;
  hlsNoDelayInitialized?: boolean;
  playoutEngine?: "auto" | "liquidsoap" | "python" | "node";
  liquidsoapControlPort?: number;
  liquidsoapHarborPort?: number;
  liquidsoapNormalizeAudio?: boolean;
  liquidsoapTargetLufs?: number;
  liquidsoapSegmentDuration?: number;
  liquidsoapSegments?: number;
  liquidsoapUseOverlay?: boolean;
  liquidsoapUseCustomScript?: boolean;

  // Sistema de Legendas (Forçadas/Músicas na Tela + CC no .m3u8)
  subtitlesBurnForced?: boolean;
  subtitlesBurnAllDialogue?: boolean;
  subtitlesCcInM3u8?: boolean;
  subtitlesPreferredLang?: string;
  subtitlesFontSize?: number;

  // Consulta de Atualizações via GitHub
  githubUpdateRepo?: string;
  githubUpdateChannel?: "stable" | "prerelease";
  githubUpdateAutoCheck?: boolean;
}

export interface GitHubReleaseInfo {
  source: "release" | "tag";
  tagName: string;
  version: string;
  name: string;
  body: string;
  publishedAt: string | null;
  prerelease: boolean;
  htmlUrl: string;
  compareUrl: string | null;
}

export interface GitHubUpdateStatus {
  currentVersion: string;
  repo: string;
  channel: "stable" | "prerelease";
  autoCheck: boolean;
  hasGithubToken: boolean;
  checkedAt: number | null;
  fromCache: boolean;
  updateAvailable: boolean;
  comparison: -1 | 0 | 1 | null;
  latest: GitHubReleaseInfo | null;
  error: string | null;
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
  freezeOnLastFrame?: boolean; // Freeze video or Lottie overlay on its final frame after playing once
  programOnly?: boolean; // Display overlay only during main programs (hide during breaks/ads/promos)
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
  seasonNumber?: number;  // internal organization only (hidden from XML EPG & public API)
  episodeNumber?: number; // internal organization only (hidden from XML EPG & public API)
  episodeTitle?: string;  // internal episode name (hidden from XML EPG & public API)
  episodeTag?: string;    // e.g. "T01 • E03" (internal organization only)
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
  renderBufferSeconds?: number;
  hlsDelaySeconds?: number;
}

export type AudienceSourceKind = "playout" | "obs_live" | "break" | "offline";

export interface AudienceMinuteBucket {
  minuteTs: number;
  label: string;
  activeViewers: number;
  avgViewers: number;
  peakViewers: number;
  uniqueViewers: number;
  hlsViewers: number;
  tsViewers: number;
  requests: number;
  bytesServed: number;
  programTitle: string;
  source: AudienceSourceKind;
}

export interface AudienceProgramStat {
  title: string;
  source: AudienceSourceKind;
  minutes: number;
  peakViewers: number;
  avgViewers: number;
  bytesServed: number;
}

export interface AudienceStatsSnapshot {
  generatedAt: number;
  windowMinutes: number;
  live: {
    totalViewers: number;
    hlsViewers: number;
    tsViewers: number;
    currentMinutePeak: number;
    currentProgramTitle: string;
    currentSource: AudienceSourceKind;
  };
  summary: {
    sessionPeakViewers: number;
    sessionPeakAt: number | null;
    windowPeakViewers: number;
    windowPeakAt: number | null;
    avgViewersWindow: number;
    uniqueInWindow: number;
    totalRequests: number;
    bytesServedWindow: number;
    totalBytesServed: number;
    avgWatchSeconds: number;
  };
  series: AudienceMinuteBucket[];
  programRanking: AudienceProgramStat[];
}

export interface PythonMediaReport {
  cacheKey: string;
  target: string;
  analyzedAt: number;
  analysisDurationMs: number;
  quickScan: boolean;
  formatName: string;
  durationSeconds: number;
  sizeBytes: number | null;
  bitrateKbps: number | null;
  videoCodec: string | null;
  pixelFormat: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  audioStreamsCount: number;
  subtitleStreamsCount: number;
  subtitleLanguages: string[];
  integratedLufs: number | null;
  loudnessRangeLu: number | null;
  truePeakDbtp: number | null;
  ebuR128Compliant: boolean;
  recommendedGainDb: number | null;
  blackFrameCount: number;
  silenceCount: number;
  decodeErrors: number;
  errorSamples: string[];
  integrityStatus: "ok" | "warning" | "error";
  notes: string[];
  breaks: number[];
  introStart: number | null;
  introEnd: number | null;
  outroStart: number | null;
  outroEnd: number | null;
}

export interface PythonLiveHealthReport {
  url: string;
  checkedAt: number;
  analysisDurationMs: number;
  segmentCount: number;
  targetDurationSeconds: number | null;
  mediaSequence: number | null;
  bufferWindowSeconds: number;
  startTimeOffsetSeconds: number | null;
  delay15sReady: boolean;
  videoCodec?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  audioCodec?: string | null;
  audioSampleRate?: number | null;
}

