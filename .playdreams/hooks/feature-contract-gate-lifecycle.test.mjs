// feature-contract-gate's lifecycle half: a FEATURE: dispatch in the production lane at stage
// implementation registers the feature (start, or resume when it has a baseline), so the turn-end
// verify-feature-gate engages. Synthetic fixtures only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resumeFeature } from "../scripts/feature-start.mjs";
import { addClause, addRule } from "../scripts/lib/feature-contract-core.mjs";
import { writeContract } from "../scripts/lib/feature-contract-store.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { setFeatureStatus } from "../scripts/scope-state.mjs";
import { stampUiBaseline, UI_BASELINE } from "../scripts/ui-baseline.mjs";
import { BLOCK_CLOSE, decide } from "./feature-contract-gate.mjs";
import { runVerifyGate } from "./verify-feature-gate.mjs";

const SCOPE_CLI = fileURLToPath(new URL("../scripts/scope-state.mjs", import.meta.url));
const QUOTE = "The streak survives one missed day.";

function project({
  lane = "production",
  stage = "implementation",
  feature,
  ids = ["F-TEST"],
} = {}) {
  const root = makeTempDir("fc-life-");
  const w = (rel, body) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine: "godot", gameDir: "." }));
  w("scenes/ui/menu.tscn", "[gd_scene]\n");
  w(
    SCOPE_STATE,
    JSON.stringify({
      lane,
      stage,
      engine: { engine: "godot", engineGate: "resolved" },
      feature: feature ?? { id: null, status: null },
    }),
  );
  for (const id of ids) {
    writeContract(root, id, (c) =>
      addRule(c, { quote: QUOTE, date: "2026-10-01", source: "chat-1" }),
    );
    writeContract(root, id, (c) => addClause(c, { rule: "R1", expect: "one grace day" }));
  }
  return root;
}
const ledger = (root) => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
const task = (prompt) => ({
  tool_name: "Task",
  tool_input: { subagent_type: "general-purpose", prompt },
});

test("no active feature: the declared feature is STARTED (ledger + UI baseline)", () => {
  const root = project();
  const r = decide(task("FEATURE: F-TEST"), { root });
  assert.equal(r.block, false);
  assert.equal(ledger(root).feature.id, "F-TEST");
  assert.equal(r.subagentContext.endsWith(BLOCK_CLOSE), true, "nothing appended after the block");
});

test("a declared review gets the contract and leaves a done feature done even with ROLE: impl", () => {
  const feature = { id: "F1", status: "done", fixAttempts: 2, fixBudget: 3 };
  const root = project({ ids: ["F1"], feature });
  stampUiBaseline(root, "F1");
  for (const declaration of ["AUTHORED-BY: opus", "BRIEF: reviewer"]) {
    const r = decide(task(`ROLE: impl\n${declaration}\nFEATURE: F1`), { root });
    assert.equal(r.block, false);
    assert.equal(r.pins[0].feature, "F1");
    assert.ok(r.subagentContext.includes(QUOTE));
    assert.equal(ledger(root).feature.status, "done");
    assert.deepEqual(ledger(root).feature, feature);
  }
});

test("implementation RESUMES a done feature: status built, a new verify epoch, no rebaseline", () => {
  const root = project({ feature: { id: "F-TEST", status: "done", fixAttempts: 2, fixBudget: 3 } });
  const b = stampUiBaseline(root, "F-TEST");
  decide(task("ROLE: impl\nFEATURE: F-TEST"), { root });
  const f = ledger(root).feature;
  assert.equal(f.id, "F-TEST");
  assert.equal(f.status, "built");
  assert.ok(f.startedAt && f.resumedAt);
  assert.equal(f.fixAttempts, 2, "fix budget accounting unchanged");
  const after = JSON.parse(readFileSync(join(root, UI_BASELINE), "utf8"));
  assert.equal(after.at, b.at, "baseline untouched");
});

test("resume refuses another active feature, a missing baseline, and a replaced baseline", () => {
  const busy = project({ feature: { id: "F-OTHER", status: "built" } });
  assert.match(resumeFeature(busy, "F-TEST").reason, /F-OTHER is in flight/);
  const none = project();
  assert.match(resumeFeature(none, "F-TEST").reason, /no UI baseline/);
  const replaced = project();
  stampUiBaseline(replaced, "F-TEST");
  stampUiBaseline(replaced, "F-LATER");
  assert.match(resumeFeature(replaced, "F-TEST").reason, /replaced by F-LATER/);
});

test("another active feature is not displaced; a note follows the block", () => {
  const root = project({ feature: { id: "F-OTHER", status: "built" } });
  const r = decide(task("FEATURE: F-TEST"), { root });
  assert.equal(ledger(root).feature.id, "F-OTHER");
  const tail = r.subagentContext.split(BLOCK_CLOSE)[1];
  assert.match(
    tail,
    /active feature is F-OTHER; this dispatch's verification will not count for F-TEST/,
  );
  assert.match(r.reason, /active feature is F-OTHER/, "logged on the advisory channel");
});

test("prototype lane (and any stage other than implementation): no lifecycle write", () => {
  for (const opts of [{ lane: "prototype" }, { stage: "gdd" }]) {
    const root = project(opts);
    const before = readFileSync(join(root, SCOPE_STATE), "utf8");
    const r = decide(task("FEATURE: F-TEST"), { root });
    assert.equal(r.block, false);
    assert.ok(r.subagentContext.includes("FEATURE CONTRACT F-TEST"), "the block still rides");
    assert.equal(readFileSync(join(root, SCOPE_STATE), "utf8"), before, JSON.stringify(opts));
  }
});

test("set-feature --resume CLI: resumes with a baseline, refuses without one", () => {
  const root = project({ feature: { id: "F-TEST", status: "done" } });
  const run = () =>
    execFileSync(process.execPath, [SCOPE_CLI, "set-feature", "--resume", "F-TEST"], {
      windowsHide: true,
      cwd: root,
      env: spawnEnvForTests(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.throws(run, /no UI baseline/);
  stampUiBaseline(root, "F-TEST");
  assert.match(run(), /F-TEST: resumed/);
  assert.equal(ledger(root).feature.status, "built");
});

test("DONE-WHEN: a FEATURE dispatch pins the contract, sets the ledger feature, and a later done claim engages verify-feature-gate", () => {
  const root = project();
  const r = decide(task("FEATURE: F-TEST"), { root });
  assert.ok(r.subagentContext.includes(`    > ${QUOTE}`));
  assert.equal(r.pins[0].feature, "F-TEST");
  let s = ledger(root);
  assert.equal(s.feature.id, "F-TEST");
  for (const st of ["built", "reviewed", "done"]) s = setFeatureStatus(s, st);
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(s));
  const v = runVerifyGate({ cwd: root, env: { GODOT_BIN: "godot" } });
  assert.equal(v.block, true, "no smoke/tests/capture recorded for F-TEST: the gate blocks");
  assert.equal(v.featureId, "F-TEST");
});
