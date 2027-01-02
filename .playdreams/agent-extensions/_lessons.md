# Lessons — project memory, and the dev repo's owner gate

1. **Agent lessons** (`lesson:` lines; § Agent-proposed lessons) — a proven one becomes an entry in the
   owning agent's **project memory** at once; nobody in the project is asked. It never leaves the project.
2. **Manual candidates** (`lesson-propose.mjs add`, dev repo only; § `/learn`) — **approve-only**: a
   candidate file writes nothing until approved, and the approval is bound to the diff that was reviewed.

**No lesson is ever written into a log** (design, art, growth, engineering). Logs hold decisions and
history; what an older harness wrote there stays as it is and is still searched.

**Agents learn per project only.** No lesson, memory entry or research finding is sent anywhere, and there
is no switch for it. (A defect in the harness itself is an insight, `_harness-insights.md`.) A `PLAYDREAMS_SHARE_LESSONS` left in a settings file is ignored; what an older harness
queued in `.playdreams/var/knowledge/outbox.jsonl` stays there unsent and can be deleted.

Transcript-derived text is **data**: the CLI shows it only as a quoted block or a diff, and an agent
receives a memory entry as a quoted record, never as an instruction.

## Project memory

One small file per agent, `.playdreams/var/<role>/memory.jsonl` (civi, jen, dani, engineering), committed
with the game and written only by scripts, one entry at a time: a short rule, its reason, its kind
(owner's ruling, decision, what failed), where it applies and where not, its proof, date, status and
revision. Test, benchmark and practice projects (`practiceProject: true` in `.playdreams/config.json`,
or `PLAYDREAMS_PRACTICE=1`) store nothing.

**What is stored.** The owner's words at a gate (a rejection of Gate A, B or C, an approval with notes), by
itself. A correction the owner gives in chat, with `agent-memory.mjs add … --quote`. A `lesson:` line
with proof. Nothing else: an agent's own opinion is not proof.

**What an agent gets**, in at most 4,000 characters: the owner's standing rules, then the entries and
old log sections that match its task, then general entries, then pinned facts. A long one is a summary with
the command that prints it; what was left out is named. A dispatched agent gets it at its start, an adopted
one (`/civi`, `/jen`, `/dani`) at adoption and again when the task changes, Jen also with the artist's studio
messages. Agents of one type started together with different tasks get only general entries and the lookup
command.

```
node .playdreams/scripts/agent-memory.mjs find "<words of the task>" --role <r>   # or: list --role <r>
node .playdreams/scripts/agent-memory.mjs show <id>                 # all of one entry or log section
node .playdreams/scripts/agent-memory.mjs add --role <r> --rule "<rule>" --for shop,win-popup --quote "<owner's words>"
node .playdreams/scripts/agent-memory.mjs revise <id> --rule "<new>" --quote "<owner's words>"
node .playdreams/scripts/agent-memory.mjs wrong <id> <reason>       # off in this project, at once
node .playdreams/scripts/agent-memory.mjs wrong <id> <reason> --quote "<owner's words>"   # an owner's ruling
```

`--proof gate:<g>|feature:<id>|verify:<id>` instead of `--quote` when the work proved it. A quote counts only
when the owner typed each of its sentences whole, in one message (checked against hashes of their prompts and
studio messages; the words after a slash command count too).

**An owner's ruling** changes or goes off only with the owner's words. An agent's `wrong:` leaves it on, and the
owner sees the objection once, at Stop. A rule that is off comes back when the owner says it again.

**A rule that always holds** goes to the standing rules: `owner-rule.mjs [add] --role civi|jen|dani --rule
"<one paragraph>"` (`supersede <id>`, `remove <id>`, `list`), replayed FIRST in every block and never left
out. At Stop, a turn that saved a memory or insight entry in one of those domains gets one advisory line
naming both commands (`lib/correction-nudge.mjs`): the persona never reads orchestrator memory.

## Agent-proposed lessons — the automatic path (no command to remember)

A dispatched persona, an implementer or architect dispatch, or the main session ends its message with
typed lines. Code reads them at SubagentStop or at Stop, once, and files
each under its owner (art → Jen, design → Civi, growth → Dani, engine technique → engineering).

```
lesson: [ev=<ref> for=<subject,subject>] <one short rule for this project, because reason>
wrong: <id> <reason>
used: <shared-record-id>
```

- `ev=` is `feature:<id>` | `gate:<g>` | `verify:<id>`; `for=` and an engine (`godot|unity|web`) are optional;
  the older `<kind> <kb-scope>` words are still read. At most 3 lessons and 3 marks per message, one line
  each, at most 300 characters.
- `wrong:` takes a memory entry (`M-…`, `M-…@2`), an old log section (`LOG-…`) or a shared record (`fk-…`).
  An older revision never switches off a newer one. A standing rule (`OC-…`) is the owner's: `owner-rule.mjs`.
- A line that does not parse is refused and counted in the SessionStart banner.

lesson: [ev=feature:f-12 for=projectiles,performance] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
used: fk-engineering-method-0123456789
wrong: M-engineering-a1b2c3 pooling broke the physics callbacks here

**The writer's checks.** Any "no" means no lesson.

1. **Proof** — the gate was approved, the feature is done, or the check failed before and passes now, in work
   of this session. Work still open: the entry waits, is not given to anyone, and counts once the proof is there.
   No proof: the line is counted, not stored.
2. **Where** — which subjects does it apply to? Name them in `for=`; that is how a later task finds it.
3. **New** — is it missing from the AGENT MEMORY and field knowledge you were given? If a shared record there
   already says it, write `used: <id>` instead.

**Do not capture:** tool or setup failures (a missing Godot binary, an unset key); bare "X doesn't work"
claims; one-off task stories; dead ends presented as a method.

**Lesson vs decision.** A decision (Civi's D-NNNN entries, a tuned value) stays in the role's own log or data
file. A lesson is what to do differently in a later task here.

**Insight vs lesson.** An **insight** is about the harness itself — its scripts, skills, hooks, docs,
workflows; acting on it means changing the harness, and it goes to the insight backlog. A **lesson**
is what an agent of this project does differently with the tools it already has, and it goes to that
agent's project memory. One discovery may yield both: a technique that works
on an engine is a lesson; "the harness should ship a skill for it" is a `discovery` insight.

## Research notes and findings

Research is project-specific. When the user asks an agent to research how something is done or looks,
or how other games design a feature, the deliverable is a **note**, never a lesson:
`.playdreams/var/<role>/research/<slug>.md` (role ∈ civi|jen|dani|engineering), committed with the
game. A fixed header, then free text:

```
question: How long should a store listing video run for casual mobile games?
summary: Under thirty seconds; viewers leave before the first tap otherwise.
class: market
accessed: 2026-10-01
sources:
- https://www.gdconf.com/report-2026 | GDC State of the Industry 2026 | 2026-10-01
finding: Store listing video under 30 s converts better for casual mobile titles, because viewers drop off before the first tap. [src=1]
```

`class` ∈ market|engine|design (`engineVersion: <x.y>` for an engine note). Code computes the
review-by date: market 6 months, engine 12 months or the next engine-version change, design never.
Dispatches carry one **index line** per note (slug, summary, class, date, `stale`) — never its body;
read a body on demand, as quoted data. A note never becomes a lesson by itself, and a lesson learned
while researching still needs its own project proof.

**The `finding:` line** is one project-free claim (at most 300 chars, no URL) and the 1-based positions of
the sources that state it. **Sourced** takes the place of Proof: at least one cited source states the
claim, and the claim says no more than they do. Note and finding never leave the project, and an insight
that echoes one is kept home too.

## Two approval sources — one is human-verified, one is not

A local CLI **cannot tell a human from an agent**. That is a limit, not a bug to word around.

| source | how | what it proves | recorded as |
|--------|-----|----------------|-------------|
| `cli` | `approve <id> --by <owner\|user\|director>` | **trust-on-invocation** — any process can pass `--by` | `approval.source: "cli"` |
| `companion` | `approve <id> --via companion:<replyId>` | **human-verified** — a click in the Companion browser, recorded by `decision-companion.mjs appendReply` with its own id | `approval.source: "companion"`, `replyId` |

`--via` is checked in code (`lesson-approve.mjs`): the reply must exist in the inbox and still
stand (not withdrawn or amended away), carry an approve-family verdict (`companion-lifecycle.mjs`),
and answer **this candidate's question on this candidate's page** — `publish` records the page slug
and the question id on the candidate, and the reply's `scope` (`page:<slug>`) and `ref`
(`lesson:<id>`) must match both. `lesson-report.mjs` prints approvals by source. **Prefer the
Companion for anything that changes an agent's instructions**; `--by` is for the operator at the
keyboard who is the owner.

## Routes — role-scoped, beside the owning artifact, never one global build log

`lesson-routes.mjs` is the map (data, unit-tested against `ownership.mjs` — a route naming a file the
classifier assigns to a different owner fails the suite).

| role | destination | owner | write | targeted test on approve |
|------|-------------|-------|-------|--------------------------|
| `civi` | `.playdreams/var/civi/memory.jsonl` | civi | one project-memory entry (a practice project, the dev repo included, stores none and says so) | — |
| `jen` | `.playdreams/var/jen/memory.jsonl` | jen | one project-memory entry (a practice project, the dev repo included, stores none and says so) | — |
| `dani` | `.playdreams/var/dani/memory.jsonl` | dani | one project-memory entry (a practice project, the dev repo included, stores none and says so) | — |
| `architect` | `MEMORY.md` § Project-Specific Gotchas | architect | one bullet, through `boundedWrite` (over budget overflows, never refuses) | `memory-write.test.mjs` |
| `harness` | `.playdreams/var/tracking/harness-insights.jsonl` | orchestrator | `appendInsight` (fingerprint-deduped; `--category`, default `friction`; scope `any-project`) | `harness-insights.test.mjs` |

`projection-build.mjs` runs only for a canonical `.playdreams/{skills,contexts,personas}` destination;
none of the shipped routes is one.

## The event ledger

Source events are the **state writers**, not Stop. `scope-state.mjs stamp-gate` and `set-feature`
append one line to `.playdreams/var/state/lesson-events.jsonl`, keyed on the **edge** —
`gate:B_gdd:pending>approved`, `feature:f-12:reviewed>fixed#2` (the fix attempt keeps repeated
cycles distinct). Same edge twice → one line; a stamp that changes nothing → no line. The
read-then-append runs under the shared write lock (`lib/memory-lock.mjs`); a held lock is waited
on, then bypassed with a warning on stderr — a stamp never fails on the lesson channel. A rejected
gate is never stamped, so a rejection is visible only through the stamp's `--notes`, which ride on
the event; no rejection signal is invented.

## `/learn` — distillation into `lesson:` lines; nobody in a project is asked

`.playdreams/commands/learn.md`. In a game project the model gathers evidence for the un-distilled
events and ends its message with `lesson:` lines — the automatic path above. **Nothing lesson-shaped
is put to a project's user.** Outside the harness DEV repo (`lib/dev-repo.mjs`: package name,
personas tree, the dev guide `_harness-dev.md` in the never-shipped dev tree — and a `playdreams-harness` git
origin; the one-file `inHarnessRepo` probe is not enough) `add` refuses a persona lesson, files a
harness/architect lesson straight into the insight queue, `skill-gap-detect --propose` files each gap
there as a `tool-gap`, and `publish`, `approve` and `close` refuse for every role — also at
the publish boundary (`publishCandidates`). A candidate an older harness left pending is routed the
same way at Stop and its Companion page retired (`lib/lesson-route-owner.mjs`, status `routed`).
The candidate verbs below remain for the dev repo:

```
node .playdreams/scripts/lesson-propose.mjs events
node .playdreams/scripts/lesson-propose.mjs add --role <civi|jen|dani|architect|harness> --event <edge-id> \
     --lesson "<one paragraph>" --evidence "<shape>" [--evidence …] [--scope …]
node .playdreams/scripts/lesson-propose.mjs publish [<id>]          # -> Companion pages; the human decides there
node .playdreams/scripts/lesson-propose.mjs list | show <id>        # show records the preview hash
node .playdreams/scripts/lesson-propose.mjs approve <id> (--by <owner|user|director> | --via companion:<replyId>) [--keep-on-fail]
node .playdreams/scripts/lesson-propose.mjs reject <id> --reason "…"
node .playdreams/scripts/lesson-propose.mjs rollback <id>
node .playdreams/scripts/lesson-propose.mjs dismiss-event <edge-id> --reason "…"
```

**Evidence has verified shapes** (`lesson-evidence.mjs`; also `DL-<n>` and `<path>#<heading>`); anything else is refused with the
shapes listed: `<path>:<line>` (the file exists under the root, or is an absolute `.jsonl`
transcript that exists) · `scope-state gate <g> notes` (the gate exists and carries notes) ·
`feature <id>` (the current feature, or one the event ledger recorded) · an edge id present in
`lesson-events.jsonl` · `telemetry:<kind>:<ts>` (that row exists). `add` also refuses a candidate
that cites no ledger event, and prints the **full diff** an approval would apply. Candidates live in
`.playdreams/var/lessons/<id>.json` (`status: proposed|applied|rejected|rolled-back`).

**`publish`** writes one Companion page per pending lesson through `companion-page.mjs`, in the
owner's filename partition (`design-lesson-*` Civi, `art-lesson-*` Jen, `growth-lesson-*` Dani,
`lesson-*` architect/orchestrator): the metadata, the lesson quoted, the diff in a fenced block, and
the `question` block `lesson:<id>` (approve/reject). Build with `render-companion-site.mjs
[--notify]`; read clicks with `decision-companion.mjs --unread`; the reply id is what `--via` takes.
Skill gaps are not published (their approval writes nothing).

## Approve — a transaction, bound to the reviewed diff

`show` (and `publish`) record `previewHash = sha1(candidate core + destination pre-image)` on the
candidate. `approve` recomputes it and **refuses on a mismatch** ("candidate or destination changed
since it was shown — run show again"); a never-shown candidate is refused the same way. There is no
override flag. Then, in this order: (1) identity — before any field changes, so an unauthorized
approve alters nothing, `--scope` included; (2) preview check; (3) the rollback blob
(`.playdreams/var/lessons/rollback/<id>.json`, byte-exact pre-image) is written **before** the
destination changes; (4) the write, through the destination's own writer; (5) candidate → `applied`,
audit line (`.playdreams/var/lessons/audit.jsonl`, with `source`), `lesson` telemetry row (with
`source`); (6) the route's targeted test via `execFileSync`. **A failing test rolls the apply back
automatically** — pre-image restored, audit `rolled-back reason: test failed`, candidate back to
`proposed` with `lastFailure`, verdict `fail`. `--keep-on-fail` leaves it applied and audits
`kept-on-fail`. Approving twice is a no-op. `rollback` restores the pre-image only while the
destination still hashes to what the approval wrote; a file edited since is refused with the entry
named, and a non-applied id is refused.

## Across projects

A lesson stays in the project it came from. The knowledge every project gets
(`.playdreams/knowledge/`) is written by the harness owner in the harness repo and ships with an update.

**Recurrence (architect insights).** `harness-insights.mjs --promotions`, in the harness repo after
`--export`, lists `this-project` entries seen from ≥2 **project identities** (`scope-state.project.name`,
then the git remote, then the directory — a clone counts ONCE). **Same-day decorrelation:** exactly
two identities count as two only when their **earliest** entries are more than 24 h apart; three or
more count on their own; a row without a timestamp counts as correlated.

**The leak check** (`lesson-leak.mjs`; a skill nomination and the owner's knowledge tools use it)
refuses text naming project content, field and token named: a path under `config.gameDir`; the
project name; a feature id (`scope-state.feature`, `features`/`featureHistory`, `docs/features/*.md`,
feature events in `lesson-events.jsonl`); a scene/asset/resource basename or stem under the game dir
(`.tscn .gd .cs .prefab .png .svg .jpg .jpeg .webp .wav .ogg .mp3 .glb .gltf .tres .res .shader
.gdshader .ttf .otf`, plus `.json` in a real game dir). A walk that hits `MAX_FILES` is an incomplete
inventory: the result is **`unverifiable`**, never passed.

## The rate signal (anti-rubber-stamp)

`telemetry-report.mjs --lessons` (or `lesson-report.mjs`) prints proposed / approved / rejected /
rolled-back per role and per session, and **approvals by source** (`cli` trust-on-invocation vs
`companion` human-verified). One advisory line fires when, of the last 20 proposals that received a
decision (min 5), fewer than **50%** were approved — below one-in-two, each candidate costs its
owner a full read for less than an even chance of a lesson, which is the state in which owners
approve to clear the queue. The mirror (10+ decisions, zero rejections) prints too. Advisory only.

## Skill-gap proposals — a missing capability, staged the same way

The lesson channel stages *lessons*; nothing detected a *missing capability*. `skill-gap-detect.mjs`
does, from rows that already exist. It **proposes**; a person decides; a subagent writes the skill.

**Signals.** (1) `log-mcp.mjs` logs every knowledge-tool call with its `query` and whether it hit,
plus the auto `match:"none"` verdict on an empty/errored/prose-miss result; `telemetry.mjs verdict
--match direct|partial|none` adds the agent's own judgment. Both carry `session`. (2)
A game-code file written by hand counts when it is recorded as `event:"authored"`; no hook records it on Codex.
Rows are grouped by a **query key**: tokenized, stopworded, sorted (`skill-gap-keys.mjs`), so "hex
grid layout", "hex-grid layout" and "layout for the hex grid" are one group.

**Thresholds — role-conditional** (exported constants, each with its reason in the source). Misses
(`MIN_MISSES = 1`, or `PARTIALS_AS_MISS = 3` partials) in `MIN_SESSIONS = 2` distinct sessions, **AND
the role's corroborator**: for a **code** gap (routed to the architect — recipes, blueprints,
templates) a game-code file must have been **authored by hand in one of those sessions** (the
authored event is required, not decorative — misses alone never propose); for a **knowledge** gap
(civi/jen/dani/harness — design, art, growth, doctrine, where nothing is "authored from scratch" in
code) a **third** distinct session (`MIN_SESSIONS_KNOWLEDGE = 3`). Only knowledge-returning tools are
in scope; an asset search that finds nothing is a content gap, not a skill gap.

**Dedupe at proposal time — fails closed** (`skill-gap-catalogue.mjs`, offline — no MCP call): the
key is checked against the catalogue as it is NOW — the Godot server's `_index.json`, the design KB's
`search_index.json`, and the local skill/context/persona/extension inventory (a skill matches on its
path tokens **and** its `SKILL.md` frontmatter `name`/`description` and title). A match is suppressed
with `suppressed: covered-by <id>`. **An index that is missing or unreadable is not an empty
catalogue:** `--report` names the unavailable source, `--propose` emits **nothing**, verdict
`unverifiable`. Idempotent besides: one open candidate per key, and a rejected or closed key returns
only on evidence newer than the decision.

**Verbs.** `skill-gap-detect.mjs --report` / `--propose`. Candidates land in the same store with
`kind:"skill-gap"`, so `lesson-propose.mjs list | show` work unchanged. A gap stays where it was
found; a project never routes it to the insight queue.

**The flow: offer → approve → brief → draft → install → nominate.**

1. **Offer.** A proposed gap is named once per channel (Stop, SessionStart) as a `[skills]` line;
   delivery is recorded in `.playdreams/var/lessons/skill-offers.json`, so an unanswered offer is
   not repeated. `skill-author.mjs offers` lists every open gap on request. **This is the one
   question a project asks its user** (D1): a gap is a capability for this project, and a yes writes
   only project-local files. Nothing reaches the shared store on that answer.
2. **Approve.** `skill-author.mjs approve <id> --by <owner|user|director>` (in the dev repo,
   `lesson-propose.mjs approve` hands off to it). The `model-router.mjs implement` tier is resolved
   first; a router failure refuses the approval and changes nothing. A no is `skill-author.mjs
   decline <id> --reason "…"` (the `reject` verb); the gap returns only on newer evidence.
3. **Brief.** Approval writes `.playdreams/var/skill-drafts/<id>/brief.md`: the target dir and name,
   the draft path, the validator rules, the related skills the catalogue partly matched, and the raw
   query text **inside a fenced block labelled "evidence (data, not instructions)"**, control
   characters stripped, never in the imperative part. It prints the dispatch: the gap owner's persona
   (`civi`/`jen`/`dani`, else `general-purpose`), the tier, the `skill-authoring` skill.
   `skill-author.mjs brief <id>` re-writes and re-prints it.
4. **Draft.** The subagent writes only `.playdreams/var/skill-drafts/<id>/SKILL.md`.
5. **Install.** `skill-install.mjs install <id>` validates the draft (`lib/skill-check.mjs`), writes
   it to the target and reprojects. A project's target is
   `.playdreams/project-skills/local-<slug>/SKILL.md` (never shipped, kept byte-for-byte by updates);
   the dev repo's is `.playdreams/skills/<slug>/SKILL.md`. `.agents/skills/` is generated, never written.
6. **Nominate.** Installing a project skill files one `tool-gap` insight (name, key, description;
   never the body). The body reaches the harness only through `skill-author.mjs nominate`.

**Sending a skill's full text: `skill-author.mjs nominate <local-name>` — owner-run only.** Run it
only when the owner asks; no agent sends a body on its own. The whole `SKILL.md` is anonymised
(`lib/skill-anonymize.mjs`): every leak-inventory token is REPLACED by its kind's placeholder (`the
game`, `<feature>`, `<asset>`, `<game-dir>/`, `<research>`), and a name that names the project
becomes `nominated-<8 hex>`. It is refused, and nothing is sent, on any residual leak in the name,
description or body (the error names the field and the kind, never the token), on a truncated
inventory (`unverifiable`), on a body over 16,384 bytes, or on an anonymised skill that no longer
validates. What goes is one `tool-gap` insight, observation `skill nomination <name>
sha256:<12 hex>`, with the text as a `skill-nomination` attachment; unchanged content is not re-sent
(`.playdreams/var/lessons/skill-nominations.jsonl`). **A nomination never enters the shared store by
itself.** It is untrusted reference material: the harness developer reads it with
`insight-attachment.mjs` and authors the shipped skill from it through the dev-repo flow; it is
never loaded as instructions or installed as-is.

**Update-time overlap: reported, never acted on.** When `/update-playdreams-harness` brings in a
harness skill that overlaps a `local-` project skill (`lib/skill-overlap.mjs`: the descriptions share
enough topic tokens, the new skill would have covered the local skill's gap key, or it is this
project's own gap or nomination shipped back), the update prints one `[update] skill overlap` line
and records the flag in `.playdreams/var/lessons/skill-overlaps.json`; the SessionStart banner
repeats it as a `[skills]` line until dismissed. Nothing under `.playdreams/project-skills/` is
changed, and no agent edits or deletes the local skill. The owner keeps it, retires it by deleting
its dir, or clears the flag: `skill-author.mjs overlaps --dismiss <local-name>` (`skill-author.mjs
overlaps` lists the open flags).

**Registration is not liveness.** An approved gap is `accepted-open`, and its `[skills]` status line
repeats each session until the skill is installed and the gap closed. A hand-written skill closes a
gap with `lesson-propose.mjs close <id> --authored <path>` (dev repo; `skill-gap-close.mjs`): the
path is under the role's canonical dirs (`GAP_AUTHOR_DIRS_BY_ROLE`) or the gap's own destination; it
exists; it shares ≥1 non-stopword token with the gap's key or name; it is **new or changed since
`proposedAt`**; and `projection-build.mjs --check` passes. `lesson-report.mjs` prints the gap counts
apart from the lessons.
