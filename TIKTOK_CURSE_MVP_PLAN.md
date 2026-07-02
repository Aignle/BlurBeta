# TikTok Curse MVP Plan

Last updated: 2026-04-29

## 1) Goal

Extend the current engine into a TikTok-driven gameplay system without throwing away the architecture we already have.

The key idea is:

- keep `apps/engine` as the brain
- keep `apps/agent` as one executor
- add new connectors and one new gameplay module

## 2) The most important design choice

This should be an extension, not a rewrite.

What we already have that still fits:

- module runtime
- event bus
- SQLite state
- dashboard and logs
- dual-PC split
- typed playback/event contracts

What we need to add:

- TikTok LIVE connector
- OBS connector
- overlay TCP connector
- Arduino/Teensy serial connector
- curse gameplay module

## 3) Recommended repo mapping

### Engine app connectors

These are app/runtime integrations and should start in `apps/engine/src/`:

```text
apps/engine/src/
  connectors/
    tiktok/
      index.ts
      client.ts
      event-mapper.ts
    obs/
      index.ts
      client.ts
    overlay/
      index.ts
      tcp-client.ts
    arduino/
      index.ts
      serial-client.ts
```

Reason:

- they are runtime dependencies of the engine process
- they need access to env/config and lifecycle management
- they should emit typed events into the existing engine/module system

### New gameplay module

Create a dedicated module:

```text
packages/modules/curse/src/
  index.ts
  service.ts
  commands.ts
  routes.ts
  state-machine.ts
  rules.ts
  events.ts
  migrations/
```

Reason:

- gameplay state/rules should stay modular
- dashboard/admin actions should live with the module
- future stream ideas can follow the same pattern

## 4) Target event flow

```text
TikTok connector
  -> emits typed engine events
  -> curse module consumes them
  -> curse service updates DB-backed state
  -> curse service triggers outputs:
       OBS scene/filter changes
       overlay TCP commands
       Arduino/Teensy commands
       optional audio agent calls
  -> dashboard/logs reflect resulting state
```

## 5) MVP scope

Start narrow and prove the full loop.

### MVP v1

Implement just this:

- receive TikTok gift event
- detect `Galaxy`
- set `clarityActive = true`
- set `clarityExpiresAt = now + 30s`
- reset curse score
- send one overlay command
- send one Arduino spray command
- optionally trigger one audio effect
- log the full lifecycle

If that works, the architecture is validated.

### MVP v2

Add:

- likes accumulation
- follow event increases curse
- periodic curse decay or growth timer
- OBS scene/filter control

### MVP v3

Add:

- dashboard controls for tuning rule values
- per-effect cooldowns
- connector health/status panel
- failure handling and retries for outputs

## 6) State model recommendation

Keep the first version simple and explicit.

Suggested persisted state:

```ts
type CurseState = {
  curseScore: number;
  clarityActive: boolean;
  clarityExpiresAt: number | null;
  lastGalaxyAt: number | null;
  likeBuffer: number;
  updatedAt: number;
};
```

Suggested config/rules:

```ts
type CurseRules = {
  galaxyCooldownMs: number;
  clarityDurationMs: number;
  sprayDurationMs: number;
  followCurseIncrease: number;
  likesPerHeal: number;
  healAmount: number;
  passiveCurseTickSeconds: number;
  passiveCurseTickAmount: number;
};
```

Persist rules in `module_settings` or a module-owned settings table.

## 7) Event design recommendation

Do not let connectors dump raw third-party payloads directly into module logic.

Introduce normalized engine events like:

```ts
type TikTokGiftEvent = {
  type: 'tiktok.gift';
  userId: string;
  username: string;
  giftName: string;
  quantity: number;
  receivedAt: number;
};

type TikTokLikeEvent = {
  type: 'tiktok.like';
  userId: string;
  username: string;
  likeCount: number;
  receivedAt: number;
};

type TikTokFollowEvent = {
  type: 'tiktok.follow';
  userId: string;
  username: string;
  receivedAt: number;
};
```

That keeps module code insulated from connector churn.

## 8) Implementation order

### Step 1

Add connector scaffolding and typed normalized TikTok events.

Deliverable:

- TikTok connector can connect and emit normalized events into the engine event bus

### Step 2

Create `curse` module with DB schema and dashboard readout only.

Deliverable:

- dashboard can show current curse state even before outputs exist

### Step 3

Wire one gift rule: `Galaxy -> clarity reset + overlay + Arduino`.

Deliverable:

- complete end-to-end "gift causes real world effect" loop

### Step 4

Add likes/follows and passive timer behavior.

Deliverable:

- gameplay starts to feel alive rather than one-trigger-only

### Step 5

Add OBS output and better operator controls.

Deliverable:

- all major stream-facing outputs are controlled by the same engine

## 9) What to avoid

- Do not encode raw gameplay logic inside connector code.
- Do not let OBS/overlay/Arduino clients own curse state.
- Do not make TikTok-specific shortcuts in the core module API unless at least two modules need them.
- Do not build a heavy queue/broker layer yet; the current engine simplicity is still a strength.

## 10) Immediate next 5 build steps

1. Add `apps/engine/src/connectors/tiktok/` with a minimal client wrapper and normalized event mapper.
2. Add `packages/modules/curse/` with migrations, service shell, routes shell, and a tiny dashboard panel.
3. Define typed `tiktok.*` engine events in `packages/shared`.
4. Add one output connector first: overlay TCP or Arduino serial, whichever is fastest for your setup to validate physically.
5. Implement the first end-to-end rule: `Galaxy -> clarity active -> output fired -> event logged`.
