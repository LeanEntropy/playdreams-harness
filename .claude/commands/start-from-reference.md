---
description: Start a new game from a reference game — name, developer, reference links and one gameplay video. The third way in, beside /new-game and /setup-game (an existing game).
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name start-from-reference`

You are the orchestrator starting a game **from a reference**. This is the third intake route: the
other two begin from an idea (`/new-game`) or from code that already exists
(`/setup-game`, once the harness is installed in it); this one begins from a game somebody already shipped.
It ends where they do — an initialized gate ledger and a project in the normal production lane.

**The governing principle, and it decides several judgement calls below:**

> *Do not build against a reference CODEBASE — build against a reference VIDEO. The generated code
> should LOOK roughly like the same game but it CANNOT have the same code.*

Code similarity is not a goal, not a metric and not evidence. Where the video and any reference
implementation disagree, **the video wins** — a source tree may be a different version, a different
level, or dead config nothing loads.

This command **orchestrates**; the depth lives in skills, each invoked at its step. Do, in order:

1. Ask for the four inputs and capture a working title: **name**, **developer**, **reference links**
   (store page / official site — whatever the user has), and the **path to one gameplay video**.
   Then ask the **target platforms** once (**web, mobile (Android/iOS), or both?**) — the harness
   assumes none. **If Android or iOS is among them, ask the base target device in the same breath,
   one per mobile platform:** *which phone must this game run well on?* ("Pixel 5", "Galaxy A51",
   "iPhone 13") — capture the human name AND the identifier a test matrix uses (Test Lab calls a
   Pixel 5 `redfin`; `firebase test android models list` is the lookup). A **web-only project is
   never asked**. Tier 3 requires a device-farm claim to list the physical models it ran on, and
   without a declared base device that list is compared against nothing. Ask, in the same breath, that the footage contain **no ads** — and say why: an ad
   poisons the palette and art direction derived from these frames, produces confident claims about a
   different product, and is third-party copyrighted creative. That answer is a **declaration**, and
   the matrix records it as one; the harness does not detect ads.
   - **Lane is always `production`.** A shipped reference game has already proven its core loop, so
     there is no fun to find; what this lane needs is implementation quality and feel fidelity.
   - **Engine: chosen at the engine gate as for any project (Godot default).** Runner-owned producers
     exist for Godot; Unity and Web routes end `done-unvalidated` until their arcs land, and say so.
2. Initialize the gate ledger in **reference** mode:
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.initState({name:'<title>',mode:'reference',lane:'production'})))"`
   then stamp the chosen targets (subset of `web,android,ios,windows`; `windows` is Godot only):
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setTargets(m.loadState(),['android'])))"`
   then, for each mobile platform targeted, the base target device from step 1:
   `node -e "import('./.playdreams/scripts/scope-state.mjs').then(m=>m.saveState(m.setBaseDevice(m.loadState(),'android',{model:'redfin',label:'Pixel 5'})))"`
   (`baseDeviceNeeded(loadState())` prints which platforms still owe one — `[]` for web-only.)
   Then record the reference game's **genre** (a question, never a gate) as a taxonomy id:
   `node .playdreams/scripts/scope-state.mjs set-genre <taxonomy-id>` (an unknown id exits 1 and
   prints the nearest ids — confirm one with the user).
   Then record the game directory (mandatory — the full game lives under ONE directory):
   `node .playdreams/scripts/game-dir.mjs --set Game` (sets `gameDir` AND `gameDirMode: "subdir"`).
3. **Run the intake** — invoke the `reference-game-intake` skill and follow it end to end: title
   criteria **including the dimension branch**, the capture brief (`footage-clips.mjs`), one store
   lookup, footage spans, **per-span** camera classification, the user validating the span set in the
   Companion, then the capability matrix. Model tier for the lookup/research work: resolve `research`
   (`node .playdreams/scripts/model-router.mjs research`); never hardcode.
   **Raw video never enters your context** — the scripts return compact JSON and you may view at
   most three sanity frames.
   **Only the core-loop clip is required.** More footage means fewer guesses, but a clip the user
   cannot film is never a refusal: it becomes a named unknown carrying the line that would resolve it.
   Show the capture brief verbatim, early — before the user goes off to record.
   **The cheap path is the sanctioned one:** `video-read … --spans <core-loop span>` at native fps;
   `--min-event-ms` refuses a rate that cannot resolve the mechanic, and prose from an ad-hoc frame
   dump is never a substitute.
   **Two questions are load-bearing and the stamp throws without them:** the **dimension** and
   **whether further footage can be obtained at all**. **A 3D target is NOT refused** — it marks the
   route `unvalidated`, a status that travels with every artifact it produces. The dimension-neutral
   half of the method applies in full; the checks calibrated on the 2D corpus (the content/container
   band, `reference-compare`'s layout invariants) report **UNVERIFIED rather than PASS**, by name, with
   what each would need. Read the harness dev repo's 2026-08-11 method-generality report before a 3D
   route — analysis, not a workflow, and nothing in it has been run. If footage cannot be obtained,
   every coverage gap is permanent and the intake report leads with that.
4. **Record the builder's isolation, then stamp the intake.**
   `node .playdreams/scripts/reference-isolation.mjs --record` writes which isolation this
   machine actually has: **`no-declared-root-present`** (no protected root is declared, or none
   of the declared roots exists here — **that is all it says**; nothing searched the machine for
   an undeclared copy, and no check of this shape could) or **`protected-roots`** (the reference
   IS here and the installed hook DENIED a probe read — proven, not recorded on trust, and still
   a **speed bump against accident**, because `node -e`, a child process, git plumbing, a symlink
   or an MCP server all walk around a hook that reads the spelling of a tool call). A record made
   in the SUPERVISOR session is refused: the one session allowed to read the reference cannot
   attest the builder's isolation. The decidable control is downstream — the **leakage canary over
   builder output**, which the route runs and which blocks when it cannot.
5. **Stamp the intake.** `scope-state.mjs stamp-reference-intake --status validated` **throws** unless
   a title exists, the user validated at least one footage span, and no load-bearing capability
   dimension is unknown. Do not work around it: an intake that cannot be stamped is an intake that is
   missing evidence, and the honest move is to go get the evidence or record
   `--status refused --refusal "<what stopped it>"` and stop.
6. **The absence list — BEFORE anything is built.** Invoke `reference-absence-list`. The screen
   inventory, every question the footage cannot answer classified **resolution / coverage / unfilmed /
   observability**, and a **coverage argument per element family** derived from the game's own rules.
   It is a **deliverable**, not a note. Read the coverage gaps to the user as a shot list and **wait**:
   new footage is the only thing that closes them, and building first is how the last run invented five
   rules it never saw. `node .playdreams/scripts/reference-absence.mjs --file
   .playdreams/var/reference/absence-list.json` must exit 0 — the `reference-production-gate` PreToolUse
   hook refuses game code (new **and existing**), art writes and design documents until it does.
   **Asking is not answering:** a `requested` clip does not unlock production; only the footage arriving
   does, or an explicit recorded `scopeReduction` naming what the build is dropping.
7. **Evidence normalisation — BEFORE the brief, not after the GDD.** Every footage-derived
   number the brief will rest on becomes a **measurement record**:
   `node .playdreams/scripts/reference-measurements.mjs --file .playdreams/var/reference/measurements.json`
   must exit 0. Each record carries a four-part `(clip, frame, extraction, fps)` citation, its kind,
   and the fields that kind requires — a **layout** constant records the aspect and resolution it was
   read at; a **structure** claim is anchored to its property kind, never unconditionally to the
   start: `startAnchored` with the progress readout cited as reading zero (or `remainderOnly`) for an
   EARLY property (`initial-count`, `resource-budget`), or a registered `spanRef` with
   `revealEvents`/`closure`/`population` for a LATE one (content census, depth, capacity, termination,
   spawn budget, reveal order) — see `reference-measurement-anchoring` rule 2; a frame chosen by a
   selector records the validity gate that proved the screen was in a normal render state. Anything the
   footage does not support is stamped unknown
   here rather than argued about later. **The validator stamps the `evidence-normalised` stage itself**
   on success — there is no stamp command, because a stage must be backed by work rather than by the
   availability of a command.
   **Civi receives only validated measurement records and absence-list ids** — never a raw frame, never
   an unanchored number. `reference-stages.mjs` derives this from the artifacts themselves — a
   stage happened if its artifact exists and validates — so there is no stamp to forget and no
   ledger to disagree with the work.
8. **Template-first scan**, exactly as `/new-game` does it — run
   `node .playdreams/scripts/match-template.mjs "<title + core mechanic>"`. If nothing matches, record
   `none` with `node .playdreams/scripts/match-template.mjs "<title + core mechanic>" --record-none`.
   On a match, STOP and ask the user whether to build on it. On yes, run
   `node .playdreams/scripts/apply-template.mjs <id>`. If they prefer to build fresh, ask them to
   record `skipped-by-user` themselves with the `!` prefix (`_workflow-detail.md`; a hook denies the
   agent's own stamp).
   A template is a **starting implementation**, never evidence that the build matches the reference;
   say that to the user in those words. A PreToolUse gate blocks the first new `.gd`/`.tscn` until
   this is recorded.
9. Set stage to `discovery` and dispatch Civi (Task subagent_type=civi) to write `docs/game-brief.md`
   — with the intake report **and the absence list** as primary source material: the validated spans,
   the measured core mechanic, and, just as loudly, the carried unknowns. **From here this is an
   ordinary production project**: Gate A (Jen, art direction — greybox for this lane), Gate B (GDD),
   the engine gate, technical design, Gate C. The intake report is evidence those stages design
   against; it replaces none of them and skips no gate.
   **The design checkpoint has teeth:** the same production gate refuses game code and art — never the
   brief itself — while the brief carries an untagged or unbacked mechanics claim (`design-provenance.mjs`).
10. **Any measurement taken off the footage, at any later stage, obeys `reference-measurement-anchoring`.**
   Paste its constraints into the dispatch that takes the measurement — a four-part frame citation
   `(clip, frame, extraction, fps)`, the anchor a structure claim's property kind actually requires
   (start-anchored for an EARLY property, a registered span for a LATE one — never the reverse), the
   clip and aspect recorded on every layout constant, a coordinate round-trip back to pixels, and
   residue decided from the footage rather than by diffing an implementation. *"The right property on
   the wrong frame"* is the single most repeated failure this route has produced.
11. **Any art produced from the footage obeys `reference-art-production`.** Paste it into the art
   dispatch. Its load-bearing rules: pick the context where the element appears **isolated** and let the
   region's **own measured disqualifier block**; prove the reference **has** the element before making
   one; find the fully-exposed frame **before** building any estimator; every producer is a **committed,
   tested script with a recorded invocation** — no scratch producers, *including for "just one plate"*;
   identity binding is a separate mandatory step for any index-addressed family; fix the rung, the
   attempt budget and the named fallback **before** attempting, and drop a rung on exhaustion.
   `art-extract` now **refuses at the producing boundary**: a region whose own measurement disqualifies
   it produces **no PNG and a nonzero exit**. `--allow-baked-region` takes the lower rung deliberately,
   and the output is `<label>.baked-region.png` with `promotable: false` — a different artifact under a
   different name, never an extracted element.
12. **One route verifier. One declarative manifest. One result.**
    `node .playdreams/scripts/reference-route.mjs` reads `.playdreams/var/reference/route.json`,
    which **declares every input the route needs**. It asserts the enumeration before testing any
    property; runs the measurement ledger **first**, whose failure stops the rest because everything
    downstream cites ids it would not have; then runs every declared verifier — per-asset audits,
    identity manifest, role bindings, artWired, scene binding, **content ratio**, isolation, the
    **leakage canary**, GDD provenance **with `--measurements`**, player-driven, the capture and the
    **reference comparison**. Each invocation is recorded with its argv, exit code and output hash.
    **A missing input is a BLOCKING failure naming the field** — never a silent N/A, because "the
    argument wasn't passed" and "the check passed" must not produce the same colour.
    **There is no way to type a verdict.** Completion is generated from what ran; the result *is* the
    record, bound to the current **bytes** of the declared build manifest. On an **unvalidated** route
    the result carries `mayClaimVerified: false` and names every check that could not judge the build,
    why, and what it would need — so a first run on a new dimension produces evidence rather than a stall. A run that passed before
    the last edit is stale. On success the verifier stamps its own `verified` stage.
    Then invoke `reference-verification` for the parts no runner can do: land every new check against
    a frozen, hash-pinned bad corpus, demonstrated firing then passing; remove global tints and scrims
    **before** any capture used to grade art; sequence stages sharing a capture under one owner.
13. **The GDD is the terminus** — invoke `reference-gdd-terminus`. `gdd-provenance.mjs` must exit 0:
    every mechanics claim carries `[observed]` / `[inferred]` / `[user-specified]` /
    `[unknown-unfilmed]`, and an `[observed]` claim must cite a measurement id the ledger contains.
    An inference is never promoted to a rule, and an `unknown-unfilmed` is never filled to make a
    document read complete. **A reference project at stage `done` is BLOCKED by the Stop hook** until
    the route result is a fresh PASS for every required check against the current tree.
14. Log the routing decision to the run-log (role=orchestrator, taskType=route).

**Stage state is DERIVED, not stamped.** `node .playdreams/scripts/reference-stages.mjs` reads the
artifacts that already exist and already validate, and answers the only two questions anything gates
on: **`productionMayStart`** (the absence list permits production AND the measurement ledger validates)
and **`mayFinish`** (the route result is fresh and complete). There is no workflow ledger. The previous
one kept a seven-stage graph that never recorded a stage on any real run and could not have — its first
stage had no producer, so every later stamp silently failed — and a second source of truth nothing
writes to is worse than none. A validated artifact is a stronger claim than a stamp anyway: a stamp says
somebody ran a command, an artifact says the work produced something that still holds now.

**Say these out loud, once, at hand-back — they are the point of this route, not fine print:**
greybox art only (no asset extraction); the capability matrix's carried unknowns are the reason
nobody may call the result a finished game — **read each one with its remedy**, so the user knows
exactly which extra clip would close it; if `footage-obtainable` is false, **lead** with the fact that
every coverage gap is permanent and `mayClaimComplete` stays false for the life of the project; the
target device class and performance budget are **not decided** and this route does not invent them; and
**commercial cloning requires actual legal counsel** — the harness organises that conversation, it does
not replace it. **The route cannot be called `done` without a passing controls witness**
(`play-witness.json` + `controls-witness-godot.mjs --run --record`) — pressing Play is not proof the
controls work. **Every gate names the unmet stage** from `reference-stage-order.mjs`; run
`node .playdreams/scripts/reference-stage-order.mjs` to see where the project stands.

Never advance a production-lane stage without checking `.playdreams/var/state/scope-state.json` first.

$ARGUMENTS
