@echo off
cd /d "%~dp0"
node quotabridge.js serve %*
pause
