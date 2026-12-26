@echo off
chcp 65001 >nul
title FPlayout MCR — Instalador Padrão Docker
echo Iniciando o instalador Docker do FPlayout...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1"
echo.
pause
