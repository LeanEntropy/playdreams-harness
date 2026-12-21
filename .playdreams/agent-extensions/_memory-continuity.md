<!-- on-demand: what SessionStart loads, how the PreCompact hook writes memory, and the usage-telemetry overview. Read when working on session memory or continuity, or when you need the telemetry CLIs. -->
# Memory & continuity

The always-on rules (log phase changes to milestones.jsonl, you are the single writer of harness
insights, never ask the user about lessons, which telemetry is mandatory) stay in the doctrine's
On-demand doctrine section.

## Session memory

SessionStart loads: the scope-state summary, the Companion unread-replies banner, `MEMORY.md`
(permanent game facts), `.playdreams/var/memory/session-notes.md`, and today/yesterday
`.playdreams/var/memory/YYYY-MM-DD.md`. The PreCompact hook writes them through `boundedWrite` — every
memory file is capped at the write and the write NEVER refuses (`_memory-budget.md`).

## Usage telemetry

**Usage telemetry** is the quantitative complement, mostly free/automatic: MCP usage + gate/stage
timing + art/gameplay iterations + companion channel + Civi/Jen agent performance. Reference + the
cheap CLIs agents run: `_telemetry.md`; reports via `telemetry-report.mjs`.
