---
name: execute-plan
description: Execute an implementation plan with verification checkpoints. Use when a written plan is ready to build. Requires a written plan file (create with /write-plan).
---
<!-- GENERATED from .playdreams/skills/execute-plan/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Execute Plan

Execute implementation plans using fresh subagents per task. A task's proof is its tests plus the validation gate; a review runs only on the owner's yes (step 2.4).

**Do not use another execution skill here:** this skill is the project's complete execution process.

**The engine's checks** — compile check, tests, start check, capture — are named in `.claude/engine-manual.md`. Read it first; a child agent loads it by itself.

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
first new script or scene), run the matcher on the game's core mechanic and decide BEFORE planning the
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
2. **Dispatch the implementer** (Task tool, `subagent_type: "pd-implementer"`, an explicit `model:` from `node .playdreams/scripts/model-router.mjs implement --feature <ID>`, which moves up one tier after repeated failures; no feature: leave `--feature` out). The agent file carries the harness rules: never paste them. If a note says the dispatch lacks the router's concise directive, paste the output of the command it names into the next one.
   - Paste the task's `plan-extract.mjs` output (step 1): the full task text plus the global constraints and Interface Contracts (don't make the subagent read the plan file)
   - **Old way, only if** `.claude/agents/pd-implementer.md` is missing or `.playdreams/config.json` has `implementerBrief.paste: true`: use `subagent_type: "general-purpose"` for both roles and paste the matching section (Implementation dispatch or Review dispatch) of `.playdreams/agent-extensions/_dev-story-harness-wrapper.md`; a reviewer then also gets the line `BRIEF: reviewer`
   - The task needs a file outside the implementer's area (UI, art, design docs)? Give that part to its owner, or put `OWNERSHIP-GRANT: <track> <glob>` on its own line with real values (track `dev`)
   - **Declare the role and the feature**: `ROLE: impl` on its own line, and when the plan or task names a feature and `docs/features/<ID>.contract.json` exists, `FEATURE: <ID>` on its own line, outside any fence (one line per feature). The gate appends the owner's words verbatim; never paste that block yourself. Over budget it denies — narrow with `FEATURE: <ID> CLAUSES: <ids>`. While a contracted feature is active, an implementer dispatch without its `FEATURE:` line is denied (`hooks/feature-dispatch-gate.mjs`); `FEATURE: none` marks genuinely unrelated work
   - **Require test-first, recorded** (production lane): before any implementation code the subagent writes the acceptance tests — each tagged `AC: <clause id>` for every contract clause it covers — and runs `node .playdreams/scripts/test-first.mjs run --feature <ID> --tests <files> -- <test command>` with the test-first command in the engine manual (or `node --test <files>`) — test-first reads the runner's case report, so each named file must have an acceptance case failing on an assertion; a pass, an import/infra failure, zero cases or another runner is not a red. After the code the same command must end in `GREEN` — it reruns other red commands, requires every red-recorded case to run and pass, and refuses any red-recorded test that was deleted, skipped, `pending()`-ed or had an assertion removed or loosened. Both outputs are deliverables. The turn-end verify gate re-audits them before `done` stands. Where the engine manual says there is no such runner, write the acceptance tests first all the same and follow what it says
   - Include relevant context: what files exist, what was built in prior tasks
   - **Require the validation gate as a DELIVERABLE, not a self-check:** the subagent runs the engine manual's compile check and **reports the actual result**. "I checked it" is not a result — the command's real output is. Do NOT additionally ask it to "double-check" or "verify itself": modern models already self-verify, and a redundant verification instruction buys nothing while costing a pass.
3. **If subagent asks questions**: Answer them, re-dispatch if needed
4. **Review — ONLY on user approval, never automatically.** Do NOT dispatch a reviewer per task. The task's own tests + the validation gate (step 2) are the routine proof. If a task genuinely warrants review — it touches a gate, a hook contract, model routing, anything irreversible, or code that writes into other repos — say so in ONE line (what it is, why it's risky, what a review would check) and **wait for the user's yes**. On approval, dispatch a fresh reviewer (`subagent_type: "pd-reviewer"`, read-only) at `modelFor('review',{authoredBy:<the implementer's tier>})` (reviewer floor — doctrine "Model routing") with `ROLE: impl`, `FEATURE: <ID>`, `AUTHORED-BY: <implementer tier>` (each on its own line) and an explicit `model:` — a feature review missing either is denied. Its findings land in `.playdreams/var/reviews/<ID>.jsonl` when it stops; read them there. On high-severity findings: fix dispatch → re-review, within the feature's fix budget (below).
5. **Mark completed** via TaskUpdate

**Feature lifecycle (production lane, ledger-enforced).** When a feature's last task is green, run `node .playdreams/scripts/test-first.mjs check --feature <ID> --accept` (moves it `built` → `reviewed`; the engine manual says when exit 2 is expected). Any later implementer dispatch for it — a review or visual reject's fix — spends one attempt of the ledger fix budget (`scope-state.json`, survives restarts; default 3); exhausted, the dispatch is denied: **stop and ask the user**. Re-accept after each fix. Once accepted, prove it **before** marking it done: run smoke, the test suite and a capture on the final code (step 3), then `node .playdreams/scripts/scope-state.mjs set-feature --status done`. The command refuses while proof is missing, failed or older than the code, and names what to run: run that and repeat. If proof cannot be produced, **stop and ask the user**; only they may close it as "done, not verified" (the refusal prints the command). The turn-end `verify-feature-gate` checks the same records again.

**Parallel execution**: one implementer per feature — a feature's tasks run one at a time under the same owner, never split across concurrent implementers. Run different features in parallel only when the doctrine's decomposition test passes (Non-negotiable #7): outputs independently testable, runtime invariants disjoint, and NOT both a shared composition point (one frame, scene, build, save file, input loop) and a way for either to invalidate the other. Disjoint files alone do not pass it. Otherwise sequence the features under one owner.

### 3. Final Verification

After all tasks complete:
- Run the engine manual's compile check on the whole project one final time
- For tasks that produced visible output (UI, sprites, layout, effects), run the verification chain **in order: compile check → start check (the runtime gate — zero runtime errors on a real boot + navigation) → capture**. Never jump straight to capture — an unbooted feature can screenshot fine yet crash at runtime
- **Final review — propose it, never dispatch it.** If the changed files warrant one (Full Game mode, or a gate / hook contract / routing / irreversible change), say so in ONE line — what, why it is risky, what the review would check — and wait for the owner's yes; on yes, dispatch it as in step 2.4
- **Pinned contracts** (the plan declared `FEATURE: <ID>`): before integrating work done under an earlier contract revision — an earlier dispatch whose `FEATURE CONTRACT <ID> — revision <n>` header is older than the contract now — run `node .playdreams/scripts/feature-contract.mjs revalidate --feature <ID> --pinned <n>`. Exit 1 lists the clauses added or superseded since the pin and the checks they require: satisfy them before merging (`_feature-contracts.md`)

## Requirements

### Task Tracking

Use Claude Code's native task tools (NOT TodoWrite):
- `TaskCreate` - Create tasks from plan
- `TaskUpdate` - Mark tasks in_progress/completed
- `TaskList` - Check current status

### Validation (Before Moving to Next Task)

1. Check CLAUDE.md "Available Singletons" section before using global APIs
2. Verify correct method names (not inventing new APIs)
3. Grep for undefined references in new/modified files
4. Run the engine manual's compile check if the engine is available

### Never Claim "Complete" Without

1. All modified files use correct APIs from CLAUDE.md
2. No obvious syntax errors
3. Referenced resources exist
4. Headless validation passes (if available)

## What This Skill Does NOT Do

- **No git worktrees** -- game projects don't use git branches for features
- **No branch finishing** -- there are no branches to finish
