---
description: Turn what this session showed into proven entries in the agents' project memory (nobody in the project is asked). Doctrine `_lessons.md`.
---
You are the orchestrator. Turn what this session showed into memory entries, through scripts only, never
by writing a log or a memory file, and **never by asking the user**. Read
`.playdreams/agent-extensions/_lessons.md` first.

1. `node .playdreams/scripts/lesson-propose.mjs events` — the pending edges (gate stamps, feature
   steps) and the dispatch edges staging recorded. A project that never stamps gates or sets
   features has few or none: continue anyway — step 2's evidence (corrections, decisions, verify
   records) is the source, and `ev=verify:<id>` proves against the verify record's top-level feature.
2. Gather evidence per event: this session's corrections and decisions (what the user changed or
   refused; the gate `notes`); `.playdreams/var/memory/session-notes.md` and today's log;
   `.playdreams/var/state/feature-verify.json` for a feature edge; insights logged this session
   (`harness-insights.mjs --report`). Earlier conversations cannot be searched on Codex.
3. **The owner's corrections first.** Each one an agent should know next time:
   `node .playdreams/scripts/agent-memory.mjs add --role <civi|jen|dani|engineering> --rule "<rule>" --for
   <subject,subject> --quote "<the owner's own sentence>"`. Gate rejections and approval notes are already stored.
   Then, for each point the work proved, end your final message with ONE line, at most 3 per message, at most
   300 characters: `lesson: [ev=<ref> for=<subject,subject>] <rule, because reason>` (`ev=`
   feature:<id>|gate:<g>|verify:<id>; without proof it is not stored). Code files it in the owning agent's
   project memory at Stop (art → Jen, design → Civi, growth → Dani, tools/code → engineering). A decision
   belongs in the owning agent's own log. A harness defect is an insight:
   `node .playdreams/scripts/harness-insights.mjs <category> "<obs>"`. An event that taught nothing:
   `lesson-propose.mjs dismiss-event <edge-id> --reason "…"`.
4. A child agent's `lesson:` lines are kept when it ends. There is nothing to run for them.

5. The OTHER kind of learning — a capability the harness did not have:
   `node .playdreams/scripts/skill-gap-detect.mjs --report` (deterministic; it reads the telemetry
   rows and suppresses anything a live recipe/skill already covers; an unreadable catalogue index
   makes it unverifiable and it proposes nothing). If it would propose something, run it again with
   `--propose`: each gap stays in this project and is offered once as a `[skills]` line. A yes
   (`skill-author.mjs approve <id> --by user`) writes a brief and prints the dispatch that drafts it
   as a project skill under `.playdreams/project-skills/local-<slug>/` (in the harness dev repo, a
   shipped skill under `.playdreams/skills/<slug>/`). A no is `skill-author.mjs decline <id>
   --reason "…"`. Never author the skill inside this command.

End with `node .playdreams/scripts/agent-memory.mjs list --role <r>` for each role you wrote to.

Follow what the user wrote after the name, if anything.
