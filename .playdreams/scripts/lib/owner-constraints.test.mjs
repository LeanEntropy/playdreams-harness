// ACTIVE OWNER CONSTRAINTS ARE NEVER EVICTED. An owner rule appended to a persona's log fell out of the
// dispatch replay once newer records filled its 3000-char budget, and re-running owner-rule found the
// old line and did nothing. Constraints now live apart from history, one file per persona, with
// explicit supersede/remove behind one write API; every ACTIVE constraint is injected into the
// persona's replay before the discretionary history. Over budget: refused at write time, and a
// hand-edited file over budget still injects ALL of them with a loud warning (never a silent drop).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide } from "../../hooks/memory-replay-gate.mjs";
import { gatherSources } from "../memory-replay.mjs";
import { GROWTH_LOG } from "../paths.mjs";
import { taskOf } from "./memory-select.mjs";
import {
  addConstraint,
  CONSTRAINTS_BUDGET,
  constraintsFile,
  listConstraints,
  removeConstraint,
  supersedeConstraint,
} from "./owner-constraints.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NOW = () => "2026-11-03T10:00:00.000Z";
const RULE = "Keep the en-US store listing line 'Tap or slide two matching tiles' unchanged.";

function fullGrowthLog(root) {
  const recs = Array.from(
    { length: 40 },
    (_, i) =>
      `## Growth lesson 2026-10-${String((i % 28) + 1).padStart(2, "0")} (${i})\n\n> ${"growth note ".repeat(12)}${i}\n`,
  );
  mkdirSync(dirname(join(root, GROWTH_LOG)), { recursive: true });
  writeFileSync(join(root, GROWTH_LOG), `# Growth Log\n\n${recs.join("\n")}`);
}

test("an active constraint is replayed first, however full the persona's log is", () => {
  const root = makeTempDir("pd-oc-");
  addConstraint(root, { role: "dani", rule: RULE, now: NOW });
  fullGrowthLog(root);
  const task = taskOf({ prompt: "Lesson growth note" });
  const { block } = gatherSources("dani", { root, now: NOW(), task });
  assert.match(block, /Tap or slide two matching tiles/);
  assert.ok(block.includes("growth note"));
  assert.ok(block.indexOf("OWNER CONSTRAINTS") < block.indexOf("growth note"), "before history");
  assert.equal(addConstraint(root, { role: "dani", rule: RULE, now: NOW }).noop, true);
});

test("supersede and remove are explicit; only active constraints are replayed", () => {
  const root = makeTempDir("pd-oc-sup-");
  const a = addConstraint(root, {
    role: "jen",
    rule: "Tiles use the warm pastel palette.",
    now: NOW,
  });
  const b = supersedeConstraint(root, {
    role: "jen",
    id: a.id,
    rule: "Tiles use the cool pastel palette.",
    now: NOW,
  });
  let block = gatherSources("jen", { root, now: NOW() }).block;
  assert.match(block, /cool pastel/);
  assert.doesNotMatch(block, /warm pastel/);
  removeConstraint(root, { role: "jen", id: b.id, reason: "owner dropped it", now: NOW });
  block = gatherSources("jen", { root, now: NOW() }).block;
  assert.doesNotMatch(block, /pastel/);
  assert.deepEqual(
    listConstraints(root, "jen").map((c) => c.status),
    ["superseded", "removed"],
  );
  assert.throws(
    () => removeConstraint(root, { role: "jen", id: "OC-jen-99", now: NOW }),
    /no active/,
  );
});

test("an add past the budget is refused with what to do, and the store is untouched", () => {
  const root = makeTempDir("pd-oc-full-");
  const long = (n) => `Rule ${n}: ${"keep this exact wording ".repeat(14)}`.slice(0, 590);
  let n = 0;
  assert.throws(() => {
    for (; ; n++) addConstraint(root, { role: "civi", rule: long(n), now: NOW });
  }, /over the .* budget.*supersede|remove/s);
  const before = readFileSync(constraintsFile(root, "civi"), "utf8");
  assert.throws(() => addConstraint(root, { role: "civi", rule: long(999), now: NOW }));
  assert.equal(readFileSync(constraintsFile(root, "civi"), "utf8"), before);
  assert.ok(n * 300 < CONSTRAINTS_BUDGET * 2);
});

test("a hand-edited store over budget still injects every constraint, and the gate warns loudly", () => {
  const root = makeTempDir("pd-oc-edit-");
  const constraints = Array.from({ length: 12 }, (_, i) => ({
    id: `OC-dani-${i + 1}`,
    rule: `Rule ${i}: ${"never change this ".repeat(10)}`,
    status: "active",
    addedAt: NOW(),
    source: "correction",
  }));
  mkdirSync(dirname(constraintsFile(root, "dani")), { recursive: true });
  writeFileSync(constraintsFile(root, "dani"), JSON.stringify({ constraints }));
  const { block } = gatherSources("dani", { root, now: NOW() });
  for (const c of constraints) assert.ok(block.includes(c.id), c.id);
  const d = decide(
    { tool_name: "Agent", tool_input: { subagent_type: "dani", prompt: "go" } },
    { root, now: NOW() },
  );
  assert.equal(d.block, false);
  assert.match(d.reason, /OWNER CONSTRAINTS over budget/);
  assert.match(d.reason, /owner-rule\.mjs (remove|supersede)/);
});
