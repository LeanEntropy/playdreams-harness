// Plan 8.1 safeguards 1, 4 and 5 at dispatch time (feature-dispatch-gate), through the real
// PreToolUse dispatch sequence. Each rule's NEGATIVE CONTROL is the same payload without the
// safeguard's condition (declared feature, budget left, AUTHORED-BY present) — it must be allowed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addClause, addRule } from "../scripts/lib/feature-contract-core.mjs";
import { writeContract } from "../scripts/lib/feature-contract-store.mjs";
import { findingsPath, openRejection, readFindings } from "../scripts/lib/review-findings.mjs";
import { readRecord } from "../scripts/lib/test-first-store.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { loadState } from "../scripts/scope-state.mjs";
import { dispatchToolChecks } from "./dispatch-tool-checks.mjs";
import { decide } from "./feature-dispatch-gate.mjs";
import { runStopDuties } from "./lib/stop-duties.mjs";
import { decide as routingDecide } from "./model-routing-gate.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

function project(feature = { id: "F1", status: "built", fixAttempts: 0, fixBudget: 3 }) {
  const root = makeTempDir("fdg-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "." }),
  );
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      engine: { engine: "godot" },
      feature,
    }),
  );
  writeContract(root, "F1", (c) =>
    addRule(c, { quote: "One missed day is forgiven.", date: "2026-10-01", source: "chat-1" }),
  );
  writeContract(root, "F1", (c) => addClause(c, { rule: "R1", expect: "one grace day" }));
  return root;
}
const task = (prompt, extra = {}) => ({
  tool_name: "Task",
  tool_use_id: "toolu_test1",
  tool_input: { subagent_type: "general-purpose", description: "build streak", prompt, ...extra },
});
const ledgerOnDisk = (root) => loadState(join(root, SCOPE_STATE)).feature;

test("SAFEGUARD 1: an implementer dispatch omitting the active contracted feature is DENIED", () => {
  const root = project();
  const r = decide(task("ROLE: impl\nBuild the next task."), { root });
  assert.equal(r.block, true);
  assert.match(r.reason, /FEATURE: F1/);
});

test("SAFEGUARD 1 controls: FEATURE: F1 or FEATURE: none is allowed; prototype lane is untouched", () => {
  const root = project();
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, false);
  assert.equal(decide(task("ROLE: impl\nFEATURE: none"), { root }).block, false);
  const proto = project();
  const s = JSON.parse(readFileSync(join(proto, SCOPE_STATE), "utf8"));
  writeFileSync(join(proto, SCOPE_STATE), JSON.stringify({ ...s, lane: "prototype" }));
  assert.equal(decide(task("ROLE: impl\nBuild."), { root: proto }).block, false);
});

test("SAFEGUARD 1 end-to-end: through the real dispatch sequence the FEATURE line pins and records", () => {
  const root = project({ id: null, status: null });
  const p = { ...task("ROLE: impl\nFEATURE: F1"), cwd: root };
  const checks = dispatchToolChecks().map((c) =>
    c.name === "feature-contract-gate" || c.name === "feature-dispatch-gate"
      ? c
      : { ...c, run: () => ({ block: false }) },
  );
  const r = dispatch(p, checks);
  assert.equal(r.block, false, r.message);
  assert.equal(ledgerOnDisk(root).id, "F1", "feature started -> turn-end verify gate engages");
  assert.equal(readRecord(root, "F1").implDispatches.length, 1, "under the test-first rule");
});

test("SAFEGUARD 4: rework on a reviewed feature spends the ledger budget ON DISK and stops at the limit", () => {
  const root = project({ id: "F1", status: "reviewed", fixAttempts: 2, fixBudget: 3 });
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, false);
  const f = ledgerOnDisk(root); // a fresh read = what the next session sees
  assert.equal(f.fixAttempts, 3);
  assert.equal(f.status, "fixed");
  // back through review -> reviewed again (the native loop's `test-first.mjs check --accept`)
  const s = JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  s.feature.status = "reviewed";
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(s));
  const r = decide(task("ROLE: impl\nFEATURE: F1"), { root });
  assert.equal(r.block, true, "budget exhausted: stop and ask");
  assert.match(r.reason, /Fix budget exhausted \(3\/3\)/);
  assert.equal(ledgerOnDisk(root).fixAttempts, 3, "a denied dispatch spends nothing");
});

test("SAFEGUARD 4 control: a mid-feature (built) task dispatch spends nothing", () => {
  const root = project({ id: "F1", status: "built", fixAttempts: 0, fixBudget: 3 });
  decide(task("ROLE: impl\nFEATURE: F1"), { root });
  assert.equal(ledgerOnDisk(root).fixAttempts, 0);
  assert.equal(ledgerOnDisk(root).status, "built");
});

test("SAFEGUARD 5: a feature review without AUTHORED-BY or model is DENIED; with both it is allowed", () => {
  const root = project();
  const review = (prompt, extra) => task(prompt, { description: "review streak", ...extra });
  assert.equal(
    decide(review("BRIEF: reviewer\nFEATURE: F1", { model: "opus" }), { root }).block,
    true,
  );
  assert.equal(decide(review("ROLE: impl\nFEATURE: F1\nAUTHORED-BY: opus"), { root }).block, true);
  const ok = decide(review("ROLE: impl\nFEATURE: F1\nAUTHORED-BY: opus", { model: "opus" }), {
    root,
  });
  assert.equal(ok.block, false);
  assert.equal(ledgerOnDisk(root).fixAttempts, 0, "a review never spends a fix attempt");
});

test("SAFEGUARD 5: the reviewer's findings land in var/reviews/<ID>.jsonl at SubagentStop", async () => {
  const root = project();
  const p = task("ROLE: impl\nFEATURE: F1\nAUTHORED-BY: opus", {
    description: "review streak",
    model: "opus",
  });
  decide(p, { root });
  await runStopDuties(
    { cwd: root, last_assistant_message: "HIGH: grace day not reset on a second miss" },
    { root, toolUseId: "toolu_test1" },
  );
  const rows = readFindings(root, "F1");
  assert.equal(rows.length, 1);
  assert.match(rows[0].findings, /grace day not reset/);
  assert.equal(rows[0].authoredBy, "opus");
  // control: a second stop for the same dispatch (or a non-review dispatch) writes nothing more
  await runStopDuties(
    { cwd: root, last_assistant_message: "again" },
    { root, toolUseId: "toolu_test1" },
  );
  await runStopDuties(
    { cwd: root, last_assistant_message: "x" },
    { root, toolUseId: "toolu_other" },
  );
  assert.equal(readFindings(root, "F1").length, 1);
  assert.equal(existsSync(findingsPath(root, "F2")), false);
});

// ── plan 8.1 code-review fixes (gpt-6.1-sol, 2026-12-01) ─────────────────────────────────────────
const reviewTask = (prompt, extra = {}) =>
  task(prompt, { description: "review streak", model: "opus", ...extra });
const reviewed = (root, prompt = "FEATURE: F1\nAUTHORED-BY: opus") =>
  decide({ ...reviewTask(prompt), tool_use_id: "toolu_rev1" }, { root });
const landReview = (root, text) =>
  runStopDuties({ cwd: root, last_assistant_message: text }, { root, toolUseId: "toolu_rev1" });

test("REVIEW #5 (reviewer's scenario): a reject that lands BEFORE --accept still spends a fix attempt", async () => {
  const root = project({ id: "F1", status: "built", fixAttempts: 0, fixBudget: 1 });
  assert.equal(reviewed(root).block, false);
  await landReview(root, "HIGH: grace day not reset.\nVerdict: fail");
  assert.equal(openRejection(root, "F1").open, true, "a structured rejection is persisted");
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, false);
  assert.equal(ledgerOnDisk(root).fixAttempts, 1, "the repair at status built spent an attempt");
  assert.equal(ledgerOnDisk(root).status, "built");
  assert.equal(openRejection(root, "F1").open, true, "the repair debit leaves the rejection open");
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, true, "budget spent");
  reviewed(root);
  await landReview(root, "Verdict: pass");
  assert.equal(openRejection(root, "F1").open, false, "the passing re-review closes it");
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, false, "next task: free");
  assert.equal(ledgerOnDisk(root).fixAttempts, 1);
  reviewed(root);
  await landReview(root, "Verdict: conditional-pass — two MEDIUM findings");
  const r = decide(task("ROLE: impl\nFEATURE: F1"), { root });
  assert.equal(r.block, true, "a second reject with the budget spent: stop and ask");
  assert.match(r.reason, /a review rejected it[\s\S]*Fix budget exhausted \(1\/1\)/);
});

test("REVIEW #5 control: a PASSING review opens no rejection, so the next task spends nothing", async () => {
  const root = project({ id: "F1", status: "built", fixAttempts: 0, fixBudget: 3 });
  reviewed(root);
  await landReview(root, "All clauses covered.\nVerdict: pass");
  assert.equal(openRejection(root, "F1").open, false);
  decide(task("ROLE: impl\nFEATURE: F1"), { root });
  assert.equal(ledgerOnDisk(root).fixAttempts, 0);
});

test("REVIEW #6: the first implementer dispatch moves a fresh feature (status null) to built and enrolls it", () => {
  const root = project({ id: "F1", status: null, fixAttempts: 0, fixBudget: 3 });
  assert.equal(decide(task("ROLE: impl\nFEATURE: F1"), { root }).block, false);
  const f = ledgerOnDisk(root);
  assert.equal(f.status, "built", "--accept now has a built -> reviewed transition to make");
  assert.ok(f.startedAt, "the verify epoch is open");
  assert.equal(f.testFirst, true, "the ledger half of enrollment");
});

test("REVIEW #7 (reviewer's scenario): a repair labelled 'Fix review findings' is an IMPLEMENTER, not a reviewer", () => {
  const root = project({ id: "F1", status: "reviewed", fixAttempts: 0, fixBudget: 3 });
  const repair = task("ROLE: impl\nFEATURE: F1", { description: "Fix review findings" });
  assert.equal(decide(repair, { root }).block, false);
  assert.equal(ledgerOnDisk(root).fixAttempts, 1, "it spent a fix attempt like any repair");
  assert.equal(readRecord(root, "F1").implDispatches.length, 1, "recorded as implementation");
  const labelled = decide(task("FEATURE: F1", { description: "review streak" }), { root });
  assert.equal(labelled.block, false, "a review LABEL without a declaration is advisory only");
  assert.equal(labelled.warn, true);
});

test("REVIEW #9 (reviewer's scenario): an author-marked review below the floor is DENIED by router rank", () => {
  const root = project();
  const weak = task("FEATURE: F1\nAUTHORED-BY: opus", {
    description: "Inspect feature correctness",
    model: "haiku",
  });
  const r = decide(weak, { root });
  assert.equal(r.block, true);
  assert.match(r.reason, /reviewer floor/);
  assert.equal(routingDecide(weak).block, true, "model-routing-gate uses the same predicate");
  // An UNKNOWN-family string still proves nothing (a known family ranks as its tier: see below).
  const unknown = task("FEATURE: F1\nAUTHORED-BY: opus", { model: "gpt-6.3-astra" });
  assert.match(
    decide(unknown, { root }).reason,
    /not a router tier/,
    "an unknown id proves nothing",
  );
  const ok = task("FEATURE: F1\nAUTHORED-BY: opus", { model: "opus" });
  assert.equal(decide(ok, { root }).block, false);
});

test("a feature review naming a full id of a known family ranks as that family (supersedes tier-names-only)", () => {
  const root = project();
  const r = (model, author = "opus") =>
    decide(task(`FEATURE: F1\nAUTHORED-BY: ${author}`, { model }), { root });
  for (const model of ["claude-opus-5-5", "claude-opus-5-6", "claude-opus-6-0", "claude-fable-5-2"])
    assert.equal(r(model).block, false, `${model} clears an opus author`);
  assert.equal(r("claude-sonnet-5-6", "sonnet").block, false, "sonnet reviews sonnet");
  for (const model of ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
    const d = r(model);
    assert.equal(d.block, true, `${model} is below an opus author`);
    assert.match(d.reason, /reviewer floor/, model);
  }
});

test("UNCONFIRMED NOTE: a review that RESUMES an existing agent (possibly the implementer) is DENIED", () => {
  const root = project();
  const r = decide(reviewTask("FEATURE: F1\nAUTHORED-BY: opus", { resume: "agent-impl-123" }), {
    root,
  });
  assert.equal(r.block, true);
  assert.match(r.reason, /FRESH dispatch[\s\S]*agent-impl-123/);
  const repair = task("ROLE: impl\nFEATURE: F1", { resume: "agent-impl-123" });
  assert.equal(decide(repair, { root }).block, false, "control: resuming for a repair is fine");
});

test("a feature review by a model the project's `routing` names is recorded as rank not checked", async () => {
  const root = project();
  const cfg = join(root, ".playdreams/config.json");
  const by = {
    ...task("FEATURE: F1\nAUTHORED-BY: opus", { model: "my-model-2.1" }),
    tool_use_id: "toolu_rev1",
  };
  assert.equal(decide(by, { root }).block, true, "control: nobody named it");
  writeFileSync(cfg, JSON.stringify({ engine: "godot", routing: { review: "my-model-2.1" } }));
  assert.equal(decide(by, { root }).block, false);
  await landReview(root, "All clauses covered.\nVerdict: pass");
  assert.equal(readFindings(root, "F1").at(-1).floor, "rank not checked");

  const of = task("FEATURE: F1\nAUTHORED-BY: my-model-2.1", { model: "opus" });
  assert.equal(decide(of, { root }).block, false);
  const invented = task("FEATURE: F1\nAUTHORED-BY: opus", { model: "my-model-3" });
  assert.match(decide(invented, { root }).reason, /not a router tier/);
  const weak = task("FEATURE: F1\nAUTHORED-BY: opus", { model: "sonnet" });
  assert.match(decide(weak, { root }).reason, /reviewer floor/);
});
