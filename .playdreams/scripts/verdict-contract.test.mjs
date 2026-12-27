// @policy-test
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FROZEN_COMPUTED_EXIT, FROZEN_PENDING } from "./verdict-contract-pending.mjs";

// THE ENUMERATING TEST for the verdict contract. The rule "a gate uses verdict.mjs, and an absent
// input is unverifiable rather than a pass" is decidable, so it is a check rather than a sentence in
// a document (doctrine Non-negotiable #8).
//
// HONEST CEILING, STATED UP FRONT: assertions 1-4 prove the contract is IMPORTED, never that it is
// used on the right branch. A converted file can still contain a fresh vacuous path. This raises the
// floor; reading the diff is still somebody's job. (Same posture as `vacuity-lint.mjs`'s own header:
// "HEURISTIC, and deliberately so".)
//
// MEMBERSHIP IS DERIVED, NOT LISTED — a hand-written roster of "the gates" would be the very thing
// this forbids: it would stop matching and report nothing to check. Discovery first, then two
// exemption sets.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = [".playdreams/scripts", ".playdreams/hooks"];

// A file is a GATE if it can REFUSE. Decidable syntactic signals, plus the contract import itself:
// a converted gate stops matching `process.exit(1)` (it now exits `report(...)`), and without that
// last clause every conversion would drop OUT of the discovered set — a check whose coverage
// shrinks each time it succeeds.
const REFUSES =
  /process\.exit\(\s*1\s*\)|process\.exitCode\s*=\s*1|\bblock\s*:\s*true\b|\bEXIT\.fail\b|process\.exit\(\s*report\(/;
const USES_CONTRACT = /from\s+["'](?:[^"']*\/)?verdict\.mjs["']/;

// Measured at landing: 136 discovered gates. The floor sits below that so deleting a script is not
// a test failure, and far enough above zero that a discovery regex which stopped matching IS one —
// the exact defect, in the test written to prevent it.
const GATE_FLOOR = 120;

// The PERMANENT, JUSTIFIED exemptions: a gate whose empty set is a true non-event. Every entry owes
// a reason, must still exist on disk, and must still be DISCOVERED as a gate — a dead exemption is
// deleted, not left to rot.
//
// The design proposed six. Four of them (`ac-coverage`, `match-template`, `growth-readiness`,
// `mcp-tool-smoke`) are not discovered as gates by the rule above, so listing them here would create
// exactly the dead exemption the previous paragraph forbids. They are omitted, not overlooked.
const EMPTY_OK = {
  ".playdreams/scripts/lib/update-bridge.mjs":
    "a relay, not a gate: it starts the new release's updater and exits with that process's own code (done, questions, refused, failed, restored; lib/update-flow.mjs). It checks no set, and an updater that did not start is the failure code, never 0",
  ".playdreams/scripts/lib/update-flow.mjs":
    "the imperative updater for the ONE project it runs in, not a verdict over a discovered set: its exit codes tell the caller the next step (questions, refused, failed, restored), which the four verdict codes cannot say. An error before the end is the failure code, never 0",
  ".playdreams/scripts/migrations/gds-stories.mjs":
    "an imperative update step, not a verdict over a discovered set: it changes the one project named by --root and reports each change. Its exit 1 says that a step FAILED while an update tries itself on a copy (lib/update-step-exit.mjs), so the update stops before writing; nothing to migrate is a true non-event",
  ".playdreams/scripts/migrations/release-ledger.mjs":
    "an imperative update step, not a verdict over a discovered set: it changes the one project named by --root and reports each change. Its exit 1 says that a step FAILED while an update tries itself on a copy (lib/update-step-exit.mjs), so the update stops before writing; nothing to migrate is a true non-event",
  ".playdreams/scripts/post-update.mjs":
    "an imperative update step, not a verdict over a discovered set: it changes the one project named by --root and reports each change. Its exit 1 says that a step FAILED while an update tries itself on a copy (lib/update-step-exit.mjs), so the update stops before writing; nothing to migrate is a true non-event",
  ".playdreams/hooks/update-recover.mjs":
    "the imperative recovery and undo of the last update, not a verdict over a discovered set: its subject is the one journal. Exit 1 means files could not be written back, and they are named; no journal is a true non-event. It must run while the scripts folder is half replaced, so it can import only Node built-ins, not verdict.mjs",
  ".playdreams/scripts/telemetry-report.mjs":
    "a report CLI, not a gate: its only `process.exit(1)` refuses a malformed --from/--to date before anything is fetched; it passes or refuses nothing about a project",
  ".playdreams/scripts/telemetry-dashboard.mjs":
    "a report CLI, not a gate: its only `process.exit(1)` refuses a malformed --from/--to date before anything is fetched; it passes or refuses nothing about a project",
  ".playdreams/scripts/lib/codex-mcp-config.mjs":
    "a library, not a gate: its only `process.exit(1)` is inside CODEX_LAUNCHER, the `node -e` source Codex runs (exit 1 when no folder holds the server script); the module itself never exits or refuses anything",
  ".playdreams/scripts/godot-decidable-rules.mjs":
    "a pure rule table applied to source the CALLER supplies: zero findings over zero input is the caller's census to report, not this module's",
  ".playdreams/scripts/motion-verdict.mjs":
    "advisory by doctrine; a project with no motion declarations has genuinely declared no motion, and the offer is never a gate",
  ".playdreams/hooks/stash-scope-gate.mjs":
    "a PreToolUse predicate over ONE in-hand command string, not a discovered set: its subject is always present, so the vacuous-pass family it would guard against cannot arise (zero stash invocations in a command means the command has none). It also cannot carry verdict.mjs exit codes — a PreToolUse hook's answer IS the deny JSON on stdout with exit 0, and exiting 1/2/3 would break that contract",
  ".playdreams/hooks/worktree-scope-gate.mjs":
    "the same shape as stash-scope-gate above, for the same two reasons: a PreToolUse predicate over ONE in-hand command string (zero worktree-add invocations in a command means the command has none — there is no discovered set to come back empty), and its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/worktree-remove-gate.mjs":
    "the same shape as worktree-scope-gate above: a PreToolUse predicate over ONE in-hand command string (zero forced worktree removes in a command means it has none, not an empty census), and its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/design-log-commit-gate.mjs":
    "the same shape as worktree-scope-gate above: a PreToolUse predicate over ONE in-hand command string (a command with no design-log commit has none, not an empty census; git that cannot answer is a skip), and its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/suite-route-gate.mjs":
    "the same shape as the two PreToolUse predicates above, for the same two reasons: it decides ONE in-hand command string rather than a discovered set (zero suite invocations in a command means the command has none, not that a census came back empty), and its answer IS the deny JSON on stdout with exit 0, which verdict.mjs exit codes would break",
  ".playdreams/hooks/ownership-guard.mjs":
    "the same shape as the PreToolUse predicates above: it decides ONE in-hand write — a Write/Edit file_path, or the write targets of a single Bash/PowerShell command — not a discovered set, so its subject is always present and the vacuous-pass family the contract guards against cannot arise (a command with no owned write target simply has none). Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/reference-completion-gate.mjs":
    "a Stop hook whose answer IS the deny JSON on stdout with exit 0 (verdict.mjs exit codes would break the hook contract, exactly as for verify-feature-gate.mjs, which grandfathers into FROZEN_PENDING only because it predates the ratchet). Its subject — the reference route's completion state — is always present: an absent/stale result is a block (completionVerdict fails closed), never a vacuous pass, so the empty-census family the contract guards against cannot arise. The verdict rigor lives in completionVerdict (verdict.mjs-backed); this hook only relays its block",
  ".playdreams/hooks/unity-mcp-action-gate.mjs":
    "a PreToolUse hook whose answer IS the deny JSON on stdout with exit 0 (verdict.mjs exit codes would break the hook contract, exactly as for the stash/worktree/suite PreToolUse predicates above). Its subject is always present — the one in-hand tool call plus the ledger it reads — so there is no discovered census that can come back empty and pass vacuously: a Unity MCP mutation on an undecidable reference project (unreadable ledger, unreadable inventory, a thrown stage predicate) REFUSES as UNVERIFIABLE, never a silent exit-0. The stage rigor lives in reference-stage-order.mjs (verdict-backed via the verify-feature stack); this hook only relays its block",
  ".playdreams/hooks/gdd-balancing-gate.mjs":
    "a Stop hook whose answer IS the deny JSON on stdout with exit 0 (verdict.mjs exit codes would break the hook contract, exactly as for verify-feature-gate.mjs and reference-completion-gate.mjs). Its subject — the project's balancing state (lane, the balancing.required flag, docs/GDD.md, and the base sheet) — is always present, and every ambiguity FAILS OPEN by design (no ledger, non-production lane, a grandfathered project, or any thrown read is a skip, never a block), so the empty-census family the contract guards against cannot arise. The decidable rigor lives in balancing-validate.mjs (which DOES use verdict.mjs); this hook only relays its block",
  ".playdreams/scripts/sprite-studio-export.mjs":
    "an imperative export CLI, not a verdict over a discovered set: its subject is the one --character/--action named on the command line, and a missing operand throws USAGE and exits non-zero rather than a silent exit-0. It DOES work and reports 0/1 on success/failure — there is no census that can come back empty, so the vacuous-pass family the contract guards against cannot arise and `unverifiable` has nothing to occupy",
  ".playdreams/scripts/figma/figma-workflow.mjs":
    "the same shape as sprite-studio-export above: the imperative read/export CLI both Figma exporters share, whose subject is the one link or screen named on argv. A missing operand, an unread screen, and a read with Figma disabled or no token each throw and exit 1, and a hand-edited target exits 3 with nothing written — never a silent exit-0, and there is no census that can come back empty",
  ".playdreams/scripts/sprite-studio-import.mjs":
    "the same shape as sprite-studio-export above: an imperative import CLI whose subject is the explicit --character/--action plus one required --frames/--video source. An absent operand, an empty frames folder, or a clip that yields no frames each throw and exit non-zero — never a silent exit-0 — so there is no discovered set that can be empty and pass, and `unverifiable` is meaningless here",
  ".playdreams/scripts/sprite-studio-reconcile.mjs":
    "an imperative operational CLI that settles stuck billing/takes from authoritative provider responses and prints a triage report, exiting non-zero only when it throws — never a silent exit-0. A store with zero unknown/stuck takes is a true non-event (nothing to reconcile), not a census that failed to run, so the vacuous-pass family the contract guards against cannot arise and `unverifiable` has nothing to occupy",
  ".playdreams/scripts/handoff-note.mjs":
    "an imperative memory WRITER, not a verdict over a discovered set: `set` writes the session's typed fields into the one handoff note and `show` prints it. Its only exit 1 is USAGE (an unknown flag or field, or no field given) — never a silent exit-0 — and an empty transcript is a true non-event (the note simply carries fewer fields), so there is no census that can come back empty and pass vacuously; `unverifiable` has nothing to occupy here",
  ".playdreams/scripts/design-log-lanes.mjs":
    "an imperative lane WRITER and MERGER, not a verdict over a discovered set: `append` writes one entry to the named lane, `merge` folds the lanes into the design log, `pending` prints them. Its exit 1 is USAGE, an invalid lane, or a lock it could not take — a refused write, never a silent exit-0 — and zero pending lane entries is a true non-event (nothing to merge), so there is no census that can come back empty and pass vacuously; `unverifiable` has nothing to occupy here",
  ".playdreams/scripts/design-number.mjs":
    "an imperative next-free-number ALLOCATOR, not a verdict over a discovered set: its subject is the one number it reserves, and its only refusal (exit 1) is a bad subcommand — USAGE, never a silent exit-0. `next`/`peek` always return a number, so there is no census that can come back empty and pass vacuously; `unverifiable` has nothing to occupy here",
  ".playdreams/hooks/contract-guard.mjs":
    "the same shape as art-record-guard below: it decides ONE in-hand Write/Edit payload (is its file_path a *.contract.json?), not a discovered set, so its subject is always present and the vacuous-pass family cannot arise (a write to any other file has nothing to refuse). Its answer IS the deny JSON relayed by pretool-dispatch with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/art-record-guard.mjs":
    "the same shape as ownership-guard above: it decides ONE in-hand Write/Edit or shell payload — whether it hand-writes the tool-authored verify state, or runs jen-verdict.mjs under a non-Jen identity — not a discovered set, so its subject is always present and the vacuous-pass family cannot arise (a payload that touches neither simply has nothing to refuse). Its answer IS the deny JSON relayed by pretool-dispatch with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/memory-replay-gate.mjs":
    "the same shape as the stash/worktree/suite/ownership PreToolUse predicates above: it decides ONE in-hand Task payload — a civi/jen/dani dispatch's prompt — not a discovered set, so its subject is always present and the vacuous-pass family cannot arise (a dispatch either carries an AUTHENTIC memory block, verified byte-for-byte against freshly projected memory, has the block appended when it carries none, or is denied). Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/feature-contract-gate.mjs":
    "the same shape as memory-replay-gate above: it decides ONE in-hand Task payload — the whole-line FEATURE: declarations of a single dispatch prompt — not a discovered set (a prompt with no FEATURE line declares nothing, a true non-event). A declared feature either gets its contract block appended, carries an AUTHENTIC block verified byte-for-byte against a fresh render, or is denied (unknown id, over budget, forged/stale block); a hook exception fails open STATED (stderr advisory + a harness insight). Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/feature-dispatch-gate.mjs":
    "the same shape as feature-contract-gate above (it runs right after it): decide() judges ONE in-hand Task/Agent payload — the ROLE/FEATURE/AUTHORED-BY lines of a single dispatch prompt plus the ledger's one active feature — not a discovered set (a prompt that declares no feature and is not an implementer has nothing to refuse, a true non-event). Its refusals (unpinned implementer, exhausted fix budget, review without its author tier) ARE the deny JSON relayed by pretool-dispatch with exit 0, and a hook exception fails open STATED, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/scripts/lib/test-first-store.mjs":
    "a record LIBRARY plus a Stop-hook core relayed by verify-feature-gate.mjs (FROZEN_PENDING): its only `block: true` is testFirstBlock's Stop payload, printed with exit 0, so verdict.mjs exit codes would break the hook contract. Its subject is the ONE active feature, and a feature no implementer dispatch declared is outside the rule by design (back-compat), a true non-event; under the rule every absence — no red, no passing check, a stale check — BLOCKS, never passes. The CLI verdict over the same record lives in test-first.mjs, which DOES use verdict.mjs",
  ".playdreams/scripts/scope-state-done.mjs":
    "the ledger commands set-feature --status and set-stage, split from scope-state-cli.mjs: imperative writers for the ONE active feature or project, not a verdict over a discovered set. Every absence of proof (no smoke, tests or capture record, no route result) is a finding and REFUSES with exit 1; a feature with nothing owed (prototype lane) is a true non-event, and a machine with no Godot is stated as 'could not be verified', never as a pass. The verdict itself is lib/done-proof.mjs, shared with verify-feature-gate.mjs (FROZEN_PENDING)",
  ".playdreams/hooks/ownership-grant.mjs":
    "the same shape as ownership-guard and memory-replay-gate above: recordGrant decides ONE in-hand Task/Agent payload — the OWNERSHIP-GRANT lines of a single dispatch prompt — not a discovered set (a prompt with no grant line simply grants nothing, which narrows nothing). Every uncertain branch fails CLOSED: a malformed or unkeyable grant line refuses the dispatch, and grantsFor resolves any missing/stale/mismatched record to NO grant. Its refusal IS the deny JSON relayed by pretool-dispatch with exit 0, and its SubagentStop entry must always exit 0 (cleanup, TTL is the backstop), so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/ownership-grant-message.mjs":
    "the SendMessage twin of ownership-grant above: recordMessageGrant decides ONE in-hand SendMessage payload — the OWNERSHIP-GRANT lines of a single message — not a discovered set (a message with no grant line grants nothing, a true non-event). Every uncertain branch fails CLOSED: a malformed line, a subagent sender, a missing session/transcript binding or a recipient that does not resolve to exactly one live agent refuses the send, and messageGrantsFor resolves anything uncertain to NO grant. Its refusal IS the deny JSON relayed by pretool-dispatch with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/art-actor-gate.mjs":
    "the same shape as art-record-guard: it decides ONE in-hand Bash/PowerShell command (does it run an art generator, and does it forge PD_ART_ACTOR?) or ONE Write/Edit path (is it media?), not a discovered set — a command that runs no generator simply has no actor to stamp, a true non-event. Its answer IS the deny JSON or updatedInput on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/art-bypass-gate.mjs":
    "the same shape as codex-exec-guard: it decides ONE in-hand Bash/PowerShell command string (does it reach a paid generation host outside the harness?), not a discovered set — a command with no paid host has none, a true non-event. Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/studio-secret-gate.mjs":
    "the same shape as block-secret-reads: it decides ONE in-hand tool call (does this Read/Grep path or shell command read the studio link token, or does this shell command or WebFetch URL name a page-key route?), not a discovered set — a call touching neither has nothing to deny, a true non-event. Its answer IS the deny JSON on stdout with exit 0 (through pretool-dispatch), so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/budget-guard.mjs":
    "the same shape as studio-secret-gate: it decides ONE in-hand tool call (does this Write/Edit of config.json loosen a costLedger limit, does this shell command write config.json or the budget request store, or apply a request?), not a discovered set — a call touching none has nothing to deny, a true non-event. Its answer IS the deny JSON on stdout with exit 0 (through pretool-dispatch), so verdict.mjs exit codes would break the hook contract",
  ".playdreams/scripts/lib/guard-limits.mjs":
    "not a gate of its own: it words the refusal the shell guards above give when ONE in-hand command is too long or too nested to check. It discovers no set, and an error that is not a limit returns null for the guard to handle, so there is no absent-input branch. The refusal is relayed as deny JSON with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/release-guard.mjs":
    "the same shape as budget-guard: it decides ONE in-hand tool call (does this Write/Edit or shell command write the release store, approvals, mint key or owner-prompt record, does it read the mint key, or does a shell command or SendMessage carry the approval phrase?), not a discovered set — a call touching none has nothing to deny, a true non-event. Its answer IS the deny JSON on stdout with exit 0 (through pretool-dispatch), so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/self-unlock-guard.mjs":
    "the same shape as release-guard: it decides ONE in-hand tool call (does this Write/Edit touch a review rejection, or does this shell command raise a fix budget, skip the template scan or clear a rejection?), not a discovered set — a call touching none has nothing to deny, a true non-event. Its answer IS the deny JSON on stdout with exit 0 (through pretool-dispatch), so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/main-session-skill-gate.mjs":
    "the same shape as codex-exec-guard: it decides ONE in-hand Skill call (is the caller a subagent, and does that one skill's frontmatter say `mainSessionOnly: true`?), not a discovered set — a main-session call, a plugin skill or a skill without the flag has nothing to deny, a true non-event, and an unreadable SKILL.md allows by design (the skill then fails on its own, as before the gate). Its answer IS the deny JSON relayed by pretool-dispatch with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/attempt-verdict-guard.mjs":
    "the same shape as main-session-skill-gate: it decides ONE in-hand shell call (is the caller a subagent, and does that one command write an attempt verdict through run-log.mjs?), not a discovered set — a main-session call or any other command has nothing to deny, a true non-event. Its answer IS the deny JSON relayed by pretool-dispatch with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/art-pretool-dispatch.mjs":
    "the art install profile's PreToolUse dispatcher: it sequences the SAME pure decides as pretool-dispatch (block-secret-reads, studio-secret-gate and the art cores, each listed above) over ONE in-hand tool call, not a discovered set — a call no core refuses has nothing to deny, a true non-event. Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/codex-exec-guard.mjs":
    "it checks one Bash/PowerShell command for owner-only reviewer or compatibility policy actions. The command is always present, so an empty discovery set cannot arise. Its answer is the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/codex-models-guard.mjs":
    "the same shape as art-record-guard above: it decides ONE in-hand Write/Edit/NotebookEdit or shell payload (does it write the tool-authored codex-models.json?), not a discovered set, so its subject is always present and the vacuous-pass family cannot arise. Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/hooks/compat-policy-guard.mjs":
    "the same shape as codex-models-guard above: it decides ONE in-hand Write/Edit/NotebookEdit or shell payload (does it write the signed tool-compat policy or its trust root?), not a discovered set, judged on the command's write targets and failing closed only when one is an operand of a command whose writes cannot be seen. Its answer IS the deny JSON on stdout with exit 0, so verdict.mjs exit codes would break the hook contract",
  ".playdreams/scripts/kpi-dashboard.mjs":
    "an ADVISORY page RENDERER, never a gate: any economy/growth state exits 0, and an absent input already renders as 'not modelled yet' / 'unmeasured' (never as good). Its only exit 1 is an operational failure — the page over its size cap or a write error — not a verdict over a discovered set, so the vacuous-pass family cannot arise and `unverifiable` has nothing to occupy. The verdicts it displays come from solvency-sim and growth-review, which carry their own rigor",
  ".playdreams/hooks/skill-draft-gate.mjs":
    "a Stop-hook core relayed by stop-dispatch.mjs, the same shape as gdd-balancing-gate above: its answer IS the block payload stop-dispatch prints with exit 0, so verdict.mjs exit codes would break the hook contract. Its subject is the skill-gap store, and an empty store or a gap already drafted/nudged is a true non-event (there is nothing approved to draft), not a census that failed to run; an unstampable store fails open by design so the gate can never trap a session",
  ".playdreams/scripts/growth-observe.mjs":
    "an imperative WRITER, not a verdict: it joins pulled metrics and authored UA spend into growth-observations.json and exits 1 only on a refused input (missing/invalid metrics or spend file, schema-invalid result), never a silent exit-0 on absent input. A cohort the data cannot support is SKIPPED with a reason and zero cohorts is an honest record, not a pass — the UA verdict over these cohorts lives in growth-review.mjs, which reports `unmeasured` on an empty set",
  ".playdreams/scripts/pd-key.mjs":
    "an imperative sign-in / key-management CLI, not a verdict over a discovered set: its subject is the one command named on argv (login/ensure/status/rotate/logout). Its exit codes are a published per-reason contract (0 ok, 1 failed, 2 usage or missing-github, 3 pending, 4 needs-identity) that verdict.mjs's pass/fail/unverifiable/absent would collide with; an absent key is a reported failure, never a silent exit-0",
  ".playdreams/scripts/store-testflight.mjs":
    "the same shape as sprite-studio-export above: an imperative upload/attest CLI whose subject is the one build named on argv; a missing operand is a usage exit 2 and every policy refusal exits 1 BEFORE anything spawns — never a silent exit-0. The external-send gate it relays is preflight-ios.mjs (verdict.mjs-backed) plus the install record, so there is no census here that can come back empty and pass",
  ".playdreams/scripts/memory-replay.mjs":
    "a pure per-agent memory PROJECTION + its CLI, not a verdict over a discovered set: empty or malformed sources yield a valid empty block ('(no approved records)') — a true non-event, not a census that failed to run — and the projection never throws, so there is no absent-input branch for `unverifiable` to occupy. The gate that consumes it (memory-replay-gate.mjs) carries the enforcement",
};

// The hand-lowered ratchet. Measured at landing: 125 of the 136 discovered gates un-converted.
// LOWER IT with every conversion; it may never be raised. (`FROZEN_PENDING` itself is a closed set
// in its own module — a file not in it at landing may NEVER be added: a NEW gate has no migration
// excuse and uses the contract from its first commit.)
const MAX_PENDING = 125;

// ── discovery ────────────────────────────────────────────────────────────────

function walk(dir, rel, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      walk(join(dir, e.name), r, out);
      continue;
    }
    if (!e.name.endsWith(".mjs") || e.name.endsWith(".test.mjs")) continue;
    out.push({ path: r, src: readFileSync(join(dir, e.name), "utf8") });
  }
}

function allModules() {
  const out = [];
  for (const root of ROOTS) walk(join(REPO_ROOT, root), root, out);
  return out;
}

// verdict.mjs is the contract, not a subject of it.
const gates = allModules()
  .filter((m) => m.path !== ".playdreams/scripts/verdict.mjs")
  .filter((m) => REFUSES.test(m.src) || USES_CONTRACT.test(m.src))
  .map((m) => ({ path: m.path, uses: USES_CONTRACT.test(m.src) }));

// ── 1. the discovery is non-vacuous ──────────────────────────────────────────

test("ASSERTION 1: the gate discovery found gates — a lint that enumerates nothing checks nothing", () => {
  assert.ok(
    gates.length >= GATE_FLOOR,
    `discovered ${gates.length} gate(s) under ${ROOTS.join(", ")}, floor is ${GATE_FLOOR}. ` +
      "A collapsed discovery is the defect this whole file exists to refuse: fix REFUSES/USES_CONTRACT, do not lower the floor.",
  );
});

// ── 2 + 3. converted, permanently exempt, or frozen-pending ──────────────────

test("ASSERTION 2: every discovered gate uses verdict.mjs, is EMPTY_OK, or is FROZEN_PENDING", () => {
  const unaccounted = gates
    .filter((g) => !g.uses && !(g.path in EMPTY_OK) && !FROZEN_PENDING.has(g.path))
    .map((g) => g.path);
  assert.deepEqual(
    unaccounted,
    [],
    "these gates are neither converted nor on a frozen list. PENDING is CLOSED — a NEW gate has no " +
      "migration excuse: import verdict.mjs and make its absent-input branch `unverifiable`, or add " +
      "a justified EMPTY_OK reason saying why an empty set is a true non-event there.",
  );
});

test("ASSERTION 3: PENDING only ever shrinks — the ratchet cannot be silently regressed", () => {
  const pending = gates.filter((g) => !g.uses && FROZEN_PENDING.has(g.path)).map((g) => g.path);
  assert.ok(
    pending.length <= MAX_PENDING,
    `${pending.length} gate(s) still un-converted, ratchet is ${MAX_PENDING}. Lower MAX_PENDING with every conversion; never raise it.`,
  );
});

// ── 4. no dead exemptions ────────────────────────────────────────────────────

test("ASSERTION 4: every exemption is live — carries a reason, exists on disk, is still a gate", () => {
  // Assertion 6 reads this list too, for a computed exit without a literal refusal.
  const discovered = new Set([...gates, ...computedExits].map((g) => g.path));
  for (const [path, reason] of Object.entries(EMPTY_OK)) {
    assert.ok(reason?.trim().length > 20, `EMPTY_OK ${path} needs a real reason, not a shrug`);
    assert.ok(
      existsSync(join(REPO_ROOT, path)),
      `EMPTY_OK ${path} is not on disk — delete the exemption`,
    );
    assert.ok(
      discovered.has(path),
      `EMPTY_OK ${path} is no longer discovered as a gate — delete the exemption`,
    );
  }
  const goneFromDisk = [...FROZEN_PENDING].filter((p) => !existsSync(join(REPO_ROOT, p)));
  assert.deepEqual(
    goneFromDisk,
    [],
    "FROZEN_PENDING names files that no longer exist. Delete those entries and lower MAX_PENDING by the same count — a list nobody prunes is a list nobody reads.",
  );
});

// ── 5. CALL-SITE VACUITY: every spawned check is INVOCABLE as a check ────────
//
// A category assertions 1-4 cannot reach, and it is not hypothetical. `reference-route.mjs` once
// carried a row that spawned `node art-scene-binding.mjs` with no arguments. That file is a pure
// LIBRARY — no argv, no process.exit, no entry guard — so the child defined some exports and
// terminated with Node's default exit code 0, on EVERY run, in EVERY project state. A permanent
// no-op PASS that read as coverage.
//
// Neither file is reachable by the rules above: the library carries no refusal so it is never
// classified as a gate, and the runner IS classified and converted, which says nothing about
// whether its own rows can refuse. THE VACUITY IS AT THE CALL SITE, in neither file alone.

const SPAWN_ROW = /\bargv:\s*(?:\([^)]*\)|\w+)\s*=>\s*\[\s*script\(\s*["']([^"']+)["']/g;

// The two entry-guard idioms actually in this tree. Both answer the same question — "was I RUN, or
// merely imported?" — and a file with neither cannot fail no matter what a caller does to it.
const ENTRY_GUARD = [
  /import\.meta\.url\s*===\s*pathToFileURL\([^)]*\)\.href/,
  /process\.argv\[1\][^\n]*\.endsWith\(/,
];

/** Pure, so the assertion can be DEMONSTRATED FIRING rather than merely asserted. */
export function spawnTableViolations(rows, readSource) {
  const bad = [];
  for (const row of rows) {
    const src = readSource(row.target);
    if (src === null) {
      bad.push(`${row.file} spawns ${row.target}, which is not on disk`);
      continue;
    }
    if (!ENTRY_GUARD.some((re) => re.test(src)))
      bad.push(
        `${row.file} spawns ${row.target}, which has NO entry guard — running it as a child defines its exports and exits 0, so this row can never fail`,
      );
  }
  return bad;
}

const spawnRows = allModules().flatMap((m) =>
  [...m.src.matchAll(SPAWN_ROW)].map((x) => ({ file: m.path, target: x[1] })),
);

const readScript = (name) => {
  const p = join(REPO_ROOT, ".playdreams", "scripts", name);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};

test("ASSERTION 5: the spawn-table discovery is itself non-empty", () => {
  // Same reason as assertion 1. Measured at landing: 13 rows, all on the reference route.
  assert.ok(
    spawnRows.length >= 10,
    `found ${spawnRows.length} spawn row(s); a spawn-table check that discovers none has checked none`,
  );
});

test("ASSERTION 5: every spawned check is INVOCABLE — it has an entry guard and can therefore fail", () => {
  assert.deepEqual(
    spawnTableViolations(spawnRows, readScript),
    [],
    "a spawn row whose target cannot be invoked as a check is a permanent PASS. Either give the target an entry guard, or delete the row.",
  );
});

test("ASSERTION 5 DEMONSTRATED FIRING, on a real in-tree file that lacks a guard", () => {
  // `art-scene-binding.mjs` is the original offender and is still in-tree as a pure library — its
  // last export is `resPathToFile` and nothing follows it. An assertion nobody has watched fail is
  // the same species as the checks this rollout removes, so this fires it against the genuine
  // article rather than a synthetic string.
  const src = readScript("art-scene-binding.mjs");
  assert.ok(src, "art-scene-binding.mjs must exist for this demonstration to mean anything");
  assert.ok(
    !ENTRY_GUARD.some((re) => re.test(src)),
    "art-scene-binding.mjs has grown an entry guard — point this at another guard-less library, or drop the demonstration",
  );
  const fired = spawnTableViolations(
    [{ file: ".playdreams/scripts/reference-route.mjs", target: "art-scene-binding.mjs" }],
    readScript,
  );
  assert.equal(fired.length, 1, "the assertion must FIRE on the shape it exists to catch");
  assert.match(fired[0], /NO entry guard/);
  assert.match(fired[0], /art-scene-binding\.mjs/);
});

test("ASSERTION 5 does not false-fire on a real, guarded check", () => {
  assert.deepEqual(
    spawnTableViolations(
      [
        { file: "x", target: "art-wired.mjs" },
        { file: "x", target: "reference-compare.mjs" },
      ],
      readScript,
    ),
    [],
    "both entry-guard idioms in this tree must be recognised, or the assertion blocks legitimate rows",
  );
});

test("ASSERTION 5 fires on a spawn target that is not on disk at all", () => {
  const fired = spawnTableViolations([{ file: "x", target: "no-such-check.mjs" }], readScript);
  assert.equal(fired.length, 1);
  assert.match(fired[0], /not on disk/);
});

// ── 6. a computed exit is an evasion ─────────────────────────────────────────
// The discovery above matches LITERAL refusals (`process.exit(1)`, `process.exitCode = 1`). A CLI
// that exits through an expression — `process.exit(lines.length ? 1 : 0)`,
// `process.exitCode = code` — refuses just as hard and matched none of them, so it could bypass
// the contract and leave assertion 2 green. Both real cases (memory-write, transcript-search) were
// found by reading, which is exactly what a decidable rule is supposed to replace.
const COMPUTED_EXIT =
  /process\.exit\(\s*(?![0-9]+\s*\))[^)\s]|process\.exitCode\s*=\s*(?![0-9]+\s*;?\s*$)\S/m;

const computedExits = allModules()
  .filter((m) => m.path !== ".playdreams/scripts/verdict.mjs")
  .filter((m) => COMPUTED_EXIT.test(m.src))
  .map((m) => ({ path: m.path, uses: USES_CONTRACT.test(m.src) }));

test("ASSERTION 6: a computed exit code uses the contract, or is on a closed frozen list", () => {
  assert.ok(
    computedExits.length >= 80,
    `found ${computedExits.length} computed exits — the regex collapsed`,
  );
  const unaccounted = computedExits
    .filter(
      (g) =>
        !g.uses &&
        !(g.path in EMPTY_OK) &&
        !FROZEN_PENDING.has(g.path) &&
        !FROZEN_COMPUTED_EXIT.has(g.path),
    )
    .map((g) => g.path);
  assert.deepEqual(
    unaccounted,
    [],
    "these modules exit through a computed expression without importing verdict.mjs. Both frozen " +
      "lists are CLOSED — route the exit through report(), do not add a name.",
  );
});

test("ASSERTION 6: the computed-exit list only ever shrinks, and carries no dead names", () => {
  const stillOffending = new Set(computedExits.filter((g) => !g.uses).map((g) => g.path));
  const dead = [...FROZEN_COMPUTED_EXIT].filter(
    (p) => !existsSync(join(REPO_ROOT, p)) || !stillOffending.has(p),
  );
  assert.deepEqual(
    dead,
    [],
    "FROZEN_COMPUTED_EXIT names files that are gone or already converted — delete those entries.",
  );
});
