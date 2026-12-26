# =============================================================================
# FPlayout MCR — Imagem Docker Unificada (Linux & Windows via Docker Desktop)
# Inclui: Node.js 22 LTS, FFmpeg, Liquidsoap, Python 3, Chromium (Playwright)
# =============================================================================

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=3000 \
    PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    TZ=America/Sao_Paulo

WORKDIR /app

# 1. Pacotes base: FFmpeg, Liquidsoap, Python 3, fontes, utilitários e fuso horário
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      gnupg \
      git \
      tzdata \
      ffmpeg \
      liquidsoap \
      python3 \
      python3-pip \
      python3-venv \
      fonts-dejavu-core \
      fonts-liberation \
      fonts-noto-color-emoji \
    && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone \
    && rm -rf /var/lib/apt/lists/*

# 2. Node.js 22 LTS
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# 3. Chromium Headless (via Playwright) para queimar overlays HTML em tempo real
RUN npx --yes playwright-core@1.50.1 install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm

# 4. Bibliotecas Python auxiliares (análise, detecção de cenas e downloads)
RUN python3 -m pip install --no-cache-dir --break-system-packages \
      requests \
      yt-dlp \
      "scenedetect[opencv-headless]" \
    || python3 -m pip install --no-cache-dir --break-system-packages requests yt-dlp || true

# 5. Dependências Node.js da aplicação
COPY package*.json ./
RUN npm install --no-audit --no-fund

# 6. Código-fonte e build de produção (frontend Vite + server.cjs + data_worker.cjs)
COPY . .
RUN npm run build \
    && chmod +x /app/docker-entrypoint.sh \
    && mkdir -p /app/data /app/data/hls /app/data/uploads /app/data/overlay_media /app/data/liquidsoap /app/data/python_cache /app/data/subs_cache /app/data/backups /midia

EXPOSE 3000 1935 8085

VOLUME ["/app/data"]

HEALTHCHECK --interval=20s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/live/status >/dev/null || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "dist/server.cjs"]
