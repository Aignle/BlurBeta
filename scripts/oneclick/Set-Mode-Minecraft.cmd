@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"

echo [blur-bridge] Setting mode to minecraft_roulette...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-RestMethod -Method Post -Uri '%BLUR_BRIDGE_URL%/mode/minecraft_roulette' | ConvertTo-Json -Depth 8"

pause
endlocal
