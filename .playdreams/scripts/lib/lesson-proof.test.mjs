// Proof is a label from three outcome records; a ledger edge alone proves nothing.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DEV_FAILURES } from "../dev-failures.mjs";
import { recordEvent } from "../lesson-events.mjs";
import { FEATURE_VERIFY, SCOPE_STATE } from "../paths.mjs";
import { proofLabel, resolveBoundProof, resolveProof } from "./lesson-proof.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (root, rel, obj) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(obj));
};

function project({ feature, gates, verify } = {}) {
  const root = makeTempDir("pd-lesson-proof-");
  put(root, SCOPE_STATE, { feature, gates: gates ?? {} });
  if (verify) put(root, FEATURE_VERIFY, verify);
  return root;
}

test("feature:<id> — done proves it; built without a reviewed->fixed edge does not", () => {
  assert.equal(
    resolveProof(project({ feature: { id: "f-1", status: "done" } }), "feature:f-1"),
    "feature-done",
  );
  const built = project({ feature: { id: "f-1", status: "built" } });
  assert.equal(resolveProof(built, "feature:f-1"), "unproven");
  recordEvent(built, { kind: "feature", name: "f-1", from: "built", to: "reviewed", attempt: 0 });
  assert.equal(resolveProof(built, "feature:f-1"), "unproven");
  recordEvent(built, { kind: "feature", name: "f-1", from: "reviewed", to: "fixed", attempt: 1 });
  assert.equal(resolveProof(built, "feature:f-1"), "feature-done");
});

test("gate:<g> — approved-with-notes proves it, skipped-by-user does not", () => {
  const ok = project({ gates: { B_gdd: { status: "approved-with-notes" } } });
  assert.equal(resolveProof(ok, "gate:B_gdd"), "gate-approved");
  const skip = project({ gates: { B_gdd: { status: "skipped-by-user" } } });
  assert.equal(resolveProof(skip, "gate:B_gdd"), "unproven");
});

test("verify:<id> — a check that failed and then passed proves it; a pass or a failure alone does not", () => {
  const tests = { ok: true, featureId: "f-2" };
  const pass = project({ verify: { tests: { ...tests, failedBefore: "2026-10-01" } } });
  assert.equal(resolveProof(pass, "verify:f-2"), "verify-tests");
  const clean = project({ verify: { tests } });
  assert.equal(resolveProof(clean, "verify:f-2"), "unproven");
  put(clean, DEV_FAILURES, { version: 1, stories: {}, features: { "f-2": { retries: 1 } } });
  assert.equal(resolveProof(clean, "verify:f-2"), "verify-tests", "a counted retry is a failure");
  const fail = project({ verify: { tests: { ok: false, featureId: "f-2" } } });
  assert.equal(resolveProof(fail, "verify:f-2"), "unproven");
  const other = project({ verify: { tests: { ok: true, featureId: "f-9" } } });
  assert.equal(resolveProof(other, "verify:f-2"), "unproven");
});

test("edges, note paths and missing records are unproven, never a throw", () => {
  const root = project({ feature: { id: "f-1", status: "built" } });
  recordEvent(root, { kind: "proposal", name: "dispatch:toolu_1", from: "none", to: "proposed" });
  for (const ref of [
    "edge:proposal:dispatch:toolu_1",
    "proposal:dispatch:toolu_1",
    "feature:f-1:built>reviewed#0",
    ".playdreams/var/jen/research/x.md",
    "",
    undefined,
  ])
    assert.equal(resolveProof(root, ref), "unproven", String(ref));
  const empty = makeTempDir("pd-lesson-proof-empty-");
  assert.equal(resolveProof(empty, "feature:f-1"), "unproven");
  assert.equal(resolveProof(empty, "gate:B_gdd"), "unproven");
  assert.equal(resolveProof(empty, "verify:f-1"), "unproven");
});

test("labels a person reads", () => {
  assert.equal(proofLabel("feature-done"), "proven: feature done");
  assert.equal(proofLabel("verify-tests"), "proven: tests passed");
  assert.equal(proofLabel("unproven"), "unproven");
});

// Proof is bound to the lesson: the ref must name a unit active in, or produced by, the session that
// emitted the lesson (its ledger transition carries that session, or it is the in-progress feature).
test("resolveBoundProof — a ref outside the emitting session stays unproven", () => {
  const done = project({ feature: { id: "f-1", status: "done" } });
  assert.equal(resolveBoundProof(done, "feature:f-1", { session: "s1" }), "unproven");
  recordEvent(
    done,
    { kind: "feature", name: "f-1", from: "built", to: "done", attempt: 0 },
    { session: "s1" },
  );
  assert.equal(resolveBoundProof(done, "feature:f-1", { session: "s1" }), "feature-done");
  assert.equal(resolveBoundProof(done, "feature:f-1", { session: "s2" }), "unproven");
  assert.equal(resolveBoundProof(done, "feature:f-1", { session: "" }), "unproven");
  assert.equal(resolveBoundProof(done, "feature:f-1"), "unproven");

  const gate = project({ gates: { B_gdd: { status: "approved" } } });
  assert.equal(resolveBoundProof(gate, "gate:B_gdd", { session: "s1" }), "unproven");
  recordEvent(
    gate,
    { kind: "gate", name: "B_gdd", from: "pending", to: "approved" },
    { session: "s1" },
  );
  assert.equal(resolveBoundProof(gate, "gate:B_gdd", { session: "s1" }), "gate-approved");
  assert.equal(resolveBoundProof(gate, "gate:B_gdd", { session: "s2" }), "unproven");
});

test("resolveBoundProof — verify:<id> counts for the in-progress feature or one moved this session", () => {
  const verify = { tests: { ok: true, featureId: "f-2", failedBefore: "2026-10-01" } };
  const active = project({ feature: { id: "f-2", status: "built" }, verify });
  assert.equal(resolveBoundProof(active, "verify:f-2", { session: "s1" }), "verify-tests");
  const foreign = project({ feature: { id: "f-3", status: "built" }, verify });
  assert.equal(resolveBoundProof(foreign, "verify:f-2", { session: "s1" }), "unproven");
  recordEvent(
    foreign,
    { kind: "feature", name: "f-2", from: "built", to: "reviewed", attempt: 0 },
    { session: "s1" },
  );
  assert.equal(resolveBoundProof(foreign, "verify:f-2", { session: "s1" }), "verify-tests");
  assert.equal(resolveBoundProof(foreign, "verify:f-2", { session: "s2" }), "unproven");
});
