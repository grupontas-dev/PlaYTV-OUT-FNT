/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from "react";
import {
  BookOpen,
  Search,
  Copy,
  Check,
  Tv,
  Terminal,
  Radio,
  Sliders,
  Play,
  Pause,
  SkipForward,
  Layers,
  Key,
  Shield,
  Clock,
  Sparkles,
  RefreshCw,
  ExternalLink,
  Cpu,
  Database,
  Globe,
  Film,
  Download,
  AlertTriangle,
  Code2,
  Workflow,
  Zap,
  HelpCircle,
  FolderOpen
} from "lucide-react";
import { PlayoutConfig } from "../types.js";
import AutoInstallCommandsCard from "./AutoInstallCommandsCard.js";

interface DocumentationProps {
  config: PlayoutConfig | null;
}

type DocCategory = "all" | "install" | "panel" | "api" | "vps" | "faq";

interface ApiEndpointDoc {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  category: "Playout & Status" | "Codificador & Sinal Ao Vivo" | "Ibope & Audiência" | "Grade & Programação" | "Mídias & Catálogo" | "Intervalos & Google Ads" | "Controles & Sistema";
  description: string;
  authRequired?: boolean;
  requestBody?: string;
  queryParams?: string[];
  responseExample: string;
  curlExample: string;
}

export default function Documentation({ config }: DocumentationProps) {
  const [activeCategory, setActiveCategory] = useState<DocCategory>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ path: string; data: any; loading: boolean } | null>(null);

  const originUrl = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current));
    }, 2000);
  };

  const executeLiveTest = async (path: string) => {
    setTestResult({ path, data: null, loading: true });
    try {
      const res = await fetch(path);
      const json = await res.json();
      setTestResult({ path, data: json, loading: false });
    } catch (err: any) {
      setTestResult({ path, data: { error: err.message || "Falha na requisição" }, loading: false });
    }
  };

  // Full API endpoints specification
  const apiEndpoints: ApiEndpointDoc[] = [
    {
      method: "GET",
      path: "/api/now",
      category: "Playout & Status",
      description: "Retorna em tempo real o estado exato do playout: conteúdo no ar, timecode atual, duração total, próximo item agendado e status de reprodução.",
      responseExample: JSON.stringify(
        {
          isPlaying: true,
          positionSec: 142.5,
          durationSec: 1800,
          remainingSec: 1657.5,
          content: {
            id: "cnt-1",
            title: "Planeta Selvagem - Ep 01",
            type: "series",
            fileUrl: "https://cache.fplayout.local/media/planeta-ep1.mp4",
            durationSec: 1800
          },
          nextSchedule: {
            id: "sch-2",
            startTime: "20:30",
            contentTitle: "Break Comercial & Patrocínio"
          }
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/now"`
    },
    {
      method: "GET",
      path: "/api/next",
      category: "Playout & Status",
      description: "Retorna os metadados do próximo item da grade linear que entrará no ar assim que o item atual for concluído.",
      responseExample: JSON.stringify(
        {
          id: "sch-002",
          contentId: "cnt-044",
          order: 2,
          startTime: "21:00",
          title: "Interestelar (2014) - Remastered",
          durationSec: 10140,
          posterUrl: "https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg"
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/next"`
    },
    {
      method: "GET",
      path: "/api/status",
      category: "Playout & Status",
      description: "Diagnóstico completo do servidor FPlayout: versão ativa, status de sincronização, ocupação de cache local, logs recentes da MCR e configurações ativas.",
      responseExample: JSON.stringify(
        {
          status: "online",
          version: "2.4.0",
          uptimeSeconds: 84320,
          config: {
            stationName: "FPlayout TV",
            operatorName: "Operador MCR",
            mode: "smart_schedule"
          },
          logs: [
            { id: "log-1", timestamp: "2026-11-01T20:15:00Z", message: "Início de bloco [Planeta Selvagem - Ep 01]", level: "info" }
          ]
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/status"`
    },
    {
      method: "GET",
      path: "/api/live/status",
      category: "Codificador & Sinal Ao Vivo",
      description: "Retorna o estado completo do codificador FFmpeg autônomo, compositor HTML 60fps, fila DVR e links do sinal ao vivo (.m3u8 com atraso padrão de 5s).",
      responseExample: JSON.stringify(
        {
          ffmpegAvailable: true,
          generation: 1,
          hlsDelaySeconds: 5,
          broadcast: {
            active: true,
            hlsReady: true,
            preset: "720p",
            fps: "60",
            bitrate: "8000kbps",
            activeCodec: "libx264"
          },
          urls: {
            hlsUrl: `${originUrl}/live/hls/stream.m3u8`,
            livePage: `${originUrl}/live`
          }
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/live/status"`
    },
    {
      method: "POST",
      path: "/api/live/encoder/config",
      category: "Codificador & Sinal Ao Vivo",
      description: "Atualiza resolução, taxa de bits (kbps), FPS e placa de vídeo do FFmpeg e reinicia o sinal ao vivo imediatamente sem derrubar o playout.",
      requestBody: JSON.stringify(
        {
          preset: "720p",
          bitrateKbps: 8000,
          fps: 60,
          hardwareAccel: "auto"
        },
        null,
        2
      ),
      responseExample: JSON.stringify({ success: true, generation: 2 }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/live/encoder/config" \\
  -H "Content-Type: application/json" \\
  -d '{"preset": "720p", "bitrateKbps": 8000, "fps": 60, "hardwareAccel": "auto"}'`
    },
    {
      method: "GET",
      path: "/api/live/audience",
      category: "Ibope & Audiência",
      description: "Retorna estatísticas em tempo real (estilo Ibope) medidas a partir dos acessos ao fluxo HLS (.m3u8), incluindo audiência atual, histórico minuto a minuto, pico, únicos na janela e ranking por programa.",
      queryParams: ["minutes=60 (opcional, intervalo de 5 a 180 minutos)"],
      responseExample: JSON.stringify(
        {
          generatedAt: 1766180000000,
          windowMinutes: 60,
          live: {
            totalViewers: 42,
            hlsViewers: 42,
            tsViewers: 0,
            currentMinutePeak: 48,
            currentProgramTitle: "Planeta Selvagem - Ep 01",
            currentSource: "playout"
          },
          summary: {
            sessionPeakViewers: 112,
            sessionPeakAt: 1766178400000,
            windowPeakViewers: 86,
            windowPeakAt: 1766179200000,
            avgViewersWindow: 34.5,
            uniqueInWindow: 198,
            totalRequests: 15420,
            bytesServedWindow: 245000000,
            totalBytesServed: 890000000,
            avgWatchSeconds: 420
          },
          series: [
            {
              minuteTs: 1766179940000,
              label: "14:39",
              activeViewers: 42,
              avgViewers: 39.2,
              peakViewers: 48,
              uniqueViewers: 51,
              hlsViewers: 42,
              tsViewers: 0,
              requests: 120,
              bytesServed: 4120000,
              programTitle: "Planeta Selvagem - Ep 01",
              source: "playout"
            }
          ],
          programRanking: [
            {
              title: "Planeta Selvagem - Ep 01",
              source: "playout",
              minutes: 28,
              peakViewers: 86,
              avgViewers: 41.3,
              bytesServed: 185000000
            }
          ]
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/live/audience?minutes=60"`
    },
    {
      method: "POST",
      path: "/api/live/audience/reset",
      category: "Ibope & Audiência",
      description: "Zera o histórico e os picos acumulados do medidor de audiência em tempo real (Ibope).",
      responseExample: JSON.stringify({ success: true }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/live/audience/reset"`
    },
    {
      method: "GET",
      path: "/api/playlist",
      category: "Grade & Programação",
      description: "Gera e exporta a lista de reprodução linear em formato M3U8/M3U padrão de transmissão com tags EXTINF e metadados de TV.",
      queryParams: ["format=m3u (padrão) ou format=json"],
      responseExample: `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:1800 tvg-id="cnt-1" tvg-name="Planeta Selvagem Ep 01" tvg-logo="https://.../logo.png",Planeta Selvagem - Ep 01
http://localhost:3000/media/video-1.mp4
#EXTINF:30 tvg-id="ast-1" tvg-name="Vinheta FPlayout",Vinheta Institucional
http://localhost:3000/media/vinheta.mp4`,
      curlExample: `curl -X GET "${originUrl}/api/playlist"`
    },
    {
      method: "GET",
      path: "/api/epg",
      category: "Grade & Programação",
      description: "Retorna o guia de programação eletrônico no padrão mundial XMLTV (EPG XML) pronto para IPTV, receptores e clientes Plex/Kodi/TiviMate.",
      responseExample: `<?xml version="1.0" encoding="UTF-8"?>
<tv generator-info-name="FPlayout">
  <channel id="fplayout-tv">
    <display-name>FPlayout TV</display-name>
  </channel>
  <programme start="20261101200000 +0000" stop="20261101203000 +0000" channel="fplayout-tv">
    <title lang="pt">Planeta Selvagem - Ep 01</title>
    <desc lang="pt">Documentário sobre a vida selvagem.</desc>
  </programme>
</tv>`,
      curlExample: `curl -X GET "${originUrl}/api/epg"`
    },
    {
      method: "GET",
      path: "/api/epg.json",
      category: "Grade & Programação",
      description: "Retorna o guia de programação em JSON leve (com os títulos públicos limpos, sem nomes ou tags internas de episódios).",
      responseExample: JSON.stringify({ channel: { id: "fplayout", name: "FPlayout TV" }, programmes: [] }, null, 2),
      curlExample: `curl -X GET "${originUrl}/api/epg.json"`
    },
    {
      method: "GET",
      path: "/api/live.m3u",
      category: "Grade & Programação",
      description: "Playlist IPTV .m3u pronta para VLC, IPTV Smarters e Smart TVs, já vinculada ao guia XMLTV (/api/epg) e ao sinal contínuo HLS.",
      responseExample: `#EXTM3U url-tvg="${originUrl}/api/epg"\n#EXTINF:-1 tvg-id="fplayout" tvg-name="FPlayout TV",FPlayout TV\n${originUrl}/live/hls/stream.m3u8`,
      curlExample: `curl -X GET "${originUrl}/api/live.m3u"`
    },
    {
      method: "POST",
      path: "/api/schedules/fill-to-hour",
      category: "Grade & Programação",
      description: "Insere automaticamente um bloco de vinhetas/comerciais/calhau para fechar a grade na próxima hora cheia (:00) ou meia hora (:30).",
      requestBody: JSON.stringify({ target: "hour" }, null, 2),
      responseExample: JSON.stringify({ success: true, message: "Bloco inserido para fechar a hora cheia." }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/schedules/fill-to-hour" -H "Content-Type: application/json" -d '{"target":"hour"}'`
    },
    {
      method: "GET",
      path: "/api/analytics/playout",
      category: "Ibope & Audiência",
      description: "Relatório consolidado de exibição (programas e comerciais) cruzado com audiência. Aceita filtros period (today/7d/30d), type (all/program/commercial) e format=csv.",
      queryParams: ["period=7d", "type=all", "format=json ou csv"],
      responseExample: JSON.stringify({ summary: { totalItems: 42, programsCount: 12, commercialsCount: 30 }, entries: [] }, null, 2),
      curlExample: `curl -X GET "${originUrl}/api/analytics/playout?period=7d"`
    },
    {
      method: "POST",
      path: "/api/schedule/reorder",
      category: "Grade & Programação",
      description: "Reorganiza a ordem dos blocos e programas da grade linear passando um array ordenado de IDs.",
      requestBody: JSON.stringify({ orderedIds: ["sch-1", "sch-3", "sch-2"] }, null, 2),
      responseExample: JSON.stringify({ success: true, updatedCount: 3 }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/schedule/reorder" \\
  -H "Content-Type: application/json" \\
  -d '{"orderedIds": ["sch-1", "sch-3", "sch-2"]}'`
    },
    {
      method: "POST",
      path: "/api/schedule/clear",
      category: "Grade & Programação",
      description: "Limpa todos os itens da grade linear. Requer o PIN do operador caso configurado.",
      authRequired: true,
      requestBody: JSON.stringify({ pin: "1234" }, null, 2),
      responseExample: JSON.stringify({ success: true, message: "Grade limpa com sucesso." }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/schedule/clear" \\
  -H "Content-Type: application/json" \\
  -d '{"pin": "1234"}'`
    },
    {
      method: "POST",
      path: "/api/controls/play",
      category: "Controles & Sistema",
      description: "Inicia ou retoma a reprodução do sinal no timecode atual.",
      responseExample: JSON.stringify({ success: true, isPlaying: true }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/controls/play"`
    },
    {
      method: "POST",
      path: "/api/controls/pause",
      category: "Controles & Sistema",
      description: "Pausa imediatamente a reprodução do playout.",
      responseExample: JSON.stringify({ success: true, isPlaying: false }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/controls/pause"`
    },
    {
      method: "POST",
      path: "/api/controls/skip",
      category: "Controles & Sistema",
      description: "Pula o item atual e entra imediatamente com o próximo programa da fila.",
      requestBody: JSON.stringify({ pin: "1234" }, null, 2),
      responseExample: JSON.stringify({ success: true, skippedToNext: true }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/controls/skip" \\
  -H "Content-Type: application/json" \\
  -d '{"pin": "1234"}'`
    },
    {
      method: "POST",
      path: "/api/controls/seek",
      category: "Controles & Sistema",
      description: "Altera a posição de reprodução do vídeo atual para um segundo específico.",
      requestBody: JSON.stringify({ positionSec: 320.5 }, null, 2),
      responseExample: JSON.stringify({ success: true, positionSec: 320.5 }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/controls/seek" \\
  -H "Content-Type: application/json" \\
  -d '{"positionSec": 320.5}'`
    },
    {
      method: "POST",
      path: "/api/controls/config",
      category: "Controles & Sistema",
      description: "Salva e atualiza as configurações gerais do painel, chaves de API e regras de automação.",
      requestBody: JSON.stringify(
        {
          stationName: "FPlayout HD",
          operatorName: "Carlos MCR",
          operatorPin: "1234",
          mode: "smart_schedule",
          autoSkipIntroOutro: true,
          noRepeatSameDay: true,
          showRatingBadge: true,
          autoLowerThird: true
        },
        null,
        2
      ),
      responseExample: JSON.stringify({ success: true, message: "Configurações atualizadas." }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/controls/config" \\
  -H "Content-Type: application/json" \\
  -d '{"stationName": "FPlayout HD", "autoSkipIntroOutro": true}'`
    },
    {
      method: "POST",
      path: "/api/ads-transparency/search",
      category: "Intervalos & Google Ads",
      description: "Pesquisa comerciais e peças publicitárias em vídeo no repositório oficial do Google Ads Transparency Center.",
      requestBody: JSON.stringify({ query: "Coca-Cola", region: "BR", format: "video" }, null, 2),
      responseExample: JSON.stringify(
        {
          query: "Coca-Cola",
          totalResults: 12,
          ads: [
            {
              id: "ad-001",
              advertiserName: "The Coca-Cola Company",
              advertiserId: "AR123456",
              format: "video",
              creativeUrl: "https://tpc.googlesyndication.com/simgad/...",
              firstShown: "2026-10-15",
              lastShown: "2026-11-01"
            }
          ]
        },
        null,
        2
      ),
      curlExample: `curl -X POST "${originUrl}/api/ads-transparency/search" \\
  -H "Content-Type: application/json" \\
  -d '{"query": "Coca-Cola", "region": "BR"}'`
    },
    {
      method: "POST",
      path: "/api/ads-transparency/import",
      category: "Intervalos & Google Ads",
      description: "Converte uma peça publicitária do Google Ads Transparency Center em Asset Comercial pronto para a grade.",
      requestBody: JSON.stringify(
        {
          adId: "ad-001",
          advertiserName: "Coca-Cola",
          creativeUrl: "https://tpc.googlesyndication.com/simgad/video.mp4",
          targetBreakDuration: 30
        },
        null,
        2
      ),
      responseExample: JSON.stringify(
        {
          success: true,
          assetId: "ast-ads-001",
          title: "Comercial - Coca-Cola",
          category: "commercial",
          durationSec: 30
        },
        null,
        2
      ),
      curlExample: `curl -X POST "${originUrl}/api/ads-transparency/import" \\
  -H "Content-Type: application/json" \\
  -d '{"adId": "ad-001", "advertiserName": "Coca-Cola"}'`
    },
    {
      method: "POST",
      path: "/api/ffmpeg/detect-breaks",
      category: "Mídias & Catálogo",
      description: "Analisa o arquivo de vídeo ou episódio para detectar automaticamente silêncios de áudio, telas pretas de transição de bloco e créditos de encerramento.",
      requestBody: JSON.stringify({ contentId: "cnt-01", minSilenceDuration: 1.5, blackFrameThreshold: 0.98 }, null, 2),
      responseExample: JSON.stringify(
        {
          contentId: "cnt-01",
          durationSec: 2700,
          detectedIntro: { startSec: 45, endSec: 135 },
          detectedOutro: { startSec: 2580, endSec: 2700 },
          suggestedCommercialBreaks: [
            { timeSec: 900, durationSec: 120, label: "Break 1 (Corte Comercial)" },
            { timeSec: 1800, durationSec: 120, label: "Break 2 (Corte Comercial)" }
          ]
        },
        null,
        2
      ),
      curlExample: `curl -X POST "${originUrl}/api/ffmpeg/detect-breaks" \\
  -H "Content-Type: application/json" \\
  -d '{"contentId": "cnt-01"}'`
    },
    {
      method: "GET",
      path: "/api/backup/export",
      category: "Controles & Sistema",
      description: "Gera e faz o download de um snapshot JSON completo com todos os bancos de dados, conteúdos, vinhetas, regras de blocos e configurações.",
      responseExample: JSON.stringify({ exportDate: "2026-11-01T20:00:00Z", version: "2.4.0", contentsCount: 45, schedulesCount: 28 }, null, 2),
      curlExample: `curl -X GET "${originUrl}/api/backup/export" -o backup-fplayout.json`
    },
    {
      method: "GET",
      path: "/api/sync",
      category: "Playout & Status",
      description: "Endpoint consolidado ultra-leve para economia de CPU/rede em VPS. Retorna nowPlaying, flags do sinal ao vivo e contadores de versão de coleções em um único pacote, reduzindo em 80% as requisições HTTP.",
      responseExample: JSON.stringify(
        {
          isPlaying: true,
          serverTime: Date.now(),
          versions: { contents: 14, assets: 6, schedules: 20 }
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/sync"`
    },
    {
      method: "POST",
      path: "/api/vps/clean-cache",
      category: "Controles & Sistema",
      description: "Executa limpeza forçada dos arquivos temporários de vídeo baixados no disco da VPS e solicita garbage collection do Node.js para liberar RAM e espaço.",
      responseExample: JSON.stringify(
        {
          success: true,
          deletedCount: 8,
          freedMB: 1240,
          message: "Cache limpo com sucesso! 8 arquivos apagados (1240 MB liberados)."
        },
        null,
        2
      ),
      curlExample: `curl -X POST "${originUrl}/api/vps/clean-cache"`
    }
  ];

  // Panel settings descriptions
  const panelSections = [
    {
      title: "Identificação da Emissora & Operador",
      icon: <Radio className="w-5 h-5 text-indigo-400" />,
      items: [
        {
          field: "stationName",
          label: "Nome da Emissora",
          type: "Texto (String)",
          defaultValue: "FPlayout",
          description: "Nome institucional da emissora de TV exibido no cabeçalho do MCR, no letreiro do canal, nas tags EXTINF do arquivo M3U e no guia eletrônico EPG XMLTV."
        },
        {
          field: "operatorName",
          label: "Operador no Comando",
          type: "Texto (String)",
          defaultValue: "Operador MCR",
          description: "Nome ou identificador do técnico ou diretor de transmissão de plantão. Fica gravado em todos os logs de ações manuais no painel."
        },
        {
          field: "operatorPin",
          label: "PIN de Segurança do Operador",
          type: "Numérico de 4 a 6 dígitos",
          defaultValue: "1234",
          description: "Senha de segurança solicitada para confirmação de ações de alto risco no sinal ao vivo: Pular bloco no ar, Ejetar sinal, Limpar toda a programação da grade ou Forçar parada de emergência."
        }
      ]
    },
    {
      title: "Codificador FFmpeg & Transmissão Autônoma",
      icon: <Tv className="w-5 h-5 text-[#FF004D]" />,
      items: [
        {
          field: "preset / width / height",
          label: "Resolução do Sinal (.m3u8)",
          type: "360p | 480p | 720p | 1080p | custom",
          defaultValue: "720p (1280x720)",
          description: "Resolução final do stream HLS (.m3u8) gerado pelo codificador FFmpeg integrado."
        },
        {
          field: "bitrateKbps",
          label: "Taxa de Bits (Kbps)",
          type: "Número (Kbps)",
          defaultValue: "8000",
          description: "Bitrate de vídeo utilizado pelo FFmpeg. Ao salvar novas configurações, o codificador reinicia automaticamente mantendo a programação no ar."
        },
        {
          field: "fps",
          label: "Taxa de Quadros (FPS)",
          type: "24 | 30 | 60 FPS",
          defaultValue: "60",
          description: "Define o FPS de saída do stream FFmpeg e do compositor HTML/Lottie."
        },
        {
          field: "hardwareAccel",
          label: "Placa de Vídeo / Aceleração",
          type: "auto | cpu | nvenc | qsv | amf | vaapi",
          defaultValue: "auto",
          description: "Seleciona automaticamente ou manualmente a GPU de codificação (NVIDIA NVENC, Intel QSV, AMD AMF ou CPU libx264)."
        }
      ]
    },
    {
      title: "Chaves de API & Provedores Externos",
      icon: <Key className="w-5 h-5 text-amber-400" />,
      items: [
        {
          field: "realDebridApiKey",
          label: "Chave API Real-Debrid",
          type: "API Secret Key",
          defaultValue: "Definida pelo Usuário",
          description: "Token de API do Real-Debrid para converter torrents e magnet links instantaneamente em streaming direto via HTTP/HTTPS de alta velocidade (sem necessidade de clientes torrent locais)."
        },
        {
          field: "tmdbApiKey",
          label: "Chave API The Movie Database (TMDB)",
          type: "API Key v3",
          defaultValue: "Definida pelo Usuário",
          description: "Permite a busca e importação automática de sinopses em português, ano de lançamento, gênero, classificação indicativa etária, posters HD e banners de séries e filmes."
        },
        {
          field: "geminiApiKey",
          label: "Chave Google Gemini API",
          type: "API Secret Key",
          defaultValue: "Definida pelo Usuário",
          description: "Utilizada para assistência de categorização inteligente de conteúdos, tradução e geração de chamadas e roteiros de programação."
        },
        {
          field: "stremioAddons",
          label: "Addons Stremio (Manifests)",
          type: "Lista de URLs",
          defaultValue: "Torrentio, CyberFlix",
          description: "URLs dos manifests de addons do Stremio para busca automatizada de streams em nuvem."
        }
      ]
    },
    {
      title: "Regras de Automação & Playout Linear",
      icon: <Workflow className="w-5 h-5 text-emerald-400" />,
      items: [
        {
          field: "mode",
          label: "Modo de Reprodução",
          type: "Opção: loop | smart_schedule | manual_linear",
          defaultValue: "smart_schedule",
          description: "'smart_schedule': Executa a grade diária em blocos horários com vinhetas automáticas. 'manual_linear': Executa estritamente a fila ordenada pelo operador. 'loop': Repete a lista continuamente."
        },
        {
          field: "autoSkipIntroOutro",
          label: "Pular Aberturas & Créditos",
          type: "Booleano",
          defaultValue: "true",
          description: "Utiliza os pontos detectados pelo FFmpeg para cortar automaticamente aberturas longas e créditos finais de séries de TV, mantendo o ritmo televisivo ágil."
        },
        {
          field: "noRepeatSameDay",
          label: "Anti-Repetição de Conteúdo",
          type: "Booleano",
          defaultValue: "true",
          description: "Impede que o compilador de grade inteligente agende o mesmo episódio ou filme mais de uma vez no intervalo de 24 horas."
        },
        {
          field: "crossfadeAudioSec",
          label: "Tempo de Transição / Crossfade",
          type: "Segundos (0 a 5s)",
          defaultValue: "1.5s",
          description: "Duração do fade-out e fade-in suave de áudio entre o encerramento de um filme e o início de uma vinheta ou comercial."
        },
        {
          field: "preCacheCount",
          label: "Itens em Pré-Download (Cache)",
          type: "Número (1 a 10)",
          defaultValue: "3",
          description: "Quantidade de vídeos da sequência seguinte mantidos em buffer no armazenamento local de alta velocidade para garantir zero buffer durante o corte."
        }
      ]
    },
    {
      title: "Grafismos no Ar & Camadas de Overlays",
      icon: <Layers className="w-5 h-5 text-blue-400" />,
      items: [
        {
          field: "watermarkUrl",
          label: "Logo / Marca d'água da Emissora",
          type: "URL PNG com transparência",
          defaultValue: "Logo padrão FPlayout",
          description: "Endereço da imagem de identificação do canal sobreposta permanentemente no sinal."
        },
        {
          field: "watermarkPosition",
          label: "Posicionamento do Logo",
          type: "top-right | top-left | bottom-right | bottom-left",
          defaultValue: "top-right",
          description: "Canto da tela onde a marca d'água será fixada na camada transparente."
        },
        {
          field: "showRatingBadge",
          label: "Classificação Indicativa Etária",
          type: "Booleano",
          defaultValue: "true",
          description: "Exibe o selo oficial de classificação etária (Livre, 10, 12, 14, 16 ou 18 anos) no canto superior esquerdo durante os primeiros 15 segundos de cada programa."
        },
        {
          field: "autoLowerThird",
          label: "GC / Lower-Third Informativo",
          type: "Booleano",
          defaultValue: "true",
          description: "Dispara animação gráfica na barra inferior com o nome da atração, episódio e chamada 'A SEGUIR' nos últimos 60 segundos do programa."
        }
      ]
    },
    {
      title: "Otimização para VPS Básica (Eco Mode)",
      icon: <Zap className="w-5 h-5 text-amber-400" />,
      items: [
        {
          field: "vpsEcoMode",
          label: "Modo VPS Econômico (Eco Mode)",
          type: "Booleano",
          defaultValue: "true",
          description: "Ativa perfil de baixo consumo de recursos, reduzindo chamadas HTTP redundantes, limitando cache e ajustando o pipeline para evitar picos de CPU no servidor."
        },
        {
          field: "vpsPollIntervalMs",
          label: "Intervalo de Sincronia da Interface",
          type: "Milissegundos (1000 a 5000ms)",
          defaultValue: "2000ms",
          description: "Frequência de atualização de telemetria do painel. Aumentar de 1000ms para 2000ms reduz pela metade o uso de processador pelo Node.js."
        },
        {
          field: "vpsMaxCacheMB",
          label: "Limite Máximo de Armazenamento de Cache",
          type: "Megabytes (512 a 32768 MB)",
          defaultValue: "3072 MB (3 GB)",
          description: "Espaço máximo reservado em disco SSD para vídeos pré-baixados. Evita o esgotamento do armazenamento em servidores com discos pequenos."
        },
        {
          field: "vpsHardwareProfile",
          label: "Perfil Rápido de Hardware",
          type: "vps_basic | vps_standard | dedicated",
          defaultValue: "vps_basic",
          description: "Aplica presets com 1 clique para VPS de 1-2 vCPU (básica), 2-4 vCPU (standard) ou servidor dedicado com GPU."
        }
      ]
    }
  ];

  // Filter items
  const filteredEndpoints = useMemo(() => {
    return apiEndpoints.filter((ep) => {
      if (activeCategory === "panel") return false;
      if (!searchTerm) return true;
      const term = searchTerm.toLowerCase();
      return (
        ep.path.toLowerCase().includes(term) ||
        ep.description.toLowerCase().includes(term) ||
        ep.category.toLowerCase().includes(term) ||
        ep.method.toLowerCase().includes(term)
      );
    });
  }, [activeCategory, searchTerm]);

  const filteredPanelSections = useMemo(() => {
    if (activeCategory === "api") return [];
    if (!searchTerm) return panelSections;
    const term = searchTerm.toLowerCase();
    return panelSections
      .map((sec) => ({
        ...sec,
        items: sec.items.filter(
          (it) =>
            it.field.toLowerCase().includes(term) ||
            it.label.toLowerCase().includes(term) ||
            it.description.toLowerCase().includes(term)
        )
      }))
      .filter((sec) => sec.items.length > 0 || sec.title.toLowerCase().includes(term));
  }, [activeCategory, searchTerm]);

  return (
    <div className="space-y-8 max-w-7xl mx-auto pb-16">
      {/* HERO BANNER */}
      <div className="bg-gradient-to-r from-[#111111] via-[#141419] to-[#111111] border border-[#222222] rounded-2xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20"></div>
        <div className="absolute bottom-0 left-1/3 w-80 h-80 bg-[#FF004D]/10 rounded-full blur-3xl pointer-events-none"></div>

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center space-x-3">
              <span className="bg-indigo-950/80 border border-indigo-700/60 text-indigo-300 text-[11px] font-mono px-3 py-1 rounded-full font-bold uppercase tracking-wider flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
                MANUAL TÉCNICO V2.4
              </span>
              <span className="bg-emerald-950/80 border border-emerald-700/60 text-emerald-300 text-[11px] font-mono px-3 py-1 rounded-full font-bold uppercase tracking-wider flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
                FPLAYOUT MCR BROADCAST
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black text-slate-100 tracking-tight font-sans">
              Central de Documentação & Referência Técnica
            </h1>
            <p className="text-slate-400 text-sm max-w-3xl leading-relaxed">
              Guia completo de todas as configurações do painel, especificações da API REST em tempo real e pipeline autônomo de transmissão ao vivo com FFmpeg e HLS (.m3u8).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={() => handleCopy(originUrl, "server-url")}
              className="flex items-center space-x-2 px-3.5 py-2 rounded-lg bg-[#1A1A1A] hover:bg-[#222222] border border-[#333333] text-xs font-mono text-slate-200 transition cursor-pointer"
            >
              {copiedId === "server-url" ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4 text-slate-400" />}
              <span>URL Base: {originUrl}</span>
            </button>
            <a
              href="/api/status"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center space-x-2 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white transition shadow-lg shadow-indigo-600/30 cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Ver Status JSON</span>
            </a>
          </div>
        </div>

        {/* SEARCH BAR & CATEGORY PILLS */}
        <div className="mt-8 pt-6 border-t border-[#222222] flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
          <div className="relative flex-1 max-w-lg">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar em configurações, endpoints ou comandos cURL..."
              className="w-full bg-[#0A0A0A] border border-[#333333] rounded-xl pl-10 pr-4 py-2.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500 transition font-mono"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500 hover:text-slate-300 font-mono"
              >
                Limpar
              </button>
            )}
          </div>

          <div className="flex items-center bg-[#0A0A0A] p-1 rounded-xl border border-[#222222] overflow-x-auto">
            <button
              onClick={() => setActiveCategory("all")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "all" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Visão Geral
            </button>
            <button
              onClick={() => setActiveCategory("install")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition whitespace-nowrap ${
                activeCategory === "install" ? "bg-emerald-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Instalação Linux &amp; Windows
            </button>
            <button
              onClick={() => setActiveCategory("panel")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "panel" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Configurações do Painel
            </button>
            <button
              onClick={() => setActiveCategory("api")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "api" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              API REST ({filteredEndpoints.length})
            </button>
            <button
              onClick={() => setActiveCategory("vps")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "vps" ? "bg-amber-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Otimização VPS Básica
            </button>
            <button
              onClick={() => setActiveCategory("faq")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "faq" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              FAQ &amp; Resolução
            </button>
          </div>
        </div>
      </div>

      {/* QUICK STATS CARDS */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-[#111111] border border-[#222222] p-4 rounded-xl flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-indigo-950/60 border border-indigo-800/40 flex items-center justify-center text-indigo-400">
            <Radio className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Emissora Ativa</div>
            <div className="text-sm font-bold text-slate-200 font-mono truncate">{config?.stationName || "FPlayout"}</div>
          </div>
        </div>

        <div className="bg-[#111111] border border-[#222222] p-4 rounded-xl flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-emerald-950/60 border border-emerald-800/40 flex items-center justify-center text-emerald-400">
            <Tv className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Sinal HLS (.m3u8)</div>
            <div className="text-sm font-bold text-slate-200 font-mono truncate">/live/hls/stream.m3u8</div>
          </div>
        </div>

        <div className="bg-[#111111] border border-[#222222] p-4 rounded-xl flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-amber-950/60 border border-amber-800/40 flex items-center justify-center text-amber-400">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Codificador FFmpeg</div>
            <div className="text-sm font-bold text-emerald-400 font-mono">
              AUTÔNOMO (60 FPS)
            </div>
          </div>
        </div>

        <div className="bg-[#111111] border border-[#222222] p-4 rounded-xl flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-blue-950/60 border border-blue-800/40 flex items-center justify-center text-blue-400">
            <Code2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Endpoints REST</div>
            <div className="text-sm font-bold text-slate-200 font-mono">{apiEndpoints.length} Mapeados</div>
          </div>
        </div>
      </div>

      {/* SECTION 2: PANEL CONFIGURATIONS ENCYCLOPEDIA */}
      {(activeCategory === "all" || activeCategory === "panel") && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-950 border border-indigo-800 flex items-center justify-center text-indigo-400">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100">Dicionário de Configurações do Painel</h2>
                <p className="text-xs text-slate-400">
                  Todas as opções configuráveis na aba "Configurações & Logins", seus formatos e comportamentos no ar.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {filteredPanelSections.map((sec, secIdx) => (
              <div key={secIdx} className="bg-[#111111] border border-[#222222] rounded-xl overflow-hidden shadow-lg">
                <div className="bg-[#141416] px-5 py-3.5 border-b border-[#222222] flex items-center space-x-3">
                  {sec.icon}
                  <h3 className="text-sm font-bold text-slate-200 tracking-wide">{sec.title}</h3>
                </div>
                <div className="divide-y divide-[#1D1D1D]">
                  {sec.items.map((it, itIdx) => (
                    <div key={itIdx} className="p-5 flex flex-col md:flex-row md:items-start justify-between gap-4 hover:bg-[#141414] transition">
                      <div className="space-y-1.5 md:w-1/3 shrink-0">
                        <div className="flex items-center space-x-2">
                          <code className="text-xs font-mono font-bold text-indigo-400 bg-indigo-950/60 px-2 py-0.5 rounded border border-indigo-800/40">
                            {it.field}
                          </code>
                          <span className="text-[10px] font-mono text-slate-500 uppercase">{it.type}</span>
                        </div>
                        <div className="text-xs font-semibold text-slate-200">{it.label}</div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Padrão: <span className="text-amber-400">{it.defaultValue}</span>
                        </div>
                      </div>
                      <div className="text-xs text-slate-300 leading-relaxed md:w-2/3">
                        {it.description}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 3: REST API REFERENCE */}
      {(activeCategory === "all" || activeCategory === "api") && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-950 border border-emerald-800 flex items-center justify-center text-emerald-400">
                <Code2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  Referência Completa da API REST
                  <span className="text-[10px] font-mono uppercase bg-emerald-950/80 text-emerald-300 px-2 py-0.5 rounded border border-emerald-700/60">
                    HTTP / JSON
                  </span>
                </h2>
                <p className="text-xs text-slate-400">
                  Rotas do servidor local FPlayout para automação externa, scripts, Stream Deck, bots ou dashboards.
                </p>
              </div>
            </div>
            <div className="text-xs font-mono text-slate-400 bg-[#111111] px-3.5 py-1.5 rounded-lg border border-[#222222]">
              Base URL: <span className="text-indigo-400">{originUrl}</span>
            </div>
          </div>

          <div className="space-y-5">
            {filteredEndpoints.map((ep, idx) => {
              const methodColor =
                ep.method === "GET"
                  ? "bg-blue-950/80 border-blue-700/60 text-blue-300"
                  : ep.method === "POST"
                  ? "bg-emerald-950/80 border-emerald-700/60 text-emerald-300"
                  : ep.method === "PUT"
                  ? "bg-amber-950/80 border-amber-700/60 text-amber-300"
                  : "bg-red-950/80 border-red-700/60 text-red-300";

              return (
                <div key={idx} className="bg-[#111111] border border-[#222222] rounded-xl overflow-hidden shadow-xl">
                  {/* Endpoint Header */}
                  <div className="bg-[#141416] p-4 border-b border-[#222222] flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className={`px-2.5 py-1 rounded text-xs font-mono font-bold border ${methodColor}`}>
                        {ep.method}
                      </span>
                      <code className="text-sm font-mono font-bold text-slate-100 bg-[#0A0A0A] px-2.5 py-1 rounded border border-[#222222]">
                        {ep.path}
                      </code>
                      <span className="text-[10px] font-mono uppercase text-slate-400 bg-[#1D1D22] px-2 py-0.5 rounded">
                        {ep.category}
                      </span>
                      {ep.authRequired && (
                        <span className="text-[10px] font-mono uppercase bg-red-950/70 border border-red-800/50 text-red-300 px-2 py-0.5 rounded flex items-center gap-1">
                          <Shield className="w-3 h-3 text-red-400" /> Requer PIN
                        </span>
                      )}
                    </div>

                    <div className="flex items-center space-x-2 shrink-0">
                      {ep.method === "GET" && (
                        <button
                          onClick={() => executeLiveTest(ep.path)}
                          className="flex items-center space-x-1.5 px-3 py-1 rounded bg-[#1D1D22] hover:bg-slate-700/50 text-[11px] font-mono text-emerald-400 border border-[#333333] transition cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>Testar no Navegador</span>
                        </button>
                      )}
                      <button
                        onClick={() => handleCopy(ep.curlExample, `curl-${idx}`)}
                        className="flex items-center space-x-1.5 px-3 py-1 rounded bg-[#1D1D22] hover:bg-slate-700/50 text-[11px] font-mono text-slate-300 border border-[#333333] transition cursor-pointer"
                        title="Copiar comando cURL"
                      >
                        {copiedId === `curl-${idx}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 text-slate-400" />}
                        <span>cURL</span>
                      </button>
                    </div>
                  </div>

                  {/* Endpoint Body */}
                  <div className="p-5 space-y-4">
                    <p className="text-xs text-slate-300 leading-relaxed">{ep.description}</p>

                    {/* Request payload if any */}
                    {ep.requestBody && (
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-widest text-slate-400 font-bold">
                          Corpo da Requisição (JSON Request Body):
                        </div>
                        <pre className="bg-[#0A0A0A] border border-[#222222] p-3 rounded-lg text-xs font-mono text-amber-300/90 overflow-x-auto custom-scrollbar">
                          {ep.requestBody}
                        </pre>
                      </div>
                    )}

                    {/* Example response */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-mono uppercase tracking-widest text-slate-400 font-bold flex items-center justify-between">
                        <span>Exemplo de Resposta (HTTP 200 OK):</span>
                        <button
                          onClick={() => handleCopy(ep.responseExample, `resp-${idx}`)}
                          className="text-slate-400 hover:text-slate-200 text-[10px] flex items-center gap-1 lowercase"
                        >
                          {copiedId === `resp-${idx}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          copiar json
                        </button>
                      </div>
                      <pre className="bg-[#0A0A0A] border border-[#222222] p-3 rounded-lg text-xs font-mono text-slate-300 overflow-x-auto max-h-48 custom-scrollbar">
                        {ep.responseExample}
                      </pre>
                    </div>

                    {/* Interactive live test box */}
                    {testResult && testResult.path === ep.path && (
                      <div className="bg-[#0e1626] border border-blue-900/50 p-4 rounded-lg space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-mono text-blue-300 font-bold flex items-center gap-2">
                            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                            Resultado em Tempo Real ({testResult.path}):
                          </span>
                          <button
                            onClick={() => setTestResult(null)}
                            className="text-slate-400 hover:text-slate-200 text-xs font-mono"
                          >
                            Fechar
                          </button>
                        </div>
                        {testResult.loading ? (
                          <div className="text-xs font-mono text-slate-400 animate-pulse">Consultando servidor...</div>
                        ) : (
                          <pre className="bg-[#0A0A0A] border border-blue-900/30 p-3 rounded text-[11px] font-mono text-emerald-400 overflow-x-auto max-h-60 custom-scrollbar">
                            {JSON.stringify(testResult.data, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SECTION: VPS BÁSICA */}
      {(activeCategory === "all" || activeCategory === "vps") && (
        <div className="bg-[#111111] border border-[#222222] rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#222222] pb-5">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-amber-950/80 border border-amber-700/60 flex items-center justify-center text-amber-400">
                <Zap className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  Guia: Rodando em VPS Básica (1-2 vCPUs)
                  <span className="text-[10px] font-mono uppercase bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded border border-amber-700/60">
                    Eco Mode & FFmpeg
                  </span>
                </h2>
                <p className="text-xs text-slate-400">
                  Como operar uma emissora 24/7 em servidores de baixo custo com codificação direta pelo FFmpeg.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-amber-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-amber-950 border border-amber-700 flex items-center justify-center text-xs">1</span>
                <span>Sem GPU: x264 / 30 FPS</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Em VPS sem placa de vídeo dedicada (Hetzner, Contabo, DigitalOcean, Linode ou AWS):
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>Na aba <strong className="text-slate-200">Codificador FFmpeg</strong>, escolha <code className="text-emerald-400 font-mono">CPU (libx264)</code>.</li>
                <li>Defina <strong className="text-amber-400 font-mono">720p a 30 FPS</strong> e bitrate entre <strong>2500 e 4500 Kbps</strong>.</li>
                <li>O painel reinicia o stream rapidamente assim que você salva o ajuste.</li>
              </ul>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-indigo-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-indigo-950 border border-indigo-700 flex items-center justify-center text-xs">2</span>
                <span>Cache & Pré-carregamento</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Para evitar engasgos na troca de filmes ou comerciais:
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>O sistema pré-aquece automaticamente o próximo arquivo da fila antes do término do atual.</li>
                <li>Ajuste <code className="text-indigo-300 font-mono">vpsMaxCacheMB</code> conforme o espaço em disco da sua máquina.</li>
                <li>Use o botão <strong className="text-slate-200">Limpar Cache de Vídeo</strong> quando precisar liberar SSD.</li>
              </ul>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-emerald-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-emerald-950 border border-emerald-700 flex items-center justify-center text-xs">3</span>
                <span>Saída Única .m3u8 & RTMP</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Distribuição direta sem software externo:
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>Sinal HLS pronto em <code className="text-emerald-400 font-mono">/live/hls/stream.m3u8</code> com overlays integrados e atraso padrão de 5s para evitar travamentos.</li>
                <li>Retransmissão opcional direta para YouTube, Twitch ou servidor RTMP pela aba Ao vivo.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 4: FAQ & OPERATIONAL BEST PRACTICES */}
      {(activeCategory === "all" || activeCategory === "faq") && (
        <div className="bg-[#111111] border border-[#222222] rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="flex items-center space-x-3 border-b border-[#222222] pb-5">
            <div className="w-10 h-10 rounded-xl bg-amber-950 border border-amber-800 flex items-center justify-center text-amber-400">
              <HelpCircle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-100">Perguntas Frequentes & Solução de Problemas</h2>
              <p className="text-xs text-slate-400">Dicas essenciais de operação, portas de rede e comandos rápidos.</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                Como ajustar resolução, kbps ou placa de vídeo?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                Acesse <strong className="text-slate-300">Configurações &gt; Codificador FFmpeg</strong> ou clique em <strong className="text-slate-300">Configurar FFmpeg</strong> na aba Ao vivo. Ao salvar, o servidor aplica os novos parâmetros e reinicia a geração do sinal <code className="text-emerald-400 font-mono">.m3u8</code> automaticamente.
              </p>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <Workflow className="w-4 h-4 text-indigo-400" />
                Como usar Stream Deck ou Bitfocus Companion?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                Configure botões HTTP Generic no Companion enviando requisições <code className="text-emerald-400 font-mono">POST</code> para <code className="text-indigo-300 font-mono">{originUrl}/api/controls/skip</code> (para pular bloco), <code className="text-indigo-300 font-mono">{originUrl}/api/controls/play-pause</code> ou <code className="text-indigo-300 font-mono">{originUrl}/api/controls/trigger-break</code>.
              </p>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <Database className="w-4 h-4 text-emerald-400" />
                Onde os arquivos e dados são armazenados localmente?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                O FPlayout armazena o banco de dados operacional em arquivos JSON locais na pasta do sistema. Você pode gerar um backup a qualquer momento clicando em "Exportar Backup JSON" na aba de configurações ou chamando <code className="text-slate-300 font-mono">/api/backup/export</code>.
              </p>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-2 md:col-span-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <Terminal className="w-4 h-4 text-emerald-400" />
                Como instalar automaticamente no Linux e Windows com inicialização automática?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                O FPlayout inclui instaladores automatizados na raiz do projeto com configuração de inicialização automática no boot (<code className="text-emerald-400 font-mono">systemd</code> no Linux e <code className="text-amber-400 font-mono">Agendador de Tarefas</code> no Windows):
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
                <div className="bg-[#141414] p-3 rounded-lg border border-[#2A2A2A]">
                  <span className="font-mono text-indigo-400 font-bold block mb-1">Linux: instalar_linux.sh / iniciar_linux.sh</span>
                  <span className="text-slate-400 text-[11px] leading-relaxed block">
                    Execute <code className="text-slate-200">sudo bash instalar_linux.sh</code> para instalar Node.js 22, FFmpeg, Chromium e Python, compilar e criar o serviço <code className="text-emerald-400">fplayout.service</code> com boot automático.
                  </span>
                </div>
                <div className="bg-[#141414] p-3 rounded-lg border border-[#2A2A2A]">
                  <span className="font-mono text-amber-400 font-bold block mb-1">Windows: instalar_dependencias.bat / instalar_windows.ps1</span>
                  <span className="text-slate-400 text-[11px] leading-relaxed block">
                    Instala Node.js LTS, FFmpeg e Python 3.12, compila o projeto, abre a porta 3000 no firewall e registra <code className="text-emerald-400">FPlayoutMCR_AutoStart</code> para iniciar com o Windows.
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION: AUTO INSTALL LINUX & WINDOWS */}
      {(activeCategory === "all" || activeCategory === "install" || activeCategory === "vps") && (
        <AutoInstallCommandsCard />
      )}
    </div>
  );
}
