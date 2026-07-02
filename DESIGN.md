# Stream Interaction Engine Design

This document describes the current foundation of the repo after the effect-router
and runtime-state refactor. It is the reference for how new connectors, modules,
and gameplay systems should be added.

For future AI coding-agent runs, read [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_PROJECT_STATE.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_PROJECT_STATE.md) and [C:\Users\redab\Documents\stream-interaction-engine\docs\AI_NEXT_TASK.md](C:/Users/redab/Documents/stream-interaction-engine/docs/AI_NEXT_TASK.md) first.

## 1) Runtime Topology

Two Node.js services run on the LAN:

- `apps/engine` on the streaming PC is the orchestrator.
- `apps/agent` on the gaming PC is the audio executor.

Why split:

- stream logic and persistence stay on the streaming PC
- local audio playback stays on the gaming PC output path
- engine failures and agent failures are isolated from each other

## 2) Event And Effect Flow

The intended flow is:

```txt
Input connectors
  -> normalized engine events
  -> module rules/state machines
  -> typed effect intents
  -> effect router
  -> output connectors
  -> connector-specific execution
  -> event log / SQLite runtime state
```

The boundary matters:

- Modules decide what should happen.
- The engine routes effects and records lifecycle telemetry.
- Connectors know how to talk to external systems.
- Persistence keeps recovery and observability honest.

Modules must not directly call OBS, overlay TCP, serial hardware, Arduino, or
agent HTTP APIs. They should emit typed `EffectIntent`s through the engine.

## 3) Core Boundaries

### Shared contracts

These files define the cross-layer types that new work should build on:

- `packages/shared/src/engine-events.ts`
- `packages/shared/src/intake-events.ts`
- `packages/shared/src/effects.ts`
- `packages/shared/src/overlay-protocol.ts`
- `packages/shared/src/agent-protocol.ts`

Important rules:

- All engine lifecycle telemetry uses a generalized event envelope.
- `correlationId` ties a chain together.
- `causationId` points to the direct parent operation when applicable.
- `moduleId` identifies which module decided the behavior.
- `connectorId` identifies which connector executed or reported it.

### Core engine abstractions

These files define the engine-owned boundaries:

- `packages/core/src/connector.ts`
- `packages/core/src/effect-router.ts`
- `packages/core/src/runtime-state.ts`
- `packages/core/src/module.ts`
- `packages/core/src/event-log.ts`

Important rules:

- Connectors expose lifecycle and health through `start`, `stop`, and `getHealth`.
- The effect router assigns `effectId`, preserves correlation/causation metadata,
  routes by target, and emits normalized `effect.*` lifecycle events.
- Runtime state persistence is accessed through `RuntimeStateStore`, not ad-hoc SQL.

### Concrete engine connectors

Concrete output connectors currently live in:

- `apps/engine/src/connectors/agent-audio`
- `apps/engine/src/connectors/obs`
- `apps/engine/src/connectors/overlay-tcp`
- `apps/engine/src/connectors/serial`
- `apps/engine/src/connectors/tiktok`

They stay in `apps/engine` for now on purpose. We are not packaging connectors
independently yet.

## 4) Persistence And Recovery

SQLite now persists operational state in addition to the historical module tables.

Runtime tables cover:

- cooldowns
- active effects
- active curses
- idempotency keys
- connector health transitions

The current restart policy is conservative:

- preserve unexpired cooldowns
- clear expired cooldowns
- clear expired idempotency keys
- mark stale active effects as failed during startup recovery
- expire active curses instead of resuming them
- issue safe reset effects once connectors are available
- emit `system.recovered`

For private-beta use, restart means:

```txt
Reset outputs and expire active curses.
```

Advanced resume behavior is intentionally deferred.

## 5) Playback Model

The working audio path is still the engine <-> agent split, but it now sits behind
the same architecture as future outputs.

`agent-audio` is the reference live output connector.

Current playback contract:

- `/play` returns explicit ack states: `started`, `queued`, or `rejected`
- `/test` is strict preemption
- playback lifecycle telemetry includes:
  - `playback.requested`
  - `playback.queued`
  - `playback.started`
  - `playback.preempted`
  - `playback.failed`
  - `playback.completed`

The walk-on module no longer calls the agent client directly. It emits
`audio.play` intents and lets the effect router and `agent-audio` connector handle
transport and telemetry.

## 6) Connector Maturity

Current connector maturity is intentionally uneven:

- `agent-audio` is real and live-usable now
- `obs` is real and live-usable now through OBS WebSocket
- `overlay-tcp` is real and live-usable now through the engine-owned TCP listener
- `serial` is real and live-usable now through the engine-owned serial transport
- `tiktok` is real as an engine-owned intake connector for manual and fixture modes
- `tiktok` is real as an engine-owned intake connector for manual, fixture, and live modes

`obs`, `overlay-tcp`, and `serial` are the first live non-audio output connectors and all
remain fully behind the effect-router boundary.

`tiktok` currently provides:

- normalized `intake.viewer.*` event schemas
- persisted idempotency with TTL
- manual operator injection routes
- fixture replay for local development
- a live adapter seam with the real TikTok live transport isolated behind it
- connector health counters and duplicate tracking
- preflight visibility for manual, fixture, and live-readiness posture
- observe-only live intake by default, with explicit arm/disarm gating before
  live TikTok can drive the curse module

Important boundary:

- TikTok is intake only in the current phase
- TikTok events do not trigger OBS, overlay, serial, or audio by themselves
- live TikTok should connect in observe-only mode first
- live TikTok only reaches curse gameplay when both config and operator arming
  allow it
- future gameplay modules must subscribe to normalized intake events and then emit typed effects

`overlay-tcp` currently provides:

- a TCP listener owned by the engine
- JSON-lines protocol messages defined in `packages/shared/src/overlay-protocol.ts`
- client registry + heartbeat + timeout removal
- in-memory snapshot replay on connect
- broadcast execution for `overlay.curse.show` and `overlay.clear`
- targeted `overlay.test` acknowledgement on client-ready
- panic reset and startup recovery clearing through `overlay.clear`

The remaining skeleton connectors exist to prove the lifecycle, routing, health,
reset, preflight, and persistence boundaries. They are not production-ready
transports yet.

`serial` currently provides:

- real serial port open/close
- JSON-lines command protocol defined in `packages/shared/src/serial-protocol.ts`
- HELLO/READY handshake and PING/PONG probe before live readiness
- bounded queue around a single in-flight command
- command IDs with ACK/ERR/timeout handling
- reconnect scheduling after disconnect/timeout faults
- panic reset and optional startup reset through `serial.reset`
- live health details including queue depth, device ID, reset availability, and last ACK

## 7) Reference Module: Walk-On Songs

Walk-on remains the reference module for the architecture.

It proves:

- module-owned rules and state machine
- chat command ingestion
- session-aware gating
- persisted cooldown usage
- effect emission instead of direct transport calls
- end-to-end playback telemetry through the effect router and agent connector

Walk-on nomination lifecycle:

```txt
voting -> queued -> ready -> superseded
voting -> rejected
queued -> rejected
ready -> rejected
disabled -> ready
```

Transition validity is enforced in:

- `packages/modules/walkon/src/state-machine.ts`

## 8) What Comes Next

This foundation is meant to support future work such as:

- curse/effect gameplay modules

The TikTok intake connector now exists as a normalized event source with
manual, fixture, and live adapter modes.
The curse module MVP now exists on top of that foundation.
What still comes next is:

- deeper curse/gameplay rules beyond the MVP
- rules that map normalized intake into effect intents without putting gameplay into the connector

Those should be added by following the same shape:

- normalize intake events
- keep module logic pure and typed
- emit effect intents
- route through connectors
- persist operational state
- emit lifecycle telemetry with correlation and causation IDs

## 9) Curse Module MVP

The first curse gameplay module now lives at:

- `packages/modules/curse`

It follows the same boundary rules as the rest of the engine:

- consumes normalized `intake.viewer.*` events only
- owns gameplay rules, curse state, clarity state, cooldowns, and expiration
- emits typed `EffectIntent` objects only through the effect router
- never calls OBS, overlay TCP, serial, or agent-audio transports directly

Current MVP rules:

- `intake.viewer.gift` with `gift.name = "Galaxy"` applies `galaxy_clarity`
- likes reduce stored clarity pressure on a configurable threshold
- follows increase clarity pressure
- messages are observed only by default, with an optional manual/fixture keyword hook

Current persisted curse state:

- active curse instances in `active_curses`
- curse cooldowns in `cooldowns`
- clarity score and like accumulator in `module_settings`
- lifecycle telemetry in `event_logs`

Current curse lifecycle telemetry:

- `curse.requested`
- `curse.rejected`
- `curse.applied`
- `curse.extended`
- `curse.cleared`
- `curse.expired`
- `curse.failed`
- `clarity.changed`
- `clarity.spend.requested`
- `clarity.spend.applied`

Important boundary:

- the curse module is playable today with manual and fixture intake
- it still does not require real TikTok live transport
- real TikTok live is available, but should begin observe-only and only be armed
  after the rehearsal gate passes

## 10) Rehearsal Before TikTok Live

Before enabling real TikTok live on-stream, the system now supports a controlled
rehearsal path that exercises the full chain:

```txt
manual intake
  -> curse module
  -> effect router
  -> OBS / overlay / serial / agent-audio
  -> event log / correlation debug / panic reset
```

Operator-facing rehearsal/debug endpoints:

- `POST /api/rehearsal/galaxy`
- `GET /api/debug/correlation/:correlationId`
- `GET /api/operator/readiness`
- `GET /api/operator/rehearsal-readiness`

What they are for:

- `POST /api/rehearsal/galaxy` injects a manual Galaxy gift through the TikTok
  intake connector, then returns a structured summary of curse/effect activity
  and connector health
- `GET /api/debug/correlation/:correlationId` returns the ordered event chain
  for one rehearsal or live-safe test flow
- `GET /api/operator/readiness` summarizes whether manual and fixture testing
  are safe and whether the local rehearsal gate has been satisfied
- `GET /api/operator/rehearsal-readiness` gives the focused manual-rehearsal
  gate, including `manualRehearsalReady`, `liveTikTokReady`, and
  `serialAudienceSafe`
- `npm run rehearsal:galaxy` calls the normal operator APIs, refuses to run if
  rehearsal is not safe yet, and then prints the correlation debug URL plus the
  panic-reset command
- `GET /api/operator/live-tiktok/status` shows whether live TikTok is
  connected, observe-only, armed, or blocked
- `POST /api/operator/live-tiktok/arm` only succeeds when the rehearsal marker,
  panic reset, output readiness, and serial-safety checks are all satisfied
- `POST /api/operator/live-tiktok/disarm` immediately puts live TikTok back into
  observe-only mode for the curse module
- `npm run tiktok:live-check` prints a safe operator summary for a private live
  intake test without bypassing the normal intake/module/effect path

Panic reset now also returns a structured JSON summary in non-HTML clients and
is expected to:

- clear active curse state
- emit `curse.cleared` for active curses when the curse module is loaded
- clear overlay state
- apply the OBS reset plan
- send `serial.reset`
- send `audio.stop`
- log the result of each reset effect

Important safety posture:

- manual and fixture curse testing can be safe even while real TikTok live
  intake is unsafe
- a successful local manual Galaxy rehearsal should be recorded before live
  TikTok curse use is considered ready
- real TikTok should begin in observe-only mode, with live curse triggering
  disarmed on startup
- live TikTok arming is a separate operator action, not just a config switch
- serial should remain dry-run for rehearsal until bench reset behavior is
  proven on your actual hardware
- live serial hardware should not be considered audience-safe until it is both
  healthy and explicitly certified
