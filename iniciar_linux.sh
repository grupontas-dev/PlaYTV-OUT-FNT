#!/usr/bin/env bash
set -e

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

export NODE_ENV=production
export PORT="${PORT:-3000}"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERRO] Node.js não encontrado. Execute primeiro: sudo bash instalar_linux.sh"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[-] Instalando dependências npm..."
  npm install --no-audit --no-fund
fi

if [ ! -f "dist/server.cjs" ]; then
  echo "[-] Compilando aplicação (npm run build)..."
  npm run build
fi

echo "=============================================================================="
echo "  INICIANDO FPLAYOUT MCR EM MODO PRODUÇÃO (PORTA ${PORT})"
echo "  Painel Web:   http://localhost:${PORT}"
echo "  OBS Overlays: http://localhost:${PORT}/?overlay=true"
echo "=============================================================================="

exec node dist/server.cjs
