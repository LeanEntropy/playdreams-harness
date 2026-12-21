import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { missingVerdictVerdict, parseCheckVerdict, verdictFrom } from "./check-verdict.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const execFileP = promisify(execFile);
const CLI = join(dirname(fileURLToPath(import.meta.url)), "check-verdict.mjs");

test("parseCheckVerdict counts PASS and FAIL lines only", () => {
  const out = ["[DOOR] running", "CHECK-VERDICT: PASS", "some noise", "CHECK-VERDICT: FAIL"].join(
    "\n",
  );
  assert.deepEqual(parseCheckVerdict(out), { found: 2, pass: 1, fail: 1 });
});

test("verdictFrom: a lone FAIL is not ok", () => {
  assert.equal(verdictFrom("CHECK-VERDICT: FAIL\n").ok, false);
});

test("verdictFrom: all PASS is ok", () => {
  const v = verdictFrom("CHECK-VERDICT: PASS\nCHECK-VERDICT: PASS\n");
  assert.equal(v.ok, true);
  assert.equal(v.status, "pass");
});

// The core honesty property: no verdict line at all is a FAILURE, not a silent OK — even when a
// trailing leak line ends the log the way a passing run would.
test("verdictFrom: absence is a failure, and a leak tail cannot rescue it", () => {
  const out = [
    "[DOOR] running checks",
    "Leaked instance: RID",
    "WARNING: 3 resources still in use",
  ].join("\n");
  const v = verdictFrom(out);
  assert.equal(v.ok, false);
  assert.equal(v.status, "absent");
});

test("missingVerdictVerdict flags a standalone check scene with no canonical line", () => {
  const scene = 'extends SceneTree\nfunc _init():\n\tprint("[DOOR] PASS")\n\tquit()\n';
  const v = missingVerdictVerdict([{ path: "tests/door_check.gd", content: scene }]);
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "missing-check-verdict");
});

test("missingVerdictVerdict passes a scene that prints the canonical line", () => {
  const scene = 'extends SceneTree\nfunc _init():\n\tprint("CHECK-VERDICT: PASS")\n\tquit()\n';
  assert.equal(missingVerdictVerdict([{ path: "tests/door_check.gd", content: scene }]).ok, true);
});

test("missingVerdictVerdict exempts a GUT test scene", () => {
  const scene = "extends GutTest\nfunc test_thing():\n\tassert_eq(1, 1)\n";
  assert.equal(missingVerdictVerdict([{ path: "tests/thing_test.gd", content: scene }]).ok, true);
});

test("CLI grep exits non-zero on absence, zero on all-pass", async () => {
  const dir = makeTempDir("check-verdict-");
  try {
    const bad = join(dir, "bad.log");
    writeFileSync(bad, "[X] running\nWARNING: 2 resources still in use\n");
    // absence is not a pass — a non-zero exit (unverifiable = 2, distinct from a FAIL line's 1).
    await assert.rejects(execFileP(process.execPath, [CLI, "grep", bad]), (e) => e.code !== 0);
    const good = join(dir, "good.log");
    writeFileSync(good, "CHECK-VERDICT: PASS\n");
    const ok = await execFileP(process.execPath, [CLI, "grep", good]);
    assert.match(ok.stdout, /"ok": true/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
