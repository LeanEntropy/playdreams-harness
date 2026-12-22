# Harness telemetry (usage tracking)

Capture how the harness is actually used — to optimize it for game dev. Everything is
**dimension-stamped** (engine / genre / lane / stage) into ONE append-only log,
`.playdreams/var/tracking/telemetry.jsonl`, so reports slice by any dimension.

Distinct from [[harness-insights]] (qualitative friction) and `model-runs.jsonl` (dispatch
coverage) — telemetry is the *quantitative* usage signal.

Every row carries `harnessVersion` and, where the producing agent is known, `roleRev` (the
persona's role hash, or `none`); `model-report.mjs --since-version X` / `--until-version X` split
by release. **Attempts:** hooks record each dispatch's start, terminal state (completed, cancelled,
timeout, error, no-result, launched) and the worker's claimed RESULT status, all under one
`attemptId` (the dispatch's tool_use_id). A claim is never a verdict: after you check the work,
record one with `node .playdreams/scripts/run-log.mjs verdict --attempt <tool_use_id> --outcome
pass|fail|partial --by orchestrator|review|gate|test|owner --artifact <what you checked>` (main
session only, a hook denies it inside a subagent). `model-report.mjs --attempts` shows verified
completions and the cost per verified outcome. `--skills` counts skill runs: Skill-tool calls plus
a SKILL.md read by file (a GDS workflow), once per session and skill.

## Cost model (why it's cheap)
- **Free** — written by deterministic hooks/scripts, **zero model tokens**: MCP calls
  (`log-mcp.mjs`), gate/stage transitions (`scope-state.mjs` CLIs), hook-gate blocks (the 4
  gate hooks), image-gen failure mode + iteration depth (`cost-ledger.jsonl`, plus one `art-iter`
  event per `jen-generate` attempt: assetKey, attempt, outcome).
- **Enums are checked at write:** an unknown `outcome`/`verdict` (event or cost row) is stored as
  `other` with the raw value in a capped `note` — never dropped, never a new bucket.
- **Cheap** — one tiny CLI the agent runs right after a verdict it already produced: MCP
  usefulness, Civi/Jen deliverable outcome, companion prompt-channel answer.
- **Reports/upload** — offline node scripts; zero model tokens; run on demand.

## Disclosure, mandatory floor, off switch
- **Disclosed once, before any upload.** The first SessionStart shows an on-screen notice (what is
  sent, where, the off switch — `telemetry-banner.mjs`) and records it in
  `.playdreams/var/state/telemetry-disclosure.json`; the installer prints the same text.
  `telemetry-sync.mjs` sends NOTHING (status ping included) until that record exists. Bump
  `DISCLOSURE_REV` when what is collected changes materially, so the notice shows again.
- **Always written** (the floor, alongside harness-insights): `kind:"mcp"` call-logging — unless
  the switch is `none`.
- **Three independent switches** (`lib/share-switches.mjs`), each default **on**, EXCEPT that an
  unset share switch defaults **off** while `HARNESS_TELEMETRY` is off/none/unrecognised or a
  deprecated alias is off (owner decision: an opted-out project starts sending nothing; an explicit
  share value always wins; the Keys row shows the inherited `off` with its reason), set per project
  in `.env` (or Art Studio > Keys) or machine-wide as an OS environment variable (normal resolver
  precedence, `_env-config.md`). None affects another's stream, in either direction:
  `HARNESS_TELEMETRY` governs the usage streams (telemetry, costs, runs, decisions, replies,
  studio, capability reports, the status ping); `PLAYDREAMS_REPORT_INSIGHTS` the `insights`
  stream; `PLAYDREAMS_SHARE_LESSONS` the `knowledge` stream (agent lessons
  nominated for the shared knowledge base). A share switch `off` holds that stream's cursor: its
  rows stay local and ship once it is on again. The disclosure gate holds every stream.
  **Lesson sharing is paused** (every distribution, until agent learning is redone): the
  `knowledge` stream never uploads whatever `PLAYDREAMS_SHARE_LESSONS` says, and the switch
  appears nowhere (Keys page, disclosure, banner, `.env` seeding). One switch re-enables it all:
  `LESSONS_SHARING_ENABLED` in `lib/share-switches.mjs`.
  - `HARNESS_TELEMETRY=off` sends no usage rows and no status ping. MCP usage still logs locally
    and uploads if you turn telemetry back on. An insights/lessons upload while it is off carries
    `reporting: "off"`.
  - An unrecognised non-blank value acts like `off` and triggers a session banner warning.
  - `none` ⇒ no usage upload, no status ping, no capability pass, and no telemetry row written
    at all (the floor included). Insights and lessons still follow their own switches.
- The public field list, endpoint and retention for outside users: `TELEMETRY.md` (repo root).
- The old `HARNESS_TELEMETRY_COLLECTION` / `HARNESS_TELEMETRY_AUTOSEND` are deprecated aliases:
  either one set to false means off, and the session banner names them until replaced.
- The central endpoint + shared key are **built into the harness** (one for everyone) — never
  user-configured.

## Central upload (chunked, idempotent, visible)
SessionStart flushes incrementally to the central collector, and the Stop dispatcher flushes too,
at most once per 30 min. One sync runs at a time (a lock file). Rows go up in **chunks of ≤2,000**;
the cursor advances after each accepted chunk, so a failure resumes at the failed chunk.
- **Identity:** every row carries an `eventId` (stamped at write; legacy rows get a deterministic
  hash) and every batch a `projectId` (a UUID kept in `scope-state.json`, or the user's
  `PLAYDREAMS_PROJECT_ID`) and never the project's name, folder or remote: `payloadOf`
  (`lib/telemetry-chunks.mjs`) drops `project`/`projectIdentity` from the meta and every row. The
  collector stores pd-auth's account id beside it and keys a project by (account, projectId). It
  ignores an `eventId` it already holds, so a re-send adds nothing.
- **Worktrees report their project:** a sync run inside a linked git worktree sends the MAIN
  checkout's project id, never the worktree's directory name. Resolved from the
  `.git` file and `commondir` on disk (`lib/worktree-main.mjs`, no git spawn); a pruned worktree
  falls back to the gitdir path's shape, and no `.git` at all means the folder name, as before.
- **Outbound guard:** anonymization drops free-text and basenames paths per field; then the whole
  batch is scrubbed (`lib/outbound-scrub.mjs`: absolute paths, e-mails, the git user name, URL
  credentials and query tokens, secret-like strings) — rows are never dropped, only text replaced.
- **Visible outcome:** `.playdreams/var/state/last-sync.json` records ok/err/ts/count/scrubbed and
  consecutive failures; from the second failure in a row the session banner says so.
- **Insights:** after a chunk carrying insights is accepted, those lines move to the processed
  archive (mid-flight appends kept, insights cursor reset to 0); the archive keeps the latest 500.
- **Release nudge:** the collector's response names the current harness release; the sync writes
  it into the `[update]` banner cache (`update-check.mjs`, forward-only), so an uploading install
  sees the update line with no GitHub token.
- **Repair a stream once:** `telemetry-sync.mjs --resend cost [--dry-run]` re-sends the whole cost
  ledger (cursor untouched; idempotent through `eventId`). Central reports collapse legacy exact
  duplicates and tag pre-fix RunComfy rows `modelMangled` until their re-sent copy arrives.
- **Art Studio spend:** the `studio` stream reads the studio's durable ledger and ships every
  `charged` event (success AND failure) as a cost row with `provider`, `model` and
  `chargeId = provider:operationId:item`, its `eventId` fixed by the charge — so a re-read or a
  crash-recovery duplicate counts once. Totals (`telemetry-report.mjs --cost`) count each
  `chargeId` once. The studio is the only Wan/Veo caller; a future non-studio path must
  `appendCost` every terminal charged state with the same `chargeId`.

- **Capability pass:** after its lock, the sync runs the capability scan when due
  (`capability-scan.mjs`, spawn-free, 5 s budget, once per 24 h), then decides per run
  (`lib/capability-pass.mjs`): when a queued capability revision is due and neither a capability
  request nor an identified upload happened in the last 30 min, the run sends exactly that one
  revision in a request of its own (`project: ""`, `projectId: ""`, day-only `sentAt`, rows under
  `insights`, re-checked and never passed through anonymize) and uploads nothing identified; the
  identified upload then holds for 30 min. A failed capability request keeps its rows for the next
  eligible run. `--dry-run` prints the next capability request and writes nothing. Detail:
  `_harness-insights.md` § Capability reports.

Set `HARNESS_TELEMETRY=off` to stop usage traffic and optional collection; `none` stops local
telemetry logging too. Insights and lessons have their own switches (above).

## Event kinds
`mcp` (server/tool/ok, or usefulness match) · `gate` (A/B/C stamp) · `stage` (transition) ·
`hookgate` (a gate hook blocked) · `art-iter` (image-gen attempt/strike) · `play-iter`
(review→fix cycle) · `companion` (round presented / answered) · `knowledge` (a knowledge file was read or changed) · `lesson` (a lesson candidate proposed / approved / rejected / rolled back — `_lessons.md`) · `agent` (Civi/Jen deliverable
outcome + reasonCode) · `economy` (an economy-review run: verdict + segments + horizon —
auto-appended by `economy-review.mjs`, no agent action) · `adoption` (a MEASURED value for a named
adoption metric) · `memory-replay` (a persona memory-replay block was produced — see Measurements with an exit).

## Knowledge consumption (which docs are load-bearing)

Registration is not liveness: a doc that exists, is listed in a persona and is never opened teaches
nobody. `kind:"knowledge"` counts what was actually consumed. **Advisory — never a gate:** nothing
archives, warns or blocks on these counts.

**What is logged** (all by `hooks/log-knowledge.mjs`, PostToolUse, zero model tokens):
- `{event:"read", path, docKind, ok, session}` — a read of a knowledge file. `ok:false` is an
  ATTEMPT (a moved path, a stale pointer), not a read; only `ok:true` counts.
- `{event:"change", …}` — an `Edit`/`Write` of one. **Tool-mediated edits only** — a change made by
  `git`, a script, or an editor outside the session is invisible here, by design.
- `reuseAfterChange` + `changedAt` on a read that follows a recorded change. That is the only
  signal that says an edit *helped* rather than just happened.

**What counts as knowledge** is one tested function, `scripts/knowledge-paths.mjs`
(`classifyKnowledgePath`) over a data rule table: agent-extensions (harness + per-engine), skills,
contexts, personas/agents, `harness-doctrine.md`, `CLAUDE.md`, `MEMORY.md`, `docs/**.md`,
`var/memory/**`. Add a knowledge root by adding a rule — a test then requires the matching
settings.json entry, once **per tool**: an `if` is a permission rule, so `Edit(docs/**)` is silent
for a `Write`. The shipped filter set is derived (`knowledgeHookFilters()` in `log-knowledge.mjs`)
from the rule table x the hook's tool sets (`Read`; `Edit`/`Write`/`MultiEdit`; `Write` for the
game-code `authored` row), and the test compares it to `.claude/settings.json` entry by entry.

**MCP knowledge resolution** rides the existing `kind:"mcp"` row: the knowledge-returning tools
(`get_system_recipe`, `get_implementation_blueprint`, `get_game_design_guide`, … — `KNOWLEDGE_TOOLS`
in `log-mcp.mjs`) now record the requested id/query plus `hit`, including the PROSE misses
("No matching …", "Addon not found: …") that the JSON path could not see. A prose miss also
auto-emits the `match:"none"` verdict, so `--gaps` sees it.

**Minimum client: Claude Code >= 2.1.85** — the version from which `if` is honoured
(https://code.claude.com/docs/en/hooks.md; verified on 2.1.258). Older clients IGNORE `if` and spawn
every entry in a matching group, so a `Read` would start one node process per knowledge root:
correct data, far more processes. The installer cannot know the client's version, so it PRINTS this
(`MIN_CLIENT_NOTE` in `settings-hooks-merge.mjs`) when it writes `if`-bearing wiring; there is no gate.

**Cost.** The hook fires on `Read`, the most frequent tool there is. Each entry carries an `if`
condition (`Read(docs/**)`, …) which Claude Code evaluates BEFORE spawning the process, so a read of
game code costs **nothing**. When it does spawn: ~250 ms median on Windows, of which ~220 ms is the node
process itself and ~35 ms the classify + append + reuse lookup. The hook also exits before any I/O
on a non-knowledge path, so an older runtime that ignores `if` degrades to ~220 ms, never to wrong data.

**Report**
```bash
node .playdreams/scripts/knowledge-report.mjs [--top N]   # or: telemetry-report.mjs --knowledge
```
Per path: successful reads, distinct sessions, last read, edits, reads after the last edit — plus
the **never-read list** computed against the classifier's on-disk inventory. That list is the
deliverable insight: it names the docs that teach nobody.

### Staleness (advisory)

```bash
node .playdreams/scripts/knowledge-staleness.mjs --report [--all] [--json]
```
Ages the never-read list on **arithmetic alone** — no model, no text judgement. **Never a gate,
never an archive**, not wired to a hook, and deliberately absent from the SessionStart banner (a
line printed every session is a line people learn to skip). `telemetry-report.mjs --knowledge`
prints ONE pointer at it, and only once the coverage gate below is met.

**The coverage gate comes first.** "Never read since we started counting yesterday" is not evidence.
Coverage is the OBSERVATION WINDOW — `lastAt - firstAt` — and it must reach the present. Below
`MIN_SESSIONS_OBSERVED` (10 distinct sessions — under that the log describes one afternoon),
`MIN_WINDOW_DAYS` (14 days observed — enough to span a design phase and an implementation phase),
or with the newest row older than `RECENT_WITHIN_DAYS` (14 days — past that the silence is the
instrument's, not the doc's), EVERY verdict is `insufficient-data`, the report says what coverage is
missing, and the CLI's verdict is `unverifiable`. It is never `fail`: staleness is advice. Age since
the FIRST row is not a window: ten sessions in one afternoon a month ago observed nothing of that
month.

**Verdicts** — `active` · `unconsulted` (zero reads, not yet old enough to mean anything) · `stale`
(neither read nor edited for `STALE_AFTER_DAYS` = 45, longer than any single feature arc) ·
`pinned` · `must-retain` · `insufficient-data`. A doc edited recently is **maintained, not
abandoned**, so a recent change alone keeps it out of `stale`. Last-change comes from ONE batched
`git log --name-only` walk (a spawn costs ~0.5 s on Windows), with an mtime fallback.

**Two classes never age** (`knowledge-classes.mjs`):
- **`pinned`** — a data list: anything under `agent-extensions/` whose name contains `release`,
  `security`, `migration`/`migrate`, `upgrade`, `store-deployment`, `verdict-contract`,
  `game-containment`, `harness-insights`, `telemetry`, `memory-budget`, `lessons` (all episodic —
  read once per ship or per migration), plus the entry points `CLAUDE.md`, `harness-doctrine.md`,
  `coding-standards.md`, `mcp-quick-reference.md`, `scripts-index.md`.
- **`must-retain`** — **computed**, not listed: a bounded offline scan of `.playdreams/hooks/*.mjs`,
  `.playdreams/scripts/*.mjs`, `.claude/commands/*.md`, `.claude/settings.json`, the doctrine,
  `CLAUDE.md`, `.playdreams/personas/**` and `.playdreams/skills/**/SKILL.md` for path-or-basename
  references to inventory files. A doc a persona tells its agent to read is load-bearing by
  construction. The report names the reference that protected it (`--all` lists them).

**The blind spot, stated:** `log-knowledge.mjs` only sees TOOL-MEDIATED reads. A doc read with `cat`
in a Bash call, or pasted into a dispatch prompt, records zero reads while being read constantly —
which is exactly why must-retain is computed from references rather than trusted to the counter,
and why nothing here may become a gate. Generated `.claude/**` projections never appear in any list:
their reads are folded onto the canonical source, and only canonical paths are ever flagged.

## Adoption metrics (did the change help?)
`kind:"adoption"` is the before/after ledger for a harness change: one row per **measurement**, not
per opinion. The metric vocabulary is fixed in `telemetry.mjs` `ADOPTION_METRICS` (each entry
declares what plan item it `judges`, its `unit`, and the one emitter it still `needs`); an unknown
metric name **exits 2** rather than opening a new series.

```bash
node .playdreams/scripts/telemetry.mjs adoption --metric capture-flake-rate --value 0.18 \
  --phase baseline --item 1.2 --n 40      # take the BASELINE before the change ships
node .playdreams/scripts/telemetry-report.mjs --adoption
```

Three rules, all enforced by the report rather than by memory:
- **Baseline first.** A baseline captured after the change is decoration; `--adoption` prints
  `BASELINE MISSING` next to any post-only series, and an item without a baseline row is not
  eligible to be called successful.
- **Measured or blank.** A metric with no rows prints `-` plus the emitter it is waiting on. The
  report never infers, interpolates or estimates a value.
- **Gaps are tracked, not guessed.** Every metric that cannot be collected yet carries the exact
  script that must emit it, in its `needs` field (and a numbered entry in the harness telemetry
  backlog, harness dev repo).

## Measurements with an exit (measure-first features)
A feature that ships "measure first, decide later" registers ONE entry in the harness dev repo's
measurement registry (`measurements.json` in its dev dir; `measurement.mjs` `MEASUREMENT_REGISTRY`): `id`, `question`, the telemetry `kind` that samples it, `startedAt`,
`minSamples`, `concludeBy`, and the `decision` it drives. SessionStart (`session-dispatch.mjs`, local
only, no network) prints `[measure] CONCLUDE <id>` on or after the deadline until it is concluded, and
`[measure] enough data — conclude now` once the local (or last-reported central) count meets
`minSamples`. `measurement.mjs report <id>` counts local + central samples and exits through
`verdict.mjs`: PASS (0) only once `minSamples` is met, UNVERIFIABLE (2) with no telemetry source or while
n is still under `minSamples` — never "0 samples, fine"; `conclude <id> --decision
"…"` stamps it; `extend <id> --until <date> --reason "…"` is the only way to move the deadline, capped at
2. Game projects carry no registry, so they stay silent.

Current entry: `replay-ceiling`, sampled by `kind:"memory-replay"`. `memory-replay.mjs --agent <a>`
writes one event per produced block: `agent, ceiling, considered, emitted, dropped, injectedChars,
pinnedChars, truncated`. The gate never writes it.

## The cheap events agents emit (one CLI each)
- **MCP usefulness** — right after the mandatory Direct/Partial/No-match call, persist it:
  `node .playdreams/scripts/telemetry.mjs verdict --server <s> --tool <t> --match direct|partial|none [--query "<what was asked>"]`
  (an **empty or errored** MCP result auto-emits `match:"none"` from the `log-mcp` hook — no judgment
  needed; only `direct`/`partial` still require the agent to log them by hand). On a `none`/`partial`,
  include `--query` — it makes the `--gaps` recipe backlog actionable instead of just countable.
- **Civi/Jen deliverable** — for **gates A and B this is now AUTOMATIC**: `scope-state.mjs stamp-gate`
  emits the agent event as a byproduct (A→`jen`/`art-direction`, B→`civi`/`gdd`; `approved`→accepted,
  `approved-with-notes`→revised, `skipped-by-user`→nothing). An `approved-with-notes` stamp on A/B
  **requires** `--reason <code>`. C_readiness has no Civi/Jen owner, so it emits nothing and needs no
  code. A gate "no" (A/B/C) is `scope-state.mjs record-rejection --gate <g> --notes "<verbatim>" --reason
  <code>`: the gate stays pending, the event is `rejected` with its attempt, and the approval that follows
  carries attempt = rejections + 1. A Gate C "no" is **ledger-only** (`gateRejections.C_readiness`:
  notes, code, attempt — counted by the attempt number) with no agent event, feedback row or persona
  attribution. Every gate agent event also carries the deliverable's recorded
  persona revision (`roleRev baseRev depsRev localRev revSource ref`, all optional; `persona-rev.mjs`).
  Use the manual CLI for other decisions OUTSIDE a gate stamp (a `screenshot-review` verdict):
  `node .playdreams/scripts/telemetry.mjs agent --agent jen|civi|dani --deliverable <d> --outcome accepted|revised|rejected [--reason <code>] [--attempt N] [--mode adopt|dispatch]`
  — `--reason` is **required** unless the outcome is `accepted`.
  · Jen reason codes: `palette silhouette-64px fidelity-gap style-mismatch slop transparency composition`
    (`composition` = value structure, brightest spot or hierarchy off the reference — measure with `jen-value-map.mjs`)
  · Civi reason codes: `scope-creep pillar-mismatch unclear-spec missing-feature infeasible`
  · Dani reason codes: `claim-untrue hook-weak audience-mismatch over-limit keyword-stuffing budget-unrealistic`
  · Gate C reason codes: `missing-coverage unclear-spec infeasible over-engineered` (`record-rejection` only)
  · every role (and Gate C) also takes `other` (an unknown code is stored as `other`).
  **No uncoded non-accepted outcome:** without a code, both CLIs exit non-zero and print the exact
  command to rerun with `--reason <code>` and the role's code list. Recurring reason codes are the
  improvement backlog — they say what to fix in the persona.
- **Companion bypass** — when a chat answer (not a site reply) resolves a pending round:
  `node .playdreams/scripts/telemetry.mjs companion-resp --channel prompt --scope <round>`

## What's automatic (no agent action)
Gate/stage timing comes free when transitions go through the scope-state CLIs
(`stamp-gate`, `set-stage`, `resolve-engine`, `set-feature` — the last emits `play-iter`).
`stamp-gate` ALSO emits the owning-agent `agent` event for gates A/B (Gap-2 — best-effort, never
fails the stamp). MCP usage, hook-gate blocks, and image-gen failures log themselves.

## Auth (two scopes)
- **Ingest** (`/ingest`, every install): the user's **PD key** (`PLAYDREAMS_MCP_TOKEN`, through the
  one env resolver), verified by pd-auth; it never charges the tool-call quota. With no PD key the
  client falls back to the legacy shared write-only key (`TELEMETRY_KEY` ↔ Worker `INGEST_KEY`)
  while the collector's `LEGACY_INGEST` is on; once off (410), rows stay local and the sync logs it
  once. Limits, budgets and the sender blocklist: the collector's README.
- **Report** (`/report`, owner only): a separate key that READS cross-project data, so it is never
  shipped — set `HARNESS_TELEMETRY_REPORT_KEY` in the **harness-dev** env (↔ Worker `REPORT_KEY`).
  `--central` fails closed without it.

## Reports (offline)
`node .playdreams/scripts/telemetry-report.mjs --<view> [--by engine|genre|tool]` where view ∈
`mcp gaps timing art gameplay companion usage agents adoption knowledge lessons`. `--gaps` is the recipe-gap closure loop (B5):
a ranked backlog of `none`/`partial` verdicts by server/tool/query — author recipes only where real
usage flags them, and RE-AUDIT each gap against the actual catalog first (the Godot recipe dir holds
218 recipe files; a "none" may mean the recipe exists and wasn't found). Cross-project: `--central` queries the built-in
collector (harness-dev side) with the owner key — it renders cross-project aggregates AND the **raw
recent insight rows** (project + category + severity + observation text), so the central collector is
the primary insight-harvest channel (`--export` is the offline file-to-file fallback).
`--central` opens with the **Projects** view: one row per project label that has sent telemetry
(type field/bench/scratch, installs = distinct project ids, reporting on/off, engine, latest
version, first/last seen, events, active days, sessions, cost/run rows, insights; upgrade-matrix
fixtures counted, never listed). Token-bench runs and scratch installs are not projects: each kind
is ONE row ("bench runs (N)", "scratch installs (N)") and the count line names field projects
only. The rest of the report folds them the same way (outdated, per-project activity,
reporting OFF, insight rows). `--all-projects` lists them one by one everywhere, and the dashboard
has the same toggle (off by default). `--central --projects` prints only that view. `--from YYYY-MM-DD`
and `--to YYYY-MM-DD` (inclusive UTC days, either optional; a bad date exits 1) scope EVERY
section, and the active range is the first line. A collector that predates ranged `/report`
returns all-time data; the client then applies the range to the raw rows and says what it left out.
`telemetry-dashboard.mjs --from --to` bakes only that range (its in-page date inputs still filter
within it; a saved report is `--report <file>`).
`--central --usage [--from YYYY-MM-DD] [--to YYYY-MM-DD]` is the fleet usage page (collector
`GET /usage`, server-side aggregates, no per-project rows): top skills, commands, scripts and
pipelines with fail rates, unknown `via` values listed, image/video models with success rate and
spend (each charge once), and open `tool-gap` insights. The dashboard carries the same section.
Plain `--usage` (no `--central`) is still the local work-by-stage view.

MCP rows carry `class: game|tooling` (`mcp-classes.mjs`: browser automation, Desktop connectors,
the Figma plugin are tooling); `--mcp`, `--central` and the dashboard show `game` by default
(`--class tooling|all` widens it). `--mcp` ends with verdict coverage for the servers that owe a
verdict (pd-game-design-knowledge, pd-godot-engineering, pd-asset-bank, pd-code-templates).
