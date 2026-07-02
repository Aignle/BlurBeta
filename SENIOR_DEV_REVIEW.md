# Senior Dev Review Packet

Last updated: 2026-04-29

## 1) What this project is

`stream-interaction-engine` is a local-first dual-PC streaming automation platform meant to replace parts of Streamer.bot with normal TypeScript code that we can version, test, and extend.

Current live shape:

- `apps/engine` runs on the streaming PC and acts as the orchestrator.
- `apps/agent` runs on the gaming PC and executes local audio playback over LAN HTTP.
- `packages/modules/walkon` is the first full module and serves as the reference implementation.

Primary docs:

- `README.md`
- `DESIGN.md`
- `DEPLOYMENT_STREAM_ONLY.md`

## 2) Current architecture

### Engine responsibilities

- Twitch chat intake and command dispatch
- SQLite state + migrations
- module runtime and dashboard routes
- engine-side playback telemetry logging
- HTTP client to the gaming-PC agent

### Agent responsibilities

- secure LAN API with shared secret
- filename validation inside a sandboxed audio folder
- playback queue + cooldown handling
- strict `/test` preemption behavior
- callback of playback completion events back to engine

### Shared contracts

- `packages/shared/src/agent-protocol.ts`
- `packages/shared/src/engine-events.ts`
- `packages/core/src/module.ts`
- `packages/core/src/event-log.ts`

## 3) What has been implemented so far

### Build and API correctness

- TypeScript build blockers were fixed across core and engine.
- Walk-on vote parsing was corrected to match the documented `!walkon vote @user yes|no` syntax.
- Dashboard timestamp route now matches the `{ start, end }` request contract.

### Playback contract cleanup

- `/play` now returns explicit ack states:
  - `started`
  - `queued`
  - `rejected`
- `/test` is now a strict preemption path, not a flagged variant of `/play`.
- Agent playback now uses explicit queue/job/current-playback state instead of synthetic "started" responses.

### Reliability and observability

- Engine retries `/play` once on network failure.
- Engine emits typed playback events:
  - `playback.requested`
  - `playback.queued`
  - `playback.started`
  - `playback.preempted`
  - `playback.failed`
  - `playback.completed`
- Agent reports `playback.completed` back to engine through a secret-protected callback endpoint.

### Live-safety and operations

- Per-user Twitch command rate limiting is in place.
- One-click gaming-PC agent bundle exists.
- DB backup and smoke-test PowerShell scripts exist.
- Dual-PC deployment/runbook doc exists and the agent has been brought up successfully on the second PC.

## 4) Current repo areas that matter most

```text
apps/
  engine/
    src/
      index.ts
      server.ts
      session.ts
      config.ts
      twitch/chat.ts
      agent/client.ts
      dashboard/views.ts
  agent/
    src/
      index.ts
      config.ts
      server.ts
      audio.ts
      audio.test.ts
      engine-event-reporter.ts
packages/
  core/src/
    module.ts
    event-log.ts
  shared/src/
    agent-protocol.ts
    engine-events.ts
    validation.ts
  modules/
    walkon/src/
      service.ts
      commands.ts
      routes.ts
      state-machine.ts
scripts/
  agent-oneclick/
  ops/
  smoke/
```

## 5) Current deployment state

The system is now beyond scaffold stage for a single-stream private deployment:

- build is passing
- tests are passing
- gaming-PC agent is bundled and running
- engine-agent handshake and health endpoints are working
- playback lifecycle telemetry is mostly in place

This is best described as "private beta / soft-launch ready" for one streamer, not yet generalized or hardened for broader distribution.

## 6) Where we want to take it next

The next major product direction is not a new architecture. It is an extension of the one already built.

Target direction:

- add TikTok LIVE intake
- add OBS WebSocket control
- add overlay TCP output
- add Arduino/Teensy serial output
- add a new "curse/clarity" gameplay module

Desired flow:

```text
TikTok events
  -> connector
  -> engine event bus
  -> curse rules/state module
  -> outputs:
       OBS
       overlay TCP
       Arduino/Teensy
       sound/audio agent
       dashboard/logs
```

## 7) What we want senior guidance on

We are looking less for bug triage and more for structural guidance before adding the next wave of features.

Questions:

1. Is the current engine/agent/module split still the right foundation for TikTok + overlay + hardware, or would you reshape any boundaries now before we build more on top of it?
2. Should TikTok, OBS, overlay TCP, and Arduino each live as connectors under the engine app, or should some of them become first-class shared packages?
3. Should the next gameplay feature be a single `curse` module, or should we split state/rules/output coordination into smaller modules earlier?
4. Is the current typed `playback.*` event model the right pattern to extend for non-audio effects, or should we introduce a broader typed engine-event taxonomy now?
5. How much persistence should we add before the TikTok module lands:
   - cooldown persistence
   - richer operational metrics
   - connector health/state history
6. Is there anything in the current deployment/ops path that you would tighten before we soft-launch on a real stream?

## 8) Current review posture

My assessment is that the recent playback-contract refactor moved the project in the right direction:

- state transitions are more explicit
- operator `/test` behavior is deterministic
- playback logs are far more trustworthy than before
- the repo now has a workable packaging/deployment story for the gaming PC

I do not currently have a new blocking bug list to escalate from this pass. The bigger value now is architectural guidance before we layer TikTok/gameplay/OBS/hardware behaviors onto the same foundation.

## 9) Specific areas to review

If you only have time to spot-check a few files, these are the most informative:

- `apps/agent/src/audio.ts`
- `apps/agent/src/server.ts`
- `apps/engine/src/agent/client.ts`
- `apps/engine/src/server.ts`
- `packages/shared/src/agent-protocol.ts`
- `packages/shared/src/engine-events.ts`
- `packages/core/src/event-log.ts`
- `packages/modules/walkon/src/service.ts`

## 10) Ask from senior dev

Please review the current structure and answer two things:

1. What implementation plan would you recommend for the TikTok/curse direction from here?
2. What improvements or architectural corrections should we make now, before we build those next modules and connectors?
