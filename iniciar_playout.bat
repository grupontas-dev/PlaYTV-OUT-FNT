@echo off
chcp 65001 >nul
title FPlayout MCR - Servidor de Playout ^& Transmissao
color 0A

:: 1. Verificação de Privilégios de Administrador
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [!] Solicitando permissões de Administrador para abrir porta no firewall...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

:: 2. Abrir porta no Firewall
echo [-] Configurando Firewall do Windows para permitir conexoes na porta 3000...
netsh advfirewall firewall add rule name="FPlayout" dir=in action=allow protocol=TCP localport=3000 >nul 2>&1

cd /d "%~dp0"

:: Garante que caminhos comuns de instalacao estejam presentes no PATH desta sessao
set "PATH=%PATH%;C:\Program Files\nodejs;C:\Program Files\VideoLAN\VLC;C:\Program Files\Python312;C:\Program Files\Python312\Scripts;C:\Program Files\Python311;C:\Program Files\Python311\Scripts;%LOCALAPPDATA%\Programs\Python\Python312;%LOCALAPPDATA%\Programs\Python\Python312\Scripts"

:INICIAR
cls
echo ==============================================================================
echo                      FPLAYOUT MCR - ESTUDIO DE TRANSMISSAO
echo                      Sinal Linear, Automação e Integracao OBS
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
    echo.
    echo Pressione qualquer tecla para sair...
    pause >nul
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
        pause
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
        pause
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
echo [-] Abrindo o painel no seu navegador padrao em 3 segundos...

:: Dispara abertura automática do navegador em segundo plano após 3 segundos
start "" cmd /c "timeout /t 3 /nobreak >nul ^& start http://localhost:3000"

:: Inicia o servidor principal do FPlayout
node dist\server.cjs

:: Caso o processo seja interrompido:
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
