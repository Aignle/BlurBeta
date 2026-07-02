# Simple LiveTap Blur + Flip Runbook

This is a release-test mode for the real native blur overlay. It does not use
`apps/follow-max-blur` and does not rebuild blur or flip rendering.

## What It Does

- LiveTap likes accumulate. Every `BLUR_SIMPLE_LIKES_PER_FLIP` likes sends
  native `FLIP_SCREEN`.
- LiveTap follows accumulate. Every `BLUR_SIMPLE_FOLLOWS_PER_BLUR` follows sends
  native `SET_STAGE BLUR_SIMPLE_BLUR_STAGE`, then clears to `SET_STAGE 0` after
  `BLUR_SIMPLE_BLUR_DURATION_S`.
- When enabled, Simple Mode is the only native overlay owner. The full blur
  scoring brain is skipped for native `SET_STAGE` and marker commands.
- When disabled, production blur behavior returns to the existing full blur
  scoring path.

## Safe Defaults

```txt
BLUR_SIMPLE_LIVETAP_ENABLED=0
BLUR_SIMPLE_LIKES_PER_FLIP=500
BLUR_SIMPLE_FLIP_COOLDOWN_MS=8000
BLUR_SIMPLE_FOLLOWS_PER_BLUR=1
BLUR_SIMPLE_BLUR_DURATION_S=5
BLUR_SIMPLE_BLUR_COOLDOWN_MS=0
BLUR_SIMPLE_BLUR_STAGE=100
```

## Prerequisites

1. Run on the Gaming PC.
2. Confirm the native overlay can run:
   `Blur screen\bin\Debug\BlurScreenOverlay.exe`.
3. Confirm LiveTap has the intended account in `BLUR_TIKTOK_USERNAME` or
   `BLUR_TIKTOK_USERNAMES`.
4. Keep TikFinity fallback off for this mode:
   `BLUR_TIKFINITY_FALLBACK_ENABLED=0`.

## Start

Use the one-click launcher:

```cmd
scripts\oneclick\Start-Simple-LiveTap-Blur-Flip.cmd
```

It starts the existing native-overlay-ready bridge path, sets LiveTap active,
sets `TIKTOK_SOURCE_MODE=custom_primary`, disables TikFinity fallback, enables
Simple Mode for that process, keeps keyboard hotkeys off, and opens
`http://127.0.0.1:45900/controls.html`.

## Check

Use the beta readiness check button:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd
```

The default check is read-only. It verifies bridge reachability, native overlay
TCP reachability, sanitized Simple status, LiveTap/TikFinity source posture,
command-owner state, and perf-watch warnings. It does not POST, edit `.env`, or
arm live TikTok.

When the native overlay is visible, run the safe local rehearsal:

```cmd
scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd --armed-synthetic
```

That option uses local private controls to enable Simple Mode with tiny
cadences, prove one flip, one blur burst, and auto-clear, then disables Simple
Mode again in cleanup.

## Tune Live

Open:

```txt
http://127.0.0.1:45900/controls.html
```

Tune with the private JSON controls, or POST the same fields to `/scale`:

- likes per flip
- flip cooldown
- follows per blur
- blur duration
- blur cooldown
- blur stage

The status block is sanitized. It exposes only enabled state, cadences, counts,
active blur timer, last action, and owner state.

## Smoke

Status-only:

```powershell
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs
```

Armed synthetic native test:

```powershell
node scripts/ops/TestSimpleLiveTapBlurFlipSmoke.mjs --armed
```

The armed smoke uses only local bridge routes. It enables Simple Mode, sends a
synthetic like batch and follow, proves one flip and one blur burst, then waits
for the blur auto-clear.

## Final Beta Launch Checklist

Before stream:

1. Start the native overlay and confirm it is visible.
2. Confirm the intended TikTok account is live.
3. Run `scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd`.
4. Review any perf-watch/source warnings before going live.

Start:

1. Run `scripts\oneclick\Start-Simple-LiveTap-Blur-Flip.cmd`.
2. Confirm `controls.html` opens.
3. Confirm `/api/simple-livetap-status` reports `enabled=true` and
   `commandOwner="simple_livetap"`.

Check:

1. Run the beta readiness check again.
2. Confirm TikFinity fallback is off.
3. Confirm LiveTap is active or visibly waiting for the live room.

Armed synthetic rehearsal:

1. With the native overlay visible, run:
   `scripts\oneclick\Check-Simple-LiveTap-Blur-Flip-Beta-Ready.cmd --armed-synthetic`.
2. Expect exactly one synthetic flip, one synthetic blur burst, auto-clear, and
   cleanup back to `commandOwner="full_blur_brain"`.
3. Restart the Simple launcher after rehearsal if the live beta should remain
   armed.

Real LiveTap mini-test, if available:

1. Set the live likes-per-flip temporarily low in `controls.html`.
2. Send exactly that many real LiveTap likes. Expect one flip.
3. Send one real follow. Expect a short blur burst and auto-clear.
4. Restore the intended live cadence before continuing.

During stream:

- Watch `controls.html` for `simpleLiveTap` counts, active blur timer, last
  action, and owner.
- Keep `perf-watch.html` available for source-mode warnings.
- If duplicate sources or unexpected overlay ownership appears, roll back.

Panic rollback:

1. Close the Simple launcher/bridge window.
2. Stop the repo-owned blur bridge/overlay:

```cmd
scripts\oneclick\Stop-Blur-Beta.cmd
```

After stream reset:

1. Close the Simple launcher.
2. Run the readiness check without `--armed-synthetic` and confirm Simple Mode
   is off or intentionally stopped.
3. Save a sanitized support bundle if anything looked wrong:
   `scripts\oneclick\Collect-Blur-Closed-Beta-Support-Bundle.cmd`.

## Stop Or Roll Back

Fast rollback to the full production blur brain:

1. Close the Simple LiveTap launcher/bridge window.
2. Run:

```cmd
scripts\oneclick\Stop-Blur-Beta.cmd
scripts\oneclick\Start-Blur-Beta.cmd
```

Simple Mode is process-local. It does not edit `.env`, native C++ code, or
production blur scoring math.

## Manual Runtime Check

With the native overlay visible:

1. Start Simple Mode.
2. Send exactly `BLUR_SIMPLE_LIKES_PER_FLIP` likes. Expect exactly one native
   screen flip.
3. Send one follow, or the configured follow threshold. Expect native blur at
   `BLUR_SIMPLE_BLUR_STAGE`.
4. Wait `BLUR_SIMPLE_BLUR_DURATION_S`. Expect native `SET_STAGE 0`.
5. Check `/status` and confirm `simpleLiveTap.soleOverlayOwner=true` and
   `commandOwner="simple_livetap"`.
