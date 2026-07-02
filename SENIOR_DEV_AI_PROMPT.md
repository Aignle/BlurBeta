# Senior Dev AI Prompt

Use this prompt with a senior-dev style coding/review AI:

```txt
You are reviewing and advising on a local-first dual-PC streaming automation project called Stream Interaction Engine.

Your job:
1. Review the current architecture and implementation direction.
2. Produce a practical implementation plan for the next phase.
3. Call out any architectural improvements, risks, or course corrections we should make before adding more features.

Project context:
- Repo: stream-interaction-engine
- Language/runtime: Node.js + TypeScript
- Topology:
  - apps/engine on the streaming PC
  - apps/agent on the gaming PC
- Purpose: replace parts of Streamer.bot with versioned/testable code
- Current reference module: Walk-On Songs
- Current deployment target: private single-stream use first

Important docs to read first:
- README.md
- DESIGN.md
- DEPLOYMENT_STREAM_ONLY.md
- SENIOR_DEV_REVIEW.md
- TIKTOK_CURSE_MVP_PLAN.md

Current implemented state:
- engine/agent dual-PC architecture is working
- typed `/play` ack states exist: started | queued | rejected
- `/test` is strict preemption
- playback lifecycle telemetry exists: requested, queued, started, preempted, failed, completed
- one-click bundle for the gaming-PC agent exists
- walk-on module is end-to-end
- Twitch command rate limiting, DB backup script, and smoke test script exist
- build and tests are currently passing

Next product direction:
- keep the current architecture
- add TikTok LIVE intake
- add OBS WebSocket output
- add overlay TCP output
- add Arduino/Teensy serial output
- add a new curse/clarity gameplay module

What I want from you:

1. Give me an implementation plan in recommended order.
2. Tell me whether the current engine/agent/module boundaries are still the right shape.
3. Tell me what should be refactored now before the TikTok/curse work begins.
4. Point out missing abstractions, event-model problems, connector-boundary problems, or persistence gaps.
5. Suggest any missing tests, observability, or deployment hardening we should add before or during this next phase.
6. Distinguish:
   - "must do before building more"
   - "should do soon"
   - "can wait until after first soft launch"

Specific questions to answer:
- Should TikTok, OBS, overlay TCP, and Arduino live under apps/engine connectors, shared packages, or some hybrid?
- Should the curse system be one module or multiple modules?
- Should we broaden the typed event system now beyond playback events?
- Should cooldowns/connector health be persisted before we add more real-time effects?
- Is there anything about the current one-click dual-PC deployment path that should change before we rely on it live?

Please structure your response like this:
1. Executive assessment
2. Risks / concerns
3. Recommended implementation plan
4. Refactors or improvements to make now
5. Testing / deployment / observability recommendations
```
