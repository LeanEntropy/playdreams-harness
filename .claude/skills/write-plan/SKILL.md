---
name: write-plan
description: Create detailed implementation plan before coding. Use when you have requirements and need to break them into tasks.
---
<!-- GENERATED from .playdreams/skills/write-plan/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Write Plan

Write a detailed implementation plan that `/execute-plan` can run task by task.

## Template-first (before planning a build)

Proven-genre games are built ON a shipped code template, not from scratch. Before writing the plan, if
`.playdreams/var/state/scope-state.json` shows `templateScan: pending`, run the matcher on the core mechanic:

```
node .playdreams/scripts/match-template.mjs "<title / core mechanic>"
```

If a template matches, the plan's tasks must **extend the cloned template** (apply it with
`apply-template.mjs <id>` first; describe deltas — new screens, restyle, config — not a re-build of
systems it already ships). Only when the scan finds nothing real (stamp `none`) does the plan build the
kernel from scratch.

## Settle the open decisions first

Before planning, explore the code, docs and ledger, then put every decision the plan depends on and
the repo cannot answer to the user — one question at a time, each with your recommended answer
(`.playdreams/agent-extensions/_questioning.md`). A plan built on a guessed decision is rework. No
open decision → ask nothing.

## Instructions

When this skill is invoked:

1. Read `.claude/engine-manual.md`: the plan's test and check commands are the ones it names.
2. Write the plan to `docs/plans/<date>-<feature>.md` in the format below.
3. Lint the finished plan — run it, don't eyeball it:

```
node .playdreams/scripts/plan-lint.mjs <plan.md>
```

It blocks the two plan defects that have a decidable answer. **`new-file-tracked`** — the plan calls a
file NEW while it is already tracked at HEAD; the implementer's default is to author it fresh and
overwrite tracked assertions, so read the file and describe an EDIT instead. **`embedded-code-lint`** —
plan-verbatim code that the repo's own Biome contract rejects (a plan-prescribed
`(map[k] ??= []).push(x)` takes the lint gate 0 → 1 error the moment the implementer types it; a
semantic review never catches a lint-contract violation). **`uncited-exclusion`** — a scope exclusion
with no `<path>:<line>` citation, or one whose file or line does not exist (a category judgement —
"those are just config" — excluded the files that carried the bug). **`non-assertion-red`** — a red
step expecting `Cannot find module` / `ERR_MODULE_NOT_FOUND` / a parse error fails for the wrong
reason; use the two-step stub-skeleton red below. **`baseline-without-command`** (advisory) — a
recorded test baseline with no command in its section cannot be re-measured. **`new-flag-taken`** — a
line that says "new flag" and names `` `<cli>[.mjs] --flag` `` in an inline code span, where that
harness CLI already has `--flag` (scripts-index key flags or a `--flag` literal in its source). Write
new flags in exactly that form so the lint can check them. The engine manual names any
engine-specific plan rules. Fix the plan; never waive the check. Exit 2 (`unverifiable`, `SKIPPED` on stderr) means Biome was not found and the code blocks
were NOT linted — that is not a pass.

## Plan format

`/execute-plan` hands each task to a fresh subagent that sees only that task plus **Global
Constraints** and **Interface Contracts**, so a task is complete on its own: exact file paths, exact
names, no "as in Task 1", no "handle edge cases". Keep the headings as they are; `plan-extract.mjs`
finds them. One task = one behaviour with its own failing test. Write real code where the exact text
matters. `<ext>`, `<test command>` and `<compile check>` stand for this engine's values.

<!-- plan-example -->
````markdown
# Coin score — implementation plan

> Execute using /execute-plan (subagent-driven development)

## Goal

Picking up a coin adds its value to the score, and the score label shows the new total.

## Global Constraints

- All game code goes under the project's game folder.
- Coin values come from `docs/balancing.csv`; no numbers in code.

## Interface Contracts

### ScoreCounter
- Properties: total: int (read only, starts at 0)
- Methods: add(value: int) -> int (the new total; a value below 0 changes nothing)
- Signals: total_changed(total: int)

## Tasks

### Task 1: Count the score

FEATURE: coin-score

**Files:** `scripts/score_counter.<ext>` (new), `tests/score_counter_test.<ext>` (new)

1. Write `ScoreCounter` as a stub: `add` returns -1.
2. Write the failing tests: `add(5)` then `add(3)` returns 8; `add(-1)` returns the old total, 8.
3. Run the check. Expected red: both tests fail on their assertions (-1 is not 8).
4. Write `add`: ignore a value below 0, add the rest to `total`, send `total_changed`, return `total`.
5. Run the check again, then `<compile check>`. Expected: both tests pass, zero errors.

**Check:** `<test command> tests/score_counter_test.<ext>`

### Task 2: Show the score

FEATURE: coin-score

**Files:** `scripts/coin_pickup.<ext>` (edit), `scripts/score_label.<ext>` (edit),
`tests/coin_pickup_test.<ext>` (new)

1. Write the failing test: after one pickup of a coin worth 5, `ScoreCounter.total` is 5 and the
   label reads "5".
2. Run the check. Expected red: the total is still 0.
3. In the pickup handler, call `ScoreCounter.add` with the coin's value from the balancing sheet. In
   the label, show the number that `total_changed` sends.
4. Run the check again. Expected: the test passes. Then the start check and a capture of the label.

**Check:** `<test command> tests/coin_pickup_test.<ext>`

## Out of scope

- Saving the best score: a later plan.
- `CLAUDE.md:1` — the feature adds no project rule.
````

## Out of scope section (required when the plan excludes files)

When the plan leaves files out of its scope, it says so under an `## Out of scope` heading (or
`Excluded` / `Not in scope`): **one list item per excluded file, cited to the line in that file that
supports the exclusion** — `` `src/loader.mjs:42` — the loader never touches the save path ``. The
lint proves the file and line exist; the reviewer reads the one cited line per file and judges
whether it supports leaving the file out. A file excluded by category alone does not pass.

## Feature contracts

When a task works on a feature that has a contract (`docs/features/<ID>.contract.json`), the task
names it with a line `FEATURE: <ID>` (own line, outside any fence). `/execute-plan` copies that line
into the task's dispatch, and the dispatch gate appends the owner's words verbatim. Don't restate the
contract's rules in the plan — the dispatch gets the current revision.

## Interface Contracts Requirement

The plan MUST include an `## Interface Contracts` section before any implementation tasks. This section defines the exact public API that each new system/class will expose:

```
## Interface Contracts

### ClassName (its base type)
- Properties: property_name: Type
- Methods: method_name(param: Type) -> ReturnType
- Signals: signal_name(param: Type)
```

All implementation tasks MUST use ONLY the APIs defined in this section.

## Plan-authoring rules (judgment — what `plan-lint.mjs` cannot decide)

- **Merge into the existing import, never append a fresh one.** When a task adds test code that
  imports from a module the target file ALREADY imports, write *"merge `X`, `Y` into the existing
  import from `./mod.mjs`"* — a verbatim second `import { X } from "./mod.mjs"` line is a
  duplicate-binding **SyntaxError**, and a parse error masquerades as a TDD red.
- **A task that creates a NEW module gets the two-step red.** Before the module exists the only red
  available is `ERR_MODULE_NOT_FOUND` — exactly the wrong-reason class the TDD step forbids, so the
  instruction is otherwise unsatisfiable and each worker improvises. Step 1: commit a throwaway
  skeleton with permissive stub exports, so the red is a genuine assertion failure on the missing
  behaviour. Step 2: replace it with the implementation.
- **fs tests create their own directory.** Any plan-authored test writing a path resolved from
  `paths.mjs` calls `mkdirSync(dirname(p), { recursive: true })` unconditionally — never inherit a
  sibling's implicit precondition (one mirrored test ENOENT'd because the original's `state/` dir had
  been created by an earlier ledger write while its own `var/dani/` had not). When mirroring a sibling
  test, diff the target **directories**, not just the test bodies.
- **Doctrine ships with the code that makes it true.** When a plan ships both a capability and the
  persona/ethos/doctrine text governing it, sequence the doctrine-activation task with the FIRST task
  that makes the old wording false (or give each capability task its own doctrine delta) — parking it
  at the end leaves the agent's own doctrine actively contradicting shipped code for the plan's whole
  life, and a newly-shipped skill saying "read the ethos first" then points at the contradiction.

## Proven authoring checks (each from a real failed task)

- Read the asset or scene before stating a property of it (a prop's footprint class was asserted, never read). (I046)
- Measure a numeric threshold on the real data before writing it into a test. (I062)
- Put STOP-and-ask preconditions (editor open, contested shared files) at step 1, before anything is dirtied. (I097)
- Never assert exact equality on floats derived by different arithmetic (96*0.4 vs 128*0.3 differ by one ulp); use an epsilon. (I101)
- A red check naming "the longest / the largest" computes the winner, never hardcodes one candidate's label. (I110)
- Dry-run every "no X remains" grep against the post-edit file; anchor it so history prose and numeric constants cannot match. (I112)
- Prove a test's precondition holds under the contract it reads (a setup that fogged every neighbourhood made "set is non-empty" impossible). (I121)
- A guard "expected to PASS at red" must exercise something: assert its fixture set is non-empty first. (I133)
- An aggregate assert comparing two counts from the same predicate passes before the feature exists; assert per item. (I134)
- Give edited code as the whole resulting function, not fragments, so redeclarations are visible and lintable. (I148)
- Verify a code COMMENT against the code before a plan step rests on it. (I168)
- An expected gate number ships with the script that reproduces it; never paste a simulated rate. (I203)
- Read a helper's contract before asserting on its output (an unfiltered `shots_in` can never count zero). (I231)
- Run the plan's verbatim tests against its verbatim code before handing it to /execute-plan. (I312)
- A task's narrow test list includes every test that compares the touched producer's output whole, and every test that enumerates a data file the task edits — grep for both; quote a ruling verbatim, never paraphrase it from a sibling. (A29)
- Check fixtures against the plan's own ruled dials (a 294 px glide at 192 px/s breaks a 1.5 s cap). (I326)
