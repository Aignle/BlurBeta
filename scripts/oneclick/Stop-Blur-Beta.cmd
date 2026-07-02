@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"

echo [blur-beta] Stopping blur beta bridge, hotkeys, overlay, and launcher windows...
powershell -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\scripts\ops\Stop-BlurBeta.ps1" -BridgeBaseUrl "%BLUR_BRIDGE_URL%" -RepoRoot "%REPO_ROOT%"

echo [blur-beta] Done.
pause
endlocal
