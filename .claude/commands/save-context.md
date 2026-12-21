---
description: Run the harness's own context preservation NOW — session notes, daily log, anchor index — before you /clear or /compact. Idempotent.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name save-context`

You are the orchestrator. Preserve this session's state through the harness's own path, on demand.

Run exactly this, from the project root:

```
node .playdreams/hooks/precompact-save.mjs --manual
```

Add `--transcript <absolute path>` only if the report names a transcript that is not this session
(several agent sessions can share one project directory; the mtime scan picks the newest writer).

Then present the command's `[save] …` lines VERBATIM — they are the deliverable. Add at most two
lines of your own:

- The script's part is MECHANICAL and that is the whole design: first-lines, tool identifiers, the
  anchor index. It records nothing about WHY. **Judgement is yours, not the script's** — before
  running the command, write anything decided, agreed, ruled out or still open into today's
  `.playdreams/var/memory/<date>.md` ABOVE the `<!-- precompact:auto` marker, in the words used.
  That region is pinned: every later save preserves it byte for byte and the write budget will drop
  auto bullets before it. A decision recorded there needs no summarising at compaction.
- If a `[memory]` budget warning was printed, name the overflow file.
- The run then prunes overflow records git already holds; present its `[memory] pruned …` /
  `[memory] kept …` lines verbatim too. A `[memory] overflow prune FAILED: …` line (and a non-zero
  exit) means the save landed but the prune did not — say so; nothing was deleted that the audit
  does not name.

Change nothing else. Do not edit the memory files by hand afterwards — the auto region is rewritten
on the next save; anything a human must keep goes ABOVE the auto marker in the daily log.

## The pinned handoff — keep it short and structured (~2k chars)

Only the pinned region is re-injected next session (SessionStart projects it under a hard ceiling —
`_memory-budget.md`), so a sprawling pinned block is self-defeating: it gets truncated, and a
truncated handoff is worse than a tight one. Write the pinned region above the `<!-- precompact:auto`
marker to roughly this shape, aiming for **~2000 characters** — the pinned budget is 2500 (today) /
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
- <files/commands/IDs the next session needs; deep detail is recoverable via
  `node .playdreams/scripts/transcript-search.mjs "<term>"`, so link, don't paste>
```

Prefer terse bullets over prose. Put exact identifiers (paths, gate keys, feature ids) in the
bullets — the anchor index also captures them, but a decision the summary can't re-derive belongs
here. If a section is empty, drop its heading rather than padding it.

## What it does, and what it does not

Writes `.playdreams/var/memory/session-notes.md`, `.playdreams/var/memory/<today>.md` and the typed
"where you left off" note `.playdreams/var/memory/handoff.md` (goal / state / next / waiting /
blockers / where, derived in code; `/save-context-with-prompt` lets you type the fields) through
`boundedWrite`: manual (human-written) content is pinned, the auto region is REPLACED, and the
anchor index is dropped last. Safe to run repeatedly — the auto region is replaced, never appended,
so there are no duplicate entries.

It reads the transcript on disk, so it captures what has happened, never what is about to. The
detail no bounded record can hold stays addressable:
`node .playdreams/scripts/transcript-search.mjs "<term>"`.

## When to run it

**Once, at ~75% context, and ALWAYS before `/clear`.** `/clear` fires no PreCompact hook, so without
this the session's notes and anchors are simply lost. `/compact` does fire it, so a manual run just
before is belt-and-braces rather than necessary.

Running it earlier captures no better material — the record is a REPLACE, so an early run's content
is overwritten by any later one, and the extraction reads the whole transcript tail either way.
Later is therefore weakly better, up to the point of losing the chance. Run it twice only when the
first run's transcript was the wrong one, or after a `/clear` when a genuinely new session's work
should replace the old record.

$ARGUMENTS
