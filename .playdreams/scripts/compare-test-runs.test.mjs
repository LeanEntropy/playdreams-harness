// Comparing two saved GUT results. The outputs have the shape of GUT 9's own; no test run is started.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { compareFiles, compareRuns, readResult, startedTests } from "./compare-test-runs.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

/** A result from { "tests/a.gd": { test_x: null | "failure message" } }. */
function result(scripts, over = {}) {
  const all = Object.entries(scripts);
  const bad = all.map(([s, t]) => [s, Object.entries(t).filter(([, m]) => m)]);
  const failing = bad.flatMap(([, t]) => t).length;
  const output = [
    ...all.flatMap(([s, t]) => [
      "",
      `\u001b[4mres://${s}\u001b[0m`,
      ...Object.keys(t).map((n) => `* ${n}`),
    ]),
    "= Run Summary",
    ...bad
      .filter(([, t]) => t.length)
      .flatMap(([s, t]) => [
        `res://${s}`,
        ...t.flatMap(([n, m]) => [`- ${n}`, `    [Failed]:  ${m}`]),
      ]),
    "Totals",
  ].join("\n");
  const tests = all.flatMap(([, t]) => Object.keys(t)).length;
  return {
    status: "ran",
    ok: !failing,
    output,
    errors: [],
    collected: { tests, failing },
    ...over,
  };
}
const BEFORE = {
  "tests/a.gd": {
    test_ok: null,
    test_known: "1 is not 2",
    test_changed: "old text",
    test_id: "<Node#111>",
  },
  "tests/b.gd.Inner": { test_gone: null, test_fixed: "x" },
};
const AFTER = {
  "tests/a.gd": {
    test_ok: "now broken",
    test_known: "1 is not 2",
    test_changed: "new text",
    test_id: "<Node#222>",
  },
  "tests/b.gd.Inner": { test_fixed: null },
};

test("only what is new is listed: failures, changed messages, missing tests, engine errors", () => {
  const lines = compareRuns(
    result(BEFORE, { errors: ["ERROR: known at 0x1f"] }),
    result(AFTER, { errors: ["ERROR: known at 0x2f", "SCRIPT ERROR: new one"] }),
  );
  assert.deepEqual(lines, [
    "Tests that ran: 6 -> 5",
    "New failures: 1",
    "  - tests/a.gd::test_ok: now broken",
    "Failed before, now with another message: 1",
    "  - tests/a.gd::test_changed: new text",
    "No longer run: 1",
    "  - tests/b.gd.Inner::test_gone",
    "New engine errors: 1",
    "  - SCRIPT ERROR: new one",
    "Failed before, not now: 1",
  ]);
});

test("the same result twice: nothing new", () => {
  const lines = compareRuns(result(BEFORE), result(BEFORE));
  assert.equal(lines.filter((l) => / none$/.test(l)).length, 4);
});

test("names missing in the output: said, never guessed", () => {
  const partly = result(AFTER, { collected: { tests: 9, failing: 5 } });
  const text = compareRuns(result(BEFORE), partly).join("\n");
  assert.match(text, /No longer run: not known/);
  assert.match(text, /1 failing tests of the new result are not named in it/);
});

test("startedTests: parameterized tests and inner classes", () => {
  const out =
    "res://tests/a.gd\n* test_p<parameterized>\n    [Passed]\nres://tests/a.gd.In\n* test_q\n";
  assert.deepEqual([...startedTests(out)], ["tests/a.gd::test_p", "tests/a.gd.In::test_q"]);
});

test("files: PowerShell's UTF-16, and results that cannot be compared", () => {
  const dir = makeTempDir("test-runs-");
  const put = (name, bytes) => {
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
  };
  const json = JSON.stringify(result(BEFORE));
  const plain = put("a.json", json);
  const wide = put("b.json", Buffer.from(`\uFEFF${json}\r\n`, "utf16le"));
  assert.equal(compareFiles([plain, wide]).code, 0);
  assert.equal(readResult(Buffer.from(`\uFEFF${json}`)).status, "ran");
  const cut = put("c.json", JSON.stringify({ status: "timeout", ok: false, tail: "x" }));
  const stopped = compareFiles([plain, cut]);
  assert.equal(stopped.code, 2);
  assert.match(stopped.lines.join(), /no complete test result[\s\S]+c\.json: timeout/);
  for (const bad of [[plain], [plain, put("d.json", "{")], [plain, put("e.json", "{}")]])
    assert.equal(compareFiles(bad).code, 2);
});
