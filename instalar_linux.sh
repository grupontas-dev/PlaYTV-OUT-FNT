#!/usr/bin/env bash
set -e

# ==============================================================================
# FPlayout MCR - Instalador Automático Linux + Inicialização Automática (systemd)
# Compatível com Ubuntu, Debian, CentOS, AlmaLinux, Rocky, Fedora e Arch Linux
# ==============================================================================

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="fplayout"
SERVICE_USER="${SUDO_USER:-root}"
PORT="3000"

echo "=============================================================================="
echo "             FPLAYOUT MCR - INSTALADOR AUTOMÁTICO PARA LINUX"
echo "    Dependências: Node.js 22 LTS, FFmpeg, Chromium, Python3 & Systemd"
echo "=============================================================================="
echo ""

if [ "$EUID" -ne 0 ]; then
  echo "[!] Solicitando privilégios de administrador (sudo)..."
  exec sudo bash "$0" "$@"
fi

cd "$APP_DIR"

# 1. Detecção de gerenciador de pacotes e instalação de pacotes base
echo "[1/5] Instalando pacotes do sistema (FFmpeg, Chromium, Python3, Fontes)..."
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl ca-certificates gnupg git ffmpeg python3 python3-pip fonts-dejavu-core fonts-liberation || true
  if ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1 && ! command -v google-chrome >/dev/null 2>&1; then
    apt-get install -y chromium || apt-get install -y chromium-browser || true
  fi
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y curl ca-certificates gnupg2 git ffmpeg python3 python3-pip chromium dejavu-sans-fonts liberation-fonts || true
elif command -v yum >/dev/null 2>&1; then
  yum install -y curl ca-certificates git ffmpeg python3 python3-pip chromium || true
elif command -v pacman >/dev/null 2>&1; then
  pacman -Sy --noconfirm curl ca-certificates git ffmpeg python python-pip chromium ttf-dejavu ttf-liberation || true
else
  echo "[!] Gerenciador de pacotes não reconhecido. Certifique-se de ter curl, ffmpeg, chromium e python3."
fi
echo "  [OK] Pacotes base verificados."
echo ""

# 2. Instalação do Node.js 22 LTS
echo "[2/5] Verificando e instalando Node.js (v22 LTS)..."
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
  if [ "${NODE_MAJOR:-0}" -ge 18 ]; then
    NEED_NODE=0
    echo "  [OK] Node.js já instalado: $(node -v)"
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    (dnf install -y nodejs || yum install -y nodejs)
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm nodejs npm
  fi
  echo "  [OK] Node.js instalado: $(node -v)"
fi
echo ""

# 3. Bibliotecas Python (scenedetect, yt-dlp, requests)
echo "[3/5] Configurando bibliotecas Python auxiliares..."
if command -v pip3 >/dev/null 2>&1 || python3 -m pip --version >/dev/null 2>&1; then
  python3 -m pip install --upgrade pip --break-system-packages >/dev/null 2>&1 || python3 -m pip install --upgrade pip >/dev/null 2>&1 || true
  python3 -m pip install --break-system-packages requests "scenedetect[opencv]" yt-dlp >/dev/null 2>&1 \
    || python3 -m pip install requests "scenedetect[opencv]" yt-dlp >/dev/null 2>&1 \
    || true
  echo "  [OK] Bibliotecas Python instaladas."
else
  echo "  [!] pip3 não encontrado; pulando pacotes Python opcionais."
fi
echo ""

# 3.1. Liquidsoap (Controlador Central Opcional — fallback automático para Python + FFmpeg)
echo "[3.1/5] Verificando Liquidsoap (controlador central de playout)..."
if command -v liquidsoap >/dev/null 2>&1; then
  echo "  [OK] Liquidsoap já instalado: $(liquidsoap --version | head -n1)"
else
  if command -v apt-get >/dev/null 2>&1; then
    apt-get install -y liquidsoap >/dev/null 2>&1 || true
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm liquidsoap >/dev/null 2>&1 || true
  fi
  if command -v liquidsoap >/dev/null 2>&1; then
    echo "  [OK] Liquidsoap instalado: $(liquidsoap --version | head -n1)"
  else
    echo "  [INFO] Liquidsoap não encontrado no repositório padrão desta distribuição."
    echo "         O FPlayout usará o motor nativo Python + FFmpeg automaticamente."
    echo "         Para habilitar Liquidsoap no Debian/Ubuntu, instale via OPAM:"
    echo "           apt-get install -y opam && opam init -y && opam install -y ffmpeg liquidsoap"
  fi
fi
echo ""

# 4. Dependências Node e Build do Projeto
echo "[4/5] Instalando dependências do projeto e compilando (npm install & build)..."
if [ -f "$APP_DIR/package.json" ]; then
  npm install --no-audit --no-fund
  npm run build
  echo "  [OK] FPlayout compilado com sucesso!"
else
  echo "  [!] Aviso: package.json não encontrado em $APP_DIR."
fi
echo ""

# 5. Firewall e Serviço Systemd (Inicialização Automática no Boot)
echo "[5/5] Configurando Firewall e Inicialização Automática (systemd)..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow ${PORT}/tcp >/dev/null 2>&1 || true
  echo "  [OK] Porta ${PORT}/tcp liberada no UFW."
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-port=${PORT}/tcp >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
  echo "  [OK] Porta ${PORT}/tcp liberada no Firewalld."
fi

NODE_BIN="$(command -v node)"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=FPlayout MCR - Servidor de Playout & Streaming 24/7
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${PORT}
ExecStart=${NODE_BIN} ${APP_DIR}/dist/server.cjs
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

chmod +x "$APP_DIR/iniciar_linux.sh" 2>/dev/null || true

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
  systemctl enable "${SERVICE_NAME}"
  systemctl restart "${SERVICE_NAME}"
  echo "  [OK] Serviço systemd '${SERVICE_NAME}' habilitado para iniciar automaticamente no boot!"
else
  echo "  [!] systemd não encontrado neste container/ambiente. Use ./iniciar_linux.sh para iniciar."
fi

echo ""
echo "=============================================================================="
echo "  [SUCESSO] FPlayout instalado e configurado com inicialização automática!"
echo "  Painel Web:      http://localhost:${PORT}"
echo "  Status Serviço:  sudo systemctl status ${SERVICE_NAME}"
echo "  Logs ao vivo:    sudo journalctl -u ${SERVICE_NAME} -f"
echo "  Reiniciar:       sudo systemctl restart ${SERVICE_NAME}"
echo "=============================================================================="
