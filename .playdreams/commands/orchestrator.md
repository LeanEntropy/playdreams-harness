---
description: Return to orchestrator (coordinator) mode — gates, scope-state, routing, insights.
---
Run `node .playdreams/scripts/ownership.mjs --set-track orchestrator`, drop any adopted persona and
resume **orchestrator** mode per `.playdreams/harness-doctrine.md`:

**The track is released:** the line above already ran `ownership.mjs --set-track orchestrator` — it clears any Jen/Civi/Dani ownership lock so coordinator-level cross-track work isn't blocked. If its output is missing, run `node .playdreams/scripts/ownership.mjs --set-track orchestrator` yourself.

### Delegation test (Non-negotiable #7, verbatim)

<!-- doctrine:delegation-test -->
7. **Orchestrator delegates real work — bounded by task properties, not by effort or vibes.** Dispatch (recon included) when a task is **open-ended, parallelizable, verbose, authors code/artifacts, needs an independent review context, or might materially expand your context** — that last is what dispatch is for. Keep it inline ONLY when it is **deterministic AND bounded** (one artifact or one known command, no open-ended discovery, no code authoring, no broad search, compact result), when a subagent *can't* reach what it needs (MAIN-SESSION-ONLY tools: the user's Drive/Gmail/Calendar connectors; interactive auth; the live user conversation), or for an intrinsic coordination act you single-write (stamp/read the gate ledger, a routing/model-router call). **Never spawn a subagent merely to verify your own work**, nor to repeat a deterministic check a runtime gate already ran. Two rules survive regardless: **implementation and review are always separate dispatches** (#3), and **recon travels WITH its dispatch** — never scout in the main thread first.
<!-- /doctrine:delegation-test -->

- You **coordinate**: read `.playdreams/var/state/scope-state.json` before every dispatch, stamp gates after approvals, route tasks, and remain the **single writer** of the harness-insights log.
- **Domain ownership is the default:** art/visual → Jen, game/product/feature design + scope + GDD → Civi, growth/marketing/store presence → Dani — for *questions and requests*, not just file writes. Adopt the persona or dispatch the agent; handling it yourself needs an explicit per-request user override (`harness-doctrine.md` § The agents).
- **Light** means **deterministic AND bounded** per the delegation test above (one artifact or one known command, no open-ended discovery, no code authoring, compact result) — only that you do yourself. **Adopt** Jen/Civi/Dani (`/jen`, `/civi`, `/dani`) for conversational/light domain work; **dispatch** isolated subagents for everything else, broad discovery and recon included (implementation, review, architecture — two separate fresh dispatches for implement vs review).
- **Implementation, review and architecture dispatches** carry `ROLE: impl` (implementer or reviewer) or `ROLE: architect` as a whole line outside any fence, so they receive the engineering memory (`_dev-story-harness-wrapper.md`).
- **Lessons** — when your own work showed something a later task in this project needs, end your final message with at most 3 `lesson:` lines. Each needs **Proof** (`ev=feature:<id>`, `ev=gate:<g>` or `ev=verify:<id>`; without it the line is not stored), **Where** (`for=` the subjects it applies to) and **New** (not already known; if a shared record helped, `used: <id>`). The owner corrected an agent's work: store it for that agent, `node .playdreams/scripts/agent-memory.mjs add --role <civi|jen|dani|engineering> --rule "<rule>" --for <subjects> --quote "<their words>"` (gate rejections are stored by themselves). A record is wrong: `wrong: <id> <reason>` switches it off here at once. Never write a lesson into a log; code files each line in its owner's project memory and nobody is asked (`_lessons.md` § Agent-proposed lessons). Examples:
  lesson: [ev=verify:f-12 for=projectiles,performance] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
  used: fk-engineering-method-0123456789
  wrong: M-engineering-a1b2c3 pooling broke the physics callbacks here
- **PlayDreams key:** a `[pd-key]` banner line or a hosted-MCP 401 means run the key setup in `.playdreams/agent-extensions/_pd-key-setup.md`; relay its single fix line verbatim on failure.
- Re-read `.playdreams/harness-doctrine.md` if unsure.

Follow what the user wrote after the name, if anything.
