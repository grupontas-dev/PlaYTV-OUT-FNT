# FPlayout MCR — Execução com Docker (Linux e Windows)

A imagem Docker já vem pronta com **todas as dependências integradas**:
- Node.js 22 LTS (painel + servidor HLS)
- **Liquidsoap** (controlador central nativo)
- **FFmpeg** (motor CBR de alta qualidade)
- Python 3 + bibliotecas auxiliares (`requests`, `yt-dlp`, `scenedetect`)
- **Chromium Headless** (overlays HTML, logo, vinhetas e classind queimados em RAM)

## Instalação rápida (recomendada)

### Linux (Ubuntu, Debian, CentOS, Fedora, Arch)
```bash
chmod +x instalar.sh
./instalar.sh
```

### Windows 10/11
Dê duplo clique em **`instalar.bat`** (ou execute no PowerShell):
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\instalar.ps1
```

Os dois instaladores:
1. Instalam o Docker (se ainda não existir) e o Docker Compose.
2. Criam o arquivo `.env` a partir de `.env.example` (sem sobrescrever se já existir).
3. Criam as pastas persistentes `./data` e `./midia`.
4. Fazem o build completo da imagem com Liquidsoap, FFmpeg, Python 3 e Chromium.
5. Subem tudo automaticamente e aguardam o sinal ficar pronto na primeira inicialização.

## Endereços após iniciar
- **Painel Web:** `http://localhost:3000`
- **Player ao Vivo:** `http://localhost:3000/live`
- **Stream HLS (.m3u8):** `http://localhost:3000/live/hls/stream.m3u8`
- **Ingest OBS (RTMP):** `rtmp://localhost:1935/live`
- **Harbor Liquidsoap:** porta `8085`

## Comandos úteis
```bash
# Ver logs ao vivo
docker compose logs -f

# Reiniciar
docker compose restart

# Parar
docker compose down

# Atualizar após baixar nova versão
docker compose up -d --build
```
