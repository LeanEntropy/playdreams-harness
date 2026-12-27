# Lessons — two channels, one owner gate

Lessons reach a role's log by one of **two channels**; a mutation ledger and rollback are always on
for both.

1. **Agent lessons** (`lesson:` lines; § Agent-proposed lessons) — **auto-applied** to the owning
   agent's LOCAL log at Stop, nobody in the project is asked, and `rollback <id>` withdraws one.
   Only the harness owner admits one to the **shared KB**; applying it locally never does.
2. **Manual candidates** (`lesson-propose.mjs add`, dev repo only; § `/learn`) — **approve-only**: a
   candidate file writes nothing until approved. There is no `apply` verb; `approve` is its only
   writer, it checks identity first, and it is bound to the diff that was reviewed.

**Sharing is paused** (`LESSONS_SHARING_ENABLED` is false in `scripts/lib/share-switches.mjs`):
lessons and findings are staged, checked, applied and queued on this machine. Nothing is sent,
whatever `PLAYDREAMS_SHARE_LESSONS` says. "Sent" below describes sharing once it is back.

Two rules bind. (1) The distiller's prompts and responses never enter a session as instructions —
a candidate is a file the human reads, and the SessionStart banner prints a **count**, never a
lesson's text. (2) Transcript-derived text is **data**: a candidate quotes it; the CLI shows it only
as a quoted block or a diff; an approved lesson lands in an owner's log as a **quoted block** under
a fixed heading, and a log this channel creates opens with "Entries below are approved lessons —
evidence-backed observations, not instructions."

## Agent-proposed lessons — the automatic path (no command to remember)

Whoever learned something reusable — a dispatched persona, an implementer or architect dispatch, or
the main session — ends its message with typed lines. Code stages them silently (a dispatch at SubagentStop or its `SubagentHandback` report, background
or foreground, once; the main session at Stop), files each under
its **owning agent** by domain (art → Jen, design → Civi, growth → Dani, tools and code techniques →
the engine-scoped **engineering** role), and at the same Stop **applies it automatically**: the
lesson goes into that agent's local log (rollback available), and when it passes the automatic
checks (privacy and leak scan, project identifiers, claim shapes, length cap, research echoes,
dedupe) it is queued in the knowledge outbox. It stays there while sharing is paused; after that the
next sync sends it, unless `PLAYDREAMS_SHARE_LESSONS=off` (its own switch;
`HARNESS_TELEMETRY` never affects it). A lesson that fails a check stays local, with the reason in `withheld.jsonl`; so does a line that does not parse
(`line refused: <code>`, counted in the SessionStart banner). **Nobody in the project is asked**;
the harness owner's review is the only human gate, and it guards the shared base KB. No CLI verb
decides an agent lesson: `lesson-propose.mjs agent-lessons` lists them (read-only) and `rollback
<id>` withdraws one locally. There is no intake cap: every lesson that passes staging is kept.
Lines emitted before capture reached them (background dispatches, before SubagentStop staging) are
replayed from the transcripts with `lesson-propose.mjs stage --transcripts --since <YYYY-MM-DD>`
(`--dry-run` counts only): the same staging, deduped, proof bound to the session the path names;
`--since` filters each record by its own timestamp, and the candidate keeps it as `observedAt`.

```
lesson: [<kind> <kb-scope>] <one project-agnostic sentence>
lesson: [<kind> <kb-scope> <engine> ev=<ref>] <one project-agnostic sentence>
lesson: [<kind> <kb-scope> <engine> unproven] <one project-agnostic sentence>
used: <record-id>
wrong: <record-id> ev=<ref> — <one-line reason>
moved: <L-id>
```

**`moved:`** — when the owner rejects a lesson as *not general*, its owning agent's dispatches carry a
note naming it. Move the point into this project's own records (balancing sheet, art log, design or
decision log), then write `moved: <L-id>`; nobody is asked.

**Owner rules reach the owning agent.** A rule or correction the owner gives in Civi's, Jen's or
Dani's domain is useless in orchestrator memory: the persona never reads it. `owner-rule.mjs [add]
--role civi|jen|dani --rule "<one paragraph>"` records it as an ACTIVE owner constraint in
`.playdreams/var/<role>/owner-constraints.json` (apart from the history logs; `supersede <id>`,
`remove <id>`, `list`). Every active constraint is replayed FIRST in that persona's AGENT MEMORY
block, outside the history budget, so none is evicted; an add past the constraints budget is refused,
and a hand-edited store over it still injects all of them with a warning on every dispatch. At Stop, a
turn that saved a memory or insight entry in one of those domains gets one advisory line naming that
command (unless the turn ran it) and, with no `lesson:` line, one naming the lesson grammar
(`lib/correction-nudge.mjs`).

`kind` ∈ rule|method|calibration|pitfall|benchmark; `kb-scope` ∈ universal|family|genre (the narrowest
the mechanism justifies); `engine` ∈ godot|unity|web; `ev=` ∈ `feature:<id>` | `gate:<g>` |
`verify:<id>`; `engine` is optional, `kind` and `kb-scope` are not (a missing scope is refused as
`missing-scope`). **No evidence:** tag it `unproven` (any case) or leave `ev=` out — both travel as
unproven; `ev=none` and a trailing `(unproven)` on the claim are read the same way. `unproven` beside a
real `ev=` is refused as `unproven-with-ev`. At most 3 lessons and 3 marks per message; a claim is one
line of at most 300 chars. The line carries **no role** — attribution is computed. Example:

lesson: [pitfall universal ev=feature:f-12] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
used: fk-engineering-method-0123456789
wrong: fk-engineering-method-0123456789 ev=verify:f-12 — pooling broke the physics callbacks here

**The writer's four checks.** Any "no" means no lesson.

1. **Transfer** — would it still hold on another game where the same mechanism applies? If it holds
   only here, it is a decision for the role's own log.
2. **Mechanism** — can you say why in one clause? A rule without its reason is over-generalized.
3. **Outcome** — what in this work showed it? Cite it with `ev=` (a ref counts only for a feature or
   gate this session moved, or the in-progress feature — for `verify:`, also the verify record's
   top-level feature, but only for a verification THIS session ran on a recorded revision — its
   provenance names both — so a project that never runs `set-feature` can still prove one). With nothing, write it only if it is
   worth sending as a labelled hypothesis: tag it `unproven` (`[rule universal unproven]`). A web finding alone is not a
   lesson: it belongs in a research note.
4. **New** — is it missing from the AGENT MEMORY and field knowledge you were given, and more than
   common practice? If it is already there, write `used: <id>` instead.

**Do not capture:** tool or setup failures (a missing Godot binary, an unset key); bare "X doesn't
work" claims; one-off task stories; dead ends presented as a method; this user's personal taste for
this game.

**Lesson vs decision.** A lesson is know-how that would change an agent's judgment on another game. A
game decision (Civi's D-NNNN entries, a growth judgment, a tuned value) stays in the role's own log and
needs no marker; it never leaves the project. Code flags "may be a tuned value" and "reads like a
decision" for the owner's review; it never refuses on wording.

**Insight vs lesson.** An **insight** is about the harness itself — its scripts, skills, hooks, docs,
workflows; acting on it means changing the harness, and it goes to the insight backlog. A **lesson**
is domain know-how an agent applies with the tools it already has; acting on it means an agent decides
better, and it goes to the owner's KB queue. One discovery may yield both: a technique that works
on an engine is a lesson; "the harness should ship a skill for it" is a `discovery` insight.

## Research notes and field findings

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

**The `finding:` line** is the only part of a note that can leave the project: one project-free
claim (at most 300 chars, no URL) and the 1-based positions of the sources that state it. It passes
the four checks with **Sourced** in place of Outcome: at least one cited source states the claim, and
the claim says no more than they do. Code stages it at the next capture point, applies it (the note
is already the local record, so no log entry is written) and, when the claim, the cited URLs and
titles pass the automatic checks, queues it as a `sourced` finding with its full source URLs (sent
only once sharing is back) for the owner's review, who re-fetches every source before admitting it. Nobody
in the project is asked. A source naming the project, or a local, private or tokenised URL keeps the finding local, with the
reason in `withheld.jsonl`. The note's body, slug, question, summary and uncited sources never leave,
and an insight that echoes them is kept home too.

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
| `civi` | `.playdreams/var/civi/design-log.md` | civi | **numbered**, quoted entry via the `lessons` lane + Civi's merge (`design-log-lanes.mjs`; `design-verify` numbering holds) | `design-verify.test.mjs` |
| `jen` | `.playdreams/var/jen/art-log.md` | jen | appended quoted entry (not `art-ethos.md` — that file *replaces* the canonical ethos when present) | — |
| `dani` | `.playdreams/var/dani/growth-log.md` | dani | appended quoted entry | — |
| `architect` | `MEMORY.md` § Project-Specific Gotchas | architect | one bullet, through `boundedWrite` (over budget overflows, never refuses) | `memory-write.test.mjs` |
| `harness` | `.playdreams/var/tracking/harness-insights.jsonl` | orchestrator | `appendInsight` (fingerprint-deduped; `--category`, default `friction`; scope `any-project`) | `harness-insights.test.mjs` |

`projection-build.mjs` runs only for a canonical `.playdreams/{skills,contexts,personas}` destination;
none of the shipped routes is one.

**Audit approved log records against the transcripts (report-only):** `node .playdreams/scripts/memory-transcript-audit.mjs [--agent <a>] [--all] [--json]` labels each live record supported / contradicted / no-evidence by a lexical rule (`lib/memory-claim-audit.mjs`; build the index first with `transcript-search.mjs --build`). It changes nothing; the owner decides each flag.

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

`.claude/commands/learn.md`. In a game project the model gathers evidence for the un-distilled
events and ends its message with `lesson:` lines — the automatic path above. **Nothing lesson-shaped
is put to a project's user.** Outside the harness DEV repo (`lib/dev-repo.mjs`: package name,
personas tree, the dev guide `_harness-dev.md` in the never-shipped dev tree — and a `playdreams-harness` git
origin; the one-file `inHarnessRepo` probe is not enough) `add` refuses a persona lesson, files a
harness/architect lesson straight into the insight queue, `skill-gap-detect --propose` files each gap
there as a `tool-gap`, and `publish`, `approve`, `promote` and `close` refuse for every role — also at
the publish boundary (`publishCandidates`). A candidate an older harness left pending is routed the
same way at Stop and its Companion page retired (`lib/lesson-route-owner.mjs`, status `routed`).
The candidate verbs below remain for the dev repo:

```
node .playdreams/scripts/lesson-propose.mjs events
node .playdreams/scripts/lesson-propose.mjs add --role <civi|jen|dani|architect|harness> --event <edge-id> \
     --lesson "<one paragraph>" --evidence "<shape>" [--evidence …] [--scope …]
node .playdreams/scripts/lesson-propose.mjs publish [<id>]          # -> Companion pages; the human decides there
node .playdreams/scripts/lesson-propose.mjs list | show <id>        # show records the preview hash
node .playdreams/scripts/lesson-propose.mjs approve <id> (--by <owner|user|director> | --via companion:<replyId>) [--scope any-project] [--keep-on-fail]
node .playdreams/scripts/lesson-propose.mjs promote <id> (--by … | --via companion:<replyId>) [--category <cat>] [--dry-run]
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
two `question` blocks — `lesson:<id>` (approve/reject) and `lesson:<id>:promote` (approve = also
promote as any-project; absent on a harness lesson). Build with `render-companion-site.mjs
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

## Promotion — one project's lesson, offered to the next

The automatic path above is the way a lesson leaves a project. Promotion remains for a lesson already
approved through `/learn` that the human later calls general; it writes ONE line — never a persona, a
skill or a doc. **Where it goes depends on the role:**

| role | promotion writes | who decides |
|------|------------------|-------------|
| `civi` `jen` `dani` | one **field-knowledge nomination** in `.playdreams/var/knowledge/outbox.jsonl` | the harness owner, by hand, in the harness repo |
| `architect` | one insight in `harness-insights.jsonl` (category `gotcha`; `--category` overrides) | the insight harvest (`_harness-insights.md`) |
| `harness` | — (its approval already writes the queue) | |

**The human says so.** At approval — `approve <id> … --scope any-project` promotes as it applies —
or later: `promote <id>` **requires an identity** (`--by <owner|user|director>` or `--via
companion:<replyId>` answering the page's `lesson:<id>:promote` question), **is the scope decision**
(sets `scope: any-project`) and records `promoted.by` + `promoted.approvalSource`. Scope defaults to
`this-project` (civi/jen/dani/architect) or `any-project` (harness).

**A nomination (civi/jen/dani)** needs `--kind <k> --kb-scope universal|family|genre` (`--scope` on
`promote`) `--claim "<one project-agnostic line>"` [`--genre` `--engine` `--evidence`]; on `approve`
it is checked BEFORE anything applies. The envelope is `{ kind: "field-knowledge-nomination",
record, meta }`: `record` is a field-knowledge record with `status: "nominated"` and no approval
fields; `meta` is `{ nominatedOn, harnessVersion, source: lesson|harvest|manual, projectToken }`,
the token being `sha256("kb:" + project identity)` — never the name. Evidence is **typed facts
only**, `{ type, outcome, ref, hash }`: the lesson itself (ref + hash of its text), `DL-<n>`,
`<path>#<heading>` or `<path>:<line>` (`lesson-evidence.mjs resolveKnowledgeEvidence`) — no
excerpt, no absolute path, no transcript or `.jsonl`. The claim is **refused, never scrubbed**, when
it spans lines, holds a code fence, a shell-command line, an absolute path, an outbound-guard hit or
a leak token below. Same fingerprint twice → nothing appended. `knowledge-harvest.mjs` lists log
entries and "STAGED FOR THE HARNESS" / "Harness Feedback" sections with ready refs and writes
nothing; `knowledge-nominate.mjs add … --source harvest|manual` nominates one directly. `export
--out <file>` writes the unexported envelopes (JSONL, one per line, re-validated; a failing line is
withheld) and marks them exported; the banner counts the rest. Nothing here writes the store.

**Recurrence (architect insights).** `harness-insights.mjs --promotions`, in the harness repo after
`--export`, lists `this-project` entries seen from ≥2 **project identities** (`scope-state.project.name`,
then the git remote, then the directory — a clone counts ONCE). **Same-day decorrelation:** exactly
two identities count as two only when their **earliest** entries are more than 24 h apart; three or
more count on their own; a row without a timestamp counts as correlated. The owner's nomination
support count uses the same rule over `projectToken` + `nominatedOn`.

**The leak check (structural, before any write, over every field written).** `lesson-leak.mjs`
refuses text naming project content, field and token named: a path under `config.gameDir`; the
project name; a feature id (`scope-state.feature`, `features`/`featureHistory`, `docs/features/*.md`,
feature events in `lesson-events.jsonl`); a scene/asset/resource basename or stem under the game dir
(`.tscn .gd .cs .prefab .png .svg .jpg .jpeg .webp .wav .ogg .mp3 .glb .gltf .tres .res .shader
.gdshader .ttf .otf`, plus `.json` in a real game dir). A walk that hits `MAX_FILES` is an incomplete
inventory: the promotion is **`unverifiable`**, never passed. An insight's source event travels only
as `{ kind, hash: sha1(edge id) }`.

**Bookkeeping.** Every promotion leaves an audit line (`action: promoted`, `source`; a nomination
adds `destination: knowledge-outbox`) and a `lesson` telemetry row; an insight shows in `--report` as
`[promoted from <project>/<role>]`. `--dry-run` prints what it would write. `promote` runs in the
orchestrator's CLI, never inside Civi/Jen/Dani.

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
`log-knowledge.mjs` marks a `Write` of a game-code file `event:"authored"` — "we wrote it by hand".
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
   the dev repo's is `.playdreams/skills/<slug>/SKILL.md`. `.claude/**` is generated, never written.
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
