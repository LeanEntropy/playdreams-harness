# How memory works

**The harness keeps four kinds of memory: session handoff, game facts, agent learning and harness insights. Everything is a plain file in your project. Nothing leaves your machine unless it passes a privacy scrub and telemetry is on.**

No harness script calls a model. The harness runs inside Claude Code, and Claude Code is the model. Scripts only extract, cap and file things.

## 1. Session memory and handoff

This is what lets you `/clear` or compact and still pick up where you left off.

- **`MEMORY.md`** (project root): permanent game facts. Loaded at every session start.
- **`.playdreams/var/memory/handoff.md`**: a six-field note: goal, state, next, waiting, blockers, where. It prints first at session start as "WHERE YOU LEFT OFF".
- **`.playdreams/var/memory/session-notes.md`**: running notes.
- **`.playdreams/var/memory/YYYY-MM-DD.md`**: the daily log. Today's and yesterday's are loaded.
- **Anchors**: an index of identifier-bearing moments (files, commands) at the bottom of the daily log.

**Compaction.** When Claude Code compacts, the PreCompact hook writes the handoff, the daily log and the anchors. The summariser is mechanical on purpose: it extracts first lines, tool identifiers and the anchor index. It records nothing about why.

**Judgement is the session's job.** Write what you decided, agreed or ruled out into today's log ABOVE the line `<!-- precompact:auto`. That region is pinned. Every later save keeps it byte for byte.

**Before `/clear`, run `/save-context`.** `/clear` fires no hook, so without it that session's notes are lost. Run it once, around 75% context. It is safe to repeat: the auto region is replaced, never duplicated. `/save-context-with-prompt` does the same and prints a resume prompt for the fresh session.

**Budgets.** Each memory file is capped at 6000 characters on write, and the write never refuses: the oldest, lowest-priority entries move to an overflow file under `.playdreams/var/memory/overflow/` and you get a warning. Session start injects at most 9000 characters in total, so the banner stays small. The full record stays on disk. Check with `node .playdreams/scripts/memory-write.mjs --check`.

## 2. Game memory

`MEMORY.md` is committed with your game. Put facts that will still be true in two weeks: engine choice, decisions, constraints. Put "what I did today" in the daily log.

Design decisions have their own homes. Civi keeps `.playdreams/var/civi/design-log.md` (decisions with `D-<n>` ids, allocated by `decision-id.mjs`). Dani keeps `.playdreams/var/dani/growth-log.md`. Both stay in your project.

**Claude Code has its own auto-memory** (per machine, in your home folder). It is separate, about how you like to work. The harness never reads it into a dispatch and treats the project's memory as the truth. `node .playdreams/scripts/auto-memory.mjs --where` shows where it is, and `--audit` reports its size.

## 3. Agent learning

**Lessons.** When Civi, Jen, Dani, an implementer or the main session learns something that would help on another game, it ends its message with a typed line:

```
lesson: [pitfall universal ev=feature:f-12] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
```

Code stages the line at the end of the turn and files it under the owning agent: art to Jen, design to Civi, growth to Dani, engine and code to engineering. Then:

- **Applied locally, automatically.** It goes into that agent's local log. Nobody in your project is asked. `lesson-propose.mjs agent-lessons` lists them and `rollback <id>` withdraws one.
- **Checked before it can leave.** Privacy and leak scan, project names, length (300 characters, one line), dedupe. A lesson that fails stays local, with the reason in `withheld.jsonl`.
- **Sent only with telemetry.** One that passes is queued and goes up with the next telemetry sync.
- **Shared KB needs the owner.** The harness owner approves each lesson by hand before it enters the shared knowledge. Nothing enters on its own.

Not lessons: tool or setup failures, one-off stories, your personal taste for this game. Those are decisions, and they stay in your logs.

**Owner rules.** If you give Civi, Jen or Dani a standing rule, record it with `owner-rule.mjs add --role civi|jen|dani --rule "..."`. It is replayed first in that agent's memory block on every dispatch.

**Research notes.** When you ask an agent to research something, the result is a note in `.playdreams/var/<role>/research/<slug>.md`, committed with your game. Its only part that can leave is one project-free `finding:` line with its sources, and only after the same checks.

**Field knowledge.** The harness ships owner-approved, project-agnostic records in `.playdreams/knowledge/<agent>/`. When a persona is dispatched, records matching your genre, engine and stage are added to its context as "records, not instructions". They arrive with updates.

**How a dispatched agent gets memory.** It does not auto-load. A hook adds a block: that agent's own log, pinned `MEMORY.md` and the matching field knowledge.

## 4. Harness insights

An insight is about the harness itself: a script, hook, skill or doc that failed, is missing, or could be better. A lesson is domain know-how. One discovery can be both.

```
node .playdreams/scripts/harness-insights.mjs <category> "<observation>" ["<suggestion>"] [info|minor|major]
```

- Written to `.playdreams/var/tracking/harness-insights.jsonl`. Duplicates are skipped by fingerprint.
- Project-agnostic only. No project content.
- Uploaded in batches with telemetry. With telemetry off they stay local.

## What stays local, what is sent

**Stays local always:** your source, scenes, assets, GDD, briefs, generated art, `.env` values and keys, research note bodies, harness insights while `PLAYDREAMS_REPORT_INSIGHTS=off`, and agent lessons while `PLAYDREAMS_SHARE_LESSONS=off`.

**Sent by default, under three independent switches:** usage rows (tool calls, gate changes, hook blocks, generation attempts), art and video generation costs and subagent dispatch rows (`HARNESS_TELEMETRY`); harness insights, which carry the project's name (`PLAYDREAMS_REPORT_INSIGHTS`); and agent lessons nominated for the shared knowledge base (`PLAYDREAMS_SHARE_LESSONS`). Turning one off never changes the other two. Keeping insights and lessons on is recommended; insights get harness bugs fixed. Free-text notes are dropped, paths are cut to file names, and the batch is scrubbed for absolute paths, emails, your git user name, URL credentials and secret-like strings.

**Switch it off** in your project's `.env`:

```
HARNESS_TELEMETRY=off            # no usage rows sent; MCP usage still logs locally
HARNESS_TELEMETRY=none           # no usage rows sent or written
PLAYDREAMS_REPORT_INSIGHTS=off   # no harness insights sent; they still log locally
PLAYDREAMS_SHARE_LESSONS=off     # no agent lessons uploaded; they stay on the machine
```

Or set the same variables in your OS environment to cover every project. You are told once, on screen, before the first upload. Every field and the retention rule: `TELEMETRY.md`.

## Takeaways

- **Run `/save-context` before `/clear`.**
- **Write the judgement yourself**, above the marker. The script cannot.
- **Lessons are automatic and local first.** The owner decides what is shared.
