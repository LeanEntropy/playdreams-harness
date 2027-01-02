---
description: Save where this session stands, like /save-context, THEN emit a copy-paste prompt for a fresh session. Safe to repeat.
---
You are the orchestrator. Do TWO things, in order: (1) save this session's state;
(2) author a ready-to-paste resume prompt for the next session.

## 1. Save

Follow `/save-context`: the daily note, then the note of `handoff-note.mjs`.

## 2. Emit the resume prompt (YOU author it — no script does)

A harness script never calls a model, so the resume prompt is authored HERE, by you, from your live
context. After the save prints, output a single fenced ```text code block — nothing inside it but the
prompt, so the user can copy the whole block and paste it into a fresh session.

Keep it tight and paste-ready — a re-entry brief, NOT a state dump. It captures, in this order:

1. The active track(s), each with a one-line status.
2. The immediate next step (the very next concrete action).
3. The key file paths in play — plans, docs, dirs, gate/feature ids — as literal absolute paths.
4. Any pending decision awaiting the user (what is blocked on their call).
5. One line noting that today's note in `.playdreams/var/memory/` and the handoff note are read at the
   start of the session.

Shape it roughly like this (fill from real context; drop any line that is empty):

```text
Resuming work on <project> in a new session. Context was saved via /save-context-with-prompt.

Active track(s):
- <track> — <one-line status>

Next step: <the single next concrete action>

Key paths:
- <absolute path> — <what it is>

Pending your call: <the decision blocked on the user, or "none">

The daily note and the handoff note are read at the start of the session.
```

Do not pad it, do not narrate every step you took, and do not restate the save output inside the
block. The prompt is a launch pad for the next session, not a transcript.

## When to run it

**Once, before you start a new session.** What you did not write down is lost.

Follow what the user wrote after the name, if anything.
