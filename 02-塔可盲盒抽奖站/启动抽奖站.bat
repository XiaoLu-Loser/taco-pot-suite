@echo off
chcp 65001 >nul
title Taco Lottery Station - Draw:3101 Claim:3102 Admin:3103
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Please install Node.js 22.5 or newer.
    pause
    exit /b 1
)

node src\server.js
echo.
echo Server exited with code %errorlevel%.
pause
