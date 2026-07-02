# AI Project State

This file is the compact source of truth for future AI coding-agent runs.
Read this and [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_NEXT_TASK.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_NEXT_TASK.md) first.

## 1. Current Architecture Summary

- AI handoff:
  - `AGENTS.md` is the first file future Codex sessions should read.
  - `docs/CODEX_WORKFLOW.md` defines the two-PC Codex workflow.
  - Repo docs, not chat history, are the durable source of truth.
- Topology:
  - `apps/engine` runs on the streaming PC.
  - `apps/agent` runs on the gaming PC.
  - deployed gaming-PC agent bundle currently lives at `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick`
  - rebuilding the bundle rewrites that folder, so the gaming-PC agent `.env` must be backed up before `npm run bundle:agent`
- Core flow:
  - input connectors -> normalized engine events -> module rules/state -> typed effect intents -> effect router -> output connectors -> event log + SQLite runtime state
- Safety boundary:
  - modules must not call OBS, overlay TCP, serial, TikTok transport, or agent transport APIs directly
  - modules emit typed effects only through the engine effect router
- Core files:
  - [C:\Users\redab\Documents\stream-interaction-engine\packages\shared\src\engine-events.ts](C:/Users/redab/Documents/stream-interaction-engine/packages/shared/src/engine-events.ts)
  - [C:\Users\redab\Documents\stream-interaction-engine\packages\shared\src\effects.ts](C:/Users/redab/Documents/stream-interaction-engine/packages/shared/src/effects.ts)
  - [C:\Users\redab\Documents\stream-interaction-engine\packages\core\src\connector.ts](C:/Users/redab/Documents/stream-interaction-engine/packages/core/src/connector.ts)
  - [C:\Users\redab\Documents\stream-interaction-engine\packages\core\src\effect-router.ts](C:/Users/redab/Documents/stream-interaction-engine/packages/core/src/effect-router.ts)
  - [C:\Users\redab\Documents\stream-interaction-engine\packages\db\src\runtime-state-store.ts](C:/Users/redab/Documents/stream-interaction-engine/packages/db/src/runtime-state-store.ts)

## 2. Real Implemented Connectors

### Output connectors

- `agent-audio`
  - Real engine -> agent HTTP transport
  - Supports `audio.play` and `audio.stop`
  - Preserves playback ack states: `started | queued | rejected`
- `obs`
  - Real OBS WebSocket transport
  - Supports:
    - `obs.sceneItem.setVisible`
    - `obs.sourceFilter.setEnabled`
    - `obs.reset`
- `overlay-tcp`
  - Real TCP listener with JSON-lines protocol
  - Supports:
    - `overlay.curse.show`
    - `overlay.clear`
  - Sends `overlay.hello`, `overlay.snapshot`, heartbeat ping, and targeted `overlay.test`
- `serial`
  - Real serial transport using `serialport`
  - Supports:
    - `serial.command`
    - `serial.reset`
  - Has handshake, ACK/ERR/timeout handling, bounded queue, reconnect, and safety gating

### Input connector

- `tiktok`
  - Manual mode: implemented
  - Fixture mode: implemented
  - Live mode: implemented behind a live-adapter seam
  - Live events normalize into `intake.viewer.*`
  - Idempotency is persisted
  - Live input defaults to observe-only/disarmed for curse triggering

## 3. Current Modules

- `walkon`
  - Reference module for audio playback
  - Emits typed `audio.play` effects
  - Uses agent-audio connector through the effect router
- `curse`
  - Consumes normalized intake events only
  - Tracks curse state, clarity score, cooldowns, expiration, and live TikTok gate state
  - Emits typed effects only
  - Current MVP gameplay:
    - `Galaxy` gift -> `galaxy_clarity`
    - likes adjust clarity threshold
    - follows adjust clarity score
    - messages observed by default, optional manual/fixture keyword hook

## 4. Safety Invariants

- Modules emit typed effects only.
- Curse consumes normalized intake events only.
- TikTok live does not call outputs directly.
- TikTok live defaults observe-only/disarmed.
- Live TikTok can only drive curse logic when:
  - `CURSE_ALLOW_LIVE_TIKTOK_INPUT=1`
  - operator arm state is active
  - readiness/arming gates pass
- Serial audience-triggered use requires explicit certification.
- Panic reset must stay available before live testing.
- Correlation IDs must survive intake -> curse -> effects -> connector results.

## 5. Runtime Persistence And Recovery

- SQLite runtime state persists:
  - cooldowns
  - active effects
  - active curses
  - idempotency keys
  - connector health transitions
  - recent effect failures
- Conservative startup recovery policy:
  - expire active curses
  - mark stale effects failed/recovered
  - preserve unexpired cooldowns
  - clear expired TTL state
  - emit safe reset effects
  - emit `system.recovered`
- Panic reset clears curse state and dispatches:
  - `overlay.clear`
  - `obs.reset`
  - `audio.stop`
  - `serial.reset`

## 6. Important Routes

### Readiness / operator

- `GET /api/preflight`
- `GET /api/operator/readiness`
- `GET /api/operator/rehearsal-readiness`
- `GET /api/operator/live-tiktok/status`
- `POST /api/operator/live-tiktok/arm`
- `POST /api/operator/live-tiktok/disarm`
- `GET /api/debug/correlation/:correlationId`

### Rehearsal / testing

- `POST /api/rehearsal/galaxy`
- `GET /api/intake/recent`
- `GET /api/test/intake/fixtures`
- `POST /api/test/intake/fixtures/replay`
- `POST /api/test/intake/gift`
- `POST /api/test/intake/message`
- `POST /api/test/intake/follow`
- `POST /api/test/intake/like`
- `POST /api/test/overlay/show`
- `POST /api/test/overlay/clear`
- `POST /api/test/serial/command`
- `POST /api/test/serial/reset`

### Curse module

- `GET /api/curse/state`
- `POST /api/curse/test/apply`
- `POST /api/curse/clear`
- `POST /api/curse/clarity`

### Runtime / system

- `GET /api/connectors`
- `GET /api/runtime`
- `GET /api/logs`
- `POST /api/system/panic-reset`
- `POST /api/agent/events`

## 7. Important Env Vars

### Agent / audio

- `AGENT_BASE_URL`
- `AGENT_SHARED_SECRET`
- `AGENT_EVENT_SECRET`
- `ENGINE_EVENT_CALLBACK_URL`
- `WALKON_AUDIO_DIR`
- `AGENT_AUDIO_CMD`

### OBS

- `OBS_ENABLED`
- `OBS_DRY_RUN`
- `OBS_WS_URL`
- `OBS_WS_PASSWORD`
- `OBS_RECONNECT_BASE_DELAY_MS`
- `OBS_RECONNECT_MAX_DELAY_MS`
- `OBS_CONNECT_TIMEOUT_MS`
- `OBS_REQUEST_TIMEOUT_MS`
- `OBS_RESET_SCENE_ITEMS`
- `OBS_RESET_FILTERS`

### Overlay TCP

- `OVERLAY_TCP_ENABLED`
- `OVERLAY_TCP_DRY_RUN`
- `OVERLAY_TCP_HOST`
- `OVERLAY_TCP_PORT`
- `OVERLAY_TCP_HEARTBEAT_INTERVAL_MS`
- `OVERLAY_TCP_CLIENT_TIMEOUT_MS`

### Serial

- `SERIAL_ENABLED`
- `SERIAL_DRY_RUN`
- `SERIAL_PORT`
- `SERIAL_BAUD_RATE`
- `SERIAL_PROTOCOL_VERSION`
- `SERIAL_COMMAND_TIMEOUT_MS`
- `SERIAL_RECONNECT_BASE_DELAY_MS`
- `SERIAL_RECONNECT_MAX_DELAY_MS`
- `SERIAL_QUEUE_MAX_DEPTH`
- `SERIAL_SAFE_STARTUP_RESET`
- `SERIAL_AUDIENCE_CERTIFIED`

### TikTok

- `TIKTOK_ENABLED`
- `TIKTOK_MODE`
- `TIKTOK_USERNAME`
- `TIKTOK_LIVE_CONNECT_TIMEOUT_MS`
- `TIKTOK_RECONNECT_BASE_DELAY_MS`
- `TIKTOK_RECONNECT_MAX_DELAY_MS`
- `TIKTOK_EVENT_ID_TTL_MS`
- `TIKTOK_RAW_EVENT_LOGGING`

### Curse

- `CURSE_ENABLED`
- `CURSE_GLOBAL_COOLDOWN_MS`
- `CURSE_VIEWER_COOLDOWN_MS`
- `CURSE_TYPE_COOLDOWN_MS`
- `CURSE_GALAXY_DURATION_MS`
- `CURSE_LIKES_PER_CLARITY_POINT`
- `CURSE_FOLLOW_SCORE_DELTA`
- `CURSE_MESSAGE_KEYWORD`
- `CURSE_ALLOW_LIVE_TIKTOK_INPUT`
- `CURSE_OVERLAY_ENABLED`
- `CURSE_OBS_ENABLED`
- `CURSE_OBS_SOURCE_NAME`
- `CURSE_OBS_FILTER_NAME`
- `CURSE_SERIAL_ENABLED`
- `CURSE_SERIAL_COMMAND`
- `CURSE_SERIAL_DURATION_MS`
- `CURSE_AUDIO_ENABLED`
- `CURSE_AUDIO_FILE`

## 8. Current Readiness Gates

- Manual rehearsal gate
  - local controlled Galaxy rehearsal should pass before live TikTok is armed
- Live TikTok gate
  - config must allow live TikTok input
  - operator arm state must be active
  - readiness blockers must be clear
- Serial audience certification
  - serial can be implemented and healthy but still not audience-safe
  - `SERIAL_AUDIENCE_CERTIFIED=1` is required before live audience-triggered serial effects

## 9. Latest Real-World Validation Checkpoint

- TikFinity blur bridge beta checkpoint:
  - Current status: working stream tool, intentionally frozen while full interaction engine work resumes.
  - Preserve this path for active streams; do not refactor or replace it during main-engine work unless the task explicitly says to fix a small bridge regression.
  - Latest saved working bridge commits on `main` include:
    - `29caa06 Add blur controls recent event dashboard`
    - `3b8958b Add tunable blur event scaling`
    - `b62518c Add blur bridge debug event controls`
    - `1a795e1 Add private blur bridge controls page`
  - This is a standalone beta bridge for the local `Blur screen/` overlay project, not part of the main engine TikTok/curse/effect-router flow.
  - `Blur screen/` remains ignored/local and should not be committed unless explicitly requested.
  - Main engine TikTok live behavior, curse module behavior, OBS, overlay TCP connector, serial, and agent-audio runtime behavior were intentionally not changed for this beta bridge.
  - Bridge entrypoint: `scripts/ops/BlurOverlayBridge.mjs`
  - Pure logic lives in `scripts/ops/BlurOverlayBridge.lib.mjs`
  - Docs live in `docs/TIKFINITY_EVENT_ROUTER.md`
  - One-click launchers:
    - `scripts/oneclick/Start-Blur-Beta-LAN.cmd`
    - `scripts/oneclick/Start-Blur-Beta.cmd`
    - `scripts/oneclick/Start-BlurBridge.cmd`
    - `scripts/oneclick/Start-BlurOverlay.cmd`
    - `scripts/oneclick/Set-Mode-Blur.cmd`
    - `scripts/oneclick/Set-Mode-Fortnite.cmd`
    - `scripts/oneclick/Set-Mode-Minecraft.cmd`
    - `scripts/oneclick/Set-Mode-Off.cmd`
  - Current stream beta behavior:
    - default starting blur score is `70`
    - max score is `100`
    - bridge maps `deg_score 0..100` to overlay `SET_STAGE 0..100`
    - passive decay is off by default (`BLUR_DECAY_DELTA=0`)
    - follow counts worsen blur by default (`+5` per `BLUR_FOLLOWS_PER_STEP`, default `1`)
    - like counts improve clarity by default (`-10` per `BLUR_LIKES_PER_STEP`, default `100`)
    - Galaxy is the only full clear by default
    - Galaxy clear window lasts 30 seconds
    - after Galaxy expires, score resumes at `70`
    - duplicate `SET_STAGE` sends are suppressed unless forced by reset/Galaxy/go-live
    - TCP sends retry once
  - `/meter` exists and shows one compact TikTok-friendly blur percentage, progress bar, and an always-visible Galaxy/countdown indicator for on-stream proof.
  - `/meter.html` serves the same meter page for tools that reject extensionless browser-source URLs.
  - `/controls` and `/controls.html` serve a private operator page with large Go Live and Standby buttons that call the existing `/go-live` and `/standby` controls, live follow/like scale inputs, debug Follow/Like/Galaxy event buttons, and a recent-call dashboard with likes on the left, follows on the right, and Galaxy/gift calls in a smaller bottom feed for stream-prep validation.
  - bridge audit logs are written as ignored local JSONL files under `logs/blur-bridge/`
  - `/standby` clears the overlay and switches mode to `off`.
  - `/go-live` switches mode to `blur` and sends the configured starting score/stage.
  - LAN launcher starts in standby/clear mode and starts a minimized hotkey helper:
    - `F4` -> go live
    - `F3` -> standby/clear
  - one-click fallback controls exist if function keys are swallowed:
    - `scripts/oneclick/Go-Live-Blur.cmd`
    - `scripts/oneclick/Standby-Blur.cmd`
  - browser fallback controls exist if function keys are swallowed:
    ```txt
    http://10.0.0.56:45900/controls.html
    ```
  - one-click shutdown:
    - `scripts/oneclick/Stop-Blur-Beta.cmd`
  - Recommended gaming-PC launcher for stream prep:
    ```powershell
    C:\Users\redab\Documents\stream-interaction-engine\scripts\oneclick\Start-Blur-Beta-LAN.cmd
    ```
  - Streaming PC browser source / TikTok Live Studio source can point to:
    ```txt
    http://10.0.0.56:45900/meter
    ```
    ```txt
    http://10.0.0.56:45900/meter.html
    ```
  - TikFinity should use permanent generic `Trigger WebHook` actions, not hardcoded per-stream/per-gift actions:
    ```txt
    http://127.0.0.1:45900/event?type=follow&username=$uniqueId&displayName=$username
    http://127.0.0.1:45900/event?type=like&count=$likeCount&username=$uniqueId&displayName=$username
    http://127.0.0.1:45900/event?type=gift&giftName=$giftName&count=$giftAmount&username=$uniqueId&displayName=$username
    ```
  - The blur bridge accumulates `count` values for `type=like` and `type=follow` against the current working scale; `count` should represent new events in that webhook, not a repeated lifetime total.
  - If a real Galaxy gift does not clear blur, first open `/controls.html` and press the debug Galaxy button. If debug Galaxy works, inspect the bridge audit log for the TikFinity event's normalized `event.giftName`; the live webhook likely sent an unexpected gift variable or value.
  - `fortnite_action_wheel` and `minecraft_roulette` modes are stubs that accept/log events without blur output.
  - `off` mode accepts/logs events without outputs.
- Private live TikTok observe-only validation: passed
- Validated topology:
  - streaming PC IP: `10.0.0.114`
  - gaming/main PC IP: `10.0.0.56`
  - engine: `http://10.0.0.114:4310`
  - agent: `http://10.0.0.56:4311`
  - TikTok test account: `wild_dabe`
- Safety posture used:
  - `TIKTOK_MODE=live`
  - `CURSE_ALLOW_LIVE_TIKTOK_INPUT=0`
  - `SERIAL_DRY_RUN=1`
  - `SERIAL_AUDIENCE_CERTIFIED=0`
- Confirmed during validation:
  - live TikTok connected: yes
  - observe-only: yes
  - can trigger curse: no
  - blocked reason: `live_tiktok_config_disabled`
  - duplicate suppressed: `0`
  - no curse outputs triggered
- Real normalized live events observed:
  - `intake.viewer.message`: `1`
  - `intake.viewer.like`: `3`
- Recent intake logging confirmed:
  - `intake.received`
  - `intake.viewer.message`
  - `intake.viewer.like`
- Live event metadata confirmed:
  - `source.kind = "tiktok"`
  - `source.id = "wild_dabe"`
  - `connectorId = "tiktok"`
  - `sourceMode = "live"`
  - stable `correlationId`
  - viewer identity
  - idempotency keys
  - upstream event IDs
- Issues found and fixed during validation:
  - duplicate connector health event IDs on startup
  - legacy `/ping` response shape crash in agent compatibility checks
- Agent/audio compatibility validation: passed
  - `ffplay` installed on the gaming PC through Scoop
  - `ffplay` path: `C:\Users\redab\scoop\shims\ffplay.exe`
  - deployed agent path: `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick`
  - agent `/status` reports `audioCommandAvailable=true`
  - agent `/status` reports `protocolVersion=2`
  - agent `/ping` reports supported playback ack states: `started`, `queued`, `rejected`
  - streaming-PC preflight passed `agent.reachable`, `agent.compatibility`, `agent.status`, `agent.callback`, `connector.agent-audio`, and `capability.walkonAudioTesting`
  - working two-PC preflight command:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Preflight-Engine.ps1 -EngineBaseUrl "http://10.0.0.114:4310"
    ```
  - preflight completed with `fails=0`
- Two-PC engine-routed walk-on `/test` playback validation: passed
  - command used:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-WalkonAudio-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311" -SongId 1 -AgentSecret <redacted>
    ```
  - helper returned `testRequest.ok=true` with message `audio preempt started`
  - helper returned `agentStatus.ok=true`
  - helper returned `audioCommandAvailable=true`
  - helper returned `playing=false`, `currentFile=null`, and `queueLength=0` after the delay
  - audible test tone was heard on the gaming PC
  - correlation inspected: `85736b2b-0669-4ddf-bb94-86a40f8a8c1e`
  - correlation chain included:
    - `effect.requested`
    - `effect.dispatched`
    - `playback.requested`
    - `playback.started`
    - `effect.completed`
  - `playback.completed` was not observed for that `/test` correlation, so callback completion still needs follow-up during the next rehearsal
- Manual Galaxy rehearsal with real two-PC audio and non-live safety posture: passed
  - safe posture used:
    - `TIKTOK_ENABLED=1`
    - `TIKTOK_MODE=manual`
    - `CURSE_ENABLED=1`
    - `CURSE_AUDIO_ENABLED=1`
    - `CURSE_AUDIO_FILE=sie-test-tone.wav`
    - `CURSE_ALLOW_LIVE_TIKTOK_INPUT=0`
    - `CURSE_SERIAL_ENABLED=0`
    - `SERIAL_DRY_RUN=1`
    - `SERIAL_AUDIENCE_CERTIFIED=0`
  - system helper command:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Check-StreamSystem-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311"
    ```
  - system helper returned `ok=true`, preflight summary `pass=13`, `warn=5`, `fail=0`
  - confirmed `agent.reachable`, `agent.compatibility`, `agent.status`, `agent.callback`, `connector.agent-audio`, and `capability.walkonAudioTesting`
  - confirmed `manualRehearsalReady=true`, `curseManualTestingSafe=true`, `liveTikTokArmed=false`, `configAllowsLiveTikTokInput=false`, `liveTikTokCanTriggerCurse=false`, `serialMode=disabled`, and `panicResetAvailable=true`
  - rehearsal helper command:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-GalaxyRehearsal-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311"
    ```
  - rerun correlation inspected: `intake-fce3fd3f77934f9c`
  - human confirmed the Galaxy/audio effect was heard on the gaming PC
  - correlation chain included:
    - `intake.received`
    - `intake.viewer.gift`
    - `curse.requested`
    - `curse.applied`
    - `effect.requested`
    - `effect.dispatched`
    - `playback.requested`
    - `playback.started`
    - `effect.completed`
  - helper returned `missingEvents=[]` and `effectsFailedCount=0`
  - helper returned agent status `audioCommandAvailable=true`, `playing=false`, `currentFile=null`, and `queueLength=0` after the delay
  - `playback.completed` was not observed for the Galaxy rehearsal correlation; callback completion remains a focused follow-up
  - panic reset helper command:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Panic-Reset-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310"
    ```
  - panic reset correlation: `3990a6c7-1cc5-453d-933c-416e21e88bcb`
  - panic reset returned `ok=true`, `expiredActiveCurses=1`, `resetFailureCount=0`, `activeCurseCount=0`; agent `audio.stop` completed, while OBS/overlay/serial reset targets were skipped because those connectors were disabled/stopped
- Focused playback completion callback validation: passed
  - source inspection found the intended path:
    - agent `AudioPlayer` calls its completion hook when the spawned audio process exits
    - agent server turns that hook into `playback.completed`
    - agent sends it to `ENGINE_EVENT_CALLBACK_URL` with `x-engine-event-secret`
    - engine `/api/agent/events` accepts signed `playback.completed` callbacks and records them under the callback event's `correlationId`
  - engine callback route itself is working:
    - preflight probe produced `playback.completed` with correlation `preflight-probe`
  - initial local inspection found the streaming-PC `.env` had `AGENT_EVENT_SECRET` set but `ENGINE_EVENT_CALLBACK_URL` empty; the deployed gaming-PC agent callback posture had to be checked separately
  - helper command used for engine-routed `/test` callback diagnosis:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-AgentPlaybackCompletion-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311" -Mode WalkonTest -SongId 1 -DelaySeconds 8
    ```
  - walk-on `/test` diagnosis correlation: `936278f8-3fe0-4516-841f-90fe9da440a1`
  - walk-on `/test` result: `playback.started` and `effect.completed` appeared, agent returned `playing=false`, `currentFile=null`, `queueLength=0`, but `playback.completed=false`
  - helper command used for direct agent `/play` callback diagnosis:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-AgentPlaybackCompletion-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311" -Mode AgentPlay -Filename "sie-test-tone.wav" -DelaySeconds 8
    ```
  - direct `/play` diagnosis correlation: `manual-direct-play-1777590692001`
  - direct `/play` result: agent returned `ok=true`, `status=started`, and later `playing=false`, `currentFile=null`, `queueLength=0`; engine correlation contained no events and no `playback.completed`
  - best diagnosis before the fix: completion callback telemetry was disabled/misconfigured on the deployed gaming-PC agent, or the gaming PC could not reach/sign the engine callback URL; this was not an engine event-ingestion bug
  - follow-up found the deployed gaming-PC agent `AGENT_EVENT_SECRET` did not match the streaming-PC engine event secret
  - the mismatch was manually corrected in `C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick\.env`
  - SHA256 hash checks were manually rerun and confirmed matching without printing the secret
  - after correcting the secret and restarting both engine and agent, the playback completion helper passed
  - validated command:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Test-AgentPlaybackCompletion-TwoPC.ps1 -EngineBaseUrl "http://10.0.0.114:4310" -AgentBaseUrl "http://10.0.0.56:4311" -SongId 1
    ```
  - validation correlation: `9c7c2ce4-49b1-4e35-86a5-a46f623233e8`
  - validated event chain:
    - `effect.requested`
    - `effect.dispatched`
    - `playback.requested`
    - `playback.started`
    - `effect.completed`
    - `playback.completed`
  - validated playback events:
    - `playback.requested`
    - `playback.started`
    - `playback.completed`
  - helper returned `playbackCompleted=true`, `recentPlaybackCompleted.sameCorrelation=1`, `agentStatusOk=true`, `audioCommandAvailable=true`, `playing=false`, `queueLength=0`, and `failureReason=null`
  - root cause/fix: `AGENT_EVENT_SECRET` mismatch or stale runtime secret; file hashes matched after correction, and `playback.completed` appeared after restarting both engine and agent
- Remaining intentionally disabled or not validated in that posture:
  - OBS live effects were not validated
  - overlay live effects were not validated
  - serial stayed dry-run / audience-uncertified
  - live TikTok was not armed and live TikTok curse input remained disabled
  - direct agent `/play` completion callback was not rerun after the secret/restart fix
  - manual Galaxy rehearsal should be rerun once more to capture `playback.completed` on the full intake -> curse -> audio path

## 10. Current Scripts

- `npm run preflight`
  - wrapper for engine preflight
  - requires the engine to be running
  - uses `ENGINE_BASE_URL` when set, or `http://127.0.0.1:4310` by default
  - two-PC explicit form:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\scripts\ops\Preflight-Engine.ps1 -EngineBaseUrl "http://10.0.0.114:4310"
    ```
- `npm run rehearsal:galaxy`
  - checks readiness
  - runs controlled Galaxy rehearsal through intake -> curse -> effects
- `scripts/ops/Check-StreamSystem-TwoPC.ps1`
  - checks two-PC engine/agent readiness, safety posture, preflight, and rehearsal readiness without PowerShell remoting
- `scripts/ops/Assert-RehearsalPosture-TwoPC.ps1`
  - verifies the streaming-PC `.env` and runtime posture are safe for manual Galaxy rehearsal: manual TikTok mode, curse audio enabled, live TikTok disarmed, serial non-live/dry-run, agent-audio ready, and relevant readiness gates safe
- `scripts/ops/Compare-AgentEventSecret-TwoPC.ps1`
  - compares streaming-PC engine and deployed agent `AGENT_EVENT_SECRET` values by length and SHA256 hash only, without printing raw secrets
- `scripts/ops/Collect-StreamDiagnostics-TwoPC.ps1`
  - collects compact two-PC diagnostics from preflight, operator readiness, rehearsal readiness, live TikTok status, connectors, curse state, recent logs, agent status/ping, and git status without printing secrets
- `scripts/ops/Test-WalkonAudio-TwoPC.ps1`
  - triggers a walk-on song test through the engine, then checks gaming-PC agent audio status
- `scripts/ops/Test-GalaxyRehearsal-TwoPC.ps1`
  - verifies safe rehearsal posture, runs the manual Galaxy rehearsal, inspects the correlation chain, and checks agent audio status
- `scripts/ops/Test-GalaxyAudioCompletion-TwoPC.ps1`
  - asserts safe rehearsal posture, runs manual Galaxy rehearsal, requires the full intake -> curse -> audio chain including `playback.completed`, runs panic reset by default, and verifies curse state is clear afterward
- `scripts/ops/Test-AgentPlaybackCompletion-TwoPC.ps1`
  - triggers either engine-routed walk-on `/test` or direct agent `/play`, waits for playback exit, checks agent status, fetches recent engine logs, and reports whether `playback.completed` appeared
- `scripts/ops/Get-CorrelationReport.ps1`
  - prints compact correlation event counts and playback/effect status for a correlation ID
- `scripts/ops/Panic-Reset-TwoPC.ps1`
  - runs engine panic reset and checks final curse/audio/safety state
- `scripts/oneclick/*.cmd`
  - double-click wrappers for common two-PC operations:
    - `Start-StreamingEngine.cmd`
    - `Start-GamingAgent.cmd`
    - `Check-TwoPC-System.cmd`
    - `Run-GalaxyAudioCompletion.cmd`
    - `TikTok-Live-Observe-Check.cmd`
    - `Panic-Reset.cmd`
  - these wrappers call existing npm/ops scripts and do not arm live TikTok, enable live serial, or bypass HTTP safety gates
- `npm run tiktok:live-check`
  - summarizes current live TikTok status, counters, duplicates, arm/disarm posture
  - supports:
    - `ENGINE_BASE_URL=http://10.0.0.114:4310 npm run tiktok:live-check`
    - `npm run tiktok:live-check -- --base-url http://10.0.0.114:4310`

## 11. Current Test / Build Status

- Last verified in repo during AI checkpoint:
  - `npm run build` -> pass
  - `npm run test` -> pass
- Most recent full unit/integration test count at checkpoint:
  - `181` passing tests
- Do not claim real preflight passed unless it is run against a real engine/agent/OBS/overlay stack.

## 12. What Is Intentionally Not Enabled Yet

- Live TikTok should begin observe-only/disarmed.
- Live audience-triggered serial should remain disabled or dry-run until bench-certified.
- No additional curse rules or gift mappings beyond the current MVP should be assumed.
- Do not assume a UI workflow exists for every operator action; JSON routes are the source of truth.

## 13. Recommended Next Operational Step

- Run the next task in [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_NEXT_TASK.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_NEXT_TASK.md):
  - return to full interaction engine work while preserving the working TikFinity blur bridge as a frozen stream-safe fallback
