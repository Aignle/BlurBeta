@echo off
setlocal

if /I not "%~1"=="--minimized" (
  start "SIE Simple LiveTap Blur Flip" /min "%~f0" --minimized
  exit /b
)

set "REPO_ROOT=%~dp0..\.."

if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"
set "BLUR_BRIDGE_HOST=0.0.0.0"
set "TIKTOK_SOURCE_MODE=custom_primary"
set "BLUR_TIKTOK_ENABLED=1"
set "BLUR_TIKTOK_MODE=active"
set "BLUR_TIKFINITY_FALLBACK_ENABLED=0"
if "%BLUR_TIKTOK_COMPARISON_LOG_ENABLED%"=="" set "BLUR_TIKTOK_COMPARISON_LOG_ENABLED=0"
if "%BLUR_TIKTOK_USERNAMES%"=="" (
  echo [simple-livetap] Set BLUR_TIKTOK_USERNAMES to Evan's TikTok account before launching.
  echo [simple-livetap] Example: set "BLUR_TIKTOK_USERNAMES=evan_account_here"
  pause
  endlocal & exit /b 1
)
if "%BLUR_TIKTOK_USERNAME%"=="" for /f "tokens=1 delims=," %%A in ("%BLUR_TIKTOK_USERNAMES%") do set "BLUR_TIKTOK_USERNAME=%%~A"

set "BLUR_SIMPLE_LIVETAP_ENABLED=1"
if "%BLUR_SIMPLE_LIKES_PER_FLIP%"=="" set "BLUR_SIMPLE_LIKES_PER_FLIP=500"
if "%BLUR_SIMPLE_FLIP_COOLDOWN_MS%"=="" set "BLUR_SIMPLE_FLIP_COOLDOWN_MS=8000"
if "%BLUR_SIMPLE_FOLLOWS_PER_BLUR%"=="" set "BLUR_SIMPLE_FOLLOWS_PER_BLUR=1"
if "%BLUR_SIMPLE_BLUR_DURATION_S%"=="" set "BLUR_SIMPLE_BLUR_DURATION_S=5"
if "%BLUR_SIMPLE_BLUR_COOLDOWN_MS%"=="" set "BLUR_SIMPLE_BLUR_COOLDOWN_MS=0"
if "%BLUR_SIMPLE_BLUR_STAGE%"=="" set "BLUR_SIMPLE_BLUR_STAGE=100"

set "BLUR_ENABLE_HOTKEYS=0"
if "%FORTNITE_WHEEL_FORWARD_ENABLED%"=="" set "FORTNITE_WHEEL_FORWARD_ENABLED=0"

echo [simple-livetap] Simple LiveTap Blur + Flip beta start.
echo [simple-livetap] This launch owns the native blur overlay while Simple Mode is enabled.
echo [simple-livetap] Local bridge: %BLUR_BRIDGE_URL%
echo [simple-livetap] LiveTap: enabled=%BLUR_TIKTOK_ENABLED% mode=%BLUR_TIKTOK_MODE% account="%BLUR_TIKTOK_USERNAME%" candidates="%BLUR_TIKTOK_USERNAMES%"
echo [simple-livetap] Simple mode: enabled=%BLUR_SIMPLE_LIVETAP_ENABLED% likes/flip=%BLUR_SIMPLE_LIKES_PER_FLIP% follows/blur=%BLUR_SIMPLE_FOLLOWS_PER_BLUR%
echo [simple-livetap] Native blur: stage=%BLUR_SIMPLE_BLUR_STAGE% duration=%BLUR_SIMPLE_BLUR_DURATION_S%s flip cooldown=%BLUR_SIMPLE_FLIP_COOLDOWN_MS%ms
echo [simple-livetap] TikFinity fallback: %BLUR_TIKFINITY_FALLBACK_ENABLED%
echo [simple-livetap] Keyboard hotkeys: disabled.
echo [simple-livetap] Controls: http://127.0.0.1:45900/controls.html
echo [simple-livetap] Check button: scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd
echo [simple-livetap] Rehearsal: Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd --armed-synthetic
echo [simple-livetap] Rollback: close this window, then run scripts\oneclick\Stop-Blur-Beta.cmd or Start-Blur-Beta.cmd.

cd /d "%REPO_ROOT%"
echo [simple-livetap] Stopping any existing repo-owned blur bridge before Simple launch...
powershell -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\scripts\ops\Stop-BlurBeta.ps1" -BridgeBaseUrl "%BLUR_BRIDGE_URL%" -RepoRoot "%REPO_ROOT%"
if errorlevel 1 (
  echo [simple-livetap] Existing bridge stop failed or an unexpected process owns the port.
  echo [simple-livetap] Fix the blocker above, then rerun this launcher.
  pause
  endlocal & exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\Start-BlurBeta.ps1 -BridgeBaseUrl "%BLUR_BRIDGE_URL%" -InitialMode standby -MinimizeHelperWindows

start "" "%BLUR_BRIDGE_URL%/controls.html"

echo [simple-livetap] Started. Run the check button before going live.
pause
endlocal
