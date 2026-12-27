# Implementation / review dispatch wrapper

**No longer pasted by default.** `/execute-plan` starts `pd-implementer` and `pd-reviewer`, whose agent files
hold these rules in short form. This file is used only with `implementerBrief.paste: true` in
`.playdreams/config.json`. Did you add your own rules here? Move them to
`.playdreams/workers/pd-implementer.md` or `pd-reviewer.md` and run
`node .playdreams/scripts/projection-build.mjs`.

`gds-game-architecture` and `gds-check-implementation-readiness` are NOT dispatched: they are
main-session skills run with the user (`mainSessionOnly: true`; the skill gate denies them in a
subagent).

Every build — production feature or prototype — runs the native loop: `/write-plan` → `/execute-plan`.
Implementer and reviewer are **not agents** — the orchestrator runs each in a **fresh, isolated
`Task` dispatch** (a `general-purpose` subagent) and pastes the relevant block below into its prompt.
**Implementation and review are TWO separate fresh dispatches** (different contexts) — that is what
preserves "the implementer never reviews its own code." A review runs only on the user's yes.

**Every `model: "opus"` dispatch carries the concise directive:** paste the output of
`node .playdreams/scripts/model-router.mjs concise opus-5.5` into the prompt, its first line alone on its
own line, outside any fence. `hooks/concise-directive-gate.mjs` warns on an opus Task without it
(it never blocks a dispatch).
A `model: "sonnet"`, `"haiku"` or `"fable"` dispatch needs no paste: `hooks/model-directive.mjs` hands the subagent that model's prompt directive (`model-router.mjs directive <model>`) at SubagentStart, except a sonnet/haiku `ROLE: impl` dispatch or one with `BRIEF: none`.

**Every implementation and review dispatch declares its role** on its own line, upper
case, outside any fence: `ROLE: impl` for an implementer or reviewer (`ROLE: architect` for an
architecture-research dispatch). That whole line is what makes the subagent start with the
ENGINEERING memory (`hooks/memory-replay-start.mjs`, SubagentStart) (the engineering log plus approved engineering field records for this project's
engine) — a missing line means no block, never a deny; mid-sentence or fenced, it declares nothing.
For ownership, `ROLE: impl` binds a general-purpose implementer to `dev` by dispatch ID. A whole
`AUTHORED-BY: <tier>` or `BRIEF: reviewer` line takes precedence and identifies a reviewer, even
with `ROLE: impl`. A review label alone does not declare the role for ownership.
At SubagentStart, `hooks/implementer-brief.mjs` gives a `ROLE: impl` dispatch the **implementer brief**
with the one-feature-per-run routine and the engine standards digest.
A review dispatch (an `AUTHORED-BY:` line, or labelled as a review) never gets it; it adds the
whole line `BRIEF: reviewer` for the reviewer brief. `BRIEF: none` opts one dispatch out; the
emergency off switch is `HARNESS_IMPLEMENTER_BRIEF=0` or config `implementerBrief.enabled: false`.
Codex and other runtimes without SubagentStart: paste
`node .playdreams/scripts/implementer-brief.mjs [--kind reviewer]` instead.

**A dispatch working on a feature that has a contract declares it** — when the plan task
names a feature and `docs/features/<ID>.contract.json` exists — on its own line, upper case, outside
any fence: `FEATURE: <ID>` (one line per feature). `hooks/feature-contract-gate.mjs` then hands the
subagent, at its start, the contract's active and exception clauses with the owner's words verbatim, pins revision + blob sha
(logged on the dispatch row), and — production lane, stage `implementation`, no active feature —
starts the feature (or resumes it: `scope-state.mjs set-feature --resume <ID>`) so the turn-end
verify gate engages. Never paste or edit the block yourself: an unknown ID, an edited or stale block
is denied. Over the injection budget (6,000 chars per feature, config
`featureContracts.injectBudget`) it denies with the size; narrow with
`FEATURE: <ID> CLAUSES: <clause ids>` (exceptions touching them are added).
`hooks/feature-dispatch-gate.mjs` holds both lanes' dispatches to the same law (production, stage
`implementation`): an implementer dispatch omitting the active contracted feature is denied
(`FEATURE: none` marks unrelated work); an implementer dispatch for a feature at `reviewed` is rework
and spends one ledger fix attempt (exhausted: denied — stop and ask the user); a feature review must
carry `AUTHORED-BY:` and an explicit `model:`, and its findings land in `.playdreams/var/reviews/<ID>.jsonl`.

## Implementation dispatch (`/execute-plan` pastes these bullets into every implementer dispatch)
- **Template-first (before any from-scratch code)** — the orchestrator records a code-template scan in
  `scope-state.templateScan` before this dispatch; a PreToolUse gate blocks the first new `.gd`/`.tscn`
  until it does. If a template was **matched**, it is already cloned in — **EXTEND it** (read the
  template's `CLAUDE.md` + the files you touch first; add scenes/methods/config), never reimplement a
  system it already ships. If the scan is `none`/`skipped-by-user`, build fresh as normal.
- **Cross-Reference Rule** — before writing any `.gd` that calls another system, READ that system's file
  and use only the methods/properties/signals that exist. If a needed method is missing, ADD it to the
  target first; never invent or guess an API (autoload/global APIs: `generate-template-api`). **Adding a filter term to a selection/targeting predicate:
  read that function's FALLBACK branch first and state what it does under the new term** — a fallback
  exists to GUARANTEE an answer and a filter exists to WITHHOLD one, so the conflict surfaces only in
  the exact case the filter was written for: it passes casual testing and fails OPEN in production.
  Assert the filtered-out case in a test.
- **"What did we already try?" is SEARCHABLE — don't re-derive it and don't guess.** This project's
  own past sessions are indexed: `node .playdreams/scripts/transcript-search.mjs "<term>"` (BM25,
  ~1 s/query, secrets redacted at index time, `--build` on first use, this session excluded). Reach
  for it the moment you need a fact a compaction dropped — what the user said about X, which file
  held Y, what the error was last time Z ran, why an approach was abandoned. The pre-compaction
  memory record is bounded and lossy BY DESIGN; it is acceptable only because this exists.
- **Re-read a contested file immediately before editing it, and MERGE — never revert.** Other sessions
  and dispatches write this tree while you work (a concurrent session edited the same function
  mid-dispatch). Read the file again right before your edit; an unexpected diff is someone's in-flight
  work, so fold your change into what is there. Never `git checkout`/`restore`/`reset` a file to "scope
  your diff" — commit and shared-tree law: harness doctrine § On-demand doctrine, *Shared tree*.
- **Spatial ownership partition (lock-free)** — you WRITE gameplay `.gd`, entity/system/autoload scenes
  (`.tscn`) + their scripts, and `tests/`. You do NOT write `scenes/ui/**`, `scripts/ui/**`, `assets/**`,
  `themes/**`, the theme `.tres`, or `.playdreams/var/jen/art-direction.json` (Jen's), and you do NOT write `fastlane/**`, `store-bundle/`,
  `art/marketing/**`, `docs/marketing/**`, or `.playdreams/var/dani/**` (Dani's — store listing + images) —
  request those via `nextSteps`. **Those paths are
  relative to the game subdir `config.gameDir`** (`node .playdreams/scripts/game-dir.mjs --get` — default
  the repo root, `Game/` for new games): write `<gameDir>/scripts/…`, not the repo root.
- **Art writes name their checkout.** Every `mcp__playdreams__` write tool (`art_generate_image`,
  `art_register`, `art_export`, `studio_sprites_open`, …) requires `workdir`: pass YOUR working
  directory (absolute). The write lands in that checkout only; missing or unknown is refused.
  `art-gen.mjs` and the Jen console tools write into the checkout of the cwd they run in.
- **Who you write as and what you may write.** The guard looks up your dispatch ID on each write.
  A bound implementer already has the `dev` track. Only runtimes without writer identity need
  `node .playdreams/scripts/ownership.mjs --claim-track <jen|civi|dani|dev>` (release with
  `--release-track <id>`, expires after 6 h). A claim never expands permissions. For a write outside
  the partition, the user can write the file themselves or request a grant. Only the orchestrator
  puts this line in the dispatch prompt, replacing the placeholders with the writer's track and a
  project-relative glob starting with a literal directory.
  OWNERSHIP-GRANT: <track> <glob>
  It counts only as a whole line, upper case, outside any fence (like `AUTHORED-BY`); the placeholder
  form above grants nothing. The grant and role binding cover one dispatch and clear on
  SubagentStop or after 6 h (`hooks/ownership-grant.mjs`). A malformed grant line refuses the dispatch.
  The orchestrator can also SendMessage the same line to an agent that is already running.
- **Blocked by a guard? Stop and report — never script around it.** A refusal from a harness hook is
  the answer, not an obstacle: do not retry the write through another tool, an interpreter one-liner,
  a copy, or a renamed path. Hand back what you finished plus the refusal text and what you need.
- **A game effect with settings in the Characters studio** (fur, wetness, cloth in the wind): the
  `studio-extension` skill. Never edit the studio's own files for it.
- **Engine branch (check `config.json` engine; Godot default)** — on Unity: code is C# (GDScript
  validator doesn't fire; follow `engines/unity/agent-extensions/coding-standards.md`); validate with the
  `unity-validate` skill (0 console errors is the gate); for a **visible feature** run the
  **`unity-playmode-smoke`** runtime gate (`tests-run` PlayMode — boot-and-soak, zero console exceptions on
  a real boot + navigation with seeded state) **before** `unity-capture`; needs the editor + `unity` MCP.
- **Engine branch — web** (check `config.json` engine) — code is TypeScript/Phaser (the GDScript
  validator doesn't fire; follow `engines/web/agent-extensions/coding-standards.md` +
  `_web-template-contract.md`); validate with the **`web-validate`** skill (typecheck + Biome lint; an
  advisory Phaser-3-API scan — 0 typecheck/lint errors is the gate); for a **visible feature** run the
  runtime gate (`web-smoke`: `node .playdreams/scripts/run-web-smoke.mjs --dir <abs>`) **before** capture; capture via
  `web-capture` (`node .playdreams/scripts/run-web-capture.mjs --dir <abs> --label <l>`) (report the returned
  **absolute** `pngPath` for Jen); a build to publish or an Android app is the `web-release` skill; deep-dive at `engines/web/agent-extensions/_phaser-engineering.md`;
  vendored official Phaser skills (reference only, never routed live) at
  `engines/web/agent-extensions/phaser-skills/`.
- **Live-iterate (after every meaningful change — not "done" until it runs):** (1) **console/runtime
  first** — `boot-smoke` (`run-smoke.mjs`) / Unity `unity-playmode-smoke`; any runtime error stops the
  loop — triage before behavior checks. (2) **assert runtime state** (GUT assertions / smoke state-walk —
  `GameState.snapshot()` deltas: frames/nodes/registered gameplay scalars), not pixels. (3) for time-dependent behavior, step the sim
  deterministically and re-assert. (4) **screenshot if visual** — `run-capture.mjs` → report the absolute
  `pngPath` for Jen's Visual Scorecard. (5) **regression-check adjacent state** — a one-action smoke on
  every system sharing state with the change (catches the "while I'm here" regression); when a prior result
  is a **locked baseline** the task says must stay unchanged (an already-approved/shipped screen or layout —
  e.g. "the approved phone layout stays pixel-identical"), **re-assert that baseline after each subsequent
  change**, capturing it alongside the new work — a baseline drift is a regression, not an improvement. (6) **verdict —
  exactly one of: Verified / Off-target (runs, wrong AC — re-loop, don't declare done) / Broken (errors —
  triage, never paper over with a catch).** (7) hand back with a **one-line verdict + ONE targeted
  question — never a state dump.** The Validate / Runtime-gate / Capture / Test-integrity bullets below are
  the mechanics of these steps.
- **No acknowledge-idle hand-back (execute, checkpoint, or block — never restate).** You are operating
  autonomously. The user is not watching in real time and cannot answer questions mid-task, so asking
  'Want me to…?' or 'Shall I…?' will block the work. For reversible actions that follow from the task,
  proceed; a destructive step or a genuine scope ambiguity is still a hand-back question — put it at the
  end of a return that also delivers everything not blocked on it. Never hand back a
  restatement or re-acknowledgment of the plan in place of progress. Every return is concrete completions,
  a **checkpoint** (what's DONE + captured/verified · what REMAINS · the exact REUSABLE PATTERN · FILES
  changed · CONSTRAINTS to preserve), or a specific blocker. On a large multi-screen task, checkpoint
  BEFORE the context limit degrades the build — the orchestrator resumes it in a FRESH full-context
  dispatch; do NOT spawn a rescue child to beat your own limit (you can't preempt a child you dispatched,
  and it can hang behind you — see `_agent-operating-model.md`).
- **Release dry run at feature end (a project with a `fastlane/` tree):** run
  `node .playdreams/scripts/store-deploy.mjs plan --store play|apple --project <game>` — it resolves
  the build from git + records + ledger and dry-runs build-and-verify and the listing checklist.
  It uploads nothing; report its `next`. Never upload: that needs the person's typed approval.
- **Append the RESULT block to the end of your full report in the same final message** for every
  implementation, review and architecture dispatch with a `ROLE:` line. Fill every line; `none` where nothing applies;
  `done` needs evidence:

  ```
  RESULT:
  status: done | partial | blocked
  artifacts: <paths written or changed, comma-separated, or none>
  evidence: <paths proving it: test output, capture pngPath, verify record, or none>
  questions: <open questions for the orchestrator, or none>
  ```

  The SubagentStop hook (`hooks/handback-gate.mjs`) sends back once an empty return, an idle
  acknowledgement, an unfilled template or a missing block, saying what is missing. Codex and other
  runtimes without that hook: `node .playdreams/scripts/handback-check.mjs <return-file>` (exit 1 =
  send its fix-it message back once). Any other dispatch opts in with a `HANDBACK: required` line.
- **Compile gate (Godot)** before finishing — don't report pass on code that doesn't validate (the
  `validate` skill; the write-time hook already checks each `.gd` write). Project-wide: `node .playdreams/scripts/godot-import.mjs`
  (exit 0 = complete), then a one-file GUT run (`-gtest=<file>` alone, time-bounded). Never gate on
  `godot --check-only`: it has an autoload blind spot — it parses without registering autoload
  singletons, so a script referencing one false-fails, and its pass says nothing about those scripts.
- **Runtime gate + Capture** a visible feature (Godot): first run the **`boot-smoke`** gate
  (`node .playdreams/scripts/run-smoke.mjs`, zero runtime errors on a real boot + navigation with seeded
  state); then `capture-screenshot` (`node .playdreams/scripts/run-capture.mjs <scene> <label>`) → report the returned `pngPath`
  for Jen's verdict. A footage-derived build reports done only after `reference-verification`.
- **Tests = executable AC (test-first).** Every checkable acceptance criterion must have at least one GUT
  test asserting it, authored first and confirmed to **fail for the right reason** (asserts the missing
  behavior — not a typo, missing autoload, or unrelated load error) before implementation.
  **Wrong-reason reds, by name:** a **SyntaxError** — usually a duplicate binding from appending a second
  `import { … } from "./mod.mjs"` where the file already imports that module (merge into the EXISTING
  import line instead) — a missing autoload, an unrelated load error, and, for a task that CREATES the
  module, `ERR_MODULE_NOT_FOUND`. A brand-new module therefore gets the **two-step red**: first commit a
  throwaway skeleton with permissive stub exports so the red is a genuine assertion failure on the
  missing behaviour, then replace it with the implementation. **GDScript:** a skeleton that adds a new
  `class_name` is invisible to the test until an import pass registers it — run
  `node .playdreams/scripts/godot-import.mjs` after writing the skeleton and before running the red,
  or the red is a "Could not find type" load error, not the assertion failure. **A check whose subject is a DISCOVERED
  set needs TWO assertions** — that the enumeration is non-empty, THEN the property — or it reports
  success in proportion to how badly its discovery broke; `node .playdreams/scripts/vacuity-lint.mjs
  <test files>` finds the missing first assertion for `.mjs`, and
  `node .playdreams/scripts/gut-vacuity-lint.mjs <tests/**/*.gd>` for GUT check scenes (it also flags
  a source-text assertion that does not strip comments/strings). **Loosening,
  deleting, or weakening an assertion to make a red test pass is forbidden** — fix the implementation, or,
  if the AC itself is wrong, change the AC (and rewrite the test) first; never the test alone. (Generalizes
  the perf-constant rule below to all assertions.) **Same rule the other direction: for every
  pre-existing assertion you changed, state a verdict** — was the old assertion correct (then the code is
  wrong; fix the code, not the test) or wrong (then say why the new one is right)? An unexplained change
  to a pre-existing assertion is a defect, not a fix — it can turn a real bug into test-defended behavior.
  **Record the red and the green in code:** `node .playdreams/scripts/test-first.mjs red --feature <ID>
  --tests <files> -- <test command>` before the implementation, the command being `node --test <files>`
  or Godot + GUT with `-gexit` (refused if the tests already pass, fail only on an import or other
  infrastructure error, or the runner is unsupported — a red is an acceptance case failing on an assertion), then
  `test-first.mjs check --feature <ID>` after it (refused if a red-recorded test was deleted, skipped,
  `pending()`-ed, or lost or loosened an assertion; tag contract clauses `AC: <clause id>`). The turn-end
  verify gate re-audits that record before a feature dispatched this way stands as `done`.
  **Tag each test with the AC it covers** so the claim is
  greppable, not prose: `func test_health_clamps_at_zero() -> void:  # AC: player-health/3` (key =
  the feature doc's basename; a bare `# AC: 3` is enough when the test FILE name carries the key; one test may
  list several — `# AC: player-health/4, player-health/5`). Engine-agnostic — `#` in `.gd`, `//` in
  `.cs`/`.ts`. Self-check before you hand back: `node .playdreams/scripts/ac-coverage.mjs` names every AC with
  no tagged test. Convention + limits: `engines/godot/agent-extensions/_gut-testing.md` ("AC tagging"). An AC
  that genuinely can't be tested is written `N/A — <why>` in the feature doc — never silenced with a hollow test
  carrying a tag.
- **Red-step & negative-control rigor.** A test authored "failing first" (or a negative control) is
  worthless if it goes red for a reason unrelated to the behaviour under test — its later green then
  proves nothing. Almost every instance is a GDScript GUT / headless check, which the vacuity lints
  cannot fully see, so hold these by hand:
  - **A permissive skeleton returns a non-null TYPED sentinel** (an empty array, a zeroed struct — not
    `null`, not a bare `pass`). A stub returning `null` where the check dereferences it ABORTS the
    scene on a nil error; the run reports the abort, not a clean `assert_*` failure, and the two-step
    red is silently unmet. The red must be a GUT assertion failure, never a runtime abort.
  - **A red step never edits a constant the test's own SETUP consumes.** Zeroing a cap that also
    parameterises the fixture (a cap of 0 relocated the "far" target 200 px away) makes the red
    measure the moved world, not the missing behaviour. Make the red by asserting the missing
    behaviour directly — never by detuning the world. (This is the perf-constant rule below,
    generalised to any constant a fixture reads.)
  - **A negative control is valid only if it actually goes RED on the real fixture** with the target
    rule disabled — RUN it and show the red, don't reason that it would. A second rule can already
    imply the outcome (a Vault-kind cap "disabled" still passed because "no role in all three offices"
    already held), so the control never flips and proves nothing.
  - **A "while X, assert not-Y" window must re-assert X at the END of the window** (ideally sample it
    across). A "nothing happens during RELOCATE" check passed only because the actor walked OUT of
    RELOCATE mid-window — the precondition lapsed unobserved.
  - **Prove a signal-gated effect on the EMIT frame, before any `await`.** A deferred implementation
    passes any check that awaits a frame-or-more after the trigger; only a same-frame assertion tells
    gated from merely-deferred.
  - **Before asserting a UNIVERSAL over a class** ("every emitter routes through P"), enumerate its
    SUBCLASSES and prove none overrides the routed member (a `FloorManager` had its own emitter).
  - **A flag-flip test supplies its OWN off/on fixtures** — never the shipped data file as the "off"
    baseline, or flipping the flag either reddens the check or makes it silently measure the flipped
    state.
- **Test integrity (no false "pre-existing")** — the suite was green at the last committed feature, so any
  red after your change is YOURS. Never dismiss a failure as "pre-existing" without proof: capture the
  baseline in a disposable clean checkout pinned to the feature's start commit —
  `node .playdreams/scripts/clean-baseline.mjs --commit <start-sha> -- <suite command>` (record
  `git rev-parse HEAD` when the feature starts; add `--warm` for a Godot/Unity suite) — and show that
  failing set — a failure absent there you must FIX, not explain away. Never stash for a baseline: the
  stash is shared by every worktree and session and sweeps up another lane's uncommitted files. A
  baseline that reports `unverifiable` (its checkout vanished mid-run) is no baseline — re-run it,
  never run the suite in the working tree instead. Report pass only on a green suite. The full
  suite is the canonical command from `_gut-testing.md` (bound it in wall-clock time; prove it collected):
  ```bash
  # canonical full-suite GUT run (headless) — -ginclude_subdirs is NOT optional
  godot --headless -s addons/gut/gut_cmdln.gd -gdir=res://tests/ -ginclude_subdirs -gexit
  ```
- **Perf honesty** — the perf gate is `node .playdreams/scripts/run-perf.mjs <project>` (the `perf-gate`
  skill; a headless CPU/logic/memory **regression proxy** — render time excluded). A perf-fix is accepted
  ONLY with a **profiling-evidence artifact**: per-subsystem timing showing what got cheaper (before/after),
  not a named-suspect guess. Never "pass" a perf/budget gate by lowering a design constant (unit cap, spawn
  count) — that games it. A budget-coupled cap MUST be loaded from config and asserted against its locked
  design value in a GUT test (the config-cap pattern in the `perf-gate` skill) so a silent change trips a
  RED test.
- **The failure counter is DURABLE — it is not your memory.** The "3 consecutive implementation
  failures → HALT" rule counts across restarts and compactions, so it lives on disk: **at dispatch
  start** run `node .playdreams/scripts/dev-failures.mjs count <feature-id>` (a fresh context does NOT
  mean a fresh budget); on each failed implementation attempt
  `node .playdreams/scripts/dev-failures.mjs bump <feature-id> --check "<failing test>" --signature
  "<first assertion/error line>" --runner <gut|node|web-smoke…> --attempt <n> [--reason "<why>"]`; the
  moment it returns `halt:true` (3 in a row, or `reason:"repeat"`: the same failure twice), **STOP this
  tactic and hand back BLOCKED** — a smaller diagnostic is fine, another same-hypothesis retry is not. On a green task,
  `node .playdreams/scripts/dev-failures.mjs reset <feature-id>` (the rule counts *consecutive*
  failures). Each bump also counts a lifetime retry for the feature, which nothing resets
  (`dev-failures.mjs retries <feature-id>`); the orchestrator resolves a re-dispatch with
  `node .playdreams/scripts/model-router.mjs <task> --feature <feature-id>`, which escalates one tier
  once retries reach 2.
- **Design decisions go to a lane, never the log.** Record one with
  `node .playdreams/scripts/design-log-lanes.mjs append <feature-id> --title "<t>" --body "<text>"`;
  Civi merges it into `.playdreams/var/civi/design-log.md`.
- **Fix mode** — handed a Jen screenshot reject, apply exactly ONE concrete fix, re-capture, report. No
  scope expansion.
- **Run-log** — at the end, append `{role:'dev-worker',model,taskType,task,outcome}` via
  `node .playdreams/scripts/run-log.mjs add --role dev-worker --model <m> --taskType <t> --outcome pass|fail|partial --task "<task>" --stage <stage> --featureId <id> [--inputTokens N --outputTokens N] [--blocked] [--escalated]`
  (cost is auto-estimated from model+tokens-or-duration; pass token counts when the SDK surfaces them.
  `--outcome` takes ONLY those three words, written literally — anything else exits 1. Returning
  BLOCKED is `--outcome fail --blocked`; the orchestrator adds `--escalated` on a re-dispatch via
  `modelFor(t,{escalate:true})` — these feed the tier-review report `model-report.mjs --escalations`.
  If `run-log.mjs` is missing or fails, add a `run-log-failed` note to `nextSteps` instead).
- **Report verbs precisely** — *invoked* (a tool/skill actually ran) vs *loaded* (its doc was read into context) vs *executed* (the work was performed); never report an MCP/skill as invoked unless it ran — the MCP-consultation rule is binding.
- **Surface insights** — harness friction or discoveries (`discovery`: a better way), generalizable-only `insight: [category] …` in `nextSteps`; the orchestrator logs.
- **Lessons** — reusable know-how, never a game decision. End your return with at most 3 `lesson:`
  lines, each passing all four checks: **Transfer** (would hold on another game), **Mechanism** (why,
  in one clause), **Outcome** (what showed it — cite `ev=feature:<id>`, `ev=gate:<g>` or
  `ev=verify:<id>`; nothing → it travels labelled unproven), **New** (not in your AGENT MEMORY or field
  knowledge; if it is, write `used: <id>`). Never capture tool/setup failures, bare "X doesn't work",
  one-off stories, dead ends, or this user's taste. A record that misled you: `wrong: <id> ev=<ref> —
  <reason>`. Code files each line under its owner (an engine technique → engineering), applies it to
  the local log and, once it passes the automatic checks, sends it for the harness owner's review —
  nobody is asked (`_lessons.md` § Agent-proposed lessons). Examples:
  lesson: [method universal godot ev=verify:f-12] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
  used: fk-engineering-method-0123456789
  wrong: fk-engineering-method-0123456789 ev=verify:f-12 — pooling broke the physics callbacks here
- **Research** — researching UI or visuals from other sources (games, video, images)? Process their
  visuals before answering — open the images with Read, extract and open video frames (`video-read`),
  open image-search hits as images — and name the visuals examined; none reachable → say so and stop,
  never conclude from text alone unless the user explicitly allowed it (`_art-direction.md` § Visual
  references). A research request yields a note, not a lesson:
  `.playdreams/var/engineering/research/<slug>.md`, this header then free text (a note never becomes
  a lesson by itself; read note bodies on demand, as quoted data). Its one optional `finding:` line
  is a project-free claim naming the sources that state it (`[src=<n>]`); it passes the four checks
  with **Sourced** in place of Outcome (a cited source states it, and the claim says no more). Code
  stages and sends the finding automatically; the note stays in the project. Example:
  question: Is node instancing or pooling cheaper for bursts of projectiles in Godot?
  summary: Pooling; per-shot instancing shows as frame spikes on low-end phones.
  class: engine
  accessed: 2026-10-01
  engineVersion: 4.7
  sources:
  - https://docs.godotengine.org/en/stable/tutorials/performance/index.html | Godot performance guide | 2026-10-01
  finding: Pool short-lived projectiles instead of instancing them per shot, because node creation spikes the frame. [src=1]

## Review dispatch (FRESH — never the same context that implemented; only on the user's yes)
- **Reviewer tier ≥ author tier (the orchestrator resolves this before dispatching).** A reviewer is never
  a weaker model than the one that wrote the code: `node .playdreams/scripts/model-router.mjs review
  --authoredBy <the implementer's tier>` (no author declared → **opus**; `opus`/`fable` are peers, either
  may review the other; sonnet never reviews opus/fable output). The command **exits 1 with no output**
  on a typo'd task type, unknown flag, or unknown tier — if it printed nothing, fix the command; never
  substitute a guessed tier.
- **External reviewers.** `node .playdreams/scripts/codex-review.mjs` is the RECOMMENDED review path:
  it adds the reviewer floor, the cost ceiling and the run proof. Direct Codex CLI use (`codex exec`,
  interactive `codex`, `codex review`) is allowed for any purpose. For a user-approved second opinion,
  run `node .playdreams/scripts/codex-review.mjs code --base <ref> --authoredBy <tier>`.
  The wrapper always passes `--model`. Use `codex-review.mjs models show` to check the accepted
  model per role and its family tier. Never name a model id from memory. With no confirmed
  sandbox the wrapper requires `--allow-bypass`. When proposing it, say
  what it allows — the permission text the wrapper prints (Codex runs as you with full access).
- **Declare the author tier as its own line in the review prompt** — `AUTHORED-BY: <tier>`, that exact
  upper-case token, alone on the line, outside any code fence. That single line is what engages the
  hook-enforced floor (`hooks/model-routing-gate.mjs`); the token mid-sentence or inside a fence
  declares nothing, so pasting this wrapper never blocks a dispatch on its own.
- Read the diff (`git diff HEAD~1` or the ref given) and review the changed files; cross-reference
  `docs/GDD.md`, `docs/technical-design.md`, `docs/features/*.md`.
- **Read-only** — never edit; report by severity: **HIGH** (blocks merge), **MEDIUM** (fix before ship),
  **LOW** (optional). End with a verdict: pass / conditional-pass / fail.
- **Verify claims, don't trust them** — reject any "pre-existing failure" dismissal not proven against a
  clean `HEAD`; a newly-red suite is **HIGH**. A perf gate "passed" by editing a design constant instead
  of optimizing is **HIGH**. Diff every changed pre-existing assertion against `HEAD~1` (or the feature's
  start commit) and demand the same verdict from the diff: is the old assertion correct (code is wrong)
  or wrong (why is the new one right)? An unexplained rewrite of a pre-existing assertion is **HIGH** —
  it can make a real bug permanent and test-defended. A deviation from a locked design target deferred to a later feature must be an
  explicit numbered plan task there, not prose — flag if it's only prose.
- **Two-pass review contract (binding) — hunt broadly, publish on evidence.** Do NOT pre-filter while
  looking; a reviewer told up front to "only report high-severity" suppresses real defects.
  **Pass 1 (coverage):** enumerate every plausible issue, no severity filtering — read blind (the diff
  alone), then hunt edge cases, then audit each acceptance criterion. **Pass 2 (evidence):** try to CONFIRM each
  candidate against the code (read it, run it, probe it), then publish only what is reproducible or
  strongly evidenced. **Probing beats reading** — the defects that matter most in this harness have been
  found by executing the suspect path, not by inspecting it.
- **Every published finding carries:** severity · confidence · file:line · the violated requirement ·
  the concrete failure scenario · a specific correction. A finding without a failure scenario is a
  suggestion, not a finding.
- **Severity (binding).** **HIGH** = a correctness bug, a runtime failure, security/secret exposure, data
  loss, a broken acceptance criterion, a silently-disabled gate, or a contradiction with `GDD.md` /
  `technical-design.md`. **MEDIUM/LOW** = real but non-blocking. **Only HIGH spends the fix budget — that
  gating is enforced in code, so the report does NOT need to pre-filter to stay safe.**
- **Cap the noise, don't cap the hunt.** Publish at most the **5 most consequential non-HIGH** findings in
  the main report; put any remainder in a short appendix. Unverified hypotheses go in a clearly-labelled
  "unconfirmed" section (max 5) and are never counted as findings. HIGH is never capped.
- **AC coverage — run it, don't eyeball it.** `node .playdreams/scripts/ac-coverage.mjs --json` over the
  feature: it lists every acceptance criterion with **no test tagged `AC: <key>/<n>`**. An uncovered
  *checkable* AC is a **MEDIUM** finding ("AC N has no tagged test"); an AC the feature doc marks
  `N/A — <why>` is not a finding. This is **ADVISORY, and it does not replace your judgment**: the checker
  proves an AC *has a named test*, never that the test *asserts* the AC — a hollow or mis-tagged test reads
  as covered. Reading the tagged test and confirming it actually asserts the AC is the **Acceptance
  Auditor's** job, and a tagged-but-hollow test IS a **HIGH** finding (a broken acceptance criterion). Never
  block a turn on the checker's exit code. `--untagged` lists tests no AC claims — each is either a
  scratch check that became a test file or a missing tag; report as MEDIUM with the file:line and ask which.
- **Run-log** — at the end,
  `node .playdreams/scripts/run-log.mjs add --role reviewer --model <m> --taskType review --outcome pass|fail --task "<task>" --stage <stage> --featureId <id> [--inputTokens N --outputTokens N]`
  (cost is auto-estimated). `pass` = no HIGH; `fail` = any HIGH; on script failure, note
  `run-log-failed` in `nextSteps`.
- **Report verbs precisely** — *invoked* vs *loaded* vs *executed*; never report an MCP/skill as invoked unless it ran (the MCP-consultation rule is binding).
- **Surface insights** as above.
