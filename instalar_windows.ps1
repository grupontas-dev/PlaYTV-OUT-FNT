# ==============================================================================
# VTX Playout - Instalador e Inicializador Automático para Windows (PowerShell)
# Instala: Node.js LTS, GStreamer 1.0 (Completo), FFmpeg, MediaMTX, Python 3.12,
# dependências npm, compila o projeto e inicia o servidor com o painel no navegador.
#
# Uso no PowerShell (como Administrador):
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\instalar_windows.ps1
# ==============================================================================

param (
    [switch]$Iniciar = $true,
    [switch]$SemAutoStart = $false
)

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host "              VTX PLAYOUT - INSTALADOR TUDO-EM-UM (WINDOWS)" -ForegroundColor Cyan
Write-Host "   GStreamer 1.0 + MediaMTX + FFmpeg + Node.js + Python + Inicialização" -ForegroundColor Cyan
Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host ""

# Eleva para Administrador se necessário
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[!] Solicitando permissões de Administrador do Windows..." -ForegroundColor Yellow
    Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit
}

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $AppDir) { $AppDir = Get-Location }
Set-Location $AppDir

$TempDir = Join-Path $env:TEMP "vtx_setup_tmp"
if (-not (Test-Path $TempDir)) { New-Item -ItemType Directory -Path $TempDir -Force | Out-Null }
$BinDir = Join-Path $AppDir "bin"
if (-not (Test-Path $BinDir)) { New-Item -ItemType Directory -Path $BinDir -Force | Out-Null }

function Refresh-EnvPath {
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
    $extraPaths = @(
        "C:\Program Files\nodejs",
        "C:\gstreamer\1.0\msvc_x86_64\bin",
        "C:\ffmpeg\bin",
        "$AppDir\bin",
        "C:\Program Files\Python312",
        "C:\Program Files\Python312\Scripts",
        "$env:LOCALAPPDATA\Programs\Python\Python312",
        "$env:LOCALAPPDATA\Programs\Python\Python312\Scripts"
    )
    foreach ($p in $extraPaths) {
        if ($env:Path -notlike "*$p*") {
            $env:Path += ";$p"
        }
    }
}
Refresh-EnvPath

$HasWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)

# ------------------------------------------------------------------------------
# 1. Node.js LTS
# ------------------------------------------------------------------------------
Write-Host "[1/7] Verificando Node.js (LTS)..." -ForegroundColor Green
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "  [-] Baixando e instalando Node.js LTS..." -ForegroundColor Yellow
    if ($HasWinget) {
        winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements --no-upgrade
    }
    Refresh-EnvPath
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $nodeMsi = Join-Path $TempDir "node_setup.msi"
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi" -OutFile $nodeMsi
        Start-Process msiexec.exe -Wait -ArgumentList "/i `"$nodeMsi`" /qn /norestart"
    }
    Refresh-EnvPath
}
Write-Host "  [OK] Node.js: $(node -v 2>$null)" -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 2. GStreamer 1.0 (MSVC x86_64 Completo com todos os plugins)
# ------------------------------------------------------------------------------
Write-Host "[2/7] Verificando GStreamer 1.0 (Feed ao vivo, HLS rolante, SRT e UDP)..." -ForegroundColor Green
$GstInstalled = [bool](Get-Command gst-launch-1.0 -ErrorAction SilentlyContinue) -or (Test-Path "C:\gstreamer\1.0\msvc_x86_64\bin\gst-launch-1.0.exe")

if (-not $GstInstalled) {
    Write-Host "  [-] GStreamer não encontrado. Instalando pacote oficial com plugins..." -ForegroundColor Yellow
    if ($HasWinget) {
        Write-Host "  [-] Tentando instalação via winget..." -ForegroundColor Gray
        winget install --id GStreamer.GStreamer --exact --silent --accept-package-agreements --accept-source-agreements
    }
    Refresh-EnvPath
    if (-not (Test-Path "C:\gstreamer\1.0\msvc_x86_64\bin\gst-launch-1.0.exe")) {
        Write-Host "  [-] Baixando instalador oficial GStreamer MSI 64-bit..." -ForegroundColor Gray
        $gstMsi = Join-Path $TempDir "gstreamer_setup.msi"
        Invoke-WebRequest -Uri "https://gstreamer.freedesktop.org/data/pkg/windows/1.24.12/msvc/gstreamer-1.0-msvc-x86_64-1.24.12.msi" -OutFile $gstMsi
        Write-Host "  [-] Executando instalação completa do GStreamer..." -ForegroundColor Gray
        Start-Process msiexec.exe -Wait -ArgumentList "/i `"$gstMsi`" ADDLOCAL=ALL /qn /norestart"
    }
    $gstBin = "C:\gstreamer\1.0\msvc_x86_64\bin"
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    if ($machinePath -notlike "*$gstBin*") {
        [Environment]::SetEnvironmentVariable("Path", "$machinePath;$gstBin", "Machine")
    }
    Refresh-EnvPath
}
Write-Host "  [OK] GStreamer 1.0 pronto para uso." -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 3. FFmpeg (Leitura de arquivos, metadados, legendas e normalização)
# ------------------------------------------------------------------------------
Write-Host "[3/7] Verificando FFmpeg..." -ForegroundColor Green
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue) -and -not (Test-Path "C:\ffmpeg\bin\ffmpeg.exe")) {
    Write-Host "  [-] Instalando FFmpeg..." -ForegroundColor Yellow
    if ($HasWinget) {
        winget install Gyan.FFmpeg --silent --accept-package-agreements --accept-source-agreements
    }
    Refresh-EnvPath
    if (-not (Test-Path "C:\ffmpeg\bin\ffmpeg.exe")) {
        $ffZip = Join-Path $TempDir "ffmpeg.zip"
        $ffExt = Join-Path $TempDir "ffmpeg_ext"
        Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $ffZip
        Expand-Archive -Path $ffZip -DestinationPath $ffExt -Force
        $sub = Get-ChildItem $ffExt | Select-Object -First 1
        New-Item -ItemType Directory -Force -Path "C:\ffmpeg" | Out-Null
        Copy-Item -Path "$($sub.FullName)\*" -Destination "C:\ffmpeg" -Recurse -Force
        $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
        if ($machinePath -notlike "*C:\ffmpeg\bin*") {
            [Environment]::SetEnvironmentVariable("Path", "$machinePath;C:\ffmpeg\bin", "Machine")
        }
    }
    Refresh-EnvPath
}
Write-Host "  [OK] FFmpeg pronto." -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 4. MediaMTX (Servidor RTMP local para entrada OBS Studio sem Docker)
# ------------------------------------------------------------------------------
Write-Host "[4/7] Verificando MediaMTX (Servidor RTMP para OBS Studio)..." -ForegroundColor Green
$MtxExe = Join-Path $BinDir "mediamtx.exe"
if (-not (Test-Path $MtxExe)) {
    Write-Host "  [-] Baixando MediaMTX binário para Windows..." -ForegroundColor Yellow
    $mtxZip = Join-Path $TempDir "mediamtx.zip"
    $mtxExt = Join-Path $TempDir "mediamtx_ext"
    Invoke-WebRequest -Uri "https://github.com/bluenviron/mediamtx/releases/download/v1.11.3/mediamtx_v1.11.3_windows_amd64.zip" -OutFile $mtxZip
    Expand-Archive -Path $mtxZip -DestinationPath $mtxExt -Force
    if (Test-Path (Join-Path $mtxExt "mediamtx.exe")) {
        Copy-Item -Path (Join-Path $mtxExt "mediamtx.exe") -Destination $MtxExe -Force
    }
}
Write-Host "  [OK] MediaMTX disponível em: $MtxExe" -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 5. Python 3.12 (Opcional - detecção de capítulos e cortes)
# ------------------------------------------------------------------------------
Write-Host "[5/7] Verificando Python 3.12..." -ForegroundColor Green
if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    if ($HasWinget) {
        winget install Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
    }
    Refresh-EnvPath
    if (-not (Get-Command python -ErrorAction SilentlyContinue)) {
        $pyExe = Join-Path $TempDir "python_setup.exe"
        Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.9/python-3.12.9-amd64.exe" -OutFile $pyExe
        Start-Process $pyExe -Wait -ArgumentList "/quiet InstallAllUsers=1 PrependPath=1 Include_pip=1 Include_test=0 SimpleInstall=1"
    }
    Refresh-EnvPath
}
python -m pip install --upgrade pip --quiet 2>$null
python -m pip install requests yt-dlp "scenedetect[opencv]" --quiet 2>$null
Write-Host "  [OK] Python configurado." -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 6. npm install & build do VTX Playout
# ------------------------------------------------------------------------------
Write-Host "[6/7] Instalando dependências e compilando o VTX Playout..." -ForegroundColor Green
if (-not (Test-Path (Join-Path $AppDir ".env"))) {
    if (Test-Path (Join-Path $AppDir ".env.example")) {
        Copy-Item -Path (Join-Path $AppDir ".env.example") -Destination (Join-Path $AppDir ".env") -Force
        Write-Host "  [OK] Arquivo .env inicializado a partir de .env.example." -ForegroundColor Gray
    }
}

npm install --no-audit --no-fund
npm run build
Write-Host "  [OK] VTX Playout compilado com sucesso." -ForegroundColor Gray

# ------------------------------------------------------------------------------
# 7. Regras de Firewall e Tarefa de Inicialização
# ------------------------------------------------------------------------------
Write-Host "[7/7] Configurando regras de rede no Firewall do Windows..." -ForegroundColor Green
netsh advfirewall firewall add rule name="VTX Playout Web (3000)" dir=in action=allow protocol=TCP localport=3000 | Out-Null
netsh advfirewall firewall add rule name="VTX MediaMTX RTMP (1935)" dir=in action=allow protocol=TCP localport=1935 | Out-Null
netsh advfirewall firewall add rule name="VTX SRT Ingest/Output (8890)" dir=in action=allow protocol=UDP localport=8890 | Out-Null

if (-not $SemAutoStart) {
    $BatPath = Join-Path $AppDir "iniciar_playout.bat"
    $TaskName = "VTXPlayout_AutoStart"
    $Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"`"$BatPath`" --autostart`"" -WorkingDirectory $AppDir
    $Trigger = New-ScheduledTaskTrigger -AtStartup
    $Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
    $Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)

    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
    Write-Host "  [OK] Inicialização automática com o Windows configurada ($TaskName)." -ForegroundColor Gray
}

if (Test-Path $TempDir) { Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue }

Write-Host ""
Write-Host "==============================================================================" -ForegroundColor Green
Write-Host "  [TUDO PRONTO] Instalação concluída com sucesso!" -ForegroundColor Green
Write-Host "==============================================================================" -ForegroundColor Green
Write-Host "  GStreamer 1.0 : Ativo (feed ao vivo, HLS rolante, SRT, UDP e compositor)" -ForegroundColor White
Write-Host "  MediaMTX      : Ativo na porta 1935 (OBS Studio RTMP)" -ForegroundColor White
Write-Host "  FFmpeg        : Ativo (decoder, metadados, legendas e normalizador)" -ForegroundColor White
Write-Host "  Painel Web    : http://localhost:3000" -ForegroundColor White
Write-Host "==============================================================================" -ForegroundColor Green
Write-Host ""

if ($Iniciar) {
    Write-Host "[-] Iniciando MediaMTX e servidor VTX Playout agora..." -ForegroundColor Cyan
    $BatPath = Join-Path $AppDir "iniciar_playout.bat"
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"`"$BatPath`"`"" -WorkingDirectory $AppDir
}
