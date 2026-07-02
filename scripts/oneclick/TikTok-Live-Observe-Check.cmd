@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."
set "ENGINE_BASE_URL=http://10.0.0.114:4310"

if not exist "%REPO_ROOT%\scripts\ops\TikTok-Live-Check.mjs" (
  echo [oneclick] Could not find TikTok-Live-Check.mjs
  pause
  exit /b 1
)

cd /d "%REPO_ROOT%"
npm run tiktok:live-check
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo [oneclick] TikTok live observe check finished with exit code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
