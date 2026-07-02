@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."
set "OVERLAY_EXE=%REPO_ROOT%\Blur screen\bin\Debug\BlurScreenOverlay.exe"

if not exist "%OVERLAY_EXE%" (
  echo [blur-overlay] Could not find:
  echo [blur-overlay] %OVERLAY_EXE%
  echo [blur-overlay] Build or copy the blur overlay locally first.
  pause
  exit /b 1
)

echo [blur-overlay] Starting local blur overlay...
echo [blur-overlay] %OVERLAY_EXE%
start "Blur Screen Overlay" "%OVERLAY_EXE%"
echo [blur-overlay] Overlay launch requested.
pause
endlocal
