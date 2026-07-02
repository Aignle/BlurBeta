# Blur Beta

COO/tester handoff repo for ViewerTap Blur Beta and the connected LiveTap blur/flip path.

This repo contains the source-side bridge, LiveTap intake checks, Simple LiveTap blur/flip rules, one-click Windows launchers, and validation scripts. The packaged Windows beta app is too large for a normal Git commit, so it is distributed as a GitHub Release asset.

## What To Pull

```powershell
git clone https://github.com/Aignle/BlurBeta.git
cd BlurBeta
npm install
npm run build
npm run test
```

Node 20.10 or newer is expected.

## What This Gives You

- Local blur bridge on `http://127.0.0.1:45900`.
- LiveTap-style `/event` intake for likes, follows, gifts, and comments.
- Simple LiveTap mode:
  - Likes accumulate and trigger native `FLIP_SCREEN`.
  - Follows trigger native blur with `SET_STAGE`, then auto-clear.
  - While enabled, Simple LiveTap is the only native overlay command owner.
- Read-only readiness checks before live use.
- Armed synthetic rehearsal only when explicitly requested.

## Main Files

- `scripts/oneclick/Start-Simple-LiveTap-Blur-Flip.cmd` starts the LiveTap-connected blur/flip beta path.
- `scripts/oneclick/Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd` runs the read-only readiness check.
- `scripts/oneclick/Stop-Blur-Beta.cmd` stops the repo-owned blur bridge/overlay processes.
- `scripts/ops/BlurOverlayBridge.mjs` runs the local bridge, controls page, status endpoints, and event intake.
- `scripts/ops/SimpleLiveTapBlurFlip.mjs` owns the pure like/follow rules.
- `scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs` runs status-only or explicitly armed local smoke tests.
- `docs/SIMPLE_LIVETAP_BLUR_FLIP_RUNBOOK.md` is the detailed operator runbook.

## Packaged Windows App

Download the ZIP from the repo Releases page:

```txt
Blur-Flip-Beta-windows-x64.zip
SHA256: 6893c347b0621e2146834912a5e89cd70d24a3166e6b919ff2b2f6b961f4b41d
Size: 140,937,018 bytes
```

Unzip it on Windows, then run:

```cmd
Start Blur Flip Beta.cmd
```

The source-side launcher expects the native overlay executable at:

```txt
Blur screen\bin\Debug\BlurScreenOverlay.exe
```

If you are only testing the packaged app, use the release ZIP. If you are testing the source-side one-click launchers, make sure that native overlay path exists or copy the overlay binary into that path first.

## Start The LiveTap Blur/Flip Source Path

Set the TikTok account first:

```cmd
set "BLUR_TIKTOK_USERNAMES=evan_account_here"
```

Then launch:

```cmd
scripts\oneclick\Start-Simple-LiveTap-Blur-Flip.cmd
```

The launcher sets:

```txt
BLUR_TIKTOK_ENABLED=1
BLUR_TIKTOK_MODE=active
TIKTOK_SOURCE_MODE=custom_primary
BLUR_TIKFINITY_FALLBACK_ENABLED=0
BLUR_SIMPLE_LIVETAP_ENABLED=1
```

It does not embed a private account name, token, or local operator username.

## Verify Before Testing Live

Read-only check:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd
```

Useful endpoints:

```txt
http://127.0.0.1:45900/status
http://127.0.0.1:45900/api/simple-livetap-status
http://127.0.0.1:45900/perf-watch/state
http://127.0.0.1:45900/controls.html
```

Synthetic rehearsal, only after the native overlay is visible:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd --armed-synthetic
```

Direct smoke options:

```powershell
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs --armed
```

## Safety Notes

- Default checks are read-only GET/TCP probes.
- `.env` is ignored and not committed.
- TikFinity fallback stays off in the Simple LiveTap path unless deliberately changed.
- The armed synthetic path uses local private controls and then disables Simple Mode in cleanup.
- Do not use on a live stream until the readiness check passes and the native overlay is visibly working.

## Rollback

```cmd
scripts\oneclick\Stop-Blur-Beta.cmd
```

Or disable Simple mode before the next launch:

```cmd
set "BLUR_SIMPLE_LIVETAP_ENABLED=0"
set "BLUR_TIKTOK_ENABLED=0"
```
