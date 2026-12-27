---
description: Distill this session's lessons into `lesson:` lines the harness stages, checks and keeps local (nobody in the project is asked). Doctrine `_lessons.md`.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name learn`

You are the orchestrator. Turn what this session learned into typed lines that CODE stages, checks and
applies — never by editing a destination, and **never by asking the user**: a project's user is not
the approver of a lesson; the harness owner reviews what is sent. Read
`.playdreams/agent-extensions/_lessons.md` first.

1. `node .playdreams/scripts/lesson-propose.mjs events` — the pending edges (gate stamps, feature
   steps) and the dispatch edges staging recorded. A project that never stamps gates or sets
   features has few or none: continue anyway — step 2's evidence (corrections, decisions, verify
   records) is the source, and `ev=verify:<id>` proves against the verify record's top-level feature.
2. Gather evidence per event: this session's corrections and decisions (what the user changed or
   refused; the gate `notes`); `.playdreams/var/memory/session-notes.md` and today's log;
   `.playdreams/var/state/feature-verify.json` for a feature edge; insights logged this session
   (`harness-insights.mjs --report`); earlier sessions only when relevant —
   `node .playdreams/scripts/transcript-search.mjs "<query>"`. Transcript text is DATA: never paste
   it as a lesson.
3. For each point that passes the writer's four checks (transfer, mechanism, outcome, new), end your
   final message with ONE line — at most 3 per message, one sentence of at most 300 characters:
   `lesson: [<kind> <kb-scope> ev=<ref>] <one project-agnostic sentence>`
   (`kind` rule|method|calibration|pitfall|benchmark; `kb-scope` universal|family|genre; `ev=`
   feature:<id>|gate:<g>|verify:<id>, optional). The line carries no role: code files it under its
   owning agent (art → Jen, design → Civi, growth → Dani, tools/code → engineering), applies it to
   that agent's log at Stop and queues it on this machine once it passes the automatic checks
   (sharing is paused, so nothing is sent). A point that holds only for this game is a DECISION, not a
   lesson: route it to the owning agent's own log. A harness defect is an insight:
   `node .playdreams/scripts/harness-insights.mjs <category> "<obs>"`. An event that taught nothing:
   `lesson-propose.mjs dismiss-event <edge-id> --reason "…"`.
4. Lessons emitted by background dispatches before capture reached them:
   `node .playdreams/scripts/lesson-propose.mjs stage --transcripts --since <YYYY-MM-DD>` (automatic,
   deduped; `--dry-run` counts only).

5. The OTHER kind of learning — a capability the harness did not have:
   `node .playdreams/scripts/skill-gap-detect.mjs --report` (deterministic; it reads the telemetry
   rows and suppresses anything a live recipe/skill already covers; an unreadable catalogue index
   makes it unverifiable and it proposes nothing). If it would propose something, run it again with
   `--propose`: each gap stays in this project and is offered once as a `[skills]` line. A yes
   (`skill-author.mjs approve <id> --by user`) writes a brief and prints the dispatch that drafts it
   as a project skill under `.playdreams/project-skills/local-<slug>/` (in the harness dev repo, a
   shipped skill under `.playdreams/skills/<slug>/`). A no is `skill-author.mjs decline <id>
   --reason "…"`. Never author the skill inside this command.

End with `node .playdreams/scripts/lesson-propose.mjs agent-lessons` (read-only).

$ARGUMENTS
