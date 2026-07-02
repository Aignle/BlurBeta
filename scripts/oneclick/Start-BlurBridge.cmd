@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_OVERLAY_HOST%"=="" set "BLUR_OVERLAY_HOST=127.0.0.1"
if "%BLUR_OVERLAY_PORT%"=="" set "BLUR_OVERLAY_PORT=45888"
if "%BLUR_BRIDGE_PORT%"=="" set "BLUR_BRIDGE_PORT=45900"

echo [blur-bridge] Starting beta blur overlay bridge...
echo [blur-bridge] Bridge:  http://127.0.0.1:%BLUR_BRIDGE_PORT%
echo [blur-bridge] Overlay: %BLUR_OVERLAY_HOST%:%BLUR_OVERLAY_PORT%
echo [blur-bridge] Default mode is off unless TIKFINITY_BRIDGE_MODE is set.
echo [blur-bridge] Use Set-Mode-Blur.cmd / Fortnite / Minecraft / Off while bridge is running.
echo [blur-bridge] TikFinity Trigger WebHook examples:
echo [blur-bridge]   http://127.0.0.1:%BLUR_BRIDGE_PORT%/event?type=follow
echo [blur-bridge]   http://127.0.0.1:%BLUR_BRIDGE_PORT%/event?type=like
echo [blur-bridge]   http://127.0.0.1:%BLUR_BRIDGE_PORT%/event?type=gift^&giftName=Galaxy^&count=1

cd /d "%REPO_ROOT%"
node .\scripts\ops\BlurOverlayBridge.mjs

echo [blur-bridge] Bridge stopped.
pause
endlocal
