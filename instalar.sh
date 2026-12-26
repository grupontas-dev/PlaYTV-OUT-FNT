#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# FPlayout MCR — Instalador Padrão Docker (Linux)
# Instala Docker + Compose (se necessário), constrói a imagem com Node.js 22,
# FFmpeg, Liquidsoap, Python 3 e Chromium e inicia tudo automaticamente.
# ==============================================================================

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

echo "=============================================================================="
echo "         FPLAYOUT MCR — INSTALADOR PADRÃO DOCKER (LINUX)"
echo "   Inclui: Node.js 22, FFmpeg, Liquidsoap, Python 3 & Chromium Headless"
echo "=============================================================================="
echo ""

SUDO=""
if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    echo "[ERRO] Execute como root ou instale o sudo."
    exit 1
  fi
fi

# 1. Instalar Docker e Docker Compose v2 se não estiverem instalados
echo "[1/4] Verificando Docker e Docker Compose..."
if ! command -v docker >/dev/null 2>&1; then
  echo "  -> Docker não encontrado. Instalando Docker Engine oficial..."
  curl -fsSL https://get.docker.com | $SUDO sh
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable --now docker || true
  fi
  if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER:-}" != "root" ]; then
    $SUDO usermod -aG docker "$SUDO_USER" || true
  fi
fi

if ! $SUDO docker compose version >/dev/null 2>&1; then
  echo "  -> Plugin Docker Compose v2 não encontrado. Instalando..."
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get update -y
    $SUDO apt-get install -y docker-compose-plugin || true
  elif command -v dnf >/dev/null 2>&1; then
    $SUDO dnf install -y docker-compose-plugin || true
  fi
fi

if ! $SUDO docker info >/dev/null 2>&1; then
  echo "  -> Iniciando daemon Docker..."
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl start docker || true
  fi
  sleep 3
fi

if ! $SUDO docker info >/dev/null 2>&1; then
  echo "[ERRO] Não foi possível iniciar o Docker. Verifique o serviço docker e tente novamente."
  exit 1
fi
echo "  [OK] $($SUDO docker --version) | $($SUDO docker compose version)"
echo ""

# 2. Preparar .env e diretórios persistentes
echo "[2/4] Preparando configuração inicial (.env) e pastas persistentes..."
if [ ! -f "$APP_DIR/.env" ]; then
  if [ -f "$APP_DIR/.env.example" ]; then
    cp "$APP_DIR/.env.example" "$APP_DIR/.env"
    echo "  [OK] Arquivo .env criado a partir de .env.example."
  else
    touch "$APP_DIR/.env"
  fi
else
  echo "  [OK] Arquivo .env existente mantido."
fi

mkdir -p "$APP_DIR/data" "$APP_DIR/midia"
echo "  [OK] Pastas ./data e ./midia prontas."
echo ""

# 3. Construir imagem Docker com todas as dependências e subir o serviço
echo "[3/4] Construindo imagem (Node 22, FFmpeg, Liquidsoap, Python 3, Chromium) e iniciando..."
$SUDO docker compose up -d --build
echo ""

# 4. Aguardar primeira inicialização ficar saudável
echo "[4/4] Aguardando primeira inicialização automática do FPlayout..."
READY=0
for i in $(seq 1 45); do
  if curl -fsS http://127.0.0.1:3000/api/live/status >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done

HOST_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'localhost')"
[ -z "$HOST_IP" ] && HOST_IP="localhost"

echo ""
echo "=============================================================================="
if [ "$READY" -eq 1 ]; then
  echo "  [SUCESSO] FPlayout instalado, iniciado e pronto para uso!"
else
  echo "  [AVISO] Container em execução, ainda finalizando o boot inicial."
  echo "          Acompanhe com: sudo docker compose logs -f"
fi
echo "------------------------------------------------------------------------------"
echo "  Painel Web:         http://localhost:3000  (ou http://${HOST_IP}:3000)"
echo "  Player ao Vivo:     http://localhost:3000/live"
echo "  Link IPTV (.m3u8):  http://${HOST_IP}:3000/live/hls/stream.m3u8"
echo "  Ingest OBS (RTMP):  rtmp://${HOST_IP}:1935/live"
echo "  Pasta de Mídias:    $APP_DIR/midia  (montada em /midia dentro do container)"
echo "  Dados Persistentes: $APP_DIR/data"
echo "------------------------------------------------------------------------------"
echo "  Logs ao vivo:       sudo docker compose logs -f"
echo "  Reiniciar:          sudo docker compose restart"
echo "  Parar:              sudo docker compose down"
echo "  Atualizar/Rebuild:  sudo docker compose up -d --build"
echo "=============================================================================="
