@echo off
title Taco Live Lottery Station
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 22.5 or newer.
  pause
  exit /b 1
)

echo ========================================================
echo   Taco Live Lottery Station (Port 3801)
echo   Live Room : http://127.0.0.1:3801/
echo   Host Panel: http://127.0.0.1:3801/host
echo ========================================================
echo.

node src\server.js
if errorlevel 1 (
  echo.
  echo [ERROR] Server exited with code %errorlevel%.
  pause
)
