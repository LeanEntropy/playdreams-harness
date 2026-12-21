---
description: Save context (session notes, daily log, anchor index) like /save-context, THEN emit a copy-paste resume prompt for a fresh session after /clear. Idempotent.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name save-context-with-prompt`

You are the orchestrator. Do TWO things, in order: (1) preserve this session's state through the
harness's own path — identical to `/save-context`; (2) author a ready-to-paste resume prompt for the
next session.

## 1. Save (mechanical — reuse `/save-context` exactly)

Run exactly this, from the project root:

```
node .playdreams/hooks/precompact-save.mjs --manual
```

Add `--transcript <absolute path>` only if the report names a transcript that is not this session
(several agent sessions can share one project directory; the mtime scan picks the newest writer).

Then present the command's `[save] …` lines VERBATIM — they are the deliverable. Same two rules as
`/save-context` apply:

- The script's part is MECHANICAL and that is the whole design: first-lines, tool identifiers, the
  anchor index. It records nothing about WHY. **Judgement is yours, not the script's** — before
  running the command, write anything decided, agreed, ruled out or still open into today's
  `.playdreams/var/memory/<date>.md` ABOVE the `<!-- precompact:auto` marker, in the words used.
  That region is pinned: every later save preserves it byte for byte and the write budget will drop
  auto bullets before it.
- If a `[memory]` budget warning was printed, name the overflow file.

Change nothing else. Do not edit the memory files by hand afterwards — the auto region is rewritten
on the next save; anything a human must keep goes ABOVE the auto marker in the daily log.

Write the pinned handoff region (above the `<!-- precompact:auto` marker) to the same shape
`/save-context` prescribes — terse, structured, ~2000 chars, sections `## Handoff — <date>` /
`### Decisions` / `### Current state` / `### Next actions` / `### Risks` / `### Pointers`; drop any
empty heading; put exact identifiers in the bullets; link to
`node .playdreams/scripts/transcript-search.mjs "<term>"` rather than pasting deep detail.

Then type the **"where you left off" note** — the short handoff SessionStart prints first. The save
already derived it from the transcript, git and the ledger; overwrite the fields only you can state,
one short line each, and omit any you have nothing for:

```
node .playdreams/scripts/handoff-note.mjs set --goal "…" --state "…" --next "…" --waiting "…" --blockers "…" --where "…"
```

Your `goal` holds for the rest of this session; the other fields hold until the user asks something
new, then the hook re-derives them.

## 2. Emit the resume prompt (YOU author it — no script does)

A harness script never calls a model, so the resume prompt is authored HERE, by you, from your live
context. After the save prints, output a single fenced ```text code block — nothing inside it but the
prompt, so the user can copy the whole block and paste it into a fresh session after `/clear`.

Keep it tight and paste-ready — a re-entry brief, NOT a state dump. It captures, in this order:

1. The active track(s), each with a one-line status.
2. The immediate next step (the very next concrete action).
3. The key file paths in play — plans, docs, dirs, gate/feature ids — as literal absolute paths.
4. Any pending decision awaiting the user (what is blocked on their call).
5. One line pointing at `node .playdreams/scripts/transcript-search.mjs "<term>"` for any dropped
   detail, and one line noting the saved memory files (`.playdreams/var/memory/session-notes.md`,
   today's daily log) reload automatically at SessionStart.

Shape it roughly like this (fill from real context; drop any line that is empty):

```text
Resuming work on <project> after /clear. Context was saved via /save-context-with-prompt.

Active track(s):
- <track> — <one-line status>

Next step: <the single next concrete action>

Key paths:
- <absolute path> — <what it is>

Pending your call: <the decision blocked on the user, or "none">

Dropped detail is recoverable: node .playdreams/scripts/transcript-search.mjs "<term>"
Saved memory (session-notes.md + today's daily log) reloads automatically at SessionStart.
```

Do not pad it, do not narrate every step you took, and do not restate the save output inside the
block. The prompt is a launch pad for the next session, not a transcript.

## What it does, and what it does not

Same save semantics as `/save-context`: writes `.playdreams/var/memory/session-notes.md` and
`.playdreams/var/memory/<today>.md` through `boundedWrite` (manual content pinned, auto region
REPLACED, anchor index dropped last); safe to run repeatedly. It reads the transcript on disk, so it
captures what has happened, never what is about to; deeper detail stays addressable via
`node .playdreams/scripts/transcript-search.mjs "<term>"`.

The resume prompt is the one addition over `/save-context`, and it is authored by you in-session —
no script generates that text.

## When to run it

**Once, at ~75% context, and ALWAYS before `/clear`.** Prefer this over `/save-context` precisely
when you are about to `/clear` and want a paste-ready re-entry prompt in hand. `/clear` fires no
PreCompact hook, so without a save the session's notes and anchors are lost.

$ARGUMENTS
