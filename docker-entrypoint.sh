#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# FPlayout MCR — Entrypoint de Primeira Inicialização Automática
# =============================================================================

DATA_DIR="/app/data"
mkdir -p \
  "$DATA_DIR/hls" \
  "$DATA_DIR/uploads" \
  "$DATA_DIR/overlay_media" \
  "$DATA_DIR/liquidsoap" \
  "$DATA_DIR/python_cache" \
  "$DATA_DIR/subs_cache" \
  "$DATA_DIR/backups" \
  "$DATA_DIR/cache"

# Localiza o binário do Chromium instalado via Playwright
if [ -z "${CHROME_PATH:-}" ] && [ -d "/ms-playwright" ]; then
  FOUND_CHROME="$(find /ms-playwright -maxdepth 4 -type f \( -name 'chrome-headless-shell' -o -name 'chrome' \) 2>/dev/null | head -n 1 || true)"
  if [ -n "$FOUND_CHROME" ]; then
    export CHROME_PATH="$FOUND_CHROME"
  fi
fi

# Garante permissão de gravação no diretório de overlays em RAM (/dev/shm)
if [ -d "/dev/shm" ] && [ -w "/dev/shm" ]; then
  RAM_STATUS="/dev/shm (OK)"
else
  RAM_STATUS="fallback tmpdir"
fi

echo "=============================================================================="
echo "  FPlayout MCR — Inicializando Ambiente Integrado (Docker)"
echo "  Node.js:    $(node -v 2>/dev/null || echo 'indisponível')"
echo "  FFmpeg:     $(ffmpeg -version 2>/dev/null | head -n1 | awk '{print $3}' || echo 'indisponível')"
echo "  Liquidsoap: $(liquidsoap --version 2>/dev/null | head -n1 || echo 'indisponível')"
echo "  Python:     $(python3 --version 2>/dev/null || echo 'indisponível')"
echo "  Chromium:   ${CHROME_PATH:-não encontrado}"
echo "  Overlay RAM:${RAM_STATUS}"
echo "=============================================================================="

if [ ! -f "$DATA_DIR/.initialized" ]; then
  echo "[First Boot] Primeira inicialização detectada — preparando volumes e diretórios..."
  date -Iseconds > "$DATA_DIR/.initialized"
  echo "[First Boot] Ambiente pronto. Subindo servidor na porta ${PORT:-3000}..."
fi

exec "$@"
