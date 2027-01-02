// @policy-test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dispatchClass } from "../scripts/lib/dispatch-class.mjs";
import { openRejection } from "../scripts/lib/review-findings.mjs";
import { engineFreeEnv, makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { loadState, saveState } from "../scripts/scope-state.mjs";
import { decide } from "./feature-dispatch-gate.mjs";
import { runStopDuties } from "./lib/stop-duties.mjs";

const cli = fileURLToPath(new URL("../scripts/scope-state.mjs", import.meta.url));
const ledger = (root) => loadState(join(root, SCOPE_STATE));
function setStatus(root, status, ...args) {
  return spawnSync(process.execPath, [cli, "set-feature", "--status", status, ...args], {
    cwd: root,
    // No Godot: this file tests rejections, not proof (scripts/scope-state-done-proof.test.mjs does).
    env: { ...engineFreeEnv(root), HARNESS_TELEMETRY: "none" },
    encoding: "utf8",
    windowsHide: true,
  });
}

function dispatch(root, toolUseId, prompt) {
  const tool_input = { prompt, model: "opus" };
  const result = decide({ tool_name: "Task", tool_use_id: toolUseId, tool_input }, { root });
  assert.equal(result.block, false, result.reason);
  assert.ok(!result.warn, result.reason);
}

async function landReview(root, toolUseId, verdict, id = "F1") {
  dispatch(root, toolUseId, `ROLE: impl\nAUTHORED-BY: opus\nFEATURE: ${id}`);
  await runStopDuties(
    { cwd: root, last_assistant_message: `VERDICT: ${verdict}` },
    { root, toolUseId },
  );
}

async function repaired({ pendingReview = false } = {}) {
  const root = makeTempDir("review-lifecycle-");
  saveState(
    { lane: "production", stage: "implementation", feature: { id: "F1", status: "reviewed" } },
    join(root, SCOPE_STATE),
  );
  await landReview(root, "reject", "fail");
  assert.equal(openRejection(root, "F1").open, true);
  if (pendingReview) dispatch(root, "early", "AUTHORED-BY: opus\nFEATURE: F1");
  dispatch(root, "repair", "ROLE: impl\nFEATURE: F1");
  assert.equal(ledger(root).feature.fixAttempts, 1);
  assert.equal(ledger(root).feature.status, "fixed");
  // Enter the legal predecessor of done so a transition error cannot mask a missing guard.
  const accepted = setStatus(root, "reviewed");
  assert.equal(accepted.status, 0, accepted.stderr);
  return root;
}

test("dispatch class prioritizes review declarations and ignores fenced examples and labels", () => {
  const kind = (prompt) => dispatchClass({ prompt, description: "Fix review findings" });
  assert.equal(kind("ROLE: impl\nAUTHORED-BY: opus"), "review");
  assert.equal(kind("ROLE: impl\nBRIEF: reviewer"), "review");
  assert.equal(kind("ROLE: impl\n~~~\nBRIEF: reviewer\n~~~"), "impl");
  assert.equal(kind("Discuss AUTHORED-BY: opus"), "other");
});

test("reject then repair refuses done and keeps the rejection open", async () => {
  const root = await repaired();
  const before = ledger(root);
  const result = setStatus(root, "done");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /F1.*open rejection/i);
  assert.match(result.stderr, /user.*--override-rejection "<reason>"/i);
  assert.deepEqual(ledger(root), before);
  assert.equal(openRejection(root, "F1").open, true);
});

test("the owner's --unverified does not close over an open rejection", async () => {
  const root = await repaired();
  const result = setStatus(root, "done", "--unverified", "Ship it.");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /open rejection/);
  assert.equal(ledger(root).feature.status, "reviewed");
});

test("only a passing re-review of this feature permits done", async () => {
  const root = await repaired();
  await landReview(root, "unrelated", "pass", "F2");
  assert.equal(openRejection(root, "F1").open, true);
  await landReview(root, "conditional", "conditional-pass");
  assert.equal(setStatus(root, "done").status, 1);
  await landReview(root, "rereview", "pass");
  assert.equal(openRejection(root, "F1").open, false);
  const result = setStatus(root, "done");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(ledger(root).feature.status, "done");
});

test("a review dispatched before repair cannot approve the repaired candidate", async () => {
  const root = await repaired({ pendingReview: true });
  await runStopDuties(
    { cwd: root, last_assistant_message: "VERDICT: pass" },
    { root, toolUseId: "early" },
  );
  assert.equal(openRejection(root, "F1").open, true);
});

test("the user can override with recorded words without manufacturing a pass", async () => {
  const root = await repaired();
  for (const args of [[], ["   "], ["--reason", "review"]])
    assert.equal(setStatus(root, "done", "--override-rejection", ...args).status, 1);
  const reason = "Ship this build with the known issue.";
  const result = setStatus(root, "done", "--override-rejection", reason);
  assert.equal(result.status, 0, result.stderr);
  const state = ledger(root);
  assert.equal(state.feature.status, "done");
  assert.deepEqual(state.rejectionOverrides, [{ feature: "F1", reason, at: state.updatedAt }]);
  assert.equal(openRejection(root, "F1").open, true);
});
