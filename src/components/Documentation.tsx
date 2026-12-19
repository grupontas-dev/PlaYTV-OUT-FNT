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

interface DocumentationProps {
  config: PlayoutConfig | null;
}

type DocCategory = "all" | "panel" | "api" | "obs" | "vps" | "faq";

interface ApiEndpointDoc {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  category: "Playout & Status" | "OBS Studio & Cenas" | "Grade & Programação" | "Mídias & Catálogo" | "Intervalos & Google Ads" | "Controles & Sistema";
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
      description: "Retorna em tempo real o estado exato do playout: conteúdo no ar, timecode atual, duração total, próximo item agendado, se está em reprodução ou pausa, e status de Auto-Hold pelo OBS Studio.",
      responseExample: JSON.stringify(
        {
          isPlaying: true,
          positionSec: 142.5,
          durationSec: 1800,
          remainingSec: 1657.5,
          isPausedByObsHold: false,
          obsActiveScene: "Playout",
          obsPlayoutScene: "Playout",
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
            mode: "smart_schedule",
            obsWsHost: "127.0.0.1",
            obsWsPort: 4455,
            pauseOnNonPlayoutScene: true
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
      path: "/api/obs/status",
      category: "OBS Studio & Cenas",
      description: "Retorna a telemetria do OBS WebSocket v5: se está conectado ao OBS, nome da cena ativa no switcher, nome da cena de playout configurada, se o Auto-Hold está ativado e se o sinal está atualmente congelado por não estar na cena de Playout.",
      responseExample: JSON.stringify(
        {
          connected: true,
          currentProgramSceneName: "Ao Vivo",
          playoutSceneName: "Playout",
          pauseOnNonPlayoutScene: true,
          isPlayoutScene: false,
          isPausedByObsHold: true,
          overrideActive: false
        },
        null,
        2
      ),
      curlExample: `curl -X GET "${originUrl}/api/obs/status"`
    },
    {
      method: "POST",
      path: "/api/obs/set-scene",
      category: "OBS Studio & Cenas",
      description: "Troca imediatamente a cena ativa do OBS Studio via WebSocket (ideal para integração com Stream Deck, automações ou corte programado do estúdio).",
      requestBody: JSON.stringify({ sceneName: "Playout" }, null, 2),
      responseExample: JSON.stringify({ success: true, sceneName: "Playout" }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/obs/set-scene" \\
  -H "Content-Type: application/json" \\
  -d '{"sceneName": "Playout"}'`
    },
    {
      method: "POST",
      path: "/api/obs/override-hold",
      category: "OBS Studio & Cenas",
      description: "Permite ao operador forçar a execução do playout mesmo se o OBS estiver em outra cena (útil para testes em segundo plano ou ensaios sem pausar a timeline).",
      requestBody: JSON.stringify({ override: true }, null, 2),
      responseExample: JSON.stringify({ success: true, overrideActive: true }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/obs/override-hold" \\
  -H "Content-Type: application/json" \\
  -d '{"override": true}'`
    },
    {
      method: "POST",
      path: "/api/obs/reconnect",
      category: "OBS Studio & Cenas",
      description: "Força o servidor a restabelecer a conexão WebSocket v5 com o OBS Studio.",
      responseExample: JSON.stringify({ success: true, message: "Tentando reconectar ao OBS..." }, null, 2),
      curlExample: `curl -X POST "${originUrl}/api/obs/reconnect"`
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
      description: "Salva e atualiza as configurações gerais do painel, chaves de API, credenciais do OBS WebSocket e regras de automação.",
      requestBody: JSON.stringify(
        {
          stationName: "FPlayout HD",
          operatorName: "Carlos MCR",
          operatorPin: "1234",
          obsWsHost: "127.0.0.1",
          obsWsPort: 4455,
          obsWsPassword: "minha_senha_obs",
          obsPlayoutSceneName: "Playout",
          pauseOnNonPlayoutScene: true,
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
  -d '{"stationName": "FPlayout HD", "pauseOnNonPlayoutScene": true}'`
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
      description: "Endpoint consolidado ultra-leve para economia de CPU/rede em VPS. Retorna nowPlaying, status do OBS e contadores de versão de coleções em um único pacote, reduzindo em 80% as requisições HTTP.",
      responseExample: JSON.stringify(
        {
          isPlaying: true,
          serverTime: Date.now(),
          obs: { connected: true, currentScene: "Playout", isHeld: false },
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
    },
    {
      method: "GET",
      path: "/api/vps/obs-script",
      category: "OBS Studio & Cenas",
      description: "Retorna o script shell Bash automatizado para instalar e rodar OBS Studio headless no Linux (Ubuntu/Debian) com display virtual Xvfb e PulseAudio sem placa de vídeo física.",
      responseExample: `#!/bin/bash
# FPLAYOUT & OBS STUDIO HEADLESS SETUP - OTIMIZADO PARA VPS BÁSICA (1-2 vCPU)
sudo apt-get update -y
sudo apt-get install -y obs-studio ffmpeg xvfb pulseaudio
...`,
      curlExample: `curl -sSL "${originUrl}/api/vps/obs-script" | bash`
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
      title: "Integração OBS Studio (WebSocket v5 & Cenas)",
      icon: <Tv className="w-5 h-5 text-[#FF004D]" />,
      items: [
        {
          field: "obsWsHost",
          label: "OBS WebSocket Host",
          type: "IP ou Domínio",
          defaultValue: "127.0.0.1",
          description: "Endereço onde o OBS Studio está rodando. Use '127.0.0.1' ou 'localhost' caso o FPlayout rode na mesma máquina do OBS, ou o IP local (ex: 192.168.1.100) caso rode em máquinas separadas."
        },
        {
          field: "obsWsPort",
          label: "Porta WebSocket v5",
          type: "Número (Port)",
          defaultValue: "4455",
          description: "Porta padrão do OBS WebSocket v5 (OBS Studio 28+). No OBS Studio, verifique em: Ferramentas > Configurações do Servidor WebSocket."
        },
        {
          field: "obsWsPassword",
          label: "Senha do WebSocket",
          type: "Password (String)",
          defaultValue: "Vazio ou Definido no OBS",
          description: "Senha configurada no servidor WebSocket do OBS Studio. Deixe em branco se a opção 'Ativar autenticação' estiver desmarcada no OBS."
        },
        {
          field: "obsPlayoutSceneName",
          label: "Nome da Cena de Playout",
          type: "Texto (Exato)",
          defaultValue: "Playout",
          description: "Nome exato da cena no OBS Studio onde está inserida a Browser Source do FPlayout (sensível a maiúsculas/minúsculas)."
        },
        {
          field: "pauseOnNonPlayoutScene",
          label: "Detecção de Cena / Auto-Hold Ao Vivo",
          type: "Booleano (Ativo / Inativo)",
          defaultValue: "true (Recomendado)",
          description: "Quando ativado, caso o operador corte no OBS para uma cena de transmissão ao vivo (ex: 'Câmera 1', 'Ao Vivo', 'Entrevista'), o FPlayout detecta instantaneamente via WebSocket e CONGELA o playout no timecode exato. Se a live durar 1h40 em vez de 1h30, a programação aguarda pacientemente e RETOMA assim que o operador voltar para a cena de Playout!"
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
      title: "Otimização para VPS Básica & OBS Studio (Eco Mode)",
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
          field: "vpsFpsLimit",
          label: "Limite de FPS dos Overlays",
          type: "24 | 30 | 60 FPS",
          defaultValue: "30 FPS",
          description: "Limita a renderização gráfica no Browser Source do OBS. Rodar em 30 FPS economiza mais de 50% de CPU no Chromium CEF em comparação com 60 FPS."
        },
        {
          field: "vpsDisableOverlaysBlur",
          label: "Desativar Blur / Sombras Pesadas",
          type: "Booleano",
          defaultValue: "true",
          description: "Remove filtros CSS backdrop-filter: blur() dos grafismos. Em VPS sem placa de vídeo dedicada (GPU), o blur por software é o maior consumidor de CPU no OBS Studio."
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
      if (activeCategory === "obs" && ep.category !== "OBS Studio & Cenas") return false;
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
    if (activeCategory === "api" || activeCategory === "obs") return [];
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
              Guia completo de todas as configurações do painel local, especificações da API REST em tempo real e integração com o OBS Studio via WebSocket v5 com Auto-Hold para transmissões ao vivo.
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
              placeholder="Buscar em configurações, endpoints, comandos OBS ou cURL..."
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
              onClick={() => setActiveCategory("obs")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
                activeCategory === "obs" ? "bg-indigo-600 text-white font-bold" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Integração OBS Studio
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
              FAQ & Resolução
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
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Cena OBS Playout</div>
            <div className="text-sm font-bold text-slate-200 font-mono truncate">{config?.obsPlayoutSceneName || "Playout"}</div>
          </div>
        </div>

        <div className="bg-[#111111] border border-[#222222] p-4 rounded-xl flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-amber-950/60 border border-amber-800/40 flex items-center justify-center text-amber-400">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider font-bold">Auto-Hold Ao Vivo</div>
            <div className="text-sm font-bold text-emerald-400 font-mono">
              {config?.pauseOnNonPlayoutScene ? "HABILITADO" : "DESATIVADO"}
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

      {/* SECTION 1: OBS STUDIO INTEGRATION GUIDE */}
      {(activeCategory === "all" || activeCategory === "obs") && (
        <div className="bg-[#111111] border border-[#222222] rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#222222] pb-5">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-[#FF004D]/10 border border-[#FF004D]/30 flex items-center justify-center text-[#FF004D]">
                <Tv className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  Guia Completo de Integração com OBS Studio
                  <span className="text-[10px] font-mono uppercase bg-[#FF004D]/20 text-[#FF004D] px-2 py-0.5 rounded border border-[#FF004D]/30">
                    WebSocket v5
                  </span>
                </h2>
                <p className="text-xs text-slate-400">
                  Como conectar o FPlayout ao OBS Studio, adicionar fontes de navegador e configurar o Auto-Hold de transmissões ao vivo.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Step 1 */}
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-indigo-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-indigo-950 border border-indigo-700 flex items-center justify-center text-xs">1</span>
                <span>Configurar WebSocket no OBS</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                No OBS Studio (versão 28 ou superior):
              </p>
              <ol className="text-xs text-slate-400 space-y-2 list-decimal list-inside leading-relaxed">
                <li>Acesse o menu <strong className="text-slate-200">Ferramentas &gt; Configurações do Servidor WebSocket</strong>.</li>
                <li>Marque a opção <strong className="text-slate-200">Ativar Servidor WebSocket</strong>.</li>
                <li>Confirme a porta como <code className="bg-[#1A1A1A] px-1.5 py-0.5 rounded text-amber-400 font-mono">4455</code>.</li>
                <li>Se desejar senha, ative a autenticação e copie a senha para a aba de <strong className="text-slate-200">Configurações & Logins</strong> do FPlayout.</li>
              </ol>
            </div>

            {/* Step 2 */}
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-indigo-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-indigo-950 border border-indigo-700 flex items-center justify-center text-xs">2</span>
                <span>Criar Cena de Playout</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                No painel de Cenas do OBS Studio:
              </p>
              <ol className="text-xs text-slate-400 space-y-2 list-decimal list-inside leading-relaxed">
                <li>Crie uma nova cena com o nome exato: <code className="bg-[#1A1A1A] px-1.5 py-0.5 rounded text-emerald-400 font-mono font-bold">{config?.obsPlayoutSceneName || "Playout"}</code>.</li>
                <li>Adicione uma <strong className="text-slate-200">Fonte de Navegador (Browser Source)</strong>.</li>
                <li>Defina a URL conforme seu setup:
                  <div className="mt-1 space-y-1">
                    <span className="block text-[11px] text-slate-300 font-mono bg-[#141414] p-1.5 rounded border border-[#2A2A2A] break-all">
                      {originUrl}/?overlay=true
                    </span>
                    <span className="text-[10px] text-slate-500 block">Dica: 1920x1080 @ 60 FPS</span>
                  </div>
                </li>
                <li>Desmarque "Desativar quando não visível" para manter o cache sincronizado.</li>
              </ol>
            </div>

            {/* Step 3 */}
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-emerald-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-emerald-950 border border-emerald-700 flex items-center justify-center text-xs">3</span>
                <span>Detecção de Cena & Auto-Hold</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Como funciona a automação inteligente durante transmissões ao vivo:
              </p>
              <ul className="text-xs text-slate-400 space-y-2 list-disc list-inside leading-relaxed">
                <li>Crie outra cena no OBS chamada <strong className="text-slate-200">"Ao Vivo"</strong> ou <strong className="text-slate-200">"Estúdio"</strong>.</li>
                <li>Ao cortar para essa cena, o FPlayout detecta via WebSocket que a cena não é mais a de Playout e <strong className="text-amber-400">pausa o timecode automaticamente</strong>.</li>
                <li>Se sua live estava prevista para 1h30 e se estendeu para 1h45, a grade aguarda pacientemente.</li>
                <li>Assim que o operador corta de volta para <code className="text-emerald-400 font-mono">Playout</code>, a série ou filme continua do exato segundo em que parou!</li>
              </ul>
            </div>
          </div>

          {/* OBS Browser Source URLs Box */}
          <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-widest text-slate-300 font-bold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-indigo-400" />
              URLs Prontas para Browser Source do OBS Studio
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[#141414] border border-[#2A2A2A] rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[#FF004D] font-bold uppercase tracking-wider">
                    1. Apenas Grafismos (Overlays Transparentes)
                  </span>
                  <button
                    onClick={() => handleCopy(`${originUrl}/?overlay=true`, "url-overlay")}
                    className="text-slate-400 hover:text-slate-100 p-1"
                  >
                    {copiedId === "url-overlay" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-slate-300 break-all bg-[#0A0A0A] p-2 rounded border border-[#222222] select-all">
                  {originUrl}/?overlay=true
                </div>
                <p className="text-[10px] text-slate-400">
                  Ideal para sobrepor Marca d'água, Relógio, Classificação Indicativa e Lower-Thirds sobre sua fonte de vídeo NDI/HDMI.
                </p>
              </div>

              <div className="bg-[#141414] border border-[#2A2A2A] rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-indigo-400 font-bold uppercase tracking-wider">
                    2. Sinal Completo (Dirty Feed - Vídeo + Overlays + Áudio)
                  </span>
                  <button
                    onClick={() => handleCopy(`${originUrl}/?overlay=true&video=true&muted=false`, "url-dirty")}
                    className="text-slate-400 hover:text-slate-100 p-1"
                  >
                    {copiedId === "url-dirty" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-indigo-300 break-all bg-[#0A0A0A] p-2 rounded border border-[#222222] select-all">
                  {originUrl}/?overlay=true&video=true&muted=false
                </div>
                <p className="text-[10px] text-slate-400">
                  Renderiza o vídeo com áudio em português (PT-BR) e todas as camadas gráficas. Marque "Controlar áudio via OBS" no OBS.
                </p>
              </div>

              <div className="bg-[#141414] border border-[#2A2A2A] rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-emerald-400 font-bold uppercase tracking-wider">
                    3. Sinal Limpo (Clean Feed - Sem Overlays)
                  </span>
                  <button
                    onClick={() => handleCopy(`${originUrl}/?overlay=true&video=true&clean=true`, "url-clean")}
                    className="text-slate-400 hover:text-slate-100 p-1"
                  >
                    {copiedId === "url-clean" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-emerald-300 break-all bg-[#0A0A0A] p-2 rounded border border-[#222222] select-all">
                  {originUrl}/?overlay=true&video=true&clean=true
                </div>
                <p className="text-[10px] text-slate-400">
                  Apenas o vídeo bruto sem marcas d'água ou banners, ideal para gravação master de arquivo ou switcher externo.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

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

      {/* SECTION: VPS BÁSICA & OBS STUDIO HEADLESS SETUP */}
      {(activeCategory === "all" || activeCategory === "vps") && (
        <div className="bg-[#111111] border border-[#222222] rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#222222] pb-5">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-amber-950/80 border border-amber-700/60 flex items-center justify-center text-amber-400">
                <Zap className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                  Guia: Rodando em VPS Básica (1-2 vCPUs) com OBS Studio
                  <span className="text-[10px] font-mono uppercase bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded border border-amber-700/60">
                    Eco Mode & Headless
                  </span>
                </h2>
                <p className="text-xs text-slate-400">
                  Como operar uma emissora 24/7 em servidores de baixo custo ($5 a $10/mês) sem placa de vídeo física.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await fetch("/api/vps/obs-script");
                    const text = await res.text();
                    await navigator.clipboard.writeText(text);
                    handleCopy(text, "vps-script-doc");
                  } catch (_) {}
                }}
                className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-mono text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-md"
              >
                {copiedId === "vps-script-doc" ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedId === "vps-script-doc" ? "Script Copiado!" : "Copiar Script Linux .sh"}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-amber-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-amber-950 border border-amber-700 flex items-center justify-center text-xs">1</span>
                <span>Sem GPU: x264 Ultrafast</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Em VPS sem placa de vídeo (como Hetzner, Contabo, DigitalOcean, Linode ou AWS t3/c5):
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>Configure o codificador de vídeo do OBS para <code className="text-emerald-400 font-mono">x264</code>.</li>
                <li>Defina o preset de CPU para <strong className="text-amber-400 font-mono">ultrafast</strong> ou <strong className="text-amber-400 font-mono">veryfast</strong>. Isso reduz o peso de codificação em mais de 70%!</li>
                <li>Taxa de Bits: <strong>2500 a 3500 Kbps</strong> em <strong>1280x720 (720p) a 30 FPS</strong>.</li>
              </ul>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-indigo-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-indigo-950 border border-indigo-700 flex items-center justify-center text-xs">2</span>
                <span>Desativar Backdrop Blur</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                O Chromium CEF (motor da Browser Source do OBS) sofre muito renderizando efeitos de desfoque sem aceleração gráfica:
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>O FPlayout possui o toggle <strong className="text-slate-200">"Desativar Blur nos Overlays"</strong>.</li>
                <li>Na Browser Source do OBS, adicione o parâmetro <code className="text-indigo-300 font-mono">?eco=true</code> na URL:</li>
                <code className="block bg-[#141414] p-2 rounded text-[11px] font-mono text-slate-300 select-all border border-[#222222] break-all">
                  {originUrl}/?overlay=true&video=true&eco=true
                </code>
                <li>Isto substitui o blur por fundos escuros semi-transparentes sólidos, cortando 50% de CPU!</li>
              </ul>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
              <div className="flex items-center space-x-2 text-emerald-400 font-bold text-xs font-mono uppercase">
                <span className="w-6 h-6 rounded-full bg-emerald-950 border border-emerald-700 flex items-center justify-center text-xs">3</span>
                <span>Display & Áudio Virtuais (Xvfb)</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Para rodar o OBS em uma VPS Linux sem interface gráfica ou monitor físico plugado:
              </p>
              <ul className="text-xs text-slate-400 space-y-1.5 list-disc list-inside leading-relaxed">
                <li>O FPlayout gera uma tela virtual de 1280x720x24 via <code className="text-emerald-400 font-mono">Xvfb :99</code>.</li>
                <li>Cria uma placa de som virtual usando <code className="text-slate-300 font-mono">pulseaudio module-null-sink</code>.</li>
                <li>Inicia o OBS Studio em segundo plano pronto para transmitir via RTMP para YouTube, Twitch ou CDN própria!</li>
              </ul>
            </div>
          </div>

          <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-3">
            <h4 className="text-xs font-mono uppercase tracking-widest text-slate-300 font-bold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-emerald-400" />
              Executar Instalação com 1 Comando no Terminal da VPS (Ubuntu / Debian)
            </h4>
            <div className="bg-[#141414] p-3 rounded-lg border border-[#2A2A2A] flex items-center justify-between font-mono text-xs text-amber-400 select-all overflow-x-auto">
              <code>curl -sSL {originUrl}/api/vps/obs-script | bash</code>
            </div>
            <p className="text-[11px] text-slate-400">
              Este comando instala automaticamente o OBS Studio mais recente, FFmpeg, Xvfb, PulseAudio e configura a inicialização automática na porta 4455.
            </p>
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
                O OBS Studio não conecta no WebSocket?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                Verifique se o OBS Studio está aberto e se o WebSocket v5 está ativo em <strong className="text-slate-300">Ferramentas &gt; Configurações do Servidor WebSocket</strong> na porta 4455. Se estiver usando senha no OBS, certifique-se de salvar a mesma senha em <strong className="text-slate-300">Configurações & Logins &gt; OBS WebSocket</strong> e clique em "Reconectar OBS".
              </p>
            </div>

            <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                <Workflow className="w-4 h-4 text-indigo-400" />
                Como usar Stream Deck ou Bitfocus Companion?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                Configure botões HTTP Generic no Companion enviando requisições <code className="text-emerald-400 font-mono">POST</code> para <code className="text-indigo-300 font-mono">{originUrl}/api/controls/skip</code> (para pular bloco) ou <code className="text-indigo-300 font-mono">{originUrl}/api/obs/set-scene</code> para chavear câmeras.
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
                Como rodar no Windows usando os scripts .bat automatizados?
              </h4>
              <p className="text-xs text-slate-400 leading-relaxed">
                O FPlayout inclui dois scripts prontos na raiz do projeto para Windows:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
                <div className="bg-[#141414] p-3 rounded-lg border border-[#2A2A2A]">
                  <span className="font-mono text-amber-400 font-bold block mb-1">1. instalar_dependencias.bat</span>
                  <span className="text-slate-400 text-[11px] leading-relaxed block">
                    Baixa e instala silenciosamente o <strong>Node.js LTS</strong>, <strong>Python 3.12</strong> (com <code>python-vlc</code> e <code>scenedetect</code>) e o <strong>VLC Media Player 64-bit</strong> oficial, além de executar <code>npm install</code> e <code>npm run build</code>.
                  </span>
                </div>
                <div className="bg-[#141414] p-3 rounded-lg border border-[#2A2A2A]">
                  <span className="font-mono text-emerald-400 font-bold block mb-1">2. iniciar_playout.bat</span>
                  <span className="text-slate-400 text-[11px] leading-relaxed block">
                    Verifica as dependências, inicia o servidor na porta 3000 e abre automaticamente o painel de controle no seu navegador em <code>http://localhost:3000</code>.
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
