@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 LTS from https://nodejs.org/ and open this file again.
  pause
  exit /b 1
)
set "PORT=4200"
set "HOST=127.0.0.1"
node scripts/dev-server.mjs --open
if errorlevel 1 pause
