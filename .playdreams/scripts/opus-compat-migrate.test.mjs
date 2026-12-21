import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import nodeFs, {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  applyMigration,
  BAK_SUFFIX,
  DEFAULT_ROOT,
  EXIT,
  formatFleetReport,
  formatReport,
  parseCliArgs,
  planFile,
  planFleet,
  planMigration,
  planMigrationAsync,
  probeRouter,
  summarizeProject,
  surveyProject,
  unifiedDiff,
} from "./opus-compat-migrate.mjs";
import {
  GATE_PATTERNS,
  gatesPreserved,
  matchedGates,
  parseModuleExports,
  parseRouterImports,
  RULES,
  severityCounts,
} from "./opus-compat-rules.mjs";

// ---------------------------------------------------------------------------
// Literal Opus-4.8-era text, transcribed from this repo's own pre-conversion
// artifacts (the parent of the hand-done conversion commit). Kept verbatim so the
// fixture is independent of the rule table it exercises.
// ---------------------------------------------------------------------------

const OLD_NN7 =
  "7. **Orchestrator delegates by default — access is the test, not effort.** Dispatch every task (its recon included) to a subagent; keep it inline ONLY when a subagent *can't* reach what it needs — a MAIN-SESSION-ONLY MCP (claude.ai Drive/Gmail/Calendar, Figma interactive auth), interactive auth, the live user conversation — or it's an intrinsic coordination act you single-write (stamp/read the gate ledger, a routing/model-router call). \"It's quick/light\" is never a reason to do it yourself.";
const OLD_SKIP_CEREMONY =
  "- **Skip ceremony during iteration** — in tight edit→verify loops and mechanical passes, drop Companion rounds, review-dispatch loops, and the turn-end verify gate. NOT ceremony and still enforced: production **Gates A/B/C** (STOP and ask) and the **runtime gates** (validate, boot-smoke).";
const OLD_ORCH_LEAD =
  "You **coordinate**, and **delegation is the default** — the test for keeping a task inline is *access, not effort*. Three ways to get work done:";
const OLD_DISPATCH_BULLET =
  "- **Dispatch an isolated subagent / GDS workflow** — the DEFAULT for real work: implementation, research, exploration, review — anything verbose, headless, or parallelizable. The recon goes *with* it: hand the subagent the goal + light pointers and let it survey the files itself.";
const OLD_DIY_BULLET =
  "- **Do it yourself** — ONLY when a subagent *can't*, or the act is intrinsically yours: MAIN-SESSION-ONLY MCPs (claude.ai Drive/Gmail/Calendar, Figma interactive auth), interactive auth, the live user conversation, and the coordination acts you single-write (stamp/read the gate ledger, a routing/model-router call). \"It's quick\" is never the reason — if a subagent has the access, dispatch it.";

const OLD_DOCTRINE = [
  "# PlayDreams Harness — Operating Doctrine",
  "",
  "## Non-negotiables",
  "",
  "6. **Template-first.** Run `match-template.mjs` first.",
  OLD_NN7,
  "",
  "## Lean execution (governs every task)",
  "",
  "- **Batch tool calls** — independent reads/edits/searches in ONE message.",
  "- **Verify once** — prove the change at the end, not per step.",
  OLD_SKIP_CEREMONY,
  "",
  "## Orchestration",
  "",
  OLD_ORCH_LEAD,
  "",
  OLD_DISPATCH_BULLET,
  "- **Adopt a persona** — `/jen` `/civi` load the lean persona.",
  OLD_DIY_BULLET,
  "",
].join("\n");

const OLD_TRIAGE = [
  "- **Severity triage (binding).** **HIGH** = a correctness bug, a runtime failure, security/secret",
  "  exposure, data loss, a broken acceptance criterion, or a contradiction with `GDD.md` /",
  "  `technical-design.md`. **MEDIUM/LOW** = style, defensive-coding-for-impossible-cases, extra",
  "  abstraction, speculative edge cases — **non-blocking and explicitly optional unless tied to a stated",
  "  AC.** Do not expand scope: flag only gaps affecting correctness or stated requirements; everything else",
  "  is a suggestion, not a finding. (The GDS review's *Blind Hunter* / *Edge Case Hunter* passes generate",
  "  candidates — this rule is what decides which of them are HIGH; only HIGH gates the fix budget.)",
].join("\n");

const OLD_WRAPPER = [
  "# Harness wrapper",
  "",
  "## Review dispatch (runs `gds-code-review`, FRESH)",
  "- **Read-only** — never edit; report by severity.",
  OLD_TRIAGE,
  "- **AC coverage — run it, don't eyeball it.** `node .playdreams/scripts/ac-coverage.mjs --json`.",
  "",
].join("\n");

const OLD_EXECUTE_PLAN = [
  "# execute-plan",
  "",
  '2. **Dispatch implementer subagent** (Task tool, `subagent_type: "general-purpose"`, `mode: "bypassPermissions"`):',
  "   - Provide the FULL task text from the plan",
  "   - Tell the subagent to self-verify: run `godot --headless --check` after writing code",
  "   - Tell the subagent to follow the Cross-Reference Rule below",
  "",
].join("\n");

// A file that is nothing but deterministic tool gates — requirement-2 danger guard.
const GATE_ONLY_DOC = [
  "# Gates",
  "",
  "- Runtime gate: run `boot-smoke` via `run-smoke.mjs`; zero runtime errors tolerated.",
  "- After writing any `.gd`, run `validate_gdscript(code, path)`.",
  "- Unity: `unity-validate` (0 console errors) is compile-truth. Web: `web-validate`.",
  "- Capture: `node .playdreams/scripts/run-capture.mjs <scene> <label>` and report the pngPath.",
  "- AC coverage: `node .playdreams/scripts/ac-coverage.mjs --json` over the story.",
  "- Tests: GUT green before merge.",
  "- Generated layer in sync: `node .playdreams/scripts/projection-build.mjs --check`.",
  "",
].join("\n");

// ---------------------------------------------------------------------------

const roots = [];
function mkRoot() {
  const r = makeTempDir("opus-compat-");
  roots.push(r);
  return r;
}
function w(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}
const rd = (root, rel) => readFileSync(join(root, rel), "utf8");
const rdBuf = (root, rel) => readFileSync(join(root, rel));

function old48Root({ settings = true } = {}) {
  const root = mkRoot();
  w(root, ".playdreams/harness-doctrine.md", OLD_DOCTRINE);
  w(root, ".playdreams/agent-extensions/_dev-story-harness-wrapper.md", OLD_WRAPPER);
  w(root, ".playdreams/skills/execute-plan/SKILL.md", OLD_EXECUTE_PLAN);
  if (settings) w(root, ".claude/settings.json", JSON.stringify({ permissions: {} }, null, 2));
  return root;
}

process.on("exit", () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// --- 1. a 4.8-era fixture converts correctly -------------------------------

test("converts a 4.8-era project: delegation, review filter, verification prose, deprecated mode", () => {
  const root = old48Root();
  const plan = planMigration({ root });
  assert.ok(plan.changedCount > 0, "must propose changes on a 4.8-era project");

  const byRel = new Map(plan.files.map((f) => [f.rel, f]));
  const doctrine = byRel.get(".playdreams/harness-doctrine.md");
  assert.ok(doctrine, "doctrine planned");
  // 1. delegation bounded by task properties, both invariants preserved
  assert.match(doctrine.after, /bounded by task properties/);
  assert.match(doctrine.after, /deterministic AND bounded/);
  assert.match(doctrine.after, /implementation and review are always separate dispatches/);
  assert.match(doctrine.after, /recon travels WITH its dispatch/);
  assert.doesNotMatch(doctrine.after, /access is the test, not effort/);
  assert.doesNotMatch(doctrine.after, /Dispatch every task/);
  // 6. deliverable-length + finish-the-task
  assert.match(doctrine.after, /Right-size the deliverable; finish the whole task/);
  assert.match(doctrine.after, /Done means every requested artifact exists/);

  const wrapper = byRel.get(".playdreams/agent-extensions/_dev-story-harness-wrapper.md");
  assert.ok(wrapper, "wrapper planned");
  // 3. two-pass review contract
  assert.match(wrapper.after, /Two-pass review contract \(binding\)/);
  assert.match(wrapper.after, /severity · confidence · file:line/);
  assert.match(wrapper.after, /Only HIGH spends the fix budget/);
  assert.doesNotMatch(wrapper.after, /everything else\n?\s*is a suggestion, not a finding/);

  const ep = byRel.get(".playdreams/skills/execute-plan/SKILL.md");
  assert.ok(ep, "execute-plan planned");
  // 5. deprecated Task mode stripped
  assert.doesNotMatch(ep.after, /bypassPermissions/);
  assert.match(ep.after, /`subagent_type: "general-purpose"`\):/);
  // 2. prompted self-verification replaced by a reported gate DELIVERABLE
  assert.doesNotMatch(ep.after, /Tell the subagent to self-verify/);
  assert.match(ep.after, /DELIVERABLE/);
  assert.match(ep.after, /godot-import\.mjs/, "the project-wide compile gate is named");
  assert.match(ep.after, /run-smoke\.mjs res:\/\/tests\/<one_test>\.gd --timeout-ms 120000/);
  assert.match(
    ep.after,
    /the write-time hook checks every `\.gd` write/,
    "the write gate is named",
  );
  assert.match(ep.after, /the `validate` skill's compile gate/, "the compile gate is named");
  assert.doesNotMatch(ep.after, /validate_gdscript/, "the retired tool is not named");
  assert.match(
    ep.after,
    /never `godot --headless --check`/,
    "the old check survives only as a warning",
  );
});

test("an execute-plan migrated by the first replacement is upgraded to the compile gate", () => {
  const root = mkRoot();
  const prior = [
    "# execute-plan",
    "",
    '   - **Require the validation gate as a DELIVERABLE, not a self-check:** the subagent runs the engine\'s validator (Godot `godot --headless --check` / `validate`; Unity `unity-validate`; web `web-validate`) and **reports the actual result**. "I checked it" is not a result — the command\'s real output is. Do NOT additionally ask it to "double-check" or "verify itself": modern models already self-verify, and a redundant verification instruction buys nothing while costing a pass.',
    "",
  ].join("\n");
  w(root, ".playdreams/skills/execute-plan/SKILL.md", prior);
  const ep = planMigration({ root }).files.find((f) => f.rel.endsWith("execute-plan/SKILL.md"));
  assert.ok(ep, "the prior replacement is planned for an upgrade");
  assert.doesNotMatch(ep.after, /\(Godot `godot --headless --check` \/ `validate`/);
  assert.match(ep.after, /--timeout-ms 120000/);
});

test("adds the verified subagent config caps to a hand-authored .claude/settings.json", () => {
  const root = old48Root();
  const plan = planMigration({ root });
  const settings = plan.files.find((f) => f.rel === ".claude/settings.json");
  assert.ok(settings, "settings.json planned");
  const parsed = JSON.parse(settings.after);
  assert.equal(typeof parsed.env.CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION, "string");
  assert.equal(typeof parsed.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, "string");
  assert.deepEqual(parsed.permissions, {}, "existing keys survive");
});

test("never clobbers an existing config cap value", () => {
  const root = mkRoot();
  w(
    root,
    ".claude/settings.json",
    JSON.stringify({ env: { CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION: "7" } }, null, 2),
  );
  const plan = planMigration({ root });
  const settings = plan.files.find((f) => f.rel === ".claude/settings.json");
  const after = settings ? JSON.parse(settings.after) : { env: {} };
  assert.equal(after.env.CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION ?? "7", "7");
});

// --- 2. idempotence --------------------------------------------------------

test("IDEMPOTENT: re-planning a converted project proposes nothing and reports already-compatible", () => {
  const root = old48Root();
  applyMigration(planMigration({ root }), { root });
  const second = planMigration({ root });
  assert.equal(second.changedCount, 0, "second run must be a no-op");
  assert.equal(second.files.length, 0, "no file diffs on the second run");
  assert.ok(second.alreadyConverted.length > 0, "must report already-converted rules");
  assert.deepEqual(second.flags, [], "a converted project must raise no manual flags");
  assert.match(formatReport(second), /already compatible/i);
});

// --- 3. customization is flagged, never rewritten ---------------------------

test("a customized 4.8-era doctrine is FLAGGED, not rewritten", () => {
  const root = mkRoot();
  const custom = [
    "# Our doctrine",
    "",
    "## Non-negotiables",
    "",
    "7. **We delegate hard.** Delegate EVERY task to a subagent; it's quick is never a reason to do it yourself.",
    "",
  ].join("\n");
  w(root, ".playdreams/harness-doctrine.md", custom);
  const plan = planMigration({ root });
  const doctrine = plan.files.find((f) => f.rel === ".playdreams/harness-doctrine.md");
  assert.equal(doctrine?.after ?? custom, custom, "customized text must not be rewritten");
  const flagged = plan.flags.filter((f) => f.rel === ".playdreams/harness-doctrine.md");
  assert.ok(flagged.length > 0, "must raise a manual-review flag instead");
  const f = flagged[0];
  assert.ok(
    f.line > 0 && f.rule && f.why && f.suggestion,
    "flag carries line, rule, why, suggestion",
  );
});

// --- 4. deterministic gate language survives (requirement-2 danger) ---------

test("DANGER GUARD: a gates-only document is never touched and never flagged", () => {
  const root = mkRoot();
  w(root, ".playdreams/agent-extensions/_gates.md", GATE_ONLY_DOC);
  const plan = planMigration({ root });
  assert.deepEqual(
    plan.files.filter((f) => f.rel.endsWith("_gates.md")),
    [],
    "no rewrite of deterministic gate prose",
  );
  assert.deepEqual(
    plan.flags.filter((f) => f.rel.endsWith("_gates.md")),
    [],
    "no flag on deterministic gate prose",
  );
});

test("DANGER GUARD: every shipped auto-conversion preserves every gate term it matched", () => {
  assert.ok(GATE_PATTERNS.length > 0, "gate pattern list is populated");
  for (const rule of RULES) {
    for (const pair of rule.pairs ?? []) {
      assert.ok(
        gatesPreserved(pair.from, pair.to),
        `rule ${rule.id} would strip a deterministic gate: ${matchedGates(pair.from).join(", ")}`,
      );
    }
  }
});

test("DANGER GUARD: conversion never reduces the gate vocabulary of a converted file", () => {
  const root = old48Root();
  const plan = planMigration({ root });
  for (const f of plan.files) {
    if (f.rel.endsWith(".json")) continue;
    for (const g of matchedGates(f.before)) {
      assert.ok(matchedGates(f.after).includes(g), `${f.rel} lost gate term ${g}`);
    }
  }
});

// --- 5. dry run writes nothing ---------------------------------------------

test("DRY RUN: planMigration writes nothing to disk", () => {
  const root = old48Root();
  const before = rd(root, ".playdreams/harness-doctrine.md");
  const plan = planMigration({ root });
  assert.ok(plan.changedCount > 0);
  assert.equal(rd(root, ".playdreams/harness-doctrine.md"), before, "file untouched by planning");
  assert.ok(!existsSync(join(root, ".playdreams/harness-doctrine.md.opus-compat-bak")));
});

// --- 6. --apply writes and backs up ----------------------------------------

test("APPLY: writes the conversion and leaves a recoverable backup", () => {
  const root = old48Root();
  const before = rd(root, ".playdreams/harness-doctrine.md");
  const res = applyMigration(planMigration({ root }), { root });
  assert.ok(res.written.length >= 3, "writes every planned file");
  assert.match(rd(root, ".playdreams/harness-doctrine.md"), /bounded by task properties/);
  const bak = ".playdreams/harness-doctrine.md.opus-compat-bak";
  assert.ok(existsSync(join(root, bak)), "backup sidecar written");
  assert.equal(rd(root, bak), before, "backup is the pristine pre-conversion content");
  assert.ok(res.backups.includes(bak));
});

test("APPLY with backup disabled writes no sidecar", () => {
  const root = old48Root();
  const res = applyMigration(planMigration({ root }), { root, backup: false });
  assert.deepEqual(res.backups, []);
  assert.ok(!existsSync(join(root, ".playdreams/harness-doctrine.md.opus-compat-bak")));
});

// --- 7. canonical / generated split ----------------------------------------

test("never edits the GENERATED .claude layer; edits canonical and points at reprojection", () => {
  const root = old48Root();
  w(root, ".claude/skills/execute-plan/SKILL.md", OLD_EXECUTE_PLAN);
  const plan = planMigration({ root });
  assert.deepEqual(
    plan.files.filter((f) => f.rel.startsWith(".claude/skills")),
    [],
    "generated files are never planned for edit",
  );
  assert.ok(
    plan.files.some((f) => f.rel === ".playdreams/skills/execute-plan/SKILL.md"),
    "the canonical counterpart is edited instead",
  );
  assert.match(formatReport(plan), /projection-build\.mjs/);
});

// --- 8. plumbing -----------------------------------------------------------

test("unifiedDiff renders a real unified diff and nothing for identical content", () => {
  assert.equal(unifiedDiff("a\nb\n", "a\nb\n", "x.md"), "");
  const d = unifiedDiff("a\nb\nc\n", "a\nB\nc\n", "x.md");
  assert.match(d, /^--- a\/x\.md/m);
  assert.match(d, /^\+\+\+ b\/x\.md/m);
  assert.match(d, /^@@ /m);
  assert.match(d, /^-b$/m);
  assert.match(d, /^\+B$/m);
});

test("CRLF line endings survive the conversion", () => {
  const root = mkRoot();
  w(root, ".playdreams/harness-doctrine.md", OLD_DOCTRINE.replaceAll("\n", "\r\n"));
  const plan = planMigration({ root });
  const doctrine = plan.files.find((f) => f.rel === ".playdreams/harness-doctrine.md");
  assert.ok(doctrine.after.includes("\r\n"), "CRLF preserved");
  assert.ok(!/[^\r]\n/.test(doctrine.after), "no bare LF introduced");
});

test("an absent target is reported as a note, not a crash", () => {
  const plan = planMigration({ root: mkRoot() });
  assert.equal(plan.changedCount, 0);
  assert.ok(Array.isArray(plan.notes));
});

// ===========================================================================
// 9. the reviewer floor: a project-owned router that cannot enforce it
// ===========================================================================

const ROUTER_REL = ".playdreams/scripts/model-router.mjs";
const CLI = fileURLToPath(new URL("./opus-compat-migrate.mjs", import.meta.url));

// Pre-floor router: `review` is a flat table entry, weaker than `implement`.
const OLD_ROUTER = [
  'import { pathToFileURL } from "node:url";',
  'export const TIERS = { implement: "opus", plan: "opus", review: "sonnet", research: "sonnet" };',
  "export function modelFor(taskType, opts = {}) {",
  '  if (opts.escalate) return "opus";',
  '  return TIERS[taskType] ?? "sonnet";',
  "}",
  "const entry = process.argv[1];",
  "if (entry && import.meta.url === pathToFileURL(entry).href) console.log(modelFor(process.argv[2]));",
  "",
].join("\n");

// Stock-shaped router WITH the floor.
const FLOOR_ROUTER = [
  "export const TIER_RANK = Object.freeze({ haiku: 0, sonnet: 1, opus: 2, fable: 2 });",
  'export const DEFAULT_REVIEW_TIER = "opus";',
  'export const TIERS = { implement: "opus", review: DEFAULT_REVIEW_TIER, research: "sonnet" };',
  "export function rankOf(t) { return TIER_RANK[t]; }",
  "export function canReview(a, b) { return rankOf(a) >= rankOf(b); }",
  "export function resolveReview({ authoredBy } = {}) {",
  "  return { model: DEFAULT_REVIEW_TIER, authoredBy: authoredBy ?? null, raised: false };",
  "}",
  'export function modelFor(t) { return TIERS[t] ?? "sonnet"; }',
  "",
].join("\n");

// Heavily CUSTOMIZED but correct: own tiers, fable house default, everything exported at the
// bottom through one `export {}` list — a regex sweep for `export const TIER_RANK` misses it.
const CUSTOM_FLOOR_ROUTER = [
  "const TIER_RANK = Object.freeze({ haiku: 0, sonnet: 1, opus: 2, fable: 2 });",
  'const DEFAULT_REVIEW_TIER = "fable";',
  'const TIERS = { implement: "fable", review: "fable", "our-own-task": "haiku" };',
  "function rankOf(t) { return TIER_RANK[t]; }",
  "function canReview(a, b) { return rankOf(a) >= rankOf(b); }",
  "function resolveReview() { return { model: DEFAULT_REVIEW_TIER }; }",
  'function modelFor(t) { return TIERS[t] ?? "sonnet"; }',
  "export {",
  "  TIER_RANK,",
  "  DEFAULT_REVIEW_TIER,",
  "  TIERS,",
  "  rankOf,",
  "  canReview,",
  "  resolveReview,",
  "  modelFor,",
  "};",
  "",
].join("\n");

// Floor API present, but the tier map was customized so review is weaker than implement.
const WEAK_REVIEW_ROUTER = FLOOR_ROUTER.replace("review: DEFAULT_REVIEW_TIER", 'review: "sonnet"');

const NAMED_IMPORTER = [
  "// stock claude-md-blocks.mjs, refreshed by an update over an OLD project-owned router",
  'import { DEFAULT_REVIEW_TIER, TIERS } from "./model-router.mjs";',
  "export const table = Object.entries(TIERS);",
  "export const floor = DEFAULT_REVIEW_TIER;",
  "",
].join("\n");

const NS_IMPORTER = [
  'import * as router from "./model-router.mjs";',
  'export const floor = router.DEFAULT_REVIEW_TIER ?? "opus";',
  "",
].join("\n");

// A doctrine that already carries both conversion markers — i.e. an ALREADY-CONVERTED project.
const CONVERTED_DOCTRINE = [
  "# PlayDreams Harness — Operating Doctrine",
  "",
  "7. **Orchestrator delegates real work — bounded by task properties, not by effort or vibes.**",
  "",
  "## Lean execution (governs every task)",
  "",
  "- **Right-size the deliverable; finish the whole task.**",
  "",
].join("\n");

function harnessRoot({ router = FLOOR_ROUTER, importer = NS_IMPORTER, doctrine = true } = {}) {
  const root = mkRoot();
  if (doctrine) w(root, ".playdreams/harness-doctrine.md", CONVERTED_DOCTRINE);
  w(root, ".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  w(root, "CLAUDE.md", "# Game\n");
  // The script layer always exists in a real install — a router missing FROM it is the finding.
  w(root, ".playdreams/scripts/projection-build.mjs", "// installed\n");
  if (router !== null) w(root, ROUTER_REL, router);
  if (importer !== null) w(root, ".playdreams/scripts/claude-md-blocks.mjs", importer);
  return root;
}

const high = (plan) => plan.flags.filter((f) => f.severity === "HIGH");
const byRule = (plan, rule) => plan.flags.filter((f) => f.rule === rule);

test("FLOOR: a router with no reviewer floor is a HIGH finding naming the concrete consequence", async () => {
  const root = harnessRoot({ router: OLD_ROUTER });
  const plan = await planMigrationAsync({ root });
  const flags = byRule(plan, "reviewer-floor");
  assert.equal(flags.length, 1, "exactly one reviewer-floor finding");
  assert.equal(flags[0].severity, "HIGH");
  assert.equal(flags[0].rel, ROUTER_REL);
  assert.match(flags[0].why, /sonnet/i);
  assert.match(flags[0].why, /opus/i);
  assert.match(flags[0].suggestion, /DEFAULT_REVIEW_TIER/);
  assert.match(flags[0].suggestion, /TIER_RANK/);
});

test("FLOOR: the router is FLAGGED, never rewritten — it is project-owned code", async () => {
  const root = harnessRoot({ router: OLD_ROUTER });
  const before = rd(root, ROUTER_REL);
  const plan = await planMigrationAsync({ root });
  assert.deepEqual(
    plan.files.filter((f) => f.rel === ROUTER_REL),
    [],
    "never plans an edit to model-router.mjs",
  );
  applyMigration(plan, { root });
  assert.equal(rd(root, ROUTER_REL), before, "--apply leaves the router byte-identical");
});

test("FLOOR: a heavily customized BUT CORRECT router is not flagged (false-positive guard)", async () => {
  const root = harnessRoot({ router: CUSTOM_FLOOR_ROUTER });
  const plan = await planMigrationAsync({ root });
  assert.deepEqual(byRule(plan, "reviewer-floor"), [], "custom-but-compliant router stays clean");
  assert.deepEqual(byRule(plan, "router-missing"), []);
});

test("FLOOR: a floor-capable router whose review tier is weaker than implement is HIGH", async () => {
  const root = harnessRoot({ router: WEAK_REVIEW_ROUTER });
  const plan = await planMigrationAsync({ root });
  const flags = byRule(plan, "reviewer-floor");
  assert.equal(flags.length, 1);
  assert.equal(flags[0].severity, "HIGH");
  assert.match(flags[0].why, /review/i);
});

test("FLOOR: a missing model-router.mjs is HIGH and names the projection/gate consequence", async () => {
  const root = harnessRoot({ router: null, importer: null });
  const plan = await planMigrationAsync({ root });
  const flags = byRule(plan, "router-missing");
  assert.equal(flags.length, 1);
  assert.equal(flags[0].severity, "HIGH");
  assert.match(flags[0].why, /projection/i);
  assert.deepEqual(
    byRule(plan, "floor-import-hazard"),
    [],
    "no import flood when the router is gone",
  );
});

test("FLOOR: probeRouter really imports the module, and degrades to parsing when it throws", async () => {
  const root = harnessRoot({ router: CUSTOM_FLOOR_ROUTER });
  const live = await probeRouter(root);
  assert.equal(live.method, "import", "a loadable router is verified by importing it");
  assert.ok(live.exports.has("resolveReview"));
  assert.equal(live.tiers.implement, "fable");

  const broken = mkRoot();
  w(broken, ".playdreams/harness-doctrine.md", "# d\n");
  w(broken, ROUTER_REL, 'export const TIERS = { review: "opus" };\nthrow new Error("boom");\n');
  const probe = await probeRouter(broken);
  assert.equal(probe.method, "parse", "an unloadable router falls back to a static parse");
  assert.ok(probe.exports.has("TIERS"));
  const plan = await planMigrationAsync({ root: broken });
  assert.ok(
    plan.notes.some((n) => /could not be imported/i.test(n)),
    "the degradation is reported as a note",
  );
});

// --- 10. the broken-import hazard (silent gate loss) ------------------------

test("HAZARD: a named floor import against a router that lacks it is a loud HIGH finding", async () => {
  const root = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  const plan = await planMigrationAsync({ root });
  const flags = byRule(plan, "floor-import-hazard");
  assert.equal(flags.length, 1);
  const f = flags[0];
  assert.equal(f.severity, "HIGH");
  assert.equal(f.rel, ".playdreams/scripts/claude-md-blocks.mjs");
  assert.equal(f.line, 2, "points at the import line");
  assert.match(f.text, /DEFAULT_REVIEW_TIER/);
  assert.match(f.why, /SyntaxError/);
  assert.match(f.why, /projection-drift-gate/);
  assert.match(f.why, /fails? open/i, "the silent gate loss is named explicitly");
});

test("HAZARD: a namespace import against the same old router is NOT a finding", async () => {
  const root = harnessRoot({ router: OLD_ROUTER, importer: NS_IMPORTER });
  const plan = await planMigrationAsync({ root });
  assert.deepEqual(byRule(plan, "floor-import-hazard"), []);
});

test("HAZARD: a stock test file importing floor symbols is MEDIUM (loud, not silent)", async () => {
  const root = harnessRoot({ router: OLD_ROUTER, importer: NS_IMPORTER });
  w(
    root,
    ".playdreams/scripts/model-router.test.mjs",
    'import { rankOf } from "./model-router.mjs";\n',
  );
  const plan = await planMigrationAsync({ root });
  const flags = byRule(plan, "floor-import-hazard");
  assert.equal(flags.length, 1);
  assert.equal(flags[0].severity, "MEDIUM");
});

test("HAZARD: parsers handle re-exports, aliases, comments and multi-line lists", () => {
  const surface = parseModuleExports(CUSTOM_FLOOR_ROUTER);
  assert.ok(surface.names.has("TIER_RANK"));
  assert.ok(surface.names.has("resolveReview"));
  assert.equal(surface.hasDefault, false);

  const src = [
    '// import { NOPE } from "./model-router.mjs"',
    "/*",
    ' import { ALSO_NOPE } from "./model-router.mjs"',
    "*/",
    'import fs from "node:fs";',
    'import { rankOf as rank, TIERS } from "./model-router.mjs";',
    'export { canReview } from "./model-router.mjs";',
    'import * as ns from "./model-router.mjs";',
    'import legacy from "./model-router.mjs";',
  ].join("\n");
  const found = parseRouterImports(src, "x.mjs");
  const named = found.flatMap((e) => e.named);
  assert.deepEqual(named.sort(), ["TIERS", "canReview", "rankOf"]);
  assert.ok(!named.includes("NOPE") && !named.includes("ALSO_NOPE"), "comments are not imports");
  assert.ok(
    found.some((e) => e.defaultName === "legacy"),
    "a default import is detected (routers export no default)",
  );
});

// --- 11. severity ordering ---------------------------------------------------

test("SEVERITY: every flag carries one, and the report leads with HIGH", async () => {
  const root = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  w(root, ".playdreams/harness-doctrine.md", OLD_DOCTRINE);
  const plan = await planMigrationAsync({ root });
  for (const f of plan.flags) assert.ok(["HIGH", "MEDIUM", "LOW"].includes(f.severity), f.rule);
  assert.ok(high(plan).length >= 2, "router + import hazard are both HIGH");
  const counts = severityCounts(plan.flags);
  assert.equal(counts.HIGH, high(plan).length);

  const report = formatReport(plan, { diffs: false });
  const firstHigh = report.indexOf("[HIGH]");
  const firstLow = report.indexOf("[LOW]");
  assert.ok(firstHigh >= 0, "HIGH findings are labelled");
  if (firstLow >= 0) assert.ok(firstHigh < firstLow, "HIGH is printed before LOW");
  assert.match(report, /HAZARD/);
});

// --- 12. real-world variance: never crash, always degrade -------------------

test("VARIANCE: a directory with no .playdreams/ degrades to a clear not-installed report", async () => {
  const root = mkRoot();
  w(root, "README.md", "# just a repo\n");
  const plan = await planMigrationAsync({ root });
  assert.equal(plan.survey.kind, "not-a-project");
  assert.equal(plan.changedCount, 0);
  assert.deepEqual(plan.flags, [], "no findings against a project the harness never touched");
  assert.match(formatReport(plan, { diffs: false }), /not a harness install/i);
});

test("VARIANCE: a non-existent root is reported, not thrown", async () => {
  const plan = await planMigrationAsync({ root: join(mkRoot(), "does", "not", "exist") });
  assert.equal(plan.survey.kind, "missing");
  assert.equal(plan.changedCount, 0);
  assert.match(formatReport(plan, { diffs: false }), /does not exist/i);
});

test("VARIANCE: a partial/old install (no harness-doctrine.md) still scans and says so", async () => {
  const root = mkRoot();
  w(root, ".playdreams/config.json", JSON.stringify({ engine: "godot" }));
  w(root, ROUTER_REL, FLOOR_ROUTER);
  w(root, "CLAUDE.md", ["# Game", "", OLD_NN7, ""].join("\n"));
  const plan = await planMigrationAsync({ root });
  assert.equal(plan.survey.kind, "partial");
  assert.ok(
    plan.notes.some((n) => /harness-doctrine\.md/.test(n)),
    "the missing doctrine is a note",
  );
  // A pre-split layout keeps the non-negotiables INSIDE CLAUDE.md. The text is still byte-exact
  // harness text, so it converts there too rather than being merely flagged.
  const claudeMd = plan.files.find((f) => f.rel === "CLAUDE.md");
  assert.ok(claudeMd, "pre-split 4.8-era text inside CLAUDE.md is converted in place");
  assert.match(claudeMd.after, /bounded by task properties/);
  assert.doesNotMatch(claudeMd.after, /access is the test, not effort/);
});

test("VARIANCE: a project with no CLAUDE.md is a note, not a crash", async () => {
  const root = harnessRoot();
  rmSync(join(root, "CLAUDE.md"));
  const plan = await planMigrationAsync({ root });
  assert.ok(plan.notes.some((n) => /CLAUDE\.md/.test(n)));
  assert.equal(high(plan).length, 0);
});

test("VARIANCE: a Unity project is surveyed as unity and still scanned", async () => {
  const root = mkRoot();
  w(root, ".playdreams/harness-doctrine.md", OLD_DOCTRINE);
  w(root, ROUTER_REL, FLOOR_ROUTER);
  w(root, "Assets/Scripts/Boot.cs", "// unity\n");
  w(root, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.30f1\n");
  const plan = await planMigrationAsync({ root });
  assert.equal(plan.survey.engine, "unity");
  assert.ok(plan.changedCount > 0, "the doctrine still converts under a Unity layout");
});

test("VARIANCE: an unreadable prompt file is a note, not a crash", () => {
  const root = old48Root();
  const boom = join(root, ".playdreams", "harness-doctrine.md");
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, enc) => {
      if (String(p) === boom) throw new Error("EACCES: permission denied");
      return nodeFs.readFileSync(p, enc);
    },
  };
  const plan = planMigration({ root, fsLike });
  assert.ok(
    plan.notes.some((n) => /EACCES/.test(n)),
    "reports the unreadable file",
  );
  assert.ok(
    plan.files.some((f) => f.rel === ".playdreams/skills/execute-plan/SKILL.md"),
    "the rest of the project still converts",
  );
});

test("VARIANCE: --root pointing at a file degrades instead of walking it", async () => {
  const root = mkRoot();
  const file = join(root, "CLAUDE.md");
  writeFileSync(file, "# not a directory\n");
  const plan = await planMigrationAsync({ root: file });
  assert.equal(plan.survey.kind, "missing");
  assert.equal(plan.changedCount, 0);
});

test("VARIANCE: surveyProject reports engine + layout without throwing on junk", () => {
  const root = mkRoot();
  w(root, ".playdreams/config.json", "{ not json");
  const s = surveyProject(root);
  assert.equal(s.kind, "partial");
  assert.equal(s.engine, "unknown");
  assert.ok(Array.isArray(s.notes));
});

// --- 13. fleet report -------------------------------------------------------

test("FLEET: scans several projects and sorts the dangerous one first", async () => {
  const hazard = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  const drift = old48Root();
  w(drift, ROUTER_REL, FLOOR_ROUTER);
  const clean = harnessRoot();
  const gone = join(mkRoot(), "nope");

  const fleet = await planFleet([clean, drift, gone, hazard]);
  assert.equal(fleet.length, 4);
  assert.equal(fleet[0].root, hazard, "worst first");
  assert.equal(fleet[0].status, "hazard");
  assert.ok(fleet[0].counts.HIGH >= 2);
  assert.equal(fleet.find((p) => p.root === drift).status, "needs-conversion");
  assert.equal(fleet.find((p) => p.root === clean).status, "clean");
  assert.equal(fleet.find((p) => p.root.endsWith("nope")).status, "missing");

  const text = formatFleetReport(fleet);
  assert.match(text, /fleet report/i);
  assert.ok(text.indexOf(hazard) < text.indexOf(clean), "hazard listed above clean");
  assert.match(text, /reviewer-floor/);
  assert.match(text, /--apply/, "tells the operator what to run next");
});

test("FLEET: summarizeProject is JSON-safe and carries the headline", async () => {
  const root = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  const s = summarizeProject(await planMigrationAsync({ root }));
  const round = JSON.parse(JSON.stringify(s));
  assert.deepEqual(round, s, "no Sets/Maps leak into the machine-readable summary");
  assert.match(s.headline, /reviewer-floor|floor-import-hazard/);
});

test("VARIANCE: an install with no .playdreams/scripts/ skips the code checks with a note", async () => {
  const root = old48Root(); // doctrine + wrapper + skill, but no script layer at all
  const plan = await planMigrationAsync({ root });
  assert.deepEqual(
    plan.flags.filter((f) => ["router-missing", "reviewer-floor"].includes(f.rule)),
    [],
    "no script layer means no projection-build.mjs either — claiming a lost gate would be a lie",
  );
  assert.ok(plan.notes.some((n) => /no \.playdreams\/scripts\//.test(n)));
});

test("VARIANCE: a malformed .claude/settings.json is a MEDIUM flag, not a crash", () => {
  const root = old48Root({ settings: false });
  w(root, ".claude/settings.json", '{ "env": { oops }');
  const plan = planMigration({ root });
  const flag = plan.flags.find((f) => f.rule === "config-caps");
  assert.ok(flag, "the unparseable settings file is reported");
  assert.equal(flag.severity, "MEDIUM");
  assert.ok(plan.changedCount > 0, "the prose conversion still runs");
});

test("VARIANCE: a write failure under --apply is collected, not thrown", () => {
  const root = old48Root();
  const doomed = ".playdreams/skills/execute-plan/SKILL.md";
  const fsLike = {
    ...nodeFs,
    writeFileSync: (p, data) => {
      if (String(p).endsWith("SKILL.md")) throw new Error("EPERM: operation not permitted");
      return nodeFs.writeFileSync(p, data);
    },
  };
  const plan = planMigration({ root });
  const res = applyMigration(plan, { root, fsLike });
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].rel, doomed);
  assert.ok(res.written.includes(".playdreams/harness-doctrine.md"), "the rest still landed");
});

// --- 14. the CLI actually runs -----------------------------------------------

test("CLI: --report over several roots exits 0 and --json is parseable", () => {
  const hazard = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  const clean = harnessRoot();
  const run = (args) =>
    execFileSync(process.execPath, [CLI, ...args], {
      windowsHide: true,
      encoding: "utf8",
      cwd: DEFAULT_ROOT,
    });

  const text = run(["--report", "--root", hazard, "--root", clean]);
  assert.match(text, /fleet report — 2 project\(s\)/);
  assert.ok(text.indexOf(hazard) < text.indexOf(clean), "worst first");

  const rows = JSON.parse(run(["--report", "--json", "--root", hazard, "--root", clean])).projects;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "hazard");
  assert.equal(rows[1].status, "clean");

  const single = JSON.parse(run(["--json", "--root", hazard]));
  assert.equal(single.status, "hazard");
  assert.equal(single.counts.HIGH, 2);
});

// --- 15. false-positive check against THIS harness --------------------------

test("SELF: this repo's own router raises no floor or import-hazard finding", async () => {
  const plan = await planMigrationAsync({ root: DEFAULT_ROOT });
  assert.deepEqual(
    plan.flags.filter((f) =>
      ["reviewer-floor", "router-missing", "floor-import-hazard"].includes(f.rule),
    ),
    [],
    "the harness's own floor-carrying router must never be flagged",
  );
});

// ===========================================================================
// 16. H1 — the byte invariant: --apply touches only what a rule matched, and
//     the sidecar is byte-identical to what was on disk before the run.
// ===========================================================================

const DOCTRINE_REL = ".playdreams/harness-doctrine.md";

// Untouched marker lines, deliberately carrying the OPPOSITE ending to their neighbours so a
// blanket EOL normalization cannot hide behind "the file was all one style anyway".
const LF_MARKER = "an LF-only line no rule touches";
const CRLF_MARKER = "a CRLF-only line no rule touches";

/** A 4.8-era doctrine whose line endings are pure LF, pure CRLF, or genuinely mixed. */
function eolDoctrine(style) {
  const body = [
    "# PlayDreams Harness — Operating Doctrine",
    "",
    "## Non-negotiables",
    "",
    LF_MARKER,
    OLD_NN7,
    CRLF_MARKER,
    "",
    "## Lean execution (governs every task)",
    "",
    OLD_SKIP_CEREMONY,
    "a trailing line",
  ];
  if (style !== "mixed") {
    const nl = style === "crlf" ? "\r\n" : "\n";
    return body.map((l) => l + nl).join("");
  }
  // MIXED: these keep LF, every other line is CRLF — the shape autocrlf + tool churn leaves behind.
  const lf = new Set([LF_MARKER, OLD_NN7, "a trailing line"]);
  return body.map((l) => l + (lf.has(l) ? "\n" : "\r\n")).join("");
}

/** Every `<line><terminator>` pair in `text`, as literal strings. */
function lineEndings(text) {
  return [...text.matchAll(/([^\r\n]*)(\r\n|\n|\r)/g)].map((m) => [m[1], m[2]]);
}

/** `line -> terminator` for lines that occur exactly once and are not blank. */
function uniqueLineEndings(text) {
  const seen = new Map();
  for (const [line] of lineEndings(text)) seen.set(line, (seen.get(line) ?? 0) + 1);
  const out = new Map();
  for (const [line, end] of lineEndings(text)) if (line && seen.get(line) === 1) out.set(line, end);
  return out;
}

for (const style of ["lf", "crlf", "mixed"]) {
  test(`BYTES (${style}): --apply changes only matched regions; the sidecar is the exact original`, () => {
    const root = mkRoot();
    const original = eolDoctrine(style);
    w(root, DOCTRINE_REL, original);
    const originalBytes = rdBuf(root, DOCTRINE_REL);

    const res = applyMigration(planMigration({ root }), { root });
    assert.deepEqual(res.errors, [], "the apply itself must succeed");
    assert.ok(res.written.includes(DOCTRINE_REL), "the doctrine is converted");

    const after = rd(root, DOCTRINE_REL);
    assert.match(after, /bounded by task properties/, "the conversion really ran");
    assert.match(after, /Right-size the deliverable/, "the insert really ran");

    // (1) the sidecar is byte-identical to what was on disk before the run
    const bak = rdBuf(root, DOCTRINE_REL + BAK_SUFFIX);
    assert.equal(
      Buffer.compare(bak, originalBytes),
      0,
      `sidecar must be the pre-run bytes (was ${bak.length}B vs ${originalBytes.length}B)`,
    );

    // (2) no untouched line changed its ending
    const beforeEnds = uniqueLineEndings(original);
    assert.ok(beforeEnds.has(LF_MARKER) && beforeEnds.has(CRLF_MARKER), "markers are trackable");
    for (const [line, end] of lineEndings(after)) {
      if (!beforeEnds.has(line)) continue; // a line the conversion introduced
      assert.equal(
        JSON.stringify(end),
        JSON.stringify(beforeEnds.get(line)),
        `untouched line changed its ending: ${line.slice(0, 60)}`,
      );
    }

    // (3) rollback restores the file byte-for-byte
    renameSync(join(root, DOCTRINE_REL + BAK_SUFFIX), join(root, DOCTRINE_REL));
    assert.equal(
      Buffer.compare(rdBuf(root, DOCTRINE_REL), originalBytes),
      0,
      "rollback must reproduce the original bytes",
    );
  });
}

test("BYTES: planFile.before is the raw disk content, never a normalized copy", () => {
  const root = mkRoot();
  const original = eolDoctrine("mixed");
  w(root, DOCTRINE_REL, original);
  const plan = planMigration({ root });
  const doctrine = plan.files.find((f) => f.rel === DOCTRINE_REL);
  assert.ok(doctrine, "the mixed-EOL doctrine is still planned for conversion");
  assert.equal(doctrine.before, original, "`before` must be the untouched original");
});

// ===========================================================================
// 17. M1 — a malformed invocation must never retarget --apply at another tree
// ===========================================================================

const runCli = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    windowsHide: true,
    encoding: "utf8",
    cwd: DEFAULT_ROOT,
  });

test("CLI: parseCliArgs rejects a missing value, an unknown flag and a stray positional", () => {
  assert.match(parseCliArgs(["--root"]).error, /--root/);
  assert.match(parseCliArgs(["--root", "--apply"]).error, /--root/);
  assert.match(parseCliArgs(["--rootz", "x"]).error, /unknown flag/);
  assert.match(parseCliArgs(["nope"]).error, /unexpected argument/);
  assert.match(parseCliArgs(["--scan"]).error, /--scan/);
  assert.equal(parseCliArgs(["--root", "x", "--apply"]).error, undefined);
});

for (const args of [
  ["--root"],
  ["--root", "--apply"],
  ["--rootz", ".", "--apply"],
  ["--scan"],
  ["--report", "--scanz", "."],
  ["stray-positional"],
]) {
  test(`CLI: malformed invocation \`${args.join(" ")}\` exits 1 and scans nothing`, () => {
    const r = runCli(args);
    assert.equal(r.status, 1, `expected exit 1, got ${r.status}`);
    assert.equal(r.stdout.trim(), "", "a malformed invocation prints no report");
    assert.match(r.stderr, /opus-compat-migrate/);
    assert.match(r.stderr, /nothing was scanned or written/i);
  });
}

// ===========================================================================
// 18. M2 — exit codes a script can act on
// ===========================================================================

test("CLI: a clean project exits 0", () => {
  const r = runCli(["--root", harnessRoot()]);
  assert.equal(r.status, EXIT.OK);
});

test("CLI: a write error under --apply exits non-zero and says so on stderr", () => {
  const root = old48Root();
  const doomed = join(root, ".playdreams", "skills", "execute-plan", "SKILL.md");
  // A directory where the sidecar must go: the backup write fails, so the file is skipped.
  mkdirSync(doomed + BAK_SUFFIX, { recursive: true });
  const r = runCli(["--root", root, "--apply", "--no-code"]);
  assert.equal(r.status, EXIT.WRITE_ERROR, `expected ${EXIT.WRITE_ERROR}, got ${r.status}`);
  assert.match(r.stderr, /could not write/);
  assert.equal(
    rd(root, ".playdreams/skills/execute-plan/SKILL.md").includes("bypassPermissions"),
    true,
    "the unwritable file is left exactly as it was",
  );
});

test("CLI: --fail-on-hazard exits 3 on HIGH findings and 0 without them", () => {
  const hazard = harnessRoot({ router: OLD_ROUTER, importer: NAMED_IMPORTER });
  const clean = harnessRoot();
  assert.equal(runCli(["--root", hazard]).status, EXIT.OK, "hazard is exit 0 without the flag");
  assert.equal(runCli(["--root", hazard, "--fail-on-hazard"]).status, EXIT.HAZARD);
  assert.equal(runCli(["--root", clean, "--fail-on-hazard"]).status, EXIT.OK);
  assert.equal(
    runCli(["--report", "--root", hazard, "--root", clean, "--fail-on-hazard"]).status,
    EXIT.HAZARD,
    "a fleet sweep can gate on hazards too",
  );
});

test("FLOOR: an unloadable star-re-export router is MEDIUM 'surface unknown', not a HIGH lie", async () => {
  const root = harnessRoot({
    router: [
      'export * from "./router-tiers.mjs";',
      'export const TIERS = { implement: "opus" };',
      'throw new Error("boom");',
      "",
    ].join("\n"),
    importer: null,
  });
  const plan = await planMigrationAsync({ root });
  assert.deepEqual(
    byRule(plan, "reviewer-floor"),
    [],
    "a parse that admits it cannot see is not HIGH",
  );
  const flags = byRule(plan, "router-surface-unknown");
  assert.equal(flags.length, 1);
  assert.equal(flags[0].severity, "MEDIUM");
  assert.equal(high(plan).length, 0, "an honest unknown never reads as a hazard");
});

// ===========================================================================
// 19. context-blind matching: a QUOTED 4.8-era line is not silently converted
// ===========================================================================

test("CONTEXT: 4.8-era text inside a fenced code block is flagged, never rewritten", () => {
  const root = mkRoot();
  const doc = [
    "# Notes on the migration",
    "",
    "The old wording we replaced was:",
    "",
    "```markdown",
    OLD_NN7,
    "```",
    "",
    "and that is why.",
    "",
  ].join("\n");
  w(root, DOCTRINE_REL, doc);
  const plan = planMigration({ root });
  assert.deepEqual(
    plan.files.filter((f) => f.rel === DOCTRINE_REL),
    [],
    "a quotation inside a fence is not rewritten",
  );
  assert.ok(
    plan.flags.some((f) => f.rel === DOCTRINE_REL && f.rule === "delegation-bound"),
    "it is reported for a human instead",
  );
});

test("CONTEXT: 4.8-era text embedded mid-paragraph is flagged, never rewritten", () => {
  const root = mkRoot();
  w(root, DOCTRINE_REL, `# Doc\n\nWe used to say "${OLD_ORCH_LEAD}" but no longer do.\n`);
  const plan = planMigration({ root });
  assert.deepEqual(
    plan.files.filter((f) => f.rel === DOCTRINE_REL),
    [],
  );
});

test("CONTEXT: a replacement containing $& / $' is inserted literally", () => {
  const rules = [
    {
      id: "dollar-probe",
      files: [DOCTRINE_REL],
      pairs: [{ from: "alpha line", to: "cost is $& and $' and $$" }],
      flags: [],
    },
  ];
  const out = planFile({ rel: DOCTRINE_REL, content: "alpha line\nbeta line\n", rules });
  assert.equal(out.after, "cost is $& and $' and $$\nbeta line\n");
});

test("SCOPE: a scoped rule's `subs` only fire inside that rule's file list", () => {
  const rules = [
    {
      id: "scoped-sub",
      files: [DOCTRINE_REL],
      subs: [{ re: /DROP-ME/g, to: "" }],
      flags: [],
    },
  ];
  assert.equal(planFile({ rel: DOCTRINE_REL, content: "x DROP-ME y\n", rules }).after, "x  y\n");
  assert.equal(
    planFile({ rel: "CLAUDE.md", content: "x DROP-ME y\n", rules }).after,
    "x DROP-ME y\n",
  );
});
