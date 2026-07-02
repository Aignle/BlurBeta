@echo off
setlocal

set "REPO_ROOT=%~dp0..\.."
if "%BLUR_BRIDGE_URL%"=="" set "BLUR_BRIDGE_URL=http://127.0.0.1:45900"

echo [simple-livetap-check] Simple LiveTap Blur + Flip beta readiness.
echo [simple-livetap-check] Default run is read-only: bridge GET probes + native overlay TCP probe only.
echo [simple-livetap-check] Add --armed-synthetic only when the native overlay is visible.
echo [simple-livetap-check] No .env edits, no live TikTok arming, no secret values printed.
echo.

pushd "%REPO_ROOT%" || exit /b 1
node "%REPO_ROOT%\scripts\ops\CheckSimpleLiveTapBlurFlipBetaReady.mjs" --bridge-url "%BLUR_BRIDGE_URL%" %*
set "EXIT_CODE=%ERRORLEVEL%"
popd

echo.
if "%EXIT_CODE%"=="0" (
  echo [simple-livetap-check] PASS. For rehearsal, rerun with --armed-synthetic while the native overlay is visible.
) else (
  echo [simple-livetap-check] FAIL. Fix blockers above before using this beta mode live.
)
echo [simple-livetap-check] Rollback: close the Simple launcher and run scripts\oneclick\Stop-Blur-Beta.cmd or Start-Blur-Beta.cmd.
pause
endlocal & exit /b %EXIT_CODE%
