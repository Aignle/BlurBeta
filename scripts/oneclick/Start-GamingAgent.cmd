@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."
set "AGENT_DIR=%REPO_ROOT%\release\agent-oneclick"

if not exist "%AGENT_DIR%\Start-Agent.cmd" (
  echo [oneclick] Could not find deployed agent launcher:
  echo [oneclick] %AGENT_DIR%\Start-Agent.cmd
  echo [oneclick] Build or install the agent bundle first.
  pause
  exit /b 1
)

echo [oneclick] Starting gaming-PC agent...
echo [oneclick] Agent dir: %AGENT_DIR%

start "SIE Agent" cmd /k cd /d "%AGENT_DIR%" ^&^& call Start-Agent.cmd

echo [oneclick] Agent launch window opened.
endlocal
