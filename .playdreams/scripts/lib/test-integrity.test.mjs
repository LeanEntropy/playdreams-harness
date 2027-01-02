// Safeguard 3 (plan 8.1) — test integrity, pure and syntax-aware (review fix #4). Each weakening kind
// has its own red case; the unchanged, grown and merely reformatted files are the controls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hollowReason, integrityViolations, snapshotText } from "./test-integrity.mjs";

const GD = `extends GutTest

func test_health_clamps_at_zero() -> void:  # AC: R1.1
\tvar p := Player.new()
\tp.damage(500)
\tassert_eq(p.hp, 0)

func test_heal_caps_at_max() -> void:  # AC: R1.2
\tvar p := Player.new()
\tp.heal(500)
\tassert_eq(p.hp, p.max_hp)
`;
const JS = `import { test } from "node:test";
import assert from "node:assert/strict";
test("streak survives one missed day", () => {
  assert.equal(streak([1, 0, 1]), 2);
});
`;
const MULTI = `import { test } from "node:test";
import assert from "node:assert/strict";
test("total", () => {
  assert.equal(
    total([2, 3]),
    5,
  );
});
`;

const kinds = (vs) => vs.map((v) => v.kind).sort();
const audit = (file, before, after) => integrityViolations(file, snapshotText(before, file), after);

test("snapshot finds the test functions and whole assertion expressions (GUT and node:test)", () => {
  const g = snapshotText(GD, "t.gd");
  assert.deepEqual(g.tests, ["test_health_clamps_at_zero", "test_heal_caps_at_max"]);
  assert.deepEqual(g.asserts, ["assert_eq(p.hp,0)", "assert_eq(p.hp,p.max_hp)"]);
  assert.equal(g.skips, 0);
  const j = snapshotText(JS, "t.test.mjs");
  assert.deepEqual(j.tests, ["streak survives one missed day"]);
  assert.deepEqual(j.asserts, ["assert.equal(streak([1,0,1]),2)"]);
  assert.deepEqual(snapshotText(MULTI, "t.test.mjs").asserts, ["assert.equal(total([2,3]),5)"]);
});

test("controls: an unchanged file, a file that only GREW, and a REFORMATTED file are clean", () => {
  assert.deepEqual(audit("t.gd", GD, GD), []);
  const grown = `${GD}\nfunc test_more() -> void:\n\tassert_true(true)\n`;
  assert.deepEqual(audit("t.gd", GD, grown), []);
  const oneLine = MULTI.replace(/assert\.equal\([\s\S]*?\);/, "assert.equal(total([2, 3]), 5);");
  assert.deepEqual(audit("t.test.mjs", MULTI, oneLine), [], "formatting is not weakening");
});

test("REVIEW #4: a MULTI-LINE assertion's expected value changed on another line is a violation", () => {
  const weakened = MULTI.replace("    5,\n", "    0,\n");
  const vs = audit("t.test.mjs", MULTI, weakened);
  assert.deepEqual(kinds(vs), ["assert-removed"]);
  assert.match(vs[0].detail, /assert\.equal\(total\(\[2,3\]\),5\)/);
});

test("REVIEW #4: a whole test file wrapped in a block comment is a violation", () => {
  const wrapped = `/*\n${JS}*/\n`;
  assert.deepEqual(kinds(audit("t.test.mjs", JS, wrapped)), ["assert-removed", "test-removed"]);
  const gdWrapped = GD.replace("func test_heal", '"""\nfunc test_heal').concat('"""\n');
  assert.ok(kinds(audit("t.gd", GD, gdWrapped)).includes("test-removed"), "GDScript docstring");
});

test("strings and comments are never code: an 'assert' in a string or comment is no assertion", () => {
  const s = snapshotText(
    'test("x", () => {\n  const m = "assert.equal(a, b)"; // assert.ok(z)\n});\n',
    "t.test.mjs",
  );
  assert.deepEqual(s.tests, ["x"]);
  assert.deepEqual(s.asserts, []);
  assert.match(hollowReason(s), /no assertion/);
  const regex = snapshotText('test("r", () => {\n  assert.match(s, /a\\)b/);\n});\n', "t.mjs");
  assert.deepEqual(
    regex.asserts,
    ["assert.match(s,/a\\)b/)"],
    "a paren inside a regex is not code",
  );
});

test("a deleted test file is a violation", () => {
  assert.deepEqual(kinds(integrityViolations("t.gd", snapshotText(GD, "t.gd"), null)), ["deleted"]);
});

test("a removed test function is a violation (its assertion goes with it)", () => {
  const cut = GD.split("func test_heal_caps_at_max")[0];
  assert.deepEqual(kinds(audit("t.gd", GD, cut)), ["assert-removed", "test-removed"]);
});

test("a LOOSENED assertion is a violation", () => {
  const loose = GD.replace("assert_eq(p.hp, 0)", "assert_true(p.hp <= 10)");
  const vs = audit("t.gd", GD, loose);
  assert.deepEqual(kinds(vs), ["assert-removed"]);
  assert.match(vs[0].detail, /assert_eq\(p\.hp,0\)/);
});

test("pending() / .skip / { skip: true } added is a violation", () => {
  const pend = GD.replace(
    "\tvar p := Player.new()\n\tp.damage",
    "\tpending()\n\tvar p := Player.new()\n\tp.damage",
  );
  assert.deepEqual(kinds(audit("t.gd", GD, pend)), ["skip-added"]);
  const skipped = JS.replace('test("streak', 'test.skip("streak');
  assert.ok(kinds(audit("t.mjs", JS, skipped)).includes("skip-added"));
  const opt = JS.replace('day", () =>', 'day", { skip: true }, () =>');
  assert.deepEqual(kinds(audit("t.mjs", JS, opt)), ["skip-added"]);
});

test("an assertion commented out is a violation", () => {
  const commented = GD.replace("\tassert_eq(p.hp, 0)", "\t# assert_eq(p.hp, 0)");
  assert.deepEqual(kinds(audit("t.gd", GD, commented)), ["assert-removed"]);
});

test("CONSERVATIVE: unparseable or unsupported files are flagged, never passed", () => {
  const broken = `${JS}const s = "unterminated\n`;
  assert.deepEqual(kinds(audit("t.mjs", JS, broken)), ["unparseable"]);
  assert.match(hollowReason(snapshotText("def test_x():\n    assert 1\n", "t.py")), /unsupported/);
  assert.match(
    hollowReason(snapshotText('test("x", () => { assert.ok(\n', "t.mjs")),
    /unparseable/,
  );
  assert.deepEqual(
    kinds(integrityViolations("t.gd", { tests: ["test_a"], asserts: ["x"], skips: 0 }, GD)),
    ["stale-snapshot"],
    "a pre-syntax-aware snapshot is re-recorded, never trusted",
  );
});

test("hollow files are named: no test function, no assertion", () => {
  assert.match(hollowReason(snapshotText("extends GutTest\n", "t.gd")), /no test function/);
  assert.match(
    hollowReason(snapshotText("func test_x() -> void:\n\tpass\n", "t.gd")),
    /no assertion/,
  );
  assert.equal(hollowReason(snapshotText(GD, "t.gd")), null);
});
