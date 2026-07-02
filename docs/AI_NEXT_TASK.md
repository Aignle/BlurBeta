# AI Next Task

## Task

Return to the full interaction engine while preserving the working TikFinity blur bridge.

## Objective

Pause TikFinity blur beta feature work. Treat the TikFinity bridge as a saved, working stream fallback that can continue running during real streams while main-engine development resumes separately.

The next engineering pass should inspect the main interaction engine and choose the smallest safe task that advances the engine itself, not the bridge.

## Current Working Stream Fallback

- TikFinity blur bridge is working well enough for current streams.
- Current bridge code is saved on `main`.
- Latest saved bridge commits include:
  - `29caa06 Add blur controls recent event dashboard`
  - `3b8958b Add tunable blur event scaling`
  - `b62518c Add blur bridge debug event controls`
  - `1a795e1 Add private blur bridge controls page`
- Bridge launch path:
  ```powershell
  C:\Users\redab\Documents\stream-interaction-engine\scripts\oneclick\Start-Blur-Beta-LAN.cmd
  ```
- Streaming PC / TikTok Live Studio meter URL:
  ```txt
  http://10.0.0.56:45900/meter.html
  ```
- Operator controls:
  ```txt
  http://10.0.0.56:45900/controls.html
  ```
- `Blur screen/` is local and ignored; do not commit it unless explicitly requested.

## Guardrails

- Do not change TikFinity bridge behavior unless fixing a small regression that blocks streaming.
- Do not remove or refactor bridge scripts while the bridge is being used live.
- Do not change `Blur screen/` unless explicitly requested.
- Do not add new curse rules, gift mappings, UI polish, Streamer.bot logic, OBS switching, or live serial behavior as part of the next engine checkpoint.
- Do not arm live TikTok.
- Keep serial dry-run / audience-uncertified.

## Recommended Next Main-Engine Pass

Start with a context checkpoint for the full interaction engine, then pick one focused branch.

Suggested first command sequence:

```powershell
cd C:\Users\redab\Documents\stream-interaction-engine
git status --short
git pull
npm run build
npm run test
```

Then inspect:

```txt
apps/engine/src/connectors
apps/engine/src/preflight.ts
apps/engine/src/server.ts
packages/modules/curse
packages/core/src/effect-router.ts
packages/db/src/runtime-state-store.ts
```

Recommended candidate branches, in order:

1. `codex/engine-readiness-checkpoint`
   - Reconstruct current main-engine status, routes, readiness gates, and remaining blockers.
   - No product behavior changes.
2. `codex/curse-engine-hardening`
   - Improve tests/recovery/correlation for the existing curse MVP only.
   - No new rules or gift mappings.
3. `codex/private-live-intake-hardening`
   - Harden real TikTok intake observation/readiness without enabling outputs.
4. `codex/operator-runbook-cleanup`
   - Make operational docs/scripts clearer for switching between bridge streaming and engine testing.

## Pass Criteria For The Next Session

- Working TikFinity bridge remains untouched unless a regression fix is explicitly needed.
- Main engine build/test still pass.
- `docs/AI_PROJECT_STATE.md` is updated only if the main-engine checkpoint discovers new facts.
- The next task stays scoped to the full engine, not the TikFinity beta bridge.
