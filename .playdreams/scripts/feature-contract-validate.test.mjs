import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { validateAll } from "./feature-contract-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const ID = "F-STREAK";

function validContract() {
  return {
    schema: "feature-contract/1",
    feature: ID,
    revision: 3,
    updatedAt: "2026-11-01T00:00:00Z",
    status: "in-progress",
    paths: { own: ["scripts/streak*.gd"], shared: ["scripts/hud/**"] },
    rules: [
      {
        id: "R1",
        date: "2026-10-01",
        source: "thread:a",
        provenance: "direct",
        note: null,
        quote: "The streak resets at midnight.",
      },
      {
        id: "R2",
        date: "2026-10-02",
        source: "thread:b",
        provenance: "direct",
        note: null,
        quote: "Except on weekends.",
      },
    ],
    clauses: [
      {
        id: "R1.1",
        rule: "R1",
        expect: "streak resets at local midnight",
        status: "active",
        checks: ["streak.reset"],
      },
      {
        id: "R2.1",
        rule: "R2",
        expect: "no reset Sat/Sun",
        status: "exception",
        exceptionOf: "R1.1",
        checks: ["streak.weekend"],
      },
    ],
    reference: {
      integrated: { id: null, commit: null, approvalEvent: null, scenarios: {} },
      assets: [{ path: "art/streak.png", sha256: "ab", approvalEvent: "unrecorded" }],
    },
    checks: [
      {
        id: "streak.reset",
        kind: "gut",
        required: true,
        target: "tests/unit/test_streak.gd::test_resets_at_midnight",
        clauses: ["R1.1"],
        regression: {
          badRevision: "abc1234",
          provenFailing: { rev: "abc1234", at: "2026-11-02T00:00:00Z", resultDigest: "d" },
        },
      },
      {
        id: "streak.weekend",
        kind: "scenario",
        required: true,
        target: `docs/features/${ID}/scenarios/weekend.json`,
        clauses: ["R2.1"],
      },
    ],
  };
}

const SCENARIO = {
  schema: "feature-scenario/1",
  entry: { scene: "res://scenes/streak.tscn", args: ["--route=victory"] },
  seed: { args: ["--seed-profile=weekend"] },
  fixedFps: 30,
  burst: { frames: 12, intervalFrames: 2 },
  events: ["day_marked", "reward_reveal"],
  tolerances: { frameDelta: 8, maxDiffFraction: 0.02, eventMs: 100 },
  stages: [{ from: "day_marked", to: "reward_reveal", minMs: 300 }],
};

function project(contract, { gameDir = "Game", doc, scenario = SCENARIO, engine = "godot" } = {}) {
  const root = makeTempDir("pd-fcv-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine, gameDir }));
  w(`${gameDir}/scripts/streak.gd`, "extends Node\n");
  w(`${gameDir}/scripts/hud/streak_label.gd`, "extends Label\n");
  w(
    `${gameDir}/tests/unit/test_streak.gd`,
    "extends GutTest\n\nfunc test_resets_at_midnight():\n\tpass\n",
  );
  w(`docs/features/${ID}/scenarios/weekend.json`, JSON.stringify(scenario));
  w(
    `docs/features/${ID}.md`,
    doc ?? `# Streak\n\n**Status:** in progress\n**Contract:** ${ID}.contract.json\n`,
  );
  w(`docs/features/${ID}.contract.json`, JSON.stringify(contract, null, 2));
  return root;
}

const check = (c, opts) => validateAll(project(c, opts)).results[ID];
const has = (list, re) => list.some((m) => re.test(m));

test("valid contract: no errors, no warnings; approvalEvent 'unrecorded' is legal", () => {
  const r = check(validContract());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test("rule missing its source is an error", () => {
  const c = validContract();
  c.rules[0].source = "";
  assert.ok(has(check(c).errors, /rule R1: missing source/));
});

test("dangling supersededBy is an error", () => {
  const c = validContract();
  Object.assign(c.clauses[0], { status: "superseded", supersededBy: "R9.9" });
  assert.ok(has(check(c).errors, /R1\.1: supersededBy R9\.9 does not resolve/));
});

test("a supersede cycle is an error", () => {
  const c = validContract();
  c.clauses[1] = {
    id: "R2.1",
    rule: "R2",
    expect: "x",
    status: "superseded",
    supersededBy: "R1.1",
    checks: [],
  };
  Object.assign(c.clauses[0], { status: "superseded", supersededBy: "R2.1" });
  c.checks = [];
  assert.ok(has(check(c).errors, /supersede cycle/));
});

test("an exception targeting a superseded clause is an error", () => {
  const c = validContract();
  c.rules.push({
    id: "R3",
    date: "2026-10-03",
    source: "thread:c",
    provenance: "restated",
    note: null,
    quote: "New reset rule.",
  });
  c.clauses.push({
    id: "R3.1",
    rule: "R3",
    expect: "reset at 4am",
    status: "active",
    checks: ["streak.reset"],
  });
  Object.assign(c.clauses[0], { status: "superseded", supersededBy: "R3.1" });
  c.checks[0].clauses = ["R3.1"];
  const r = check(c);
  assert.ok(
    has(r.errors, /R2\.1: exception targets R1\.1, which is superseded/),
    r.errors.join("\n"),
  );
});

test("a paths glob matching nothing under the game dir is an error", () => {
  const c = validContract();
  c.paths.own.push("scripts/nope/**/*.gd");
  assert.ok(has(check(c).errors, /glob "scripts\/nope\/\*\*\/\*\.gd" matches no file/));
});

test("a required check linked only to superseded clauses is an error", () => {
  const c = validContract();
  c.rules.push({
    id: "R3",
    date: "2026-10-03",
    source: "thread:c",
    provenance: "direct",
    note: null,
    quote: "Reset at 4am.",
  });
  c.clauses.push({ id: "R3.1", rule: "R3", expect: "reset at 4am", status: "active", checks: [] });
  Object.assign(c.clauses[0], { status: "superseded", supersededBy: "R3.1" });
  c.clauses.splice(1, 1); // drop the exception so only the check rule fires
  c.checks.splice(1, 1);
  const r = check(c);
  assert.ok(
    has(r.errors, /check streak\.reset: required, but every clause it covers is superseded/),
  );
  assert.ok(has(r.warnings, /R3\.1: active, but no check covers it/));
});

test("a GUT target whose func does not exist is an error", () => {
  const c = validContract();
  c.checks[0].target = "tests/unit/test_streak.gd::test_missing_func";
  assert.ok(has(check(c).errors, /func test_missing_func not found/));
});

test("a scenario target that does not exist, or lives outside the feature's scenarios dir, is an error", () => {
  const c = validContract();
  c.checks[1].target = `docs/features/${ID}/scenarios/absent.json`;
  assert.ok(
    has(
      check(c).errors,
      /scenario docs\/features\/F-STREAK\/scenarios\/absent\.json does not exist/,
    ),
  );
  c.checks[1].target = "tests/scenarios/weekend.json";
  assert.ok(has(check(c).errors, /must be docs\/features\/F-STREAK\/scenarios\/<name>\.json/));
});

test("a regression check without provenFailing is an error", () => {
  const c = validContract();
  c.checks[0].regression.provenFailing = null;
  assert.ok(
    has(
      check(c).errors,
      /badRevision abc1234 has no provenFailing — run feature-checks\.mjs prove-fails/,
    ),
  );
});

test("scenario schema: an unjustified mask and a timing check without stages are errors", () => {
  const masked = { ...SCENARIO, masks: [{ rect: [0, 0, 0.1, 0.1], justification: "clock" }] };
  assert.ok(
    has(
      check(validContract(), { scenario: masked }).errors,
      /masks\[0\] has no written justification/,
    ),
  );
  const c = validContract();
  c.checks[1].kind = "timing";
  const { stages, ...noStages } = SCENARIO;
  assert.ok(has(check(c, { scenario: noStages }).errors, /a timing check needs stages/));
  assert.deepEqual(check(c).errors, []);
});

test("a non-Godot engine warns that feature checks report unsupported", () => {
  assert.ok(
    has(
      check(validContract(), { engine: "unity" }).warnings,
      /Godot-only and will report unsupported/,
    ),
  );
});

test("feature doc needs Status + Contract lines and never says 'not started' while owning files", () => {
  const noLines = check(validContract(), { doc: "# Streak\n" }).errors;
  assert.ok(has(noLines, /no \*\*Status:\*\* line/));
  assert.ok(has(noLines, /no \*\*Contract:\*\* F-STREAK\.contract\.json line/));
  const notStarted = check(validContract(), {
    doc: `**Status:** Not started\n**Contract:** ${ID}.contract.json\n`,
  }).errors;
  assert.ok(has(notStarted, /"not started" while the contract owns files/));
});

test("gameDir '.' resolves globs and targets from the project root", () => {
  assert.deepEqual(check(validContract(), { gameDir: "." }).errors, []);
});

test("verdict: no contracts is unverifiable, a named missing one is absent, all valid is a pass", () => {
  assert.equal(validateAll(makeTempDir("pd-fcv-empty-")).verdict.status, "unverifiable");
  const root = project(validContract());
  assert.equal(validateAll(root, ["F-NOPE"]).verdict.status, "absent");
  const ok = validateAll(root).verdict;
  assert.deepEqual([ok.status, ok.checked, ok.of], ["pass", 1, 1]);
  const bad = validContract();
  bad.rules[0].quote = "";
  assert.equal(validateAll(project(bad)).verdict.status, "fail");
});
