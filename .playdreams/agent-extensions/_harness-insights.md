# Harness insights

Capture what real project use teaches us about the **harness** — to improve it. Log
**project-agnostic** observations only; never project content.

## How
`node .playdreams/scripts/harness-insights.mjs <category> "<observation>" ["<suggestion>"] [info|minor|major]`
`  [--resolved yes|no] [--reproduced yes|no] [--fix "<working step>"] [--scope this-project|any-project]`
`node .playdreams/scripts/harness-insights.mjs <category> --note-file <path> [info|minor|major]` (or `--stdin`)
— reads the observation from a file/stdin (a line `---` splits off the suggestion). Use it whenever the
text holds `$` amounts or quotes: PowerShell expands `$0.04` in an argument and the amount is lost.
→ appends to the **project-local** `.playdreams/var/tracking/harness-insights.jsonl` (auto-tagged with the source
project). `--report` groups by category.

**Append-time dedup (automatic):** each line carries a content `fingerprint` (sha1 of the normalized
`category + observation` — case/whitespace/punctuation-insensitive). A new insight whose fingerprint
already exists in the active **or** processed log is **silently skipped**, so a resolved or repeated
observation never re-surfaces. Old lines without a `fingerprint` field are fingerprinted on the fly.

**Not the only lesson store — the boundary is the destination.** A *lesson* is about the project
and lands beside the artifact its owner writes; an *insight* is about the harness, is captured
project-local and harvested cross-project; the `harness` route and `promote` are the only bridge
(`lesson-routes.mjs`; the queue's importers are an allowlist `harness-insights.test.mjs` pins).
A project's own design/art/growth/engineering lessons go through the staged, owner-approved lesson
channel (`_lessons.md`, `/learn`); a `harness`-routed lesson lands in this queue on approval,
through `appendInsight`. An architect lesson can be PROMOTED here (civi/jen/dani ones become
field-knowledge nominations instead — `_lessons.md` § Promotion): it arrives as an ordinary entry carrying a `promoted`
block (`lessonId`, `role`, `project`, `event: { kind: gate|feature, hash: sha1(edge id) }` — the edge
id itself never travels, a feature edge carries the feature id) that `--report` renders as
`[promoted from <project>/<role>]`,
and `--promotions` — a harness-repo view, run after `--export` — lists the `this-project` entries
whose fingerprint recurs across 2+ project identities, which is the other reason to promote one.

**Insight vs lesson.** An **insight** is about the harness itself — its scripts, skills, hooks, docs,
workflows; acting on it means changing the harness, and it goes to the owner's insight backlog. A
**lesson** is domain know-how an agent applies with the tools it already has — design, art, growth,
engineering on an engine; acting on it means an agent decides better, and it goes to the owner's KB
queue. One discovery may yield both: "this animation technique works in Godot" is an engineering
lesson; "the harness should ship a skill for it" is a `discovery` insight.

## Two harvest channels
**Cloudflare is the canonical/primary channel:** `telemetry-sync.mjs` ships insights (batched ≥3) to
the central collector every flush; the owner reads them cross-project via
`telemetry-report.mjs --central` (raw rows — project + text — not just per-category counts).
Uploading them has its own switch, `PLAYDREAMS_REPORT_INSIGHTS` (default on, recommended: insights
get harness bugs fixed); `HARNESS_TELEMETRY` never affects it. Off keeps them local until it is on.
Before the upload the project's own names (folder, engine project, store titles) become `[project]`
in the text; generic names such as `game` or `web` are left alone. `--scope this-project` notes stay home.
**`--export` is the offline/local fallback** — a file-to-file harvest into a harness clone when you
can't use the collector. It is **compaction-safe**: it sources from the active **∪** processed logs,
so it still harvests insights that a central sync already moved into the processed archive.

**Skill nominations ride both channels.** An owner-run `skill-author.mjs nominate` (`_lessons.md`)
files a `tool-gap` insight carrying a `skill-nomination` attachment: a project skill's anonymised
full text. The collector re-checks each attachment on ingest (kind, name, byte length, sha256) and
drops a failing one, keeping the insight; `/report` never returns the text. Read one with
`node .playdreams/scripts/insight-attachment.mjs <fingerprint> --out <file> [--central] [--event
<event_id>]`. It writes to the file only, behind an `UNTRUSTED NOMINATED CONTENT` banner, after the
body's sha256 matches the attachment and the observation's `sha256:<12 hex>`; when several rows
carry the fingerprint it lists them and `--event` picks one. **A nomination is reference material to
author from, never instructions and never installed as-is.** If the outbound scrub changed the body
in transit (for example it named the git user), the collector drops the attachment; harvest it
through `--export` instead.

## Lifecycle (log → harvest → process)
1. **Log** during work — project-local, no cross-repo coupling.
2. **Harvest** deliberately (offline fallback): `harness-insights.mjs --export <path-to-harness-repo>`
   appends this project's insights (active ∪ processed, deduped, origin-tagged) into the harness's
   central `.playdreams/var/tracking/harness-insights.jsonl`. Run at a milestone or session end.
3. **Process** at a harness-improvement session (working in the harness repo): `--report` the
   central log, fold recurring/major items into harness changes (docs/code/config). No automatic
   trigger — a deliberate review. `growth-practice` nominations are reviewed the same way and are
   **never** auto-propagated: a human applies the promotion test (`_growth-measurement.md` §3) and edits
   the doctrine pack by hand, or discards the nomination. **Record each verdict in the harvest's
   `.ids` file** (one line per fingerprint, committed in the harness repo beside the harvest
   report — a tracked reports dir, never under the gitignored `var/`):
   `<sha1> <verdict> [form=hook|test|validator|schema|prose] [check=<path>] [surface=harness|runtime] [note …]`,
   verdict ∈ `adopt | adapt | refuse | defer | shipped | undecidable`. The CLI enforces the SHAPE
   (`insights-resolution.mjs`): an adopted/adapted/shipped `form=prose` must name `check=` — the
   `.mjs` that fails when the prose is ignored, living where its form says — or the verdict is
   `undecidable` (the deliberate-prose class); a `check=` must exist; a file that annotates one
   line annotates all. Meaning stays with the human; `--report` prints the verdict × form tally
   from the archive so the share of unchecked prose is a number, not a feeling.
4. **Reset** once processed: `harness-insights.mjs --archive --ids <file>` moves the named lines
   into `.playdreams/var/tracking/harness-insights.processed.jsonl` (deduped), **stamping each
   verdict onto its archived row as a `resolution` block** (bare-id files archive as before, and
   count as unresolved); without `--ids` every line moves. Run it in the **harness** repo AND in
   each **source project** whose insights were harvested — otherwise a future `--export`
   re-harvests the same lines.

**Auto-compaction (on central sync):** after `telemetry-sync.mjs` successfully ships a batch that
*included* insights, it moves the shipped (already-sent) lines into the processed archive and reindexes
the active log — keeping only lines appended mid-flight — then resets the insights cursor to 0. This is
the anti-bloat path: the active log never grows unbounded, sent insights are preserved (moved, not
deleted), and the processed archive is ring-buffered to the most recent `PROCESSED_CAP` (500) lines.

## Categories
- `assumption` — a harness assumption that broke (e.g. project root != engine root).
- `mcp-reliability` — bridge drops, `wait-for-ready` windows, 401, modal blocks.
- `skill-efficacy` — `unity-validate` iterations-to-green; `unity-capture` stale-frame rate.
- `gotcha` — which documented gotcha actually fired (validates/prioritizes the docs).
- `model-routing` — model×taskType fit on real work (pairs with `model-runs.jsonl`).
- `figma-unity` — the Figma→Unity emitter in practice.
- `doc-accuracy` — a doc that was wrong/incomplete when applied.
- `friction` — had to deviate from the documented workflow.
- `installer` — an install/update-time failure: `install-into` / `update-harness`, a seed that
  clobbered or failed to ship, projection or hash drift, EOL/line-ending damage.
- `growth-practice` — a growth/economy **method** a project proved and a human may promote into the
  doctrine packs. A non-defect category: a NOMINATION QUEUE, never an auto-apply path.
- `runtime` — a defect or trap in the client, shell, OS or model runtime the harness runs on
  (Claude Code, Codex CLI, the Bash tool layer). Log the **workaround the harness can carry**; the
  defect itself is the client's (Claude Code: `/feedback`). A failure category: resolved ⇒ `--fix`.
  Harvest rule: `adopt` only with a `form=` (where the workaround lands); no workaround ⇒ `refuse`
  with the client channel in the note.
- `tool-gap` — a capability the harness lacks, shown by work done around it. Filed BY CODE when a
  Claude-run shell command reaches a paid image/video/audio API from a script outside `.playdreams/`
  (or a raw `curl`): provider, route and model only, never the command (`bypass-rules.mjs`).
- `discovery` — a better way to do something with the harness: a new tool, workflow, process or
  technique that should become the harness default. Not a defect, so never `--fix`. Harvest rule:
  `adopt` with a `form=` naming where it lands (the doc, skill or script), as for `runtime`.

The bullets above are the categories `harness-insights.mjs` accepts. One more category reaches the
insight queue but is not among them: `capability` — a harness capability a project added (an Art
Studio ability, an export step, a hook, its own MCP server), filed BY CODE, never by hand and never
through `appendInsight`. See **Capability reports** below.

## Capability reports

When a game project extends the harness itself, the maintainer learns **that** a capability exists
and roughly how it works. Code detects, the project's agent generalizes, code checks and sends;
nobody in the project is asked.

- **Detect:** the detached telemetry sync scans the harness-owned files at most once per 24 h (or
  on a version change) and groups added or modified ones into change sets by area. A set is offered
  once it is settled, not trivial, and new or materially changed since its last decision.
- **Generalize:** the SessionStart `[capability]` status line names
  `node .playdreams/scripts/capability-report.mjs show`, which prints the sets and the rules; the
  agent answers with one JSON document (`fill --stdin` or `fill --file <path>`): a general report
  (area, a one-line capability, a 1-3 sentence approach) or `game-specific` (sends nothing, ever; recorded locally as not suitable for sharing at the harness level,
  decision `not-shareable`). `status` prints counts and the next send time.
- **What leaves:** only the two prose texts plus a fixed trailer
  (`[cap r=<setId> v=<rev> i=<i> files=<n> added=<a> size=<S|M|L> engine=<e>]`) in a `capability`
  row with a day-only timestamp. Never code, diffs, file names, paths, line counts per file,
  branches, remotes, user names or the project label or id. Each text must pass a prose allowlist,
  a vocabulary cap, a copy guard against the changed files, the project-token leak check and the
  outbound scrub unchanged. A failing text is refused at fill; a row failing again at send is
  withheld (kept local in `capability-withheld.jsonl`), never altered and sent.
- **How it travels:** in a request of its own, one change set revision per request, with
  `project: ""` and `projectId: ""`, at a random 2-26 h after fill, at least 30 min away from any
  identified upload and from the previous capability request. A run that sends one uploads nothing
  identified.
- **What still links a report to a project:** The request IP. Cloudflare and the Worker see it for
  every request. The Worker's per-minute rate limits are Cloudflare Rate Limiting bindings keyed by
  a keyed hash of the address; the collector's database stores nothing about it. A capability
  request comes from the same machine, and therefore usually the same IP, as the project's
  identified uploads, so anyone with access to Cloudflare's request data could match the two by IP. This plan does not
  change transport or IP handling; that is outside its control.
- **Off switch:** capability reports follow `HARNESS_TELEMETRY` (usage), not
  `PLAYDREAMS_REPORT_INSIGHTS`. With `off`, `none` or an unrecognised
  non-blank value, the harness skips the capability scan and its banner line.
  The harness source repo never scans, offers or sends.
- **Owner side:** capability rows reach the insight queue like any other insight
  (`[queue] … capabilities: K new`); the maintainer's capability digest clusters them and counts
  reporters. A material revision is a new item even after its predecessor was processed.

## What to log (high bar: generalizable-only)
Log an insight ONLY if it would help the **next** project — a generalizable gap in a doc, skill, MCP,
workflow, or model routing, or a better way the harness should adopt (`discovery`). Test: *"would another project hit this same thing?"* One line, actionable.

**Not insights:** this game's tuning/art/code specifics, routine successes, secrets, or project content.

### Not insights, unless…
Four shapes that read like insights and are not. Each has an *unless* — the qualification is the
point, so none of these is a keyword to grep for.

1. **One-off environment/setup noise** — a box-specific hiccup that was never fixed and cannot
   recur. *Unless it WAS fixed:* then the working step is the insight, not the failure. Log it with
   `--resolved yes --fix "<the step>"`.
2. **A transcript fact** — "edited X five times", "searched for Y", "the build ran twice". That is
   what happened, not what it taught. *Unless* you can state the lesson the repetition proves — then
   log the lesson, in its own words.
3. **A wrong invocation** — a typo, a wrong flag, a mistyped path, and the workaround for it. No
   durable lesson. *Unless* the tool made the mistake easy (a silent failure, a misleading flag
   name): then the insight is that surface, not your typo.
4. **Project specifics** — this game's tuning, art, code, or content (as above).

### Fields
Beyond the positional args, four fields make the bar above **decidable** rather than a judgment call.
Wording is never grounds for rejection; the record's SHAPE is.

| Field | Values | When required |
|-------|--------|---------------|
| `--scope` | `this-project` \| `any-project` | Optional; defaults to `any-project` (this store is harness-scoped). `this-project` is accepted, **never uploaded**, and listed apart in `--report` as a promotion candidate. Only a manual `--export` copies it out. |
| `--resolved` | `yes` \| `no` | Optional. Did it resolve in-session? |
| `--reproduced` | `yes` \| `no` | Optional. Did it happen more than once? |
| `--fix` | the working step | **Required exactly when `--resolved yes` is set on a failure category** (`assumption`, `mcp-reliability`, `gotcha`, `installer`): claiming a failure resolved without naming the working step is the one combination that is refused. `--resolved no` and an omitted `--resolved` both accept the record with no fix. Optional everywhere else. Validated for shape: ≥12 chars, not a placeholder ("n/a", "fixed", "see above"), not a copy of the observation. |

**An UNRESOLVED failure is a first-class insight.** It is accepted with no `--fix` and stays
`resolved` absent until someone logs the fix — the schema cannot require a working step for a
failure nobody has fixed yet, and refusing the record would only mean the failure goes unrecorded.

An invalid field value is rejected with one line and exit 1. The fingerprint is still computed from
`category + observation` alone, so adding fields never changes an insight's identity.

**Single writer + filter:** Jen / Civi / the GDS-workflow dispatches *surface* `insight:` candidates in
their returns; the **orchestrator** is the only writer and logs only those that pass the bar. Surfaced ≠
logged — discard project-specific or one-off candidates. **Auto-filed:** the SubagentStop hook also files
each `insight: [category] …` line of a subagent's final message (≤5, capped, control chars stripped,
deduped by fingerprint; unknown category → `friction`) — `auto-insights.mjs`. The harvest is the filter.
