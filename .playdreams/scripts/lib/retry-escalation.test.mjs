// The escape hatch reads the durable retry counter: two implementer retries on a feature escalate
// the next dispatch one tier; a fix-budget reset (scope-state) cannot un-escalate it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bump, reset, retry } from "../dev-failures.mjs";
import { modelFor } from "../model-router.mjs";
import { ESCALATE_AFTER_RETRIES, retryEscalation } from "./retry-escalation.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ROUTER = join(dirname(fileURLToPath(import.meta.url)), "..", "model-router.mjs");

test("two retries on one feature escalate; a green reset does not un-escalate", () => {
  const dir = makeTempDir("pd-retry-esc-");
  const file = join(dir, "dev-failures.json");
  try {
    assert.equal(ESCALATE_AFTER_RETRIES, 2);
    assert.deepEqual(retryEscalation("F1", { file }), {
      featureId: "F1",
      retries: 0,
      escalate: false,
    });
    bump("F1", { file });
    assert.equal(retryEscalation("F1", { file }).escalate, false, "one failure is not two");
    retry("F1", { file });
    reset("F1", { file }); // green task: the streak resets, the retries stand
    const r = retryEscalation("F1", { file });
    assert.deepEqual([r.retries, r.escalate], [2, true]);
    assert.equal(modelFor("research", { escalate: r.escalate }), "opus");
    assert.equal(modelFor("validation", { escalate: r.escalate }), "sonnet");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("model-router --feature reads the ledger (no retries: the base tier)", () => {
  const out = execFileSync(
    process.execPath,
    [ROUTER, "research", "--feature", `no-such-feature-${process.pid}`],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(out.trim(), "sonnet");
});
