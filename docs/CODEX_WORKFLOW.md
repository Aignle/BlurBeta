# Codex Workflow

This repo is the shared context for Codex sessions on both PCs. Do not rely on local chat history.

## Two-PC Source Of Truth

- GitHub/main is the source of truth.
- Streaming PC repo:
  ```txt
  C:\Users\redab\Documents\stream-interaction-engine
  ```
- Gaming PC repo:
  ```txt
  C:\Users\redab\Documents\stream-interaction-engine
  ```
- Deployed gaming-PC agent bundle:
  ```txt
  C:\Users\redab\Documents\stream-interaction-engine\release\agent-oneclick
  ```

## Start Of Any Codex Session

1. Read `AGENTS.md`.
2. Read `docs/AI_PROJECT_STATE.md`.
3. Read `docs/AI_NEXT_TASK.md`.
4. Read `DEPLOYMENT_STREAM_ONLY.md` when deployment or validation is involved.
5. Pull before starting work on either PC.
6. Prefer a branch per task.

Recommended start:

```powershell
git status --short
git pull
npm install
npm run build
npm run test
```

## Making Changes

```powershell
git checkout -b codex/<task-name>
# make changes
npm run build
npm run test
git status --short
git add <source/docs/tests only>
git commit -m "<message>"
git push
```

Keep commits focused. If runtime validation happens, summarize outcomes in `docs/AI_PROJECT_STATE.md` and update `docs/AI_NEXT_TASK.md` only when the next task changes.

## What To Commit

Commit:

- source files
- tests
- docs
- config examples
- `.gitignore`

Do not commit:

- generated deployment artifacts
- local secrets
- local databases
- logs
- `node_modules`
- compiled `dist` output
- zip files
- local backup files

## Agent Bundle Rebuilds

Rebuild `release/agent-oneclick` from source after pulling changes that affect `apps/agent`, shared agent protocol types, or agent packaging scripts.

Back up the deployed agent `.env` before rebuilding because the bundle script rewrites the folder:

```powershell
Copy-Item .\release\agent-oneclick\.env .\release\agent-oneclick.env.backup -Force
npm run bundle:agent
Copy-Item .\release\agent-oneclick.env.backup .\release\agent-oneclick\.env -Force
cd .\release\agent-oneclick
.\OneClick-Setup-Agent.cmd
.\Start-Agent.cmd
```

Keep these out of Git:

- `release/agent-oneclick/.env`
- `release/agent-oneclick/dist/`
- `release/agent-oneclick/node_modules/`
- `release/agent-oneclick/package-lock.json`
- `release/agent-oneclick.zip`
- `release/agent-oneclick.env.backup`

## Compact Handoffs

When context compacts, restart from repo docs instead of old chat:

1. `AGENTS.md`
2. `docs/AI_PROJECT_STATE.md`
3. `docs/AI_NEXT_TASK.md`
4. `DEPLOYMENT_STREAM_ONLY.md`

Use compact handoffs:

- current branch
- files changed
- validation status
- blockers
- exact next command or task

Do not paste full logs into docs unless a short excerpt is needed to preserve a fact.
