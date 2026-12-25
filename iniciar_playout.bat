@echo off
chcp 65001 >nul
title VTX Playout - Servidor de Playout ^& Transmissão GStreamer
color 0A

set "AUTOSTART_MODE=0"
if /i "%~1"=="--autostart" set "AUTOSTART_MODE=1"

:: 1. Verificação de Privilégios de Administrador
if "%AUTOSTART_MODE%"=="0" (
    net session >nul 2>&1
    if %errorLevel% neq 0 (
        echo [!] Solicitando permissões de Administrador para abrir portas no firewall...
        powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
        exit /b
    )
)

:: 2. Abrir portas no Firewall
echo [-] Configurando Firewall do Windows para conexões nas portas 3000, 1935 e 8890...
netsh advfirewall firewall add rule name="VTX Playout (3000)" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1
netsh advfirewall firewall add rule name="VTX MediaMTX (1935)" dir=in action=allow protocol=TCP localport=1935 >nul 2>&1
netsh advfirewall firewall add rule name="VTX SRT (8890)" dir=in action=allow protocol=UDP localport=8890 >nul 2>&1

cd /d "%~dp0"

:: Garante caminhos do GStreamer, FFmpeg, MediaMTX, Node e Python no PATH
set "PATH=%PATH%;C:\Program Files\nodejs;C:\gstreamer\1.0\msvc_x86_64\bin;C:\ffmpeg\bin;%~dp0bin;C:\Program Files\Python312;C:\Program Files\Python312\Scripts;%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts"
set "NODE_ENV=production"
set "MEDIAMTX_RTMP_URL=rtmp://127.0.0.1:1935/live"

:: Inicia MediaMTX em segundo plano caso o executavel exista e nao esteja rodando
if exist "%~dp0bin\mediamtx.exe" (
    tasklist /FI "IMAGENAME eq mediamtx.exe" 2>nul | find /I /N "mediamtx.exe" >nul
    if %errorLevel% neq 0 (
        echo [-] Iniciando servidor RTMP MediaMTX (porta 1935)...
        start "VTX MediaMTX" /min "%~dp0bin\mediamtx.exe"
    )
)

:INICIAR
if "%AUTOSTART_MODE%"=="0" cls
echo ==============================================================================
echo                      VTX PLAYOUT - ESTUDIO DE TRANSMISSAO
echo                GStreamer 1.0 + MediaMTX + FFmpeg + Timeline 24/7
echo ==============================================================================
echo.

:: 3. Verifica se Node.js está instalado
where node >nul 2>&1
if %errorLevel% neq 0 (
    color 0C
    echo [ERRO CRITICO] O Node.js nao foi detectado no sistema!
    echo.
    echo Por favor, execute primeiro o arquivo de instalacao automatica:
    echo    instalar_dependencias.bat
    if "%AUTOSTART_MODE%"=="0" (
        echo Pressione qualquer tecla para sair...
        pause >nul
    )
    exit /b 1
)

:: 4. Verifica se a pasta node_modules existe
if not exist "node_modules\" (
    echo [!] Dependencias locais (node_modules) nao encontradas.
    echo [-] Instalando pacotes via npm install... Aguarde...
    call npm install
    if %errorLevel% neq 0 (
        color 0C
        echo [ERRO] Falha ao instalar dependencias do npm.
        if "%AUTOSTART_MODE%"=="0" pause
        exit /b 1
    )
    echo [OK] Dependencias instaladas com sucesso.
    echo.
)

:: 5. Verifica se o bundle de producao dist/server.cjs existe
if not exist "dist\server.cjs" (
    echo [!] Build de producao nao encontrado.
    echo [-] Compilando aplicacao (npm run build)... Aguarde...
    call npm run build
    if %errorLevel% neq 0 (
        color 0C
        echo [ERRO] Falha ao compilar a aplicacao.
        if "%AUTOSTART_MODE%"=="0" pause
        exit /b 1
    )
    echo [OK] Compilacao concluida com sucesso.
    echo.
)

echo [OK] Dependencias e build verificados.
echo.
echo ==============================================================================
echo   INICIANDO SERVIDOR FPLAYOUT NA PORTA 3000...
echo   Painel Web:   http://localhost:3000
echo   OBS Overlays: http://localhost:3000/?overlay=true
echo   OBS Video:    http://localhost:3000/?overlay=true^&video=true
echo ==============================================================================
echo.

if "%AUTOSTART_MODE%"=="0" (
    echo [-] Abrindo o painel no seu navegador padrao em 3 segundos...
    start "" cmd /c "timeout /t 3 /nobreak >nul ^& start http://localhost:3000"
)

:: Inicia o servidor principal do FPlayout
node dist\server.cjs

:: Em modo autostart, reinicia automaticamente após 5 segundos caso o processo encerre
if "%AUTOSTART_MODE%"=="1" (
    echo [AUTOSTART] Servidor encerrado. Reiniciando em 5 segundos...
    timeout /t 5 /nobreak >nul
    goto INICIAR
)

:: Caso o processo seja interrompido manualmente:
echo.
echo ==============================================================================
echo  O servidor do FPlayout foi encerrado.
echo ==============================================================================
echo  [1] Reiniciar o servidor
echo  [2] Sair
echo.
set /p "OPCAO=Escolha uma opcao [1 ou 2]: "

if "%OPCAO%"=="1" goto INICIAR
if "%OPCAO%"=="2" exit /b 0

exit /b 0
