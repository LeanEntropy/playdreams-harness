import assert from "node:assert/strict";
import { test } from "node:test";
import { failingTests, failureReport, judgeSuite } from "./gut-accept.mjs";

const Y = "\u001b[33m";
const R = "\u001b[0m";
// GUT 9's own run summary (addons/gut/summary.gd), colours included.
const OUTPUT = [
  "* test_early",
  "    [Failed]:  printed while running, not in the summary",
  `${Y}= Run Summary${R}`,
  "==============================================",
  "",
  "res://tests/unit/test_android.gd",
  "- test_template_scan",
  "    [Failed]:  Cannot load build template",
  "      at line 12",
  "    [Failed]:  second assert",
  "- test_later",
  "    [Pending]:  not written yet",
  "",
  "res://tests/unit/test_shop.gd.Prices",
  "- test_total",
  `    ${Y}[Failed]${R}:  [3] expected to equal [4]`,
  "Totals",
  "------",
  "Scripts             90",
  "Tests             2667",
  "Failing Tests        2",
].join("\n");
const A = "tests/unit/test_android.gd::test_template_scan";
const B = "tests/unit/test_shop.gd.Prices::test_total";
const run = (over = {}) => ({
  status: "ran",
  ok: false,
  output: OUTPUT,
  errors: [],
  warnings: { ok: true },
  collected: { tests: 2667, failing: 2 },
  ...over,
});

test("failingTests: names from the run summary; pending tests are not failures", () => {
  assert.deepEqual(failingTests(OUTPUT), [
    { id: A, messages: ["Cannot load build template", "second assert"] },
    { id: B, messages: ["[3] expected to equal [4]"] },
  ]);
  assert.deepEqual(failingTests(""), []);
});

test("judgeSuite: passes only when every failing test was accepted by name", () => {
  assert.deepEqual(judgeSuite(run()).open, [A, B]);
  const one = judgeSuite(run(), { accept: [A] });
  assert.deepEqual([one.open, one.ok], [[B], false]);
  assert.equal(judgeSuite(run(), { accept: [A, B] }).ok, true);
  assert.equal(judgeSuite(run(), { accept: ["test_template_scan", "test_total"] }).ok, true);
});

test("judgeSuite: engine errors need their own yes", () => {
  const r = run({ errors: ["SCRIPT ERROR: x"] });
  assert.equal(judgeSuite(r, { accept: [A, B] }).ok, false);
  assert.equal(judgeSuite(r, { accept: [A, B], acceptErrors: true }).ok, true);
});

test("judgeSuite: a crash, a timeout, a warning or a count that does not add up is not accepted", () => {
  const all = { accept: [A, B], acceptErrors: true };
  assert.equal(judgeSuite(null, all), null);
  assert.equal(judgeSuite(run({ status: "timeout" }), all), null);
  assert.equal(judgeSuite(run({ collected: { tests: 9, failing: 3 } }), all), null);
  assert.equal(judgeSuite(run({ warnings: { ok: false } }), all), null);
  assert.equal(judgeSuite(run({ output: "SCRIPT ERROR", collected: undefined }), all), null);
});

test("failureReport: names, messages, and the exact command to accept", () => {
  const j = judgeSuite(run({ errors: ["ERROR: y"] }), { accept: [B] });
  const text = failureReport(j, { total: 2667, command: "/upgrade-engine 4.7" });
  assert.match(text, /^2 of 2667 tests failed:/);
  assert.match(text, /- tests\/unit\/test_android\.gd::test_template_scan\n {6}Cannot load/);
  assert.match(text, /test_total \(accepted\)/);
  assert.match(text, /ask\. Only if the user accepts/);
  assert.ok(
    text.endsWith(
      `/upgrade-engine 4.7 --accept-failing "${A}" --accept-failing "${B}" --accept-errors`,
    ),
  );
});
