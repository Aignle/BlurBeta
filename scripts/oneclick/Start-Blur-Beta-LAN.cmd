@echo off
setlocal

if /I not "%~1"=="--minimized" (
  start "SIE Blur Beta LAN" /min "%~f0" --minimized
  exit /b
)

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"
set "BLUR_BRIDGE_HOST=0.0.0.0"

echo [blur-beta-lan] Starting blur overlay + LAN bridge + blur mode...
echo [blur-beta-lan] Local bridge: %BLUR_BRIDGE_URL%
echo [blur-beta-lan] Startup posture: STANDBY/CLEAR. Press F4 to go live, F3 to clear back to standby.
echo [blur-beta-lan] The streaming PC should use the printed LAN URLs for TikFinity and OBS Browser Source.
echo [blur-beta-lan] If the streaming PC cannot connect, run this once as Administrator:
echo [blur-beta-lan]   New-NetFirewallRule -DisplayName "SIE Blur Bridge 45900" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 45900

cd /d "%REPO_ROOT%"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\Start-BlurBeta.ps1 -BridgeBaseUrl "%BLUR_BRIDGE_URL%" -InitialMode standby -EnableHotkeys -MinimizeHelperWindows

echo [blur-beta-lan] Done.
pause
endlocal
