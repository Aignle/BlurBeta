@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."

if not exist "%REPO_ROOT%\package.json" (
  echo [oneclick] Could not find repo root from %~dp0
  pause
  exit /b 1
)

echo [oneclick] Starting streaming-PC engine...
echo [oneclick] Repo: %REPO_ROOT%

start "SIE Engine" powershell -NoExit -ExecutionPolicy Bypass -Command "Set-Location -LiteralPath '%REPO_ROOT%'; npm run start:engine"

echo [oneclick] Engine launch window opened.
endlocal
