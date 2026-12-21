import assert from "node:assert/strict";
import { test } from "node:test";
import { planLintVerdict } from "./plan-lint.mjs";
import { GUT_ASSERT_ARITY, gutArityViolations, splitArgs } from "./plan-lint-gut.mjs";

test("splitArgs counts top-level args, ignoring commas in strings and nested brackets", () => {
  assert.equal(splitArgs('a, "x, y", f(1, 2), [3, 4], {"k": 5}').length, 5);
  assert.equal(splitArgs("").length, 0);
  assert.equal(splitArgs("  ").length, 0);
});

test("the arity table is GUT 9.6.0's own signatures (spot checks)", () => {
  assert.deepEqual(GUT_ASSERT_ARITY.assert_eq_deep, [2, 2]);
  assert.deepEqual(GUT_ASSERT_ARITY.assert_eq, [2, 3]);
  assert.deepEqual(GUT_ASSERT_ARITY.assert_almost_eq, [3, 4]);
  assert.deepEqual(GUT_ASSERT_ARITY.assert_no_new_orphans, [0, 1]);
});

test("a 3-arg assert_eq_deep in a gdscript block is flagged with the plan line", () => {
  const text = [
    "# Task 2",
    "```gdscript",
    "func test_ruins():",
    '\tassert_eq_deep(a, b, "layout matches")',
    '\tassert_eq(a.size(), 3, "three, rooms")',
    "```",
  ].join("\n");
  const v = gutArityViolations(text);
  assert.equal(v.length, 1);
  assert.equal(v[0].rule, "gut-assert-arity");
  assert.equal(v[0].line, 4);
  assert.match(v[0].message, /assert_eq_deep takes 2 argument/);
  assert.equal(v[0].blocking, true);
});

test("too few args, multi-line calls, and non-GDScript fences", () => {
  const text = [
    "```gd",
    "assert_almost_eq(x, 1.0)",
    "assert_between(v,",
    "\t1,",
    "\t5)",
    "```",
    "```js",
    "assert_eq_deep(a, b, c)",
    "```",
    "assert_eq_deep(a, b, c) in prose is not code",
  ].join("\n");
  const v = gutArityViolations(text);
  assert.deepEqual(
    v.map((x) => [x.line, x.fn]),
    [[2, "assert_almost_eq"]],
  );
  assert.match(v[0].message, /3-4 argument/);
});

test("unknown assert_* names (project helpers) and comments are not judged", () => {
  const text = ["```gdscript", "assert_my_helper(1, 2, 3, 4, 5)", "# assert_eq(1)", "```"].join(
    "\n",
  );
  assert.deepEqual(gutArityViolations(text), []);
});

test("planLintVerdict fails on a GUT arity violation", () => {
  const text = ["```gdscript", "assert_eq_deep(a, b, 'm')", "```"].join("\n");
  const r = planLintVerdict(text, { trackedFiles: [] });
  assert.equal(r.verdict, "fail");
  assert.ok(r.violations.some((v) => v.rule === "gut-assert-arity"));
});

// Review fix (terra, A29): one lexical scan — strings and comments are never calls.
const gd = (...lines) => ["```gdscript", ...lines, "```"].join("\n");

test("an assert-shaped string literal is not a call", () => {
  assert.deepEqual(gutArityViolations(gd('var example := "assert_eq_deep(a, b, c)"')), []);
  assert.deepEqual(gutArityViolations(gd("var s := 'assert_true()'")), []);
  assert.deepEqual(gutArityViolations(gd('var doc := """', "assert_eq(1)", '"""')), []);
  assert.deepEqual(gutArityViolations(gd('var e := "\\"assert_eq(1)\\""')), []);
});

test("a # inside a string is not a comment, so the call after it is still judged", () => {
  const v = gutArityViolations(gd('assert_eq_deep(a, b, "#3 rooms")'));
  assert.equal(v.length, 1);
  assert.equal(v[0].fn, "assert_eq_deep");
});

test("a multi-line call is judged once, at the line it opens on", () => {
  const v = gutArityViolations(gd("func t():", "\tassert_eq_deep(", "\t\ta,", "\t\tb,", "\t\tc)"));
  assert.deepEqual(
    v.map((x) => [x.line, x.fn]),
    [[3, "assert_eq_deep"]],
  );
});

test("commas and parens inside string args do not change the count", () => {
  assert.deepEqual(gutArityViolations(gd('assert_eq(f(1, 2), "x, (y", "msg, )")')), []);
  assert.equal(gutArityViolations(gd('assert_true(ok, "a, b", "extra")')).length, 1);
});

test("only a real call identifier counts (not a member or a longer name)", () => {
  assert.deepEqual(gutArityViolations(gd("helper.assert_eq(1)", "my_assert_eq(1)")), []);
});
