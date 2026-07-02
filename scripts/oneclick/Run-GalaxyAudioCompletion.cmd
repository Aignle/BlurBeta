@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."
set "ENGINE_BASE_URL=http://10.0.0.114:4310"
set "AGENT_BASE_URL=http://10.0.0.56:4311"

if not exist "%REPO_ROOT%\scripts\ops\Test-GalaxyAudioCompletion-TwoPC.ps1" (
  echo [oneclick] Could not find Test-GalaxyAudioCompletion-TwoPC.ps1
  pause
  exit /b 1
)

cd /d "%REPO_ROOT%"
powershell -ExecutionPolicy Bypass -File ".\scripts\ops\Test-GalaxyAudioCompletion-TwoPC.ps1" -EngineBaseUrl "%ENGINE_BASE_URL%" -AgentBaseUrl "%AGENT_BASE_URL%"
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo [oneclick] Galaxy audio completion test finished with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
