# TikFinity Event Router

This beta bridge keeps TikFinity simple: TikFinity forwards generic events, and the local bridge decides which stream mode is active.

The blur overlay bridge is separate from the main interaction engine. It does not use Streamer.bot, does not add OBS switching, does not enable serial, and does not arm live TikTok in the main engine.

## Which PC Runs What

- Run the blur overlay on the PC that owns the blur overlay window.
- Run the bridge on the same PC as the blur overlay when possible.
- If TikFinity runs on that same PC, use `http://127.0.0.1:45900`.
- If TikFinity runs on another PC, set `BLUR_BRIDGE_HOST=0.0.0.0`, open the bridge firewall port, and use the bridge PC LAN IP.

### Option A: Gaming PC hosts overlay + bridge

Use this when the blur overlay is running on the gaming PC and OBS/TikFinity are on the streaming PC.

On the gaming PC:

```powershell
.\scripts\oneclick\Start-Blur-Beta-LAN.cmd
```

The script prints LAN URLs such as:

```txt
http://10.0.0.56:45900/event?type=follow
http://10.0.0.56:45900/meter
http://10.0.0.56:45900/meter.html
http://10.0.0.56:45900/controls.html
```

On the streaming PC:

- TikFinity `Trigger WebHook` actions should use the printed `http://10.0.0.56:45900/...` URLs.
- OBS Browser Source should use `http://10.0.0.56:45900/meter`; if a tool rejects extensionless URLs, use `http://10.0.0.56:45900/meter.html`.
- The meter is formatted for a compact vertical TikTok/browser-source view and shows the blur percentage, progress bar, and an always-visible Galaxy indicator.
- Private operator controls are available at `http://10.0.0.56:45900/controls.html` for large Go Live and Standby buttons if function keys are swallowed. The page also exposes live scale controls, debug event buttons, and a recent-call dashboard for likes, follows, and Galaxy/gift calls.

If the streaming PC cannot connect, run this once on the gaming PC as Administrator:

```powershell
New-NetFirewallRule -DisplayName "SIE Blur Bridge 45900" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 45900
```

### Option B: Streaming PC hosts bridge, gaming PC hosts overlay

Use this if you want TikFinity and OBS Browser Source to keep using `127.0.0.1` on the streaming PC.

On the gaming PC:

```powershell
.\scripts\oneclick\Start-BlurOverlay.cmd
```

Make sure the gaming PC allows overlay TCP port `45888`. The current overlay config binds to `0.0.0.0`.

On the streaming PC:

```powershell
$env:BLUR_OVERLAY_HOST="10.0.0.56"
$env:BLUR_OVERLAY_PORT="45888"
$env:TIKFINITY_BRIDGE_MODE="blur"
npm run blur:bridge
```

Then use these on the streaming PC:

```txt
TikFinity: http://127.0.0.1:45900/event?type=gift&giftName=<TikFinityGiftName>&count=<TikFinityCount>
OBS Browser Source: http://127.0.0.1:45900/meter
OBS Browser Source fallback: http://127.0.0.1:45900/meter.html
```

## One-Click Start

From this repo:

```powershell
.\scripts\oneclick\Start-Blur-Beta.cmd
```

That one launcher starts the blur overlay, starts the bridge, waits for it to respond, and sets mode to `blur`.

For two-PC LAN use, prefer:

```powershell
.\scripts\oneclick\Start-Blur-Beta-LAN.cmd
```

The LAN launcher starts in standby/clear mode so you can get TikFinity, the bridge, the overlay, and the meter ready before you actually start the stream. It also starts a small hotkey helper:

- `F4`: go live, switch to blur mode, and send the configured starting score/stage.
- `F3`: return to standby, clear the blur, and keep events from changing the overlay.

If a keyboard or focused app swallows function keys, use the one-click fallbacks:

```powershell
.\scripts\oneclick\Go-Live-Blur.cmd
.\scripts\oneclick\Standby-Blur.cmd
```

Or open the private browser controls page:

```txt
http://127.0.0.1:45900/controls.html
```

To shut down the beta bridge, hotkeys, and blur overlay together:

```powershell
.\scripts\oneclick\Stop-Blur-Beta.cmd
```

The beta launchers minimize their console/helper windows automatically so command windows do not pop up on stream. Use the taskbar if you need to reopen the bridge or hotkey logs.

Manual three-step startup is still available:

```powershell
.\scripts\oneclick\Start-BlurOverlay.cmd
.\scripts\oneclick\Start-BlurBridge.cmd
.\scripts\oneclick\Set-Mode-Blur.cmd
```

Useful mode switches:

```powershell
.\scripts\oneclick\Set-Mode-Blur.cmd
.\scripts\oneclick\Set-Mode-Fortnite.cmd
.\scripts\oneclick\Set-Mode-Minecraft.cmd
.\scripts\oneclick\Set-Mode-Off.cmd
```

## Bridge Endpoints

- `GET /status` returns current mode, blur state, mapped stage, config, and last overlay send result.
- `GET /meter` and `GET /meter.html` return a lightweight browser page showing the blur percentage, progress bar, and Galaxy/countdown state for on-stream proof.
- `GET /controls` and `GET /controls.html` return a private operator page with Go Live and Standby buttons that call the existing HTTP controls.
- The controls page also has live scale inputs, debug buttons for Follow/Like/Galaxy events, and a flowing recent-call dashboard. Likes render in the left feed, follows in the right feed, and Galaxy/gift calls render in a smaller bottom feed. Use these to prove the bridge and overlay path before blaming TikFinity variables.
- `POST /scale` updates the in-memory likes/follows scale until the bridge restarts.
- `GET /mode` returns the active mode.
- `POST /mode/blur` enables blur mode.
- `POST /mode/fortnite_action_wheel` enables the future Fortnite handler stub.
- `POST /mode/minecraft_roulette` enables the future Minecraft handler stub.
- `POST /mode/off` accepts events without outputs.
- `POST /reset` resets in-memory blur state and clears the overlay when blur mode is active.
- `POST /standby` clears the overlay and switches to `off` mode.
- `POST /go-live` switches to `blur` mode and sends the configured starting score/stage.
- `GET /event` or `POST /event` accepts generic TikFinity events.

## Stream Audit Logs

The bridge writes JSON lines to the console and to an ignored local file:

```txt
logs/blur-bridge/blur-bridge-YYYY-MM-DD.jsonl
```

These logs include bridge startup, mode changes, go-live/standby, processed TikFinity events, overlay sync attempts, and bridge errors. They are intentionally stored under `logs/` so stream data can be reviewed after a stream without committing local runtime artifacts.

Accepted event fields:

```txt
type=follow | like | gift | comment | share | subscribe | reset | status
giftName=Galaxy
count=1
username=<optional>
displayName=<optional>
raw=<optional>
```

`Trigger WebHook` in TikFinity works for this. Use URL query parameters if the UI does not offer a JSON body.

For `follow` and `like`, `count` means the number of new events represented by that webhook. The bridge accumulates those counts against the current working scale:

- `BLUR_FOLLOWS_PER_STEP=1` means every counted follow applies `BLUR_FOLLOW_DELTA`.
- `BLUR_LIKES_PER_STEP=100` means 100 counted likes applies `BLUR_LIKE_DELTA`.
- The private controls page can change both scale values live without editing `.env`.

## Permanent TikFinity Actions

Use 5 or fewer permanent actions:

| Action | TikFinity action name | WebHook URL example |
| --- | --- | --- |
| 1 | Follow Forwarder | `http://127.0.0.1:45900/event?type=follow` |
| 2 | Like Threshold Forwarder | `http://127.0.0.1:45900/event?type=like` |
| 3 | Gift Forwarder | `http://127.0.0.1:45900/event?type=gift&giftName=<TikFinityGiftName>&count=<TikFinityCount>` |
| 4 | Comment Forwarder optional | `http://127.0.0.1:45900/event?type=comment&username=<username>` |
| 5 | Reset/Status optional | `http://127.0.0.1:45900/event?type=reset` or `http://127.0.0.1:45900/event?type=status` |

TikFinity variable names vary by trigger type. Pick the matching gift name/count variables from TikFinity's variable picker. The important part is that TikFinity must substitute the real gift name into `giftName=...`.

Do not leave the permanent Gift Forwarder hardcoded to Galaxy. Hardcoded Galaxy is only for a test button:

```txt
http://127.0.0.1:45900/event?type=gift&giftName=Galaxy&count=1
```

The permanent all-gifts action should look like one of these, depending on TikFinity's variable syntax:

```txt
http://127.0.0.1:45900/event?type=gift&giftName=%giftName%&count=%count%
http://127.0.0.1:45900/event?type=gift&giftName={{giftName}}&count={{count}}
```

Use TikFinity's variable picker to insert the actual gift name and count tokens.

## Modes

### `blur`

- `follow`: counts toward `BLUR_FOLLOWS_PER_STEP`; each completed step increases `deg_score` by `BLUR_FOLLOW_DELTA` unless Galaxy is active.
- `like`: counts toward `BLUR_LIKES_PER_STEP`; each completed step applies `BLUR_LIKE_DELTA`, which is negative by default, unless Galaxy is active.
- `giftName=Galaxy`: sets `deg_score=0`, starts the Galaxy clear window, and forces `SET_STAGE 0`.
- Other gifts: use `BLUR_GIFT_DELTAS`, for example `Rose:1,Finger Heart:3`.
- Internal timer is minimal by default. The beta is driven mainly by viewer actions.
- Duplicate `SET_STAGE` sends are suppressed unless reset/Galaxy forces a sync.
- TCP sends retry once.

`deg_score` maps from `0..100` to overlay `SET_STAGE 0..100`. The bridge score and overlay stage intentionally use the same scale so the on-stream meter matches the actual blur command.

### `fortnite_action_wheel`

Events are accepted and logged. No blur output is sent yet.

### `minecraft_roulette`

Events are accepted and logged. No blur output is sent yet.

### `off`

Events are accepted and logged. No outputs are triggered.

## Config

```txt
BLUR_OVERLAY_HOST=127.0.0.1
BLUR_OVERLAY_PORT=45888
BLUR_BRIDGE_HOST=127.0.0.1
BLUR_BRIDGE_PORT=45900
BLUR_BRIDGE_DRY_RUN=0
BLUR_MAX_SCORE=100
BLUR_MAX_STAGE=100
BLUR_START_SCORE=70
BLUR_DECAY_INTERVAL_MS=60000
BLUR_DECAY_DELTA=0
BLUR_GALAXY_CLEAR_MS=30000
BLUR_AFTER_GALAXY_SCORE=70
BLUR_LIKE_DELTA=-10
BLUR_FOLLOW_DELTA=5
BLUR_LIKES_PER_STEP=100
BLUR_FOLLOWS_PER_STEP=1
BLUR_GALAXY_GIFT_NAME=Galaxy
BLUR_GIFT_DELTAS=Rose:1
```

Set `BLUR_BRIDGE_DRY_RUN=1` to log overlay commands without opening TCP.

## Two-Minute Checklist

1. Start `Start-Blur-Beta.cmd`.
2. Confirm it reports mode `blur`.
3. Keep the bridge window open.
4. Open `http://127.0.0.1:45900/status` and confirm `mode` is `blur`.
5. Open `http://127.0.0.1:45900/meter` or add it as an OBS browser source to show the live curse number and timestamp.
6. Trigger `http://127.0.0.1:45900/event?type=follow`; confirm `deg_score` increases when the follow scale is met.
7. Trigger `http://127.0.0.1:45900/event?type=like&count=100`; confirm `deg_score` decreases when the like scale is met.
8. Trigger `http://127.0.0.1:45900/event?type=gift&giftName=Galaxy&count=1`; confirm stage clears to `0`.
9. During the 30 second Galaxy window, trigger follow/like and confirm blur does not worsen.
10. Wait 31 seconds and confirm score resumes from `BLUR_AFTER_GALAXY_SCORE`.

You can run the scripted smoke test:

```powershell
.\scripts\oneclick\Test-BlurBridge-Beta.cmd
```

For stream setup, use `Start-Blur-Beta-LAN.cmd` instead. It starts clear. Press `F4` only when you are ready for the blur to appear; press `F3` to clear back to standby.
