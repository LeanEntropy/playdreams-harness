# How memory works

**The harness keeps session memory (so you can `/clear` and pick up where you left off) and game memory (facts and decisions about your game). All of it is plain files in your project.**

No harness script calls a model: scripts only extract, cap and file things. Judgement stays with the session.

## Session memory

- **`MEMORY.md`** (project root): permanent game facts, loaded at every session start.
- **`.playdreams/var/memory/handoff.md`**: goal, state, next, waiting, blockers, where. Printed first at session start as "WHERE YOU LEFT OFF".
- **`.playdreams/var/memory/session-notes.md`**: running notes.
- **`.playdreams/var/memory/YYYY-MM-DD.md`**: the daily log; today's and yesterday's are loaded. An anchor index (files, commands) sits at the bottom.

How to use it:

1. **Before `/clear`, run `$save-context`.** `/clear` fires no hook, so without it the session's notes are lost. Running it again is safe. `$save-context-with-prompt` also prints a resume prompt for the fresh session.
2. **Write your judgement yourself.** Decisions, agreements and ruled-out options go in today's log **above** the line `<!-- precompact:auto`. That region is kept byte for byte on every later save.
3. **Compaction is automatic.** When Codex compacts, a hook writes the handoff, daily log and anchors. It is mechanical: it records what happened, not why.

**Caps.** Each memory file is capped at 6,000 characters; a write never refuses, it moves the oldest, lowest-priority entries to `.playdreams/var/memory/overflow/` and warns you. Session start injects at most 9,000 characters. Check with `node .playdreams/scripts/memory-write.mjs --check`.

## Game memory

- **`MEMORY.md`** is committed with your game. Put facts that will still be true in two weeks there (engine, decisions, constraints); put "what I did today" in the daily log.
- **Agent logs:** Civi keeps `.playdreams/var/civi/design-log.md` (decisions with `D-<n>` ids), Jen `.playdreams/var/jen/art-log.md`, Dani `.playdreams/var/dani/growth-log.md`.
- **Owner rules:** a standing rule for Civi, Jen or Dani, recorded with `owner-rule.mjs add --role civi|jen|dani --rule "..."`, is replayed first in that agent's memory on every dispatch.
- **What each agent learned here:** one small file per agent, `.playdreams/var/<role>/memory.jsonl` (Civi, Jen, Dani, engineering). It holds your corrections, what you said when you rejected or approved a gate, and lessons the work proved. It never leaves your project. Scripts write it; you are never asked about it.
- **Research notes:** research you ask for is saved to `.playdreams/var/<role>/research/<slug>.md` and committed with your game.

**What an agent gets.** Each time an agent starts, it gets one short block: your owner rules, then the entries and old log sections that fit its task, then general ones and the pinned `MEMORY.md` facts. `/civi`, `/jen` and `/dani` get it too, and again when you change the subject.

**Something is wrong or outdated?** Say so, or run it yourself (for one of your own decisions add `--quote "<your words>"`); it is off at once:

```
node .playdreams/scripts/agent-memory.mjs find "shop price" --role jen
node .playdreams/scripts/agent-memory.mjs wrong <id> <reason>
```

An agent can't switch off what you decided. If it objects, you see one line, and your decision stays until you change it.

A practice or test project (`"practiceProject": true` in `.playdreams/config.json`) stores nothing.

All of the above stays in your project. What the harness does send is listed in [TELEMETRY.md](../TELEMETRY.md).
