@echo off
title Taco Pot Gateway (API:18090 UI:18099)
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 22+ first.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Installing dependencies...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if not exist "dist\renderer\index.html" (
  echo [2/3] Building frontend UI...
  call npm run build:renderer
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if not exist "app\lite\server.js" (
  echo [3/3] Bundling backend server...
  call npm run build:lite
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

set GG_EDITION=TACO_POT
echo.
echo ======================================================
echo   Taco Pot Gateway Starting...
echo   Console (Local Only) : http://127.0.0.1:18099
echo   API Gateway          : http://127.0.0.1:18090
echo ======================================================
echo.
start "" "http://127.0.0.1:18099"
node app\lite\server.js
pause
