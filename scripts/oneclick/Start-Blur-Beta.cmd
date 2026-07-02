@echo off
setlocal

if /I not "%~1"=="--minimized" (
  start "SIE Blur Beta" /min "%~f0" --minimized
  exit /b
)

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"

echo [blur-beta] Starting blur overlay + bridge + blur mode...
echo [blur-beta] Bridge: %BLUR_BRIDGE_URL%

cd /d "%REPO_ROOT%"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\Start-BlurBeta.ps1 -BridgeBaseUrl "%BLUR_BRIDGE_URL%" -MinimizeHelperWindows

echo [blur-beta] Done.
pause
endlocal
