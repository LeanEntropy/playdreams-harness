// The wrapper's headline names the REVIEW verdict first, so a valid run whose review failed can
// never read as a pass. Pure fixtures: no codex binary, no model call.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MARK } from "../verdict.mjs";
import { headline } from "./codex-review-output.mjs";

const meta = {
  mode: "plan",
  model: "gpt-x",
  attestation: "owner-attested",
  tier: "opus",
  role: "reviewer-strong",
  cliVersion: "0.1.0",
};
const by = "plan review by gpt-x (owner-attested opus, reviewer-strong, codex 0.1.0)";
const run = (over) => ({ meta, v: { status: "pass" }, reviewVerdict: "pass", ...over });
const findings = (n) => ({ findings: Array.from({ length: n }, () => ({})) });

test("a valid run with a fail verdict heads [X] verdict FAIL, never pass", () => {
  const h = headline(run({ reviewVerdict: "fail", structured: findings(6) }), MARK);
  assert.equal(h, `[X] codex-review: verdict FAIL (6 finding(s)) — valid run, ${by}`);
  assert.doesNotMatch(h, /\bpass\b/i);
});

test("[V] heads only a valid run whose verdict is pass", () => {
  assert.equal(
    headline(run({ structured: findings(0) }), MARK),
    `[V] codex-review: verdict PASS (0 finding(s)) — valid run, ${by}`,
  );
  const cond = headline(run({ reviewVerdict: "conditional-pass", structured: findings(2) }), MARK);
  assert.equal(
    cond,
    `[X] codex-review: verdict CONDITIONAL-PASS (2 finding(s)) — valid run, ${by}`,
  );
});

test("a legacy valid run omits the count; no stated verdict is [?]", () => {
  assert.equal(headline(run({}), MARK), `[V] codex-review: verdict PASS — valid run, ${by}`);
  assert.equal(
    headline(run({ reviewVerdict: null }), MARK),
    `[?] codex-review: verdict NONE STATED — valid run, ${by}`,
  );
});

test("an invalid run keeps the wrapper-status wording", () => {
  const h = headline(run({ v: { status: "fail" }, reviewVerdict: "pass" }), MARK);
  assert.equal(h, `[X] codex-review: fail — ${by}`);
});
