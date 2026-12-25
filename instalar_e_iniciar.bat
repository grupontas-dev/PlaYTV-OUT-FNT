@echo off
chcp 65001 >nul
title VTX Playout - Instalador e Inicializador Tudo-em-Um
color 0B

cd /d "%~dp0"

echo ==============================================================================
echo              VTX PLAYOUT - INSTALADOR E INICIALIZADOR TUDO-EM-UM
echo      Baixando dependências, configurando GStreamer 1.0, MediaMTX e iniciando...
echo ==============================================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar_windows.ps1" -Iniciar

if %errorLevel% neq 0 (
    echo.
    echo [!] Se a janela fechou ou solicitou permissao, verifique se executou como Administrador.
    pause
)
