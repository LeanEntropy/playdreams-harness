// AN OVERSIZED STORE CAN BE REPAIRED. The budget check also refused removals: on a hand-edited store
// over budget (Sol: 2557 chars), removing one rule left 2242 and was refused, so the trim the warning
// prescribes could not proceed. A remove is always allowed; a supersede that SHRINKS an oversized set
// is allowed; an add, or a supersede that does not shrink it, is still refused.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import {
  addConstraint,
  CONSTRAINTS_BUDGET,
  constraintsFile,
  constraintsSection,
  removeConstraint,
  supersedeConstraint,
} from "./owner-constraints.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = () => "2026-11-04T10:00:00.000Z";
function oversized() {
  const root = makeTempDir("pd-oc-repair-");
  const constraints = Array.from({ length: 9 }, (_, i) => ({
    id: `OC-dani-${i + 1}`,
    rule: `Rule ${i}: ${"keep this exact wording as written ".repeat(8)}`.trim(),
    status: "active",
    addedAt: NOW(),
    source: "correction",
  }));
  mkdirSync(dirname(constraintsFile(root, "dani")), { recursive: true });
  writeFileSync(constraintsFile(root, "dani"), JSON.stringify({ constraints }));
  return root;
}

test("a remove on an over-budget store goes through even when the result is still over", () => {
  const root = oversized();
  const before = constraintsSection(root, "dani").chars;
  assert.ok(before > CONSTRAINTS_BUDGET + 500, `fixture is oversized (${before})`);
  removeConstraint(root, { role: "dani", id: "OC-dani-1", reason: "trim", now: NOW });
  const after = constraintsSection(root, "dani");
  assert.ok(after.chars < before && after.over, "smaller, still over — and not refused");
});

test("a supersede that shrinks an oversized set is allowed; one that grows it is not", () => {
  const root = oversized();
  supersedeConstraint(root, { role: "dani", id: "OC-dani-2", rule: "Short rule.", now: NOW });
  const long = `${"a much longer replacement rule ".repeat(15)}`.trim();
  assert.throws(
    () => supersedeConstraint(root, { role: "dani", id: "OC-dani-3", rule: long, now: NOW }),
    /over the .* budget/,
  );
  assert.throws(() => addConstraint(root, { role: "dani", rule: "One more.", now: NOW }), /budget/);
});
