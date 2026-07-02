# Evan LiveTap Handoff

This repo is a clean handoff surface for Evan to adapt LiveTap/direct TikTok
events without needing the full active stream workspace.

## What This Gives Evan

- A local bridge on port `45900`.
- A normalized `/event` intake for LiveTap-style `like`, `follow`, and `gift`
  payloads.
- Optional Simple LiveTap Blur + Flip mode:
  - LiveTap likes send native `FLIP_SCREEN` after a configured threshold.
  - LiveTap follows send native `SET_STAGE` for a short blur burst, then clear.
  - While Simple mode is enabled, those like/follow events skip the normal blur
    scoring path so there is one native overlay owner.
- Read-only status endpoints for setup checks.
- One-click start and readiness check wrappers.

This branch does not include local `.env` files, tokens, generated release
artifacts, payment code, OBS mutation, or unrelated Twitch/Roblox/Walk-On work.

## Files

- `scripts/ops/BlurOverlayBridge.mjs`
  - Runs the local bridge, `/event` intake, `/status`, meter, controls, and
    Simple LiveTap private controls.
- `scripts/ops/SimpleLiveTapBlurFlip.mjs`
  - Pure rules for likes-to-flip and follows-to-blur.
- `scripts/ops/CheckSimpleLiveTapBlurFlipBetaReady.mjs`
  - Read-only bridge/native-overlay/source-posture check by default.
- `scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs`
  - Local synthetic smoke. `--armed` posts to private bridge controls.
- `scripts/oneclick/Start-Simple-LiveTap-Blur-Flip.cmd`
  - Starts the native-overlay-ready bridge path with Simple mode enabled.
- `scripts/oneclick/Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd`
  - Runs the readiness check.
- `.env.example`
  - Sanitized placeholders for the bridge and Simple LiveTap config.

## Setup

```powershell
git clone https://github.com/Aignle/BlurBeta.git
cd BlurBeta
npm install
```

Before running the one-click launcher, set Evan's TikTok account in the same
terminal or Windows environment:

```cmd
set "BLUR_TIKTOK_USERNAMES=evan_account_here"
```

Important config:

```txt
BLUR_TIKTOK_ENABLED=1
BLUR_TIKTOK_MODE=active
TIKTOK_SOURCE_MODE=custom_primary
BLUR_TIKFINITY_FALLBACK_ENABLED=0
BLUR_SIMPLE_LIVETAP_ENABLED=1
BLUR_TIKTOK_USERNAMES=<evan_account_here>
```

## Run

Preferred:

```cmd
scripts\oneclick\Start-Simple-LiveTap-Blur-Flip.cmd
```

Direct fallback:

```powershell
$env:BLUR_TIKTOK_USERNAMES = "evan_account_here"
$env:BLUR_TIKTOK_ENABLED = "1"
$env:BLUR_TIKTOK_MODE = "active"
$env:TIKTOK_SOURCE_MODE = "custom_primary"
$env:BLUR_TIKFINITY_FALLBACK_ENABLED = "0"
$env:BLUR_SIMPLE_LIVETAP_ENABLED = "1"
node scripts/ops/BlurOverlayBridge.mjs
```

## Verify

Read-only:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd
```

Endpoints:

- `http://127.0.0.1:45900/status`
- `http://127.0.0.1:45900/api/simple-livetap-status`
- `http://127.0.0.1:45900/perf-watch/state`

Synthetic local proof, only when the native overlay is visible:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd --armed-synthetic
```

Direct smoke:

```powershell
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs --armed
```

## Posting LiveTap-Style Events

The branch accepts normalized LiveTap-style events through `/event`. Examples:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:45900/event" -ContentType "application/json" -Body '{"type":"like","source":"livetap","count":500}'
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:45900/event" -ContentType "application/json" -Body '{"type":"follow","source":"livetap","count":1}'
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:45900/event" -ContentType "application/json" -Body '{"type":"gift","source":"livetap","giftName":"Galaxy","count":1}'
```

If Evan's LiveTap connector emits a different raw shape, adapt it into this
small internal shape before posting:

```json
{
  "type": "like | follow | gift | comment",
  "source": "livetap",
  "count": 1,
  "giftName": "Galaxy"
}
```

## Real LiveTap Smoke

Before trusting it live, prove:

- The bridge is connected to the intended Evan account.
- Likes, follows, comments, and gifts normalize into the expected internal
  event shape.
- TikFinity fallback remains off unless intentionally using rollback.
- `/status` and `/api/simple-livetap-status` do not expose raw payloads,
  tokens, comments, usernames, cookies, or secrets.
- Simple mode is enabled only when Evan wants the branch to own native overlay
  output.

## Rollback

Fast local rollback:

```cmd
scripts\oneclick\Stop-Blur-Beta.cmd
```

Disable Simple mode for the next launch:

```cmd
set "BLUR_SIMPLE_LIVETAP_ENABLED=0"
set "BLUR_TIKTOK_ENABLED=0"
```

Keep `BLUR_TIKFINITY_FALLBACK_ENABLED=0` unless Evan is intentionally testing a
legacy TikFinity rollback path.
