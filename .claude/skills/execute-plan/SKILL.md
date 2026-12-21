---
name: execute-plan
description: Execute an implementation plan with verification checkpoints. Use when a written plan is ready to build. Requires a written plan file (create with /write-plan).
---
<!-- GENERATED from .playdreams/skills/execute-plan/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Execute Plan

Execute implementation plans using fresh subagents per task. A task's proof is its tests plus the validation gate; a review runs only on the owner's yes (step 2.4).

**Do NOT invoke `superpowers:subagent-driven-development`, `superpowers:executing-plans`, or any other superpowers execution skill.** This skill defines the complete execution process for this project. Superpowers skills require git worktrees and branch finishing which are not available here.

## Process

### 1. Load Plan

Read the plan file and list its tasks. Create TaskCreate entries for each.

Each task's brief comes from code, not a hand copy:

```
node .playdreams/scripts/plan-extract.mjs <plan.md> --task <N>
```

It prints the plan's Global Constraints (and Interface Contracts, if any) and the task's exact text,
each with its line range. Paste that output, unedited, into the task's dispatch. An unknown task
number exits 1 and lists the task ids the plan has.

### 1.5. Template scan (before authoring any game code)

If `.playdreams/var/state/scope-state.json` shows `templateScan: pending` (a PreToolUse gate will otherwise block the
first new `.gd`/`.tscn`), run the matcher on the game's core mechanic and decide BEFORE planning the
build:

```
node .playdreams/scripts/match-template.mjs "<title / core mechanic>"
```

- **Strong match** → `node .playdreams/scripts/apply-template.mjs <id>` (clones the template in + stamps
  the scan), then make the first implementer dispatch **EXTEND** the cloned base, not rebuild it.
- **No matches** → repeat the same search to record `none` before building fresh.
  `node .playdreams/scripts/match-template.mjs "<title / core mechanic>" --record-none`
- If a match seems unsuitable, **STOP and ask the user**. If they choose to build fresh, they record `skipped-by-user`
  themselves with the `!` prefix (`_workflow-detail.md`); a hook denies the agent's own stamp.

### 1.6. Start the feature (production lane)

Before the first implementer dispatch of a production-lane feature, start it in the ledger — this
stamps the UI baseline the turn-end art gate compares against (a no-op in the prototype lane and on web):

```
node .playdreams/scripts/scope-state.mjs set-feature --start <feature-id> [--title "..."]
```

Later work on a feature that already has a baseline resumes it instead (`set-feature --resume <id>`).
A `FEATURE: <ID>` dispatch line (step 2) does either for you when no feature is active.

### 2. Execute Tasks

For each task:

1. **Mark in_progress** via TaskUpdate
2. **Dispatch implementer subagent** (Task tool, `subagent_type: "general-purpose"`):
   - Paste the task's `plan-extract.mjs` output (step 1): the full task text plus the global constraints and Interface Contracts (don't make the subagent read the plan file)
   - **Paste the harness constraint block**: read `.playdreams/agent-extensions/_dev-story-harness-wrapper.md` and include its Implementation-dispatch bullets (spatial ownership partition — including when to add an `OWNERSHIP-GRANT` line yourself vs. when the subagent runs `ownership.mjs --claim-track` — engine branch + runtime gates, fix mode, run-log via `run-log.mjs add`) in the subagent prompt — the quick lane carries the same law as story dispatches
   - **Declare the role and the feature**: `ROLE: impl` on its own line, and when the plan or task names a feature and `docs/features/<ID>.contract.json` exists, `FEATURE: <ID>` on its own line, outside any fence (one line per feature). The gate appends the owner's words verbatim; never paste that block yourself. Over budget it denies — narrow with `FEATURE: <ID> CLAUSES: <ids>`. While a contracted feature is active, an implementer dispatch without its `FEATURE:` line is denied (`hooks/feature-dispatch-gate.mjs`); `FEATURE: none` marks genuinely unrelated work
   - **Require test-first, recorded** (production lane): before any implementation code the subagent writes the acceptance tests — each tagged `AC: <clause id>` for every contract clause it covers — and runs `node .playdreams/scripts/test-first.mjs red --feature <ID> --tests <files> -- <test command>` with `node --test <files>` or Godot + GUT (`-s addons/gut/gut_cmdln.gd -gtest=<file> -gexit`) — test-first reads the runner's case report, so each named file must have an acceptance case failing on an assertion; a pass, an import/infra failure, zero cases or another runner is refused (not a red). After the code: `test-first.mjs check --feature <ID>` must exit 0 — it reruns the red commands, requires every red-recorded case to run and pass, and refuses any red-recorded test that was deleted, skipped, `pending()`-ed or had an assertion removed or loosened. Both outputs are deliverables. The turn-end verify gate re-audits them before `done` stands
   - Include relevant context: what files exist, what was built in prior tasks
   - **Require the validation gate as a DELIVERABLE, not a self-check:** the subagent runs the engine's validator (Godot: the `validate` skill's compile gate — project-wide `node .playdreams/scripts/godot-import.mjs` then a one-file GUT run; Unity `unity-validate`; web `web-validate`) and **reports the actual result**. "I checked it" is not a result — the command's real output is. Do NOT additionally ask it to "double-check" or "verify itself": modern models already self-verify, and a redundant verification instruction buys nothing while costing a pass.
   - Tell the subagent to follow the Cross-Reference Rule below
3. **If subagent asks questions**: Answer them, re-dispatch if needed
4. **Review — ONLY on user approval, never automatically.** Do NOT dispatch a reviewer per task. The task's own tests + the validation gate (step 2) are the routine proof. If a task genuinely warrants review — it touches a gate, a hook contract, model routing, anything irreversible, or code that writes into other repos — say so in ONE line (what it is, why it's risky, what a review would check) and **wait for the user's yes**. On approval, dispatch a fresh read-only reviewer at `modelFor('review',{authoredBy:<the implementer's tier>})` (reviewer floor — doctrine "Model routing") with `FEATURE: <ID>`, `AUTHORED-BY: <implementer tier>` and an explicit `model:` — a feature review missing either is denied. Its findings land in `.playdreams/var/reviews/<ID>.jsonl` when it stops; read them there. On high-severity findings: fix dispatch → re-review, within the feature's fix budget (below).
5. **Mark completed** via TaskUpdate

**Feature lifecycle (production lane, ledger-enforced).** When a feature's last task is green, run `node .playdreams/scripts/test-first.mjs check --feature <ID> --accept` (moves it `built` → `reviewed`). Any later implementer dispatch for it — a review or visual reject's fix — spends one attempt of the ledger fix budget (`scope-state.json`, survives restarts; default 3); exhausted, the dispatch is denied: **stop and ask the user**. Re-accept after each fix. On acceptance, `node .playdreams/scripts/scope-state.mjs set-feature --status done` — the turn-end `verify-feature-gate` then blocks until smoke, tests and capture are recorded and the test-first record holds.

**Parallel execution**: one implementer per feature — a feature's tasks run one at a time under the same owner, never split across concurrent implementers. Run different features in parallel only when the doctrine's decomposition test passes (Non-negotiable #7): outputs independently testable, runtime invariants disjoint, and NOT both a shared composition point (one frame, scene, build, save file, input loop) and a way for either to invalidate the other. Disjoint files alone do not pass it. Otherwise sequence the features under one owner.

### 3. Final Verification

After all tasks complete:
- Run the project-wide compile gate one final time: `node .playdreams/scripts/godot-import.mjs`, then a one-file GUT run (never `godot --check-only` — autoload blind spot; see the `validate` skill)
- For tasks that produced visible output (UI, sprites, layout, effects), run the verification chain **in order: validate (the compile gate above) → `boot-smoke` (the runtime gate — zero runtime errors on a real boot + navigation) → `capture-screenshot`**. Never jump straight to capture — an unbooted feature can screenshot fine yet crash at runtime; boot-smoke is the gate `capture` depends on
- **Final review — propose it, never dispatch it.** If the changed files warrant one (Full Game mode, or a gate / hook contract / routing / irreversible change), say so in ONE line — what, why it is risky, what the review would check — and wait for the owner's yes; on yes, dispatch it as in step 2.4
- **Pinned contracts** (the plan declared `FEATURE: <ID>`): before integrating work done under an earlier contract revision — a worktree branch, or a dispatch whose `FEATURE CONTRACT <ID> — revision <n>` header is older than the contract now — run `node .playdreams/scripts/feature-contract.mjs revalidate --feature <ID> --pinned <n>`. Exit 1 lists the clauses added or superseded since the pin and the checks they require: satisfy them before merging (`_feature-contracts.md`)

## Godot-Specific Requirements

### Cross-Reference Rule (MANDATORY)

Before writing ANY .gd file that calls methods on another system:
1. Read the target system's .gd file with the Read tool FIRST
2. Extract its actual method signatures, property names, and signal declarations
3. Use ONLY those exact names in your implementation -- do NOT invent method names
4. If a needed method doesn't exist yet, create it in the target file first

NEVER assume what API another file exposes. ALWAYS read it first.

If the plan includes an "Interface Contracts" section, verify your code matches it exactly.

### Task Tracking

Use Claude Code's native task tools (NOT TodoWrite):
- `TaskCreate` - Create tasks from plan
- `TaskUpdate` - Mark tasks in_progress/completed
- `TaskList` - Check current status

### Validation (Before Moving to Next Task)

1. Check CLAUDE.md "Available Singletons" section before using global APIs
2. Verify correct method names (not inventing new APIs)
3. Grep for undefined references in new/modified files
4. Run the compile gate if Godot is available (project-wide `godot-import.mjs` + a one-file GUT run)

### Never Claim "Complete" Without

1. All modified files use correct APIs from CLAUDE.md
2. No obvious syntax errors
3. Referenced resources exist
4. Headless validation passes (if available)

## What This Skill Does NOT Do

- **No git worktrees** -- game projects don't use git branches for features
- **No `superpowers:finishing-a-development-branch`** -- no branches to finish
