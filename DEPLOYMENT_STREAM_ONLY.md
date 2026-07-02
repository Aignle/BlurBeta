# Stream-Only Deployment Runbook

This runbook is for private single-stream deployment across two Windows PCs.

For future AI coding-agent runs, read [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_PROJECT_STATE.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_PROJECT_STATE.md) and [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_NEXT_TASK.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_NEXT_TASK.md) first.

- Streaming PC: runs `apps/engine`
- Gaming PC: runs `apps/agent`

This document is intentionally honest about connector maturity. A connector
existing in the repo does not mean it is live-ready.

## Latest Operational Checkpoint

Private live TikTok observe-only validation has passed on the real two-PC setup.

Validated topology:

- Streaming PC IP: `10.0.0.114`
- Gaming/main PC IP: `10.0.0.56`
- Engine: `http://10.0.0.114:4310`
- Agent: `http://10.0.0.56:4311`
- TikTok test account: `wild_dabe`

Validated safety posture:

```txt
TIKTOK_MODE=live
CURSE_ALLOW_LIVE_TIKTOK_INPUT=0
SERIAL_DRY_RUN=1
SERIAL_AUDIENCE_CERTIFIED=0
```

Confirmed during this checkpoint:

- live TikTok connected
- observe-only posture held
- curse triggering remained disabled
- blocked reason was `live_tiktok_config_disabled`
- duplicate suppression stayed at `0`
- no curse outputs fired
- normalized live events observed:
  - `intake.viewer.message`: `1`
  - `intake.viewer.like`: `3`

Issues found and fixed during validation:

- connector health event IDs could collide on startup
- agent compatibility check could throw on older `/ping` response shapes

Still not validated in this checkpoint:

- real OBS effects
- real overlay effects
- live serial hardware
- real audio playback

Follow-up agent/audio validation has now passed:

- `ffplay` installed on the gaming PC through Scoop
- `ffplay` path: `C:\Users\redab\scoop\shims\ffplay.exe`
- deployed agent path: `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick`
- agent `/status` reports `audioCommandAvailable=true`
- agent `/status` reports `protocolVersion=2`
- agent `/ping` reports supported playback ack states: `started`, `queued`, `rejected`
- streaming-PC preflight passed:
  - `agent.reachable`
  - `agent.compatibility`
  - `agent.status`
  - `agent.callback`
  - `connector.agent-audio`
  - `capability.walkonAudioTesting`

Working two-PC preflight command:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\ops\Preflight-Engine.ps1 -EngineBaseUrl "http://10.0.0.114:4310"
```

Remaining expected warnings in that posture:

- OBS was not enabled for this validation
- overlay was not enabled for this validation
- serial stayed dry-run / audience-uncertified
- TikTok and curse were not enabled for this audio validation
- direct `/play`, direct `/test`, and manual Galaxy rehearsal with real audio are the next validation task

## Current Connector Status

### Real now

#### `agent-audio`

What currently works:

- wraps the existing engine <-> agent playback flow
- supports `audio.play` and `audio.stop`
- preserves `started | queued | rejected` playback ack semantics
- emits playback lifecycle telemetry
- participates in health reporting, preflight, startup recovery, and panic reset

Health posture:

- reports `healthy` when the agent is reachable and protocol-compatible
- reports compatibility metadata in health details
- is live-ready today

Preflight coverage:

- agent reachability
- agent protocol compatibility
- engine callback route probe
- connector health visibility

Required before live stream use:

- matching `AGENT_SHARED_SECRET`
- matching `AGENT_EVENT_SECRET`
- deployed agent `ENGINE_EVENT_CALLBACK_URL` pointing back to the streaming-PC engine, for example:
  ```txt
  ENGINE_EVENT_CALLBACK_URL=http://10.0.0.114:4310/api/agent/events
  ```
- reachable `AGENT_BASE_URL`
- working audio folder and files on the gaming PC

Callback telemetry note:

- `agent.callback` in preflight proves the engine callback route accepts a signed probe event.
- Real `playback.completed` requires the deployed gaming-PC agent to have `ENGINE_EVENT_CALLBACK_URL` set and to use the matching `AGENT_EVENT_SECRET`.
- A deployed-agent `AGENT_EVENT_SECRET` mismatch or stale runtime secret caused missing real completion callbacks. After correcting the secret and restarting both engine and agent, `Test-AgentPlaybackCompletion-TwoPC.ps1` validated `playback.completed` on correlation `9c7c2ce4-49b1-4e35-86a5-a46f623233e8`.
- If audio is heard and agent status returns idle but `playback.completed` is missing, check the deployed agent callback env and restart the agent.

#### `obs`

What currently works:

- real OBS WebSocket transport
- connector lifecycle with reconnect/backoff
- effect routing for:
  - `obs.sceneItem.setVisible`
  - `obs.sourceFilter.setEnabled`
  - `obs.reset`
- dry-run execution mode
- health reporting with live-readiness details
- preflight visibility
- configurable OBS reset plan for panic reset/startup recovery

Health posture:

- `stopped` when disabled
- `healthy` when connected in live mode
- `healthy` with `dryRun=true` when in OBS dry-run mode
- `degraded` when reconnecting after connection loss
- `failed` for invalid reset config or authentication/connect failures that prevent live readiness

Preflight coverage:

- connector health appears with OBS URL, password presence, supported commands, and reconnect metadata
- capability output marks `realObsUse` safe only when OBS is truly connected and live-ready

Required before live stream use:

- enable OBS WebSocket in OBS
- set the OBS URL and password in `.env`
- optionally configure safe reset targets
- verify preflight reports `realObsUse` as safe

#### `overlay-tcp`

What currently works:

- real engine-owned TCP listener
- JSON-lines overlay protocol
- client registry
- heartbeat and stale-client timeout removal
- snapshot replay on connect
- effect routing for:
  - `overlay.curse.show`
  - `overlay.clear`
- targeted `overlay.test` acknowledgement when a client reports ready
- dry-run execution mode
- panic reset/startup recovery clearing
- health reporting with connected client count
- preflight visibility

Health posture:

- `stopped` when disabled
- `healthy` when listening in live mode
- `healthy` with `dryRun=true` when in dry-run mode
- `degraded` if the listener is up but recent client write/timeout issues occurred
- `failed` if the listener cannot bind or the live transport is unavailable

Preflight coverage:

- connector health appears with host, configured/listening port, heartbeat settings, snapshot state, and connected client count
- capability output marks `realOverlayUse` safe when the listener is live-ready, even if zero clients are currently connected
- capability output marks dry-run explicitly as not live-ready

Required before live stream use:

- enable the connector in `.env`
- choose host/port values that external overlay clients can reach
- verify preflight reports `realOverlayUse` as safe
- verify at least one overlay client can connect, receive snapshots, and survive heartbeat traffic

#### `serial`

What currently works:

- real serial port open/close
- JSON-lines serial protocol
- HELLO/READY handshake and PING/PONG probe
- effect routing for:
  - `serial.command`
  - `serial.reset`
- bounded queue around one in-flight hardware command
- ACK handling
- ERR handling
- timeout handling
- reconnect scheduling after disconnect/fault
- dry-run execution mode
- panic reset and optional startup reset
- health reporting with queue depth, device ID, reset availability, and last ACK
- preflight visibility

Health posture:

- `stopped` when disabled
- `healthy` when port is open, handshake succeeds, and reset is available
- `healthy` with `dryRun=true` when in dry-run mode
- `degraded` when reconnect is scheduled after a live transport fault
- `disconnected` when the port closes or a timed-out command forces a reconnect
- `failed` for protocol/handshake problems that block safe live use

Preflight coverage:

- connector health appears with configured port, baud rate, protocol version, queue state, device ID, reset availability, and last ACK
- capability output marks `realSerialUse` safe only when the hardware is truly open, handshaken, reset-capable, and healthy

Required before live stream use:

- flash safe test firmware first
- verify the Windows COM port
- verify preflight reports `realSerialUse` as safe
- test all physical outputs disconnected, unpowered, or pointed safely before attaching real actuators

#### `tiktok`

What currently works:

- engine-owned input connector lifecycle and health
- normalized `intake.viewer.*` event emission
- persisted idempotency and duplicate suppression
- manual operator injection routes
- fixture replay for local development
- live TikTok intake through the engine-owned live adapter seam
- recent intake visibility through logs and API
- observe-only live intake gating with explicit arm/disarm controls

What does not currently happen:

- no TikTok event triggers OBS, overlay, serial, or audio directly
- live TikTok does not drive curse gameplay until it is explicitly armed

Health posture:

- `stopped` when disabled
- `healthy` in manual-only mode
- `healthy` in fixture mode
- `healthy` only for live mode if the live transport is connected
- `failed` or `degraded` when live mode is configured without a working connection

Preflight coverage:

- connector health appears with mode, username, counters, duplicate count, and raw-event posture
- capability output marks:
  - `manualIntakeTesting`
  - `fixtureTiktokIntake`
  - `realTiktokIntake`

Required before live stream use:

- manual or fixture mode: nothing beyond engine start and preflight
- live mode: successful preflight `realTiktokIntake` plus one successful local rehearsal gate

## Curse Module MVP

What currently works:

- `Galaxy` gift intake can apply `galaxy_clarity`
- persisted global, viewer, and curse-type cooldowns
- persisted clarity score and like accumulator
- expiration cleanup through overlay/OBS/serial effect intents
- operator routes:
  - `GET /api/curse/state`
  - `POST /api/curse/test/apply`
  - `POST /api/curse/clear`
  - `POST /api/curse/clarity`

What does not currently happen:

- no real TikTok live transport is required
- no curse rule directly calls OBS, overlay, serial, or audio transports
- no advanced multi-curse stacking or resume behavior exists yet

Health and preflight posture:

- curse readiness is reported through `curseManualTesting`, `curseFixtureTesting`, and `curseLiveTikTokUse`
- active curse count and clarity score are visible through `GET /api/curse/state`

Required before live stream use:

- enable the curse module in `.env`
- decide which outputs are intentionally enabled for curse behavior
- keep risky outputs like serial and audio disabled until manually verified

### Safe local rehearsal profile

Use this as the default controlled-test posture before any real TikTok live work:

```txt
TIKTOK_ENABLED=1
TIKTOK_MODE=manual

CURSE_ENABLED=1
CURSE_OVERLAY_ENABLED=1
CURSE_OBS_ENABLED=1
CURSE_SERIAL_ENABLED=0
CURSE_AUDIO_ENABLED=1

OBS_ENABLED=1
OBS_DRY_RUN=0

OVERLAY_TCP_ENABLED=1
OVERLAY_TCP_DRY_RUN=0

SERIAL_ENABLED=1
SERIAL_DRY_RUN=1
```

This gives you:

- real OBS control
- real overlay transport
- real agent-audio playback
- serial still in dry-run for safer rehearsal
- manual intake only, not live TikTok

### Dry-run / skeleton now

- no output connector remains a skeleton
- TikTok live transport is still partial unless a live adapter is wired and connected

## Preflight

`npm run preflight` calls `GET /api/preflight`, so the engine must already be running.

By default it targets `http://127.0.0.1:4310`. For two-PC setups, either set `ENGINE_BASE_URL` before running the npm script:

```powershell
$env:ENGINE_BASE_URL="http://10.0.0.114:4310"
npm run preflight
```

or call the wrapper explicitly:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\ops\Preflight-Engine.ps1 -EngineBaseUrl "http://10.0.0.114:4310"
```

Preflight reports:

- engine status
- SQLite reachability
- migration status
- environment warnings (including placeholder values)
- agent reachability
- agent compatibility
- engine callback route probe
- connector health
- capability status for:
  - `walkonAudioTesting`
  - `dryRunConnectorTesting`
  - `realObsUse`
  - `realOverlayUse`
  - `realSerialUse`
  - `manualIntakeTesting`
  - `fixtureTiktokIntake`
  - `realTiktokIntake`
  - `curseManualTesting`
  - `curseFixtureTesting`
  - `curseLiveTikTokUse`

Interpretation:

- `connector exists` does not mean `live-ready`
- dry-run or skeleton connectors should appear as warnings for live use
- `realObsUse` should only be safe when OBS is enabled, not dry-run, and connected/authenticated
- `realOverlayUse` can be safe with zero connected clients, but the client count should still be visible
- `realSerialUse` should only be safe when the port is open, handshake succeeds, and reset is available
- `manualIntakeTesting` should be safe when manual injection routes are available
- `fixtureTiktokIntake` should be safe when fixture replay is available
- `realTiktokIntake` should only be safe when live mode is selected, a live adapter exists, and the connector is actually connected
- `curseManualTesting` should only be safe when the curse module is enabled, config is valid, manual intake is safe, and any enabled outputs are ready
- `curseFixtureTesting` should only be safe when fixture intake is safe and any enabled curse outputs are ready
- `curseLiveTikTokUse` should remain unsafe until real TikTok live transport exists and passes preflight

## Dual-PC Setup

### Streaming PC

1. Copy `.env.example` to `.env`
2. Fill Twitch, agent, and connector values
3. Build and start:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm install
npm run build
npm run start:engine
```

### Gaming PC

Build the one-click bundle on the streaming PC:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run bundle:agent
```

If the gaming PC uses the repo-local deployed folder at `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick`, back up `.env` before rebuilding because the bundle script rewrites that folder:

```powershell
Copy-Item C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick\.env C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick.env.backup -Force
```

Then on the gaming PC:

1. Rebuild `release\agent-oneclick` on the repo machine with `npm run bundle:agent`
2. If the gaming PC uses the same repo checkout, update that folder in place
3. Run `OneClick-Setup-Agent.cmd`
4. Restore `.env` if you backed it up
5. Edit `.env` in `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick` if needed
6. Start with `Start-Agent.cmd`

## Manual Verification Checklist

### One-click launchers

For daily two-PC validation, the repo includes double-click launchers in `scripts\oneclick`:

| File | Purpose |
| --- | --- |
| `Start-StreamingEngine.cmd` | Opens a new PowerShell window and runs `npm run start:engine` from the repo. |
| `Start-GamingAgent.cmd` | Opens the deployed `release\agent-oneclick\Start-Agent.cmd` launcher when run on the gaming PC repo. |
| `Check-TwoPC-System.cmd` | Runs the two-PC readiness/preflight helper against `10.0.0.114:4310` and `10.0.0.56:4311`. |
| `Run-GalaxyAudioCompletion.cmd` | Runs the safe Galaxy rehearsal helper that requires `playback.completed` and panic-reset cleanup. |
| `TikTok-Live-Observe-Check.cmd` | Runs the TikTok live status/check helper for observe-only intake validation. |
| `Panic-Reset.cmd` | Runs the two-PC panic reset helper. |

These launchers are thin wrappers around the existing npm and `scripts\ops` commands. They do not arm live TikTok, enable live serial, or change `.env`.

### Walk-on + agent

1. Start the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

2. Start the agent on the gaming PC:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick
Start-Agent.cmd
```

3. Run preflight from the streaming PC:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

For the current two-PC audio check, you can trigger the engine-routed `/test` path and query the gaming-PC agent status without switching PCs:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-WalkonAudio-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311" -SongId 1
```

The helper does not use PowerShell remoting. It reads `AGENT_SHARED_SECRET` from `release\agent-oneclick\.env` unless `-AgentSecret` or `-AgentEnvPath` is supplied, calls `POST /api/walkon/songs/{SongId}/test`, waits briefly, then calls the agent `/status` endpoint and prints compact JSON with `testRequest`, `agentStatus`, `audioCommandAvailable`, `playing`, `currentFile`, `queueLength`, and `failureReason`.

4. Start a stream session if needed:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/session/start"
```

5. Run the normal walk-on flow:

- create a nomination
- vote it into `queued`
- mark it `ready`
- send the target user’s first message

6. Trigger `/test` and confirm immediate preemption.

7. Confirm the agent receives playback:

```powershell
powershell -NoProfile -Command "$secret=((Get-Content '.env' | ? {$_ -match '^AGENT_SHARED_SECRET='}) -split '=',2)[1]; $h=@{'x-agent-secret'=$secret}; irm 'http://127.0.0.1:4311/status' -Headers $h"
```

8. Confirm the engine receives callback telemetry:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=engine&limit=100"
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=walkon&limit=50"
```

9. Confirm the correlation chain includes:

- `effect.requested`
- `effect.dispatched`
- `effect.completed`
- `playback.requested`
- `playback.started` or `playback.queued`
- `playback.completed`

10. Confirm panic/reset does not break walk-on:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset"
```

### OBS manual verification

1. In OBS, enable OBS WebSocket:
   - `Tools` -> `WebSocket Server Settings`
   - enable the server
   - set or confirm the port and password

2. In the engine `.env`, set OBS values:

```txt
OBS_ENABLED=1
OBS_DRY_RUN=0
OBS_WS_URL=ws://127.0.0.1:4455
OBS_WS_PASSWORD=your-obs-password
OBS_RESET_SCENE_ITEMS=[{"sceneName":"Main","sourceName":"Alert Overlay","visible":false}]
OBS_RESET_FILTERS=[{"sourceName":"Webcam","filterName":"Blur","enabled":false}]
```

3. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

4. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

5. Confirm `realObsUse` is safe and `connector.obs` is healthy.

6. Trigger a harmless scene item visibility test by dispatching an OBS effect through the engine path you are using for testing.
   Recommended first test:
   - a non-critical overlay source
   - toggle it off, then back on

7. Trigger a harmless filter enable/disable test:
   - use a non-critical filter like a blur or color correction filter on a test source
   - enable it, then disable it

8. Run panic reset:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset"
```

9. Check connector health:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/connectors"
```

10. Check logs for the effect correlation chain:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=engine&limit=200"
```

Expected OBS-related telemetry:

- `effect.requested`
- `effect.dispatched`
- `effect.completed` or `effect.failed`
- `connector.status` transitions if OBS disconnects/reconnects

Warning:

- serial hardware should still be tested in a safe bench configuration first

### Overlay TCP manual verification

1. In the engine `.env`, enable overlay values:

```txt
OVERLAY_TCP_ENABLED=1
OVERLAY_TCP_DRY_RUN=0
OVERLAY_TCP_HOST=127.0.0.1
OVERLAY_TCP_PORT=4510
OVERLAY_TCP_HEARTBEAT_INTERVAL_MS=5000
OVERLAY_TCP_CLIENT_TIMEOUT_MS=15000
```

2. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

3. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

4. Confirm:

- `connector.overlay-tcp` is healthy
- `realOverlayUse` is safe
- connected client count is visible, even if it is `0`

5. Start the simple test overlay client:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
node .\scripts\overlay\Overlay-TestClient.mjs 127.0.0.1 4510
```

6. Confirm the client receives:

- `overlay.hello`
- `overlay.snapshot`
- `overlay.test` after the client reports ready

7. Trigger a harmless overlay test effect:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/overlay/show" -ContentType "application/json" -Body '{"curseId":"demo-curse","label":"Overlay Demo","durationMs":15000}'
```

8. Confirm the client receives `overlay.curse.show`.

9. Trigger overlay clear directly:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/overlay/clear"
```

10. Confirm the client receives `overlay.clear`.

11. Trigger panic reset:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset"
```

12. Confirm the overlay remains connected and receives another `overlay.clear`.

13. Check connector health and recent logs:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/connectors"
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=engine&limit=200"
```

Expected overlay-related telemetry:

- `effect.requested`
- `effect.dispatched`
- `effect.completed` or `effect.failed`
- `connector.status` transitions

Warning:

- TikTok intake and curse gameplay are still not implemented

### Serial manual verification

1. Flash the safe example firmware:

- [C:\Users\redab\Documents\stream-interaction-engine\examples\arduino\serial-protocol-test\serial-protocol-test.ino](C:/Users/redab/Documents/stream-interaction-engine/examples/arduino/serial-protocol-test/serial-protocol-test.ino)

2. In Windows Device Manager, confirm the COM port for the Arduino/Teensy.

3. In the engine `.env`, set serial values:

```txt
SERIAL_ENABLED=1
SERIAL_DRY_RUN=0
SERIAL_PORT=COM3
SERIAL_BAUD_RATE=115200
SERIAL_PROTOCOL_VERSION=1
SERIAL_COMMAND_TIMEOUT_MS=1500
SERIAL_RECONNECT_BASE_DELAY_MS=1000
SERIAL_RECONNECT_MAX_DELAY_MS=10000
SERIAL_QUEUE_MAX_DEPTH=10
SERIAL_SAFE_STARTUP_RESET=1
```

4. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

5. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

6. Confirm:

- `connector.serial` is healthy
- `realSerialUse` is safe
- the device ID is visible in connector details

7. Trigger a harmless test command:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/serial/command" -ContentType "application/json" -Body '{"command":"spray","args":{"durationMs":250}}'
```

8. Confirm the device returns `ACK`.

9. Trigger a direct serial reset:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/serial/reset"
```

10. Trigger panic reset:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset" -Headers @{Accept='application/json'}
```

11. Confirm the hardware returns to its safe state and the response includes reset details.

12. Check connector health and recent logs:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/connectors"
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=engine&limit=200"
```

Expected serial-related telemetry:

- `effect.requested`
- `effect.dispatched`
- `effect.completed`, `effect.failed`, or `effect.timed_out`
- `connector.status` transitions

Safety warning:

- test actuators disconnected, pointed safely, or otherwise unable to fire at people or equipment
- do not attach pumps, relays, water devices, motors, or lights to the live output path until ACK/reset behavior is verified

### TikTok intake manual verification

1. In the engine `.env`, enable one of the safe intake modes:

```txt
TIKTOK_ENABLED=1
TIKTOK_MODE=manual
TIKTOK_EVENT_ID_TTL_MS=600000
TIKTOK_RAW_EVENT_LOGGING=0
```

For fixture replay instead:

```txt
TIKTOK_ENABLED=1
TIKTOK_MODE=fixture
```

2. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

3. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

4. Confirm:

- `manualIntakeTesting` is safe for manual mode
- `fixtureTiktokIntake` is safe for fixture mode
- `realTiktokIntake` is only safe if you have an actual live adapter connected

5. Post a manual gift event:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/intake/gift" -ContentType "application/json" -Body '{"viewer":{"platformUserId":"manual-user-1","displayName":"Test Viewer","username":"testviewer"},"gift":{"name":"Galaxy","count":1,"value":1000}}'
```

6. Post a manual message event:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/intake/message" -ContentType "application/json" -Body '{"viewer":{"platformUserId":"manual-user-2","displayName":"Test Commenter","username":"testcommenter"},"message":{"text":"hello from manual intake"}}'
```

7. Replay fixtures:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/test/intake/fixtures"
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/intake/fixtures/replay" -ContentType "application/json" -Body '{"names":["gift.basic","gift.streak.final","like.burst"]}'
```

8. Check recent intake logs:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/intake/recent?limit=50"
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/connectors"
```

9. Confirm:

- normalized events appear as `intake.viewer.*`
- duplicate posts are suppressed instead of re-emitted
- the TikTok connector health shows counters and duplicate count
- no OBS, overlay, serial, or audio effect fires just because an intake event arrived

10. If you experiment with live mode later, verify events appear without attaching any gameplay module first.

### First private TikTok live intake test

1. Complete the local rehearsal checklist below first.
2. Set:

```txt
TIKTOK_ENABLED=1
TIKTOK_MODE=live
TIKTOK_USERNAME=yourusername
TIKTOK_LIVE_CONNECT_TIMEOUT_MS=15000
CURSE_ALLOW_LIVE_TIKTOK_INPUT=0
SERIAL_AUDIENCE_CERTIFIED=0
```

3. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

4. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

5. Confirm:

- `realTiktokIntake` is safe
- `liveTikTokConnected = true`
- `liveTikTokObserveOnly = true`
- `liveTikTokCanTriggerCurse = false`
- `liveTikTokReady = false` until you explicitly arm live TikTok

6. Keep live TikTok disarmed/observe-only and inspect status:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/operator/live-tiktok/status"
```

7. Join the TikTok live from another account and send a harmless comment.
8. Confirm `intake.viewer.message` appears:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/intake/recent?limit=50"
```

9. If possible, send a harmless like/follow and confirm readiness counters update.
10. If possible, send a small non-Galaxy gift and confirm normalized `intake.viewer.gift` appears.
11. Confirm no outputs trigger while live TikTok is disarmed.
12. Run the live-check helper:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run tiktok:live-check
```

13. Keep curse outputs conservative at first:

- leave serial dry-run
- keep risky curse outputs disabled until intake behavior looks correct

14. Only after intake, counters, idempotency, and panic reset look correct should you arm live TikTok:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/operator/live-tiktok/arm"
```

15. If you need to stop live TikTok from driving curse logic immediately:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/operator/live-tiktok/disarm"
```

Warnings:

- Live TikTok input should start observe-only.
- Do not arm live TikTok until manual rehearsal passes.
- Do not enable live serial hardware for audience-triggered effects until bench certified.

### Curse module manual/fixture verification

1. In the engine `.env`, enable manual TikTok intake and the curse module:

```txt
TIKTOK_ENABLED=1
TIKTOK_MODE=manual
CURSE_ENABLED=1
CURSE_OVERLAY_ENABLED=1
CURSE_OBS_ENABLED=0
CURSE_SERIAL_ENABLED=0
CURSE_AUDIO_ENABLED=0
```

2. If you want the visual overlay path too, enable the overlay connector:

```txt
OVERLAY_TCP_ENABLED=1
OVERLAY_TCP_DRY_RUN=0
OVERLAY_TCP_HOST=127.0.0.1
OVERLAY_TCP_PORT=4510
```

3. Start or restart the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

4. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

5. Confirm:

- `manualIntakeTesting` is safe
- `curseManualTesting` is safe
- `curseLiveTikTokUse` is not safe yet
- OBS/overlay/serial/audio readiness matches the outputs you enabled

6. If overlay is enabled, connect the overlay test client:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
node .\scripts\overlay\Overlay-TestClient.mjs 127.0.0.1 4510
```

7. Post a manual Galaxy gift:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/intake/gift" -ContentType "application/json" -Body '{"viewer":{"platformUserId":"manual-user-1","displayName":"Test Viewer","username":"testviewer"},"gift":{"name":"Galaxy","count":1,"value":1000}}'
```

8. Confirm the log chain includes:

- `intake.viewer.gift`
- `curse.requested`
- `curse.applied`
- `effect.requested`
- `effect.completed` for `overlay.curse.show` if overlay is enabled

9. Inspect module state:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/curse/state"
```

10. Trigger operator clear:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/curse/clear" -ContentType "application/json" -Body '{"correlationId":"manual-clear-1"}'
```

11. Confirm:

- `curse.cleared` appears in logs
- `overlay.clear` is emitted if overlay output is enabled

12. Trigger panic reset:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset"
```

13. Confirm outputs reset safely and no active curses remain:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/curse/state"
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/logs?module=curse&limit=100"
```

14. For fixture testing instead of manual testing, switch:

```txt
TIKTOK_MODE=fixture
```

Then replay fixtures:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/test/intake/fixtures/replay" -ContentType "application/json" -Body '{"names":["gift.basic","gift.streak.final","like.burst"]}'
```

Important:

- this MVP still does not require real TikTok live
- manual and fixture intake are enough to test the curse gameplay loop end to end

### Rehearsal before TikTok live

Do this full rehearsal before you allow any real TikTok live adapter to trigger outputs:

1. Start the engine:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run start:engine
```

2. Start the agent on the gaming PC:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick
Start-Agent.cmd
```

3. Start OBS and make sure OBS WebSocket is enabled.

4. Start the overlay test client:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
node .\scripts\overlay\Overlay-TestClient.mjs 127.0.0.1 4510
```

5. Keep serial in dry-run unless you are specifically bench-testing hardware:

```txt
SERIAL_ENABLED=1
SERIAL_DRY_RUN=1
```

6. Run preflight:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run preflight
```

7. Confirm:

- `manualIntakeTesting` is safe
- `curseManualTesting` is safe
- `realObsUse`, `realOverlayUse`, and `walkonAudioTesting` match your enabled outputs
- `curseLiveTikTokUse` is still unsafe

8. Check rehearsal readiness:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/operator/rehearsal-readiness"
```

Confirm:

- `manualRehearsalReady = true`
- `liveTikTokReady = false`
- `serialAudienceSafe = false` unless you have separately proven live serial hardware safety

9. Run the guided Galaxy rehearsal helper:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run rehearsal:galaxy
```

For the current two-PC validation pass, use the safer completion-gated helper instead. It checks manual rehearsal posture, runs the Galaxy rehearsal, requires `playback.completed`, runs panic reset by default, and verifies curse state is clear afterward:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-GalaxyAudioCompletion-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311"
```

10. If you want to call the rehearsal API directly instead, use:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/rehearsal/galaxy" -ContentType "application/json" -Body '{"resetFirst":true,"clearCurseCooldowns":true,"waitMs":350}'
```

11. Take the returned `correlationId` and inspect the full chain:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/debug/correlation/<correlationId>"
```

12. Confirm the chain includes:

- `intake.viewer.gift`
- `curse.requested`
- `curse.applied`
- `effect.requested`
- `effect.completed` and/or `effect.failed`
- connector-specific playback events if audio is enabled

13. Check the operator readiness report:

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4310/api/operator/readiness"
```

14. Trigger panic reset and inspect the returned JSON:

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4310/api/system/panic-reset" -Headers @{Accept='application/json'}
```

15. Confirm:

- active curse state is cleared
- overlay is cleared
- OBS reset actions run
- audio stop is attempted
- serial reset stays dry-run unless you intentionally enabled live hardware

16. Only after the full rehearsal is stable should you switch `TIKTOK_MODE=live`.
17. Even after switching to `TIKTOK_MODE=live`, keep `CURSE_ALLOW_LIVE_TIKTOK_INPUT=0` and leave live TikTok disarmed until your private observe-only intake pass looks clean.

### Required local rehearsal before live TikTok

| Check | Expected result | Pass/fail |
| --- | --- | --- |
| Engine running | `GET /api/operator/readiness` reports `engine.status = running` | |
| Agent reachable | `walkonAudioTesting.safe = true` when curse audio is enabled | |
| OBS posture | `realObsUse.safe = true` or OBS is intentionally in dry-run for rehearsal | |
| Overlay posture | listener running and at least one client connected when overlay output is enabled | |
| Serial posture | serial stays disabled or dry-run unless separately bench-proven | |
| Manual intake | `manualIntakeTesting.safe = true` | |
| Curse manual testing | `curseManualTesting.safe = true` | |
| Rehearsal readiness gate | `manualRehearsalReady = true` | |
| Galaxy rehearsal | `npm run rehearsal:galaxy` completes with `passed = true` | |
| Correlation debug | `/api/debug/correlation/<correlationId>` shows intake -> curse -> effect chain | |
| Panic reset | JSON summary returns without reset failures | |

Real TikTok should remain disabled until this checklist passes once locally.

Strong warning:

- do not enable serial live hardware during TikTok/live testing until bench reset behavior is proven
- treat pumps, relays, lights, motors, and water devices as unsafe by default
- real TikTok should begin observe-only and stay disarmed until you have verified normalization, counters, duplicate suppression, and panic reset on your private test stream

## TikFinity Blur Bridge Beta

The TikFinity blur bridge is a small local beta bridge for the `Blur screen/` overlay project. It is separate from the main interaction engine and does not use Streamer.bot, OBS switching, serial hardware, or live TikTok arming.

Detailed setup lives in [C:\Users\redab\Documents\stream-interaction-engine\docs\TIKFINITY_EVENT_ROUTER.md](C:/Users/redab/Documents/stream-interaction-engine/docs/TIKFINITY_EVENT_ROUTER.md).

The bridge score and overlay stage use the same `0..100` scale: `deg_score=70` sends `SET_STAGE 70` to the overlay. The overlay should not apply an extra remote multiplier for this beta.

The LAN launcher starts in standby/clear mode so TikFinity, the bridge, the overlay, and the on-stream meter can be running before the stream starts. Press `F4` on the gaming PC to go live at the configured starting score/stage, and press `F3` to clear back to standby.

The blur beta launchers minimize their console/helper windows automatically to avoid accidental command windows appearing on stream.

Recommended local startup:

```powershell
.\scripts\oneclick\Start-Blur-Beta.cmd
```

Two-PC LAN startup when OBS/TikFinity are on the streaming PC and the blur overlay is on the gaming PC:

```powershell
.\scripts\oneclick\Start-Blur-Beta-LAN.cmd
```

Use the LAN URLs printed by the script for TikFinity and OBS Browser Source, for example:

```txt
http://10.0.0.56:45900/event?type=gift&giftName=<TikFinityGiftName>&count=<TikFinityCount>
http://10.0.0.56:45900/meter
```

Manual startup is also available:

```powershell
.\scripts\oneclick\Start-BlurOverlay.cmd
.\scripts\oneclick\Start-BlurBridge.cmd
.\scripts\oneclick\Set-Mode-Blur.cmd
```

TikFinity should use 5 or fewer permanent generic `Trigger WebHook` actions:

```txt
Follow Forwarder           -> http://127.0.0.1:45900/event?type=follow
Like Threshold Forwarder   -> http://127.0.0.1:45900/event?type=like
Gift Forwarder             -> http://127.0.0.1:45900/event?type=gift&giftName=<TikFinityGiftName>&count=<TikFinityCount>
Comment Forwarder optional -> http://127.0.0.1:45900/event?type=comment&username=<username>
Reset/Status optional      -> http://127.0.0.1:45900/event?type=reset
```

For an on-stream proof meter, add a browser source pointed at:

```txt
http://127.0.0.1:45900/meter
```

If the bridge runs on the gaming PC and OBS runs on the streaming PC, use the gaming PC LAN IP instead:

```txt
http://10.0.0.56:45900/meter
```

Switch stream modes without changing TikFinity actions:

```powershell
.\scripts\oneclick\Set-Mode-Blur.cmd
.\scripts\oneclick\Set-Mode-Fortnite.cmd
.\scripts\oneclick\Set-Mode-Minecraft.cmd
.\scripts\oneclick\Set-Mode-Off.cmd
```

## Recommended Before Each Stream

1. Back up the DB:

```powershell
cd /d C:\Users\redab\Documents\stream-interaction-engine
npm run backup:db
```

2. Start engine
3. Start agent
4. Run preflight
5. Run one walk-on `/test` clip
6. If OBS is enabled live, run one harmless OBS visibility toggle and one panic reset

## Current Live-Safety Summary

Ready now:

- private walk-on audio testing
- engine callback route probe verification
- real agent playback completion telemetry for the engine-routed walk-on `/test` path
- real OBS control through the effect-router boundary
- real overlay TCP control through the effect-router boundary
- real serial hardware control through the effect-router boundary
- dry-run connector boundary testing
- TikTok manual and fixture intake normalization/testing
- curse module MVP through manual and fixture intake

Not ready yet:

- manual Galaxy rehearsal still needs one rerun with `Test-GalaxyAudioCompletion-TwoPC.ps1` after the playback completion fix to capture `playback.completed` on the full intake -> curse -> audio path and verify panic reset cleanup
- deeper curse gameplay beyond the MVP
- live TikTok-triggered curse gameplay without completing the local rehearsal gate
