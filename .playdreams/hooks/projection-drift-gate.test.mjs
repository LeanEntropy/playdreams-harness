// THE RE-PARSE IS GONE, AND SO ARE ITS TESTS. This file used to be five tests for `driftDecision`,
// a function that took the exit code and STDOUT of a spawned `projection-build.mjs --check` and
// guessed from the text whether a nonzero exit meant drift. Two of those five tests asserted that
// it FAILS OPEN — "a script error (exit 1, no drift marker) fails OPEN" and "spawn failed / script
// missing → fail open" — which is to say the suite's own guarantee was that the gate waves the turn
// through whenever it cannot read its subprocess's output. A green test standing guard over a hole.
//
// The gate now calls `checkDrift(root)` in-process and consumes the structured array it returns, so
// there is no text to misread and neither fail-open branch has anywhere to live. `driftDecision`,
// `CHECK_SCRIPT` and `DRIFT_RE` were deleted with it; the first test below is what keeps them gone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as gate from "./projection-drift-gate.mjs";
import { blockPayload, driftLines } from "./projection-drift-gate.mjs";

const GATE_SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "projection-drift-gate.mjs"),
  "utf8",
);
// CODE ONLY. The gate's header explains what was removed and names `spawnSync` and the fail-open
// wording while doing so, so an assertion over the raw file would match the tombstone rather than
// the corpse. Stripping line comments is what makes "it is gone" mean gone from the CODE.
const GATE_CODE = GATE_SRC.split(/\r?\n/)
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

test("the stdout re-parse and its two fail-open branches are GONE, not merely unused", () => {
  assert.equal(
    gate.driftDecision,
    undefined,
    "driftDecision was the re-parse; it must not come back",
  );
  // Asserted against the source, because an import check alone would pass on a private copy.
  assert.ok(
    !/spawnSync/.test(GATE_CODE),
    "the gate must not spawn its own checker and read the text back",
  );
  assert.ok(!/DRIFT_RE/.test(GATE_CODE), "no regex may stand between the check and the verdict");
  assert.ok(
    !/skipping/.test(GATE_CODE),
    "'errored; skipping' and 'could not run; skipping' were the fail-open exits",
  );
  // …and the replacement is the same structured call stop-dispatch.mjs makes.
  assert.match(GATE_CODE, /checkDrift\(CWD\)/);
});

test("a non-empty drift array is what blocks — no text is consulted", () => {
  // The entrypoint's condition is `diffs.length`, so the mapping from evidence to verdict is total:
  // there is no third state where the gate has a result it cannot classify.
  assert.match(GATE_CODE, /const diffs = checkDrift\(CWD\);\s*\n\s*if \(diffs\.length\) \{/);
});

test("blockPayload is a Stop block carrying the reproject fix", () => {
  const p = blockPayload();
  assert.equal(p.decision, "block");
  assert.match(p.reason, /projection-build\.mjs/);
  assert.match(p.reason, /canonical/i);
});

test("blockPayload names the drifted files, bounded, with an overflow count", () => {
  // The evidence half: a block that names no file is the shape that made a false block
  // unfalsifiable from the transcript.
  const many = Array.from({ length: 7 }, (_, i) => `differs: .claude/skills/s${i}.md`);
  const p = blockPayload(many, { root: "/proj", version: "1.2.3" });
  assert.match(p.reason, /Drift \(7\)/);
  assert.match(p.reason, /\(\+2 more\)/);
  assert.match(p.reason, /Root: \/proj \(harness v1\.2\.3\)/);
  assert.ok(!blockPayload().reason.includes("Drift ("), "no evidence, no evidence clause");
});

test("driftLines extracts only the three diff kinds, for callers holding raw text", () => {
  const out = "noise\ndiffers: a.md\n  missing: b.md\nstale: c.md\n[projection] done\n";
  assert.deepEqual(driftLines(out), ["differs: a.md", "missing: b.md", "stale: c.md"]);
  assert.deepEqual(driftLines(""), []);
});
