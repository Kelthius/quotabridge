@echo off
rem Double-click: checks your AI apps and sets everything up.
title QuotaBridge
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo QuotaBridge needs Node.js 18 or newer.
  echo Install it from https://nodejs.org and open this file again.
  pause
  exit /b 1
)
node quotabridge.js setup
pause
