---
description: Save where this session stands NOW, in the daily note and the handoff note, before a new session or /compact. Safe to repeat.
---
You are the orchestrator. Preserve this session's state, on demand.

No script reads this conversation on Codex. What you do not write down is lost:

1. Write what was decided, agreed, ruled out or is still open into today's
   `.playdreams/var/memory/<date>.md`, in the words used and in the shape below. Keep what is there.
2. Fill the "where you left off" note, from the project root. Give every field one short line
   (`none` when there is nothing):

```
node .playdreams/scripts/handoff-note.mjs set --goal "…" --state "…" --next "…" --waiting "…" --blockers "…" --where "…"
```

3. Show the user the note the command prints.

## The pinned handoff — keep it short and structured (~2k chars)

Only the pinned region is re-injected next session (SessionStart projects it under a hard ceiling —
`_memory-budget.md`), so a sprawling pinned block is self-defeating: it gets truncated, and a
truncated handoff is worse than a tight one. Write the note in roughly this shape, aiming for **~2000 characters** — the pinned budget is 2500 (today) /
1500 (yesterday), and anything past it is truncated at a line boundary with a pointer to the file:

```markdown
## Handoff — <date>

### Decisions
- <what was decided/agreed/ruled out, in the words used>

### Current state
- <what works, what's mid-flight, what's blocked>

### Next actions
- <the very next concrete step(s)>

### Risks
- <anything that could bite the next session>

### Pointers
- <files/commands/IDs the next session needs; link, don't paste>
```

Prefer terse bullets over prose. Put exact identifiers (paths, gate keys, feature ids) in the
bullets. If a section is empty, drop its heading rather than padding it.

Follow what the user wrote after the name, if anything.
