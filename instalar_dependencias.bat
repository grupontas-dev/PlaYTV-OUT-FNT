@echo off
chcp 65001 >nul
title VTX Playout - Instalador Automático de Dependências
color 0B

cd /d "%~dp0"

echo ==============================================================================
echo               VTX PLAYOUT - INSTALADOR DE DEPENDÊNCIAS
echo   Instalando automaticamente: Node.js, GStreamer 1.0, FFmpeg, MediaMTX e Build
echo ==============================================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar_windows.ps1" -Iniciar

if %errorLevel% neq 0 (
    echo.
    echo [!] Se a janela fechou ou solicitou permissao, execute como Administrador.
    pause
)
