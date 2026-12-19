/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * SPLX Playout - VLC Sync Daemon
 * 
 * Este script faz o papel de "Controlador Central" entre o painel de automação SPLX Playout
 * e o VLC Media Player rodando na sua máquina. Ele monitora a API do Playout
 * e comanda o player VLC por HTTP para reproduzir o arquivo correto e manter os segundos sincronizados.
 */

// Utiliza o fetch nativo do Node.js (sendo desnecessário importar "node-fetch")
const localFetch = globalThis.fetch || fetch;
import fs from "fs";
import path from "path";

// Configurações
const PLAYOUT_API = "http://localhost:3000/api/now"; // API de status atual
const VLC_HOST = "http://localhost:8080";            // URL HTTP do VLC
const VLC_PASS = "splx_vlc_password";                  // Senha configurada no VLC

let lastStartedAt = 0;
let lastUrl = "";
let lastIsPlaying = true;
let isVlcSyncing = false;

// Função para enviar comandos ao VLC
async function sendVlcCommand(endpoint, params = {}) {
  const urlParams = new URLSearchParams(params).toString();
  const targetUrl = `${VLC_HOST}/requests/status.json?${urlParams}`;
  
  const headers = {
    "Authorization": "Basic " + Buffer.from(":" + VLC_PASS).toString("base64")
  };

  try {
    const res = await localFetch(targetUrl, { headers });
    if (!res.ok) {
      throw new Error(`Refusado pelo VLC: ${res.statusText}`);
    }
    return await res.json();
  } catch (err) {
    console.error(`❌ Erro ao enviar comando para o VLC:`, err.message);
    return null;
  }
}

// Loop de Sincronização Rodando a cada 1 segundo
async function syncLoop() {
  if (isVlcSyncing) return;
  isVlcSyncing = true;

  try {
    // 1. Busca estado atual da automação SPLX Playout
    const res = await localFetch(PLAYOUT_API);
    if (!res.ok) {
      console.log("⚠️ Aguardando o Painel SPLX Playout iniciar no localhost:3000...");
      isVlcSyncing = false;
      return;
    }

    const state = await res.json();

    if (state.emergencyActive) {
      console.log("🚨 Modo Emergência Ativo. Pausando VLC...");
      await sendVlcCommand("", { command: "pl_pause" });
      isVlcSyncing = false;
      return;
    }

    // Identifica o vídeo ativo (pode ser o Conteúdo Principal ou o comercial ativo temporário)
    const activeVideo = state.isBreakActive ? state.currentBreakAsset : state.currentContent;
    const currentElapsed = state.isBreakActive ? state.breakElapsedSeconds : state.elapsedSeconds;

    if (!activeVideo) {
      console.log("💤 Sem programação ativa no momento.");
      await sendVlcCommand("", { command: "pl_stop" });
      isVlcSyncing = false;
      return;
    }

    const videoUrl = activeVideo.url;
    let finalInput = videoUrl;

    if (videoUrl.includes("/api/media/stream-local")) {
      try {
        const urlObj = new URL(videoUrl);
        const localPath = urlObj.searchParams.get("path");
        if (localPath && fs.existsSync(localPath)) {
          finalInput = localPath;
          console.log(`⚡ [Acesso Direto] VLC abrirá arquivo de disco diretamente: ${localPath}`);
        }
      } catch (err) {}
    } else if (videoUrl.includes("/uploads/")) {
      try {
        const filename = videoUrl.split("/uploads/").pop();
        const localUploadPath = path.join(process.cwd(), "data", "uploads", filename);
        if (fs.existsSync(localUploadPath)) {
          finalInput = localUploadPath;
          console.log(`⚡ [Acesso Direto] VLC abrirá upload do servidor diretamente: ${localUploadPath}`);
        }
      } catch (err) {}
    }

    // 2. Consulta o status atual do VLC
    const vlcStatus = await sendVlcCommand("");
    
    if (vlcStatus) {
      // Verifica se o VLC está reproduzindo o arquivo correto
      const currentVlcInput = vlcStatus.information?.category?.meta?.filename || "";
      const vlcIsPlaying = vlcStatus.state === "playing";
      const vlcTime = vlcStatus.time || 0; // segundos decorridos no VLC

      const isSameVideo = finalInput.includes(currentVlcInput) || 
                          currentVlcInput.includes(activeVideo.title) || 
                          (currentVlcInput && (
                            finalInput.includes(currentVlcInput) || 
                            currentVlcInput.includes(path.basename(finalInput))
                          ));

      // A) Se o arquivo é diferente, manda o VLC tocar o link correto
      if (!isSameVideo || lastUrl !== finalInput) {
        console.log(`🎬 Mudando canal para: "${activeVideo.title}"`);
        console.log(`🔗 Caminho: ${finalInput}`);
        
        await sendVlcCommand("", {
          command: "in_play",
          input: finalInput
        });

        // Aguarda 1.5s para carregamento e força seeks na sequência
        setTimeout(async () => {
          await sendVlcCommand("", {
            command: "seek",
            val: currentElapsed
          });
        }, 1500);

        lastUrl = finalInput;
        lastStartedAt = state.startedAt;
      }
      // B) Se for o mesmo arquivo, verifica a precisão de tempo (Sincronização Ativa)
      else {
        const timeDiff = Math.abs(vlcTime - currentElapsed);
        
        // Se a diferença entre o VLC e a grade do Painel for superior a 5 segundos, reposiciona
        if (timeDiff > 5) {
          console.log(`⏱️ Corrigindo delay do VLC: Dif de ${timeDiff.toFixed(1)}s. Forçando Seek para ${currentElapsed}s`);
          await sendVlcCommand("", {
            command: "seek",
            val: currentElapsed
          });
        }

        // Verifica estado Play/Pause
        if (state.isPlaying && !vlcIsPlaying) {
          console.log("▶️ Retomando áudio/vídeo no VLC.");
          await sendVlcCommand("", { command: "pl_play" });
        } else if (!state.isPlaying && vlcIsPlaying) {
          console.log("⏸️ Pausando VLC.");
          await sendVlcCommand("", { command: "pl_pause" });
        }
      }
    }
  } catch (err) {
    console.error("❌ Erro no loop de sincronização:", err.message);
  }

  isVlcSyncing = false;
}

// Inicia loop a cada 1 segundo
console.log("📺 SPLX Playout - Sincronizador de VLC Ativo 24/7!");
console.log("💡 Certifique-se de habilitar a Interface Web do VLC com a senha 'splx_vlc_password'.");
setInterval(syncLoop, 1000);
