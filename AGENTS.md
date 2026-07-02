# AGENTS.md

Future coding-agent runs should treat the repo as the durable source of truth.

## First Files To Read

Read these before editing:

1. `docs/AI_PROJECT_STATE.md`
2. `docs/AI_NEXT_TASK.md`
3. `DEPLOYMENT_STREAM_ONLY.md`
4. `docs/CODEX_WORKFLOW.md`

## Working Rules

- Complete only the task in `docs/AI_NEXT_TASK.md`.
- Preserve all safety invariants in `docs/AI_PROJECT_STATE.md`.
- Inspect before editing; do not assume chat history is complete.
- Do not add unrelated features.
- Do not change TikTok, curse, OBS, overlay, serial, or agent behavior unless the current task explicitly says so.
- Do not commit generated artifacts or local deployment files.
- Commit only source, tests, docs, and config examples.
- Keep final responses compact.
- Run `npm run build` and `npm run test` before declaring code/docs ready.
- Update `docs/AI_PROJECT_STATE.md` and `docs/AI_NEXT_TASK.md` only when the current task or validation state changes.

## Helper Script Policy

Future coding agents should create or update helper scripts when a task involves:

- 3 or more manual commands that must be repeated
- switching between streaming PC and gaming PC
- copying/pasting logs for validation
- checking the same readiness/preflight/correlation chain more than once
- any validation flow that should become repeatable before stream

Helper scripts should:

- live under `scripts/ops/`
- be safe by default
- use existing HTTP APIs instead of bypassing the system
- not arm live TikTok unless explicitly requested
- not enable live serial unless explicitly requested
- support `EngineBaseUrl` and `AgentBaseUrl` parameters where relevant
- print compact pass/fail summaries
- exit nonzero on real blockers
- avoid requiring PowerShell remoting unless explicitly requested
- include a small test when practical, following existing script test patterns

Before creating a helper script, agents should ask:

> Will this reduce future manual steps or repeated context?

If yes, prefer a helper script over more manual instructions.

Examples:

- `Test-WalkonAudio-TwoPC.ps1`
- `Test-GalaxyRehearsal-TwoPC.ps1`
- `Check-StreamSystem-TwoPC.ps1`
- `Get-CorrelationReport.ps1`
- `Panic-Reset-TwoPC.ps1`

## One-click Launcher Preference

When giving the user operational instructions, prefer linking to an existing `scripts/oneclick/*.cmd` launcher instead of asking them to paste PowerShell commands.

Use or create one-click launchers when:

- the command is expected to be run more than once
- the command is long or easy to mistype
- the command starts/stops engine or agent processes
- the command runs validation, preflight, diagnostics, panic reset, or stream-readiness checks

One-click launchers should:

- live under `scripts/oneclick/`
- call existing `npm` scripts or `scripts/ops/` helpers
- preserve the same safety gates as the underlying helper
- not edit `.env` unless the task explicitly requests it
- not arm live TikTok unless explicitly requested
- not enable live serial unless explicitly requested
- keep the window open long enough for the user to read the result
- include lightweight tests when practical

## Generated Artifacts To Avoid

- `release/agent-oneclick/.env`
- `release/agent-oneclick/dist/`
- `release/agent-oneclick/node_modules/`
- `release/agent-oneclick/package-lock.json`
- `release/agent-oneclick.zip`
- `release/agent-oneclick.env.backup`
- logs, local databases, and local `.env` files

## Final Response Format

1. Files changed
2. What changed
3. Build/test results
4. Any blockers
5. Whether `AI_PROJECT_STATE.md` or `AI_NEXT_TASK.md` changed
