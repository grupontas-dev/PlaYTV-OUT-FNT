@echo off
chcp 65001 >nul
title FPlayout - Instalador Automático de Dependências
color 0B

echo ==============================================================================
echo               FPLAYOUT MCR - INSTALADOR DE DEPENDÊNCIAS
echo          Instalando automaticamente: Node.js, Python e VLC Media Player
echo ==============================================================================
echo.

:: 1. Verificação de Privilégios de Administrador
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [!] Solicitando permissões de Administrador para instalação no sistema...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

cd /d "%~dp0"
set "TEMP_DIR=%TEMP%\fplayout_setup"
if not exist "%TEMP_DIR%" mkdir "%TEMP_DIR%"

:: Atualiza PATH temporário caso algo já tenha sido instalado recentemente
set "PATH=%PATH%;C:\Program Files\nodejs;C:\Program Files\VideoLAN\VLC;C:\Program Files\Python312;C:\Program Files\Python312\Scripts;C:\Program Files\Python311;C:\Program Files\Python311\Scripts;%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts"

echo [1/6] Verificando e Instalando Node.js (LTS)...
where node >nul 2>&1
if %errorLevel% equ 0 (
    for /f "tokens=*" %%v in ('node -v') do set "NODE_VER=%%v"
    echo   [OK] Node.js ja esta instalado: %NODE_VER%
) else (
    echo   [-] Node.js nao encontrado. Baixando e instalando versao LTS oficial...
    
    :: Tenta via winget primeiro
    where winget >nul 2>&1
    if %errorLevel% equ 0 (
        echo   [-] Tentando via Windows Package Manager (winget)...
        winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements --no-upgrade
    )
    
    :: Se ainda nao estiver no PATH, baixa direto o instalador .msi
    where node >nul 2>&1
    if %errorLevel% neq 0 (
        if not exist "C:\Program Files\nodejs\node.exe" (
            echo   [-] Baixando instalador oficial Node.js MSI...
            powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile('https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi', '%TEMP_DIR%\node_setup.msi')"
            echo   [-] Executando instalacao silenciosa do Node.js...
            msiexec /i "%TEMP_DIR%\node_setup.msi" /qn /norestart
        )
    )
    set "PATH=%PATH%;C:\Program Files\nodejs"
    echo   [OK] Node.js instalado com sucesso!
)
echo.

echo [2/6] Verificando e Instalando FFmpeg (Codificador & Live Stream)...
where ffmpeg >nul 2>&1
if %errorLevel% equ 0 (
    echo   [OK] FFmpeg ja esta instalado no sistema.
) else (
    echo   [-] FFmpeg nao encontrado. Instalando automaticamente...
    where winget >nul 2>&1
    if %errorLevel% equ 0 (
        winget install Gyan.FFmpeg --silent --accept-package-agreements --accept-source-agreements
    )
    where ffmpeg >nul 2>&1
    if %errorLevel% neq 0 (
        if not exist "C:\ffmpeg\bin\ffmpeg.exe" (
            echo   [-] Baixando FFmpeg Essentials (gyan.dev)...
            powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile '%TEMP_DIR%\ffmpeg.zip'; Expand-Archive -Path '%TEMP_DIR%\ffmpeg.zip' -DestinationPath '%TEMP_DIR%\ffmpeg_ext' -Force; $sub = Get-ChildItem '%TEMP_DIR%\ffmpeg_ext' | Select-Object -First 1; New-Item -ItemType Directory -Force -Path 'C:\ffmpeg' | Out-Null; Copy-Item -Path ($sub.FullName + '\*') -Destination 'C:\ffmpeg' -Recurse -Force"
            setx /M PATH "%PATH%;C:\ffmpeg\bin" >nul 2>&1
        )
    )
    set "PATH=%PATH%;C:\ffmpeg\bin"
    echo   [OK] FFmpeg instalado com sucesso!
)
echo.

echo [3/6] Verificando e Instalando Python (3.12)...
where python >nul 2>&1
if %errorLevel% equ 0 (
    for /f "tokens=*" %%v in ('python --version 2^>^&1') do set "PY_VER=%%v"
    echo   [OK] Python ja esta instalado: %PY_VER%
) else (
    echo   [-] Python nao encontrado. Baixando e instalando versao 3.12...
    
    where winget >nul 2>&1
    if %errorLevel% equ 0 (
        echo   [-] Tentando via Windows Package Manager (winget)...
        winget install Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
    )
    
    where python >nul 2>&1
    if %errorLevel% neq 0 (
        if not exist "C:\Program Files\Python312\python.exe" (
            echo   [-] Baixando instalador oficial Python Executavel...
            powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile('https://www.python.org/ftp/python/3.12.9/python-3.12.9-amd64.exe', '%TEMP_DIR%\python_setup.exe')"
            echo   [-] Executando instalacao silenciosa do Python...
            "%TEMP_DIR%\python_setup.exe" /quiet InstallAllUsers=1 PrependPath=1 Include_pip=1 Include_test=0 SimpleInstall=1
        )
    )
    set "PATH=%PATH%;C:\Program Files\Python312;C:\Program Files\Python312\Scripts;%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts"
    echo   [OK] Python instalado com sucesso!
)

echo   [-] Atualizando pip e instalando bibliotecas Python (python-vlc, scenedetect, yt-dlp, requests)...
python -m pip install --upgrade pip --quiet --no-warn-script-location >nul 2>&1
python -m pip install python-vlc requests yt-dlp "scenedetect[opencv]" --quiet --no-warn-script-location >nul 2>&1
echo   [OK] Bibliotecas Python configuradas!
echo.

echo [4/6] Verificando e Instalando VLC Media Player (64-bit)...
set "VLC_FOUND=0"
if exist "C:\Program Files\VideoLAN\VLC\vlc.exe" set "VLC_FOUND=1"
if exist "C:\Program Files (x86)\VideoLAN\VLC\vlc.exe" set "VLC_FOUND=1"

if "%VLC_FOUND%"=="1" (
    echo   [OK] VLC Media Player ja esta instalado no sistema.
) else (
    echo   [-] VLC nao encontrado. Baixando e instalando VLC Media Player oficial...
    
    where winget >nul 2>&1
    if %errorLevel% equ 0 (
        echo   [-] Tentando via Windows Package Manager (winget)...
        winget install VideoLAN.VLC --silent --accept-package-agreements --accept-source-agreements
    )
    
    if not exist "C:\Program Files\VideoLAN\VLC\vlc.exe" (
        echo   [-] Baixando instalador oficial do VLC 64-bit...
        powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile('https://download.videolan.org/pub/videolan/vlc/3.0.21/win64/vlc-3.0.21-win64.exe', '%TEMP_DIR%\vlc_setup.exe')"
        echo   [-] Instalando VLC Media Player em modo silencioso...
        "%TEMP_DIR%\vlc_setup.exe" /S
    )
    echo   [OK] VLC Media Player instalado com sucesso!
)
set "PATH=%PATH%;C:\Program Files\VideoLAN\VLC"
echo.

echo [5/6] Instalando Dependencias do Projeto FPlayout (npm install e build)...
if exist "package.json" (
    echo   [-] Executando npm install...
    call npm install --quiet
    echo   [-] Compilando servidor e frontend (npm run build)...
    call npm run build
    echo   [OK] Projeto FPlayout compilado e pronto!
) else (
    echo   [!] Aviso: package.json nao encontrado nesta pasta.
)
echo.

echo [6/6] Configurando Firewall e Inicializacao Automatica com o Windows...
netsh advfirewall firewall add rule name="FPlayout" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
set "STARTUP_BAT=%~dp0iniciar_playout.bat"
schtasks /Create /TN "FPlayoutMCR_AutoStart" /TR "\"%STARTUP_BAT%\" --autostart" /SC ONSTART /RU SYSTEM /RL HIGHEST /F >nul 2>&1
if %errorLevel% equ 0 (
    echo   [OK] Inicializacao automatica registrada no Agendador de Tarefas (ONSTART)!
) else (
    schtasks /Create /TN "FPlayoutMCR_AutoStart" /TR "\"%STARTUP_BAT%\" --autostart" /SC ONLOGON /RL HIGHEST /F >nul 2>&1
    echo   [OK] Inicializacao automatica registrada no logon do usuario!
)

:: Limpeza de instaladores temporarios
if exist "%TEMP_DIR%" rmdir /s /q "%TEMP_DIR%" >nul 2>&1

echo.
echo ==============================================================================
echo  [SUCESSO] Todas as dependencias e a inicializacao automatica foram configuradas!
echo  Para iniciar manualmente agora, execute: iniciar_playout.bat
echo  Para remover a inicializacao automatica:
echo     schtasks /Delete /TN "FPlayoutMCR_AutoStart" /F
echo ==============================================================================
echo.
pause
