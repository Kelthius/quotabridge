@echo off
rem Double-click: asks for your project folder and opens the panel in your browser.
title QuotaBridge
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo QuotaBridge needs Node.js 18 or newer.
  echo Install it from https://nodejs.org and open this file again.
  pause
  exit /b 1
)
node quotabridge.js panel --ask
pause
