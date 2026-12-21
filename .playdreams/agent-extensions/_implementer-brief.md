<!-- The IMPLEMENTER brief (plan 4.3, owner decision D1: a general worker plus a brief; an engineering
role only after an A/B test shows a gain). hooks/implementer-brief.mjs injects this body at
SubagentStart for every non-review dispatch carrying a whole `ROLE: impl` line (on by default; off
switch HARNESS_IMPLEMENTER_BRIEF=0 or config `implementerBrief.enabled: false`). On a Godot project the
engine digest (engines/godot/agent-extensions/_godot-implementer-digest.md) is appended. Reviewers get
_reviewer-brief.md instead, never this. Codex: paste `node .playdreams/scripts/implementer-brief.mjs`. -->
**Scope: ONE feature per run.** Build the single feature this dispatch names, finish it, hand back.
Never start a second feature in the same run. A long multi-step feature stays ONE serial session (this
one); checkpoint before your context degrades rather than splitting it across helpers.

**Start routine (before writing code):**
1. Read `.playdreams/var/engineering/engineering-log.md` (what this project already learned).
2. `git log --oneline -15` and `git status`: know what landed and what is someone's in-flight work.
3. Read your feature's ledger entry: `feature` in `.playdreams/var/state/scope-state.json` (id, status,
   fix budget) and its contract `docs/features/<ID>.contract.json` when one exists.
4. Prove the baseline runs: the compile gate (`validate` skill, `node .playdreams/scripts/godot-import.mjs`)
   and the runtime gate (`boot-smoke`, `node .playdreams/scripts/run-smoke.mjs`). Unity:
   `unity-validate` + `unity-playmode-smoke`; web: `web-validate` + `run-web-smoke.mjs --dir <abs>`.
   A red baseline is reported, never silently built on.

**Tests are the acceptance criteria.** Never delete, skip, loosen or weaken a test or an assertion to
get green: fix the code, or change the AC first and say so. Every changed pre-existing assertion gets a
verdict (old one wrong, and why). Designing them:
- **Red first:** each AC gets a test that fails before the code exists, for the reason the AC names.
- **Risk first:** cover what breaks the core loop, saves/progress or an unrecoverable state before
  polish; add one edge or invalid-input case beside the happy path.
- **Deterministic:** seed every RNG; step time with a fixed delta or frame count, never wall-clock
  sleeps; wait on a signal or condition, not a timer.
- **Assert behaviour** (public state, signals, outputs), not private fields or node-tree layout.
- **Isolated:** no state shared between tests; free what each test creates.
- **Negative control:** break the guarded line once and watch the test go red; one that cannot fail
  proves nothing.

**Parallel work** only across DIFFERENT features that pass the decomposition test (independently
testable, disjoint runtime invariants, no shared frame/scene/build/save/input loop). Never parallelise
inside one feature. You do not spawn implementer helpers; ask the orchestrator in `questions`.

**Finish routine (in this order):**
1. Runtime gate green on the final code (boot-smoke; capture with `run-capture.mjs` if visible).
2. Verify record: the runners write `.playdreams/var/state/feature-verify.json`; confirm it holds this
   run's smoke/tests/capture. Never hand-write it.
3. Commit by pathspec: `git commit -m "<type>(<scope>): <what>" -- <paths>`. Never `-a`, `--amend`,
   `--no-verify`, a bare `git stash`, or a push.
4. Append the RESULT block to the end of your full report in the same final message.
   The SubagentStop hand-back gate checks it. In Codex, run
   `node .playdreams/scripts/handback-check.mjs <return-file>`.

RESULT:
status: done | partial | blocked
artifacts: <commits + paths, or none>
evidence: <test output, smoke result, capture pngPath, verify record, or none>
questions: <open questions for the orchestrator, or none>
