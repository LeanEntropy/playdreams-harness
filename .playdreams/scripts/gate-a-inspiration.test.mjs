import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { gateAInspirationRefusal, inspirationRequired } from "./gate-a-inspiration.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const prod = { lane: "production", referenceIntake: { status: "none" } };

test("a greenfield production Gate A needs the inspiration record", () => {
  assert.equal(inspirationRequired(prod, "approved"), true);
  assert.equal(inspirationRequired(prod, "approved-with-notes"), true);
  assert.equal(inspirationRequired({}, "approved"), true);
});

test("skips, the prototype lane, imports and the reference lane are exempt", () => {
  assert.equal(inspirationRequired(prod, "skipped-by-user"), false);
  assert.equal(inspirationRequired({ ...prod, lane: "prototype" }, "approved"), false);
  assert.equal(inspirationRequired({ ...prod, intake: "import" }, "approved"), false);
  const ref = { ...prod, referenceIntake: { status: "validated" } };
  assert.equal(inspirationRequired(ref, "approved"), false);
});

test("the refusal names the problem; a passing record allows the stamp", () => {
  assert.match(
    gateAInspirationRefusal(prod, "approved", { problem: () => "bad draw" }),
    /bad draw/,
  );
  assert.equal(gateAInspirationRefusal(prod, "approved", { problem: () => null }), null);
});

test("with no record on disk the real check refuses", () => {
  const root = makeTempDir("gate-a-");
  try {
    assert.match(gateAInspirationRefusal(prod, "approved", { root }), /run the inspiration skill/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
