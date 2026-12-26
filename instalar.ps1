# ==============================================================================
# FPlayout MCR — Instalador Padrão Docker (Windows)
# Instala Docker Desktop (se necessário), constrói a imagem com Node.js 22,
# FFmpeg, Liquidsoap, Python 3 e Chromium e inicia tudo automaticamente.
# Execute como Administrador:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\instalar.ps1
# ==============================================================================

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host "          FPLAYOUT MCR - INSTALADOR PADRÃO DOCKER (WINDOWS)" -ForegroundColor Cyan
Write-Host "   Inclui: Node.js 22, FFmpeg, Liquidsoap, Python 3 & Chromium Headless" -ForegroundColor Cyan
Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host ""

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $AppDir) { $AppDir = Get-Location }
Set-Location $AppDir

# 1. Verificar / Instalar Docker Desktop
Write-Host "[1/4] Verificando Docker Desktop..." -ForegroundColor Green
$hasDocker = [bool](Get-Command docker -ErrorAction SilentlyContinue)
if (-not $hasDocker) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host "  -> Docker não encontrado. Instalando Docker Desktop via winget..." -ForegroundColor Yellow
        winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
        $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User") + ";C:\Program Files\Docker\Docker\resources\bin"
        $hasDocker = [bool](Get-Command docker -ErrorAction SilentlyContinue)
    }
}

if (-not $hasDocker) {
    Write-Host "[ERRO] Instale o Docker Desktop manualmente em https://www.docker.com/products/docker-desktop/ e execute este instalador novamente." -ForegroundColor Red
    exit 1
}

# Verificar se o engine do Docker está rodando (iniciar se necessário)
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    $desktopExe = "C:\Program Files\Docker\Docker\Docker Desktop.exe"
    if (Test-Path $desktopExe) {
        Write-Host "  -> Iniciando Docker Desktop automaticamente..." -ForegroundColor Yellow
        Start-Process $desktopExe
    } else {
        Write-Host "  -> Aguardando o Docker Desktop iniciar..." -ForegroundColor Yellow
    }

    $engineReady = $false
    for ($i = 1; $i -le 45; $i++) {
        Start-Sleep -Seconds 2
        docker info *> $null
        if ($LASTEXITCODE -eq 0) {
            $engineReady = $true
            break
        }
    }
    if (-not $engineReady) {
        Write-Host "[ERRO] O Docker Desktop não ficou pronto a tempo. Abra o Docker Desktop, aguarde o ícone ficar verde e rode .\instalar.ps1 novamente." -ForegroundColor Red
        exit 1
    }
}
Write-Host "  [OK] $(docker --version)" -ForegroundColor Gray
Write-Host ""

# 2. Preparar .env e pastas persistentes
Write-Host "[2/4] Preparando configuração inicial (.env) e pastas persistentes..." -ForegroundColor Green
$envFile = Join-Path $AppDir ".env"
$envExample = Join-Path $AppDir ".env.example"
if (-not (Test-Path $envFile)) {
    if (Test-Path $envExample) {
        Copy-Item $envExample $envFile
        Write-Host "  [OK] Arquivo .env criado a partir de .env.example." -ForegroundColor Gray
    } else {
        New-Item -ItemType File -Path $envFile -Force | Out-Null
    }
} else {
    Write-Host "  [OK] Arquivo .env existente mantido." -ForegroundColor Gray
}

New-Item -ItemType Directory -Path (Join-Path $AppDir "data") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $AppDir "midia") -Force | Out-Null
Write-Host "  [OK] Pastas .\data e .\midia prontas." -ForegroundColor Gray
Write-Host ""

# 3. Liberar portas locais no Firewall do Windows (opcional, sem quebrar se sem admin)
netsh advfirewall firewall add rule name="FPlayout Web/HLS" dir=in action=allow protocol=TCP localport=3000 *> $null
netsh advfirewall firewall add rule name="FPlayout OBS RTMP" dir=in action=allow protocol=TCP localport=1935 *> $null
netsh advfirewall firewall add rule name="FPlayout Liquidsoap Harbor" dir=in action=allow protocol=TCP localport=8085 *> $null

# 4. Construir e iniciar container
Write-Host "[3/4] Construindo imagem (Node 22, FFmpeg, Liquidsoap, Python 3, Chromium) e iniciando..." -ForegroundColor Green
docker compose up -d --build
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERRO] Falha ao subir o container via docker compose." -ForegroundColor Red
    exit 1
}
Write-Host ""

Write-Host "[4/4] Aguardando primeira inicialização automática do FPlayout..." -ForegroundColor Green
$ready = $false
for ($i = 1; $i -le 45; $i++) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:3000/api/live/status" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        if ($resp.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {}
    Start-Sleep -Seconds 2
}

Write-Host ""
Write-Host "==============================================================================" -ForegroundColor Green
if ($ready) {
    Write-Host "  [SUCESSO] FPlayout instalado, iniciado e pronto para uso!" -ForegroundColor Green
} else {
    Write-Host "  [AVISO] Container em execução, ainda finalizando o boot inicial." -ForegroundColor Yellow
    Write-Host "          Acompanhe com: docker compose logs -f" -ForegroundColor Yellow
}
Write-Host "------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host "  Painel Web:         http://localhost:3000" -ForegroundColor White
Write-Host "  Player ao Vivo:     http://localhost:3000/live" -ForegroundColor White
Write-Host "  Link IPTV (.m3u8):  http://localhost:3000/live/hls/stream.m3u8" -ForegroundColor White
Write-Host "  Ingest OBS (RTMP):  rtmp://localhost:1935/live" -ForegroundColor White
Write-Host "  Pasta de Mídias:    $AppDir\midia  (montada em /midia no container)" -ForegroundColor Gray
Write-Host "  Dados Persistentes: $AppDir\data" -ForegroundColor Gray
Write-Host "------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host "  Logs ao vivo:       docker compose logs -f" -ForegroundColor Gray
Write-Host "  Reiniciar:          docker compose restart" -ForegroundColor Gray
Write-Host "  Parar:              docker compose down" -ForegroundColor Gray
Write-Host "  Atualizar/Rebuild:  docker compose up -d --build" -ForegroundColor Gray
Write-Host "==============================================================================" -ForegroundColor Green
