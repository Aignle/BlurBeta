@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"

echo [blur-bridge-test] Running beta blur bridge smoke test...
echo [blur-bridge-test] Bridge: %BLUR_BRIDGE_URL%
echo [blur-bridge-test] This waits 31 seconds to verify Galaxy expiry.

cd /d "%REPO_ROOT%"
powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-BlurBridge-Beta.ps1 -BridgeBaseUrl "%BLUR_BRIDGE_URL%"

echo [blur-bridge-test] Done.
pause
endlocal
