# ==============================================================================
# FPlayout MCR - Instalador Automático Windows (PowerShell) + Auto-Start no Boot
# Execute como Administrador:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\instalar_windows.ps1
# ==============================================================================

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host "             FPLAYOUT MCR - INSTALADOR AUTOMÁTICO PARA WINDOWS" -ForegroundColor Cyan
Write-Host "  Node.js LTS + FFmpeg + Python 3.12 + VLC + Build + Inicialização Automática" -ForegroundColor Cyan
Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host ""

# Eleva para Administrador automaticamente se necessário
$currentPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[!] Solicitando permissões de Administrador..." -ForegroundColor Yellow
    Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit
}

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $AppDir) { $AppDir = Get-Location }
Set-Location $AppDir

$TempDir = Join-Path $env:TEMP "fplayout_ps_setup"
if (-not (Test-Path $TempDir)) { New-Item -ItemType Directory -Path $TempDir -Force | Out-Null }

function Refresh-EnvPath {
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path += ";C:\Program Files\nodejs;C:\ffmpeg\bin;C:\Program Files\VideoLAN\VLC;C:\Program Files\Python312;C:\Program Files\Python312\Scripts"
}
Refresh-EnvPath

$HasWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)

# 1. Node.js LTS
Write-Host "[1/6] Verificando Node.js (LTS)..." -ForegroundColor Green
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    if ($HasWinget) {
        winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    }
    Refresh-EnvPath
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $nodeMsi = Join-Path $TempDir "node_setup.msi"
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi" -OutFile $nodeMsi
        Start-Process msiexec.exe -Wait -ArgumentList "/i `"$nodeMsi`" /qn /norestart"
    }
    Refresh-EnvPath
}
Write-Host "  [OK] Node.js: $(node -v)" -ForegroundColor Gray

# 2. FFmpeg
Write-Host "[2/6] Verificando FFmpeg..." -ForegroundColor Green
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    if ($HasWinget) {
        winget install Gyan.FFmpeg --silent --accept-package-agreements --accept-source-agreements
    }
    Refresh-EnvPath
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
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

# 3. Python 3.12 + Pacotes
Write-Host "[3/6] Verificando Python 3.12..." -ForegroundColor Green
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
python -m pip install python-vlc requests yt-dlp "scenedetect[opencv]" --quiet 2>$null
Write-Host "  [OK] Python e pacotes configurados." -ForegroundColor Gray

# 4. VLC Media Player
Write-Host "[4/6] Verificando VLC Media Player..." -ForegroundColor Green
if (-not (Test-Path "C:\Program Files\VideoLAN\VLC\vlc.exe") -and -not (Test-Path "C:\Program Files (x86)\VideoLAN\VLC\vlc.exe")) {
    if ($HasWinget) {
        winget install VideoLAN.VLC --silent --accept-package-agreements --accept-source-agreements
    } else {
        $vlcExe = Join-Path $TempDir "vlc_setup.exe"
        Invoke-WebRequest -Uri "https://download.videolan.org/pub/videolan/vlc/3.0.21/win64/vlc-3.0.21-win64.exe" -OutFile $vlcExe
        Start-Process $vlcExe -Wait -ArgumentList "/S"
    }
}
Write-Host "  [OK] VLC verificado." -ForegroundColor Gray

# 5. npm install & build
Write-Host "[5/6] Instalando pacotes e compilando FPlayout..." -ForegroundColor Green
if (Test-Path (Join-Path $AppDir "package.json")) {
    npm install --no-audit --no-fund
    npm run build
}
Write-Host "  [OK] Aplicação compilada." -ForegroundColor Gray

# 6. Firewall & Inicialização Automática
Write-Host "[6/6] Configurando Firewall (Porta 3000) e Inicialização Automática..." -ForegroundColor Green
netsh advfirewall firewall add rule name="FPlayout" dir=in action=allow protocol=TCP localport=3000 | Out-Null

$BatPath = Join-Path $AppDir "iniciar_playout.bat"
$TaskName = "FPlayoutMCR_AutoStart"
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"`"$BatPath`" --autostart`"" -WorkingDirectory $AppDir
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null

if (Test-Path $TempDir) { Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue }

Write-Host ""
Write-Host "==============================================================================" -ForegroundColor Green
Write-Host "  [SUCESSO] Instalação e Inicialização Automática configuradas no Windows!" -ForegroundColor Green
Write-Host "  Tarefa agendada: $TaskName (Inicia automaticamente com o Windows)" -ForegroundColor White
Write-Host "  Para iniciar agora: Start-ScheduledTask -TaskName '$TaskName'" -ForegroundColor Yellow
Write-Host "  Ou execute manualmente: .\iniciar_playout.bat" -ForegroundColor Yellow
Write-Host "==============================================================================" -ForegroundColor Green
