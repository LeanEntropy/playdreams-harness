import assert from "node:assert/strict";
import { test } from "node:test";
import { hasNonEmptyAssertion, testBlocks, vacuityVerdict } from "./vacuity-lint.mjs";

// Fixtures are BUILT from string arrays, never written as a template literal: a literal `test(` at
// the start of a line inside this file is indistinguishable from a real test to the very scanner
// under test, and would make this file report itself.
const fixture = (...lines) => ["", ...lines].join("\n");

const vacuous = fixture(
  'test("every skill declares a name", () => {',
  '  const files = readdirSync(SKILLS_DIR).filter((f) => f.endsWith(".md"));',
  "  for (const f of files) {",
  '    assert.match(readFileSync(f, "utf8"), /^name:/m);',
  "  }",
  "});",
);

const guarded = fixture(
  'test("every skill declares a name", () => {',
  '  const files = readdirSync(SKILLS_DIR).filter((f) => f.endsWith(".md"));',
  '  assert.ok(files.length > 0, "discovery found no skills");',
  "  for (const f of files) {",
  '    assert.match(readFileSync(f, "utf8"), /^name:/m);',
  "  }",
  "});",
);

test("vacuityVerdict flags a discovery-based check with no non-emptiness assertion", () => {
  const v = vacuityVerdict([{ path: "a.test.mjs", content: vacuous }]);
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "vacuous-discovery");
  assert.equal(v.violations[0].line, 2);
  assert.match(v.violations[0].message, /non-empty/);
});

test("vacuityVerdict passes the two-assertion shape", () => {
  const v = vacuityVerdict([{ path: "a.test.mjs", content: guarded }]);
  assert.equal(v.ok, true);
  assert.equal(v.violations.length, 0);
});

test("vacuityVerdict ignores tests whose subject is not discovered", () => {
  const content = fixture(
    'test("adds", () => {',
    "  const xs = [1, 2, 3];",
    "  for (const x of xs) assert.ok(x > 0);",
    "});",
  );
  assert.equal(vacuityVerdict([{ path: "a.test.mjs", content }]).ok, true);
});

test("vacuityVerdict catches the .every() form and the git ls-files source", () => {
  const content = fixture(
    'test("all tracked art is registered", () => {',
    '  const tracked = execFileSync("git", ["ls-files", "art"], { encoding: "utf8" }).split("\\n");',
    "  assert.ok(tracked.every((p) => registry.has(p)));",
    "});",
  );
  const v = vacuityVerdict([{ path: "a.test.mjs", content }]);
  assert.equal(v.ok, false);
  assert.equal(v.violations.length, 1);
});

test("hasNonEmptyAssertion accepts the common non-emptiness spellings", () => {
  for (const body of [
    "assert.ok(files.length);",
    "assert.ok(files.length > 0);",
    "assert.notEqual(files.length, 0);",
    "assert.equal(files.length, 3);",
    "assert(entries.size >= 1);",
  ]) {
    assert.ok(hasNonEmptyAssertion(body), body);
  }
  assert.equal(hasNonEmptyAssertion("assert.equal(files.length, 0);"), false);
});

test("testBlocks splits a file into per-test bodies with their start lines", () => {
  const content = [
    'test("a", () => {',
    "  one();",
    "});",
    'test("b", () => {',
    "  two();",
    "});",
  ].join("\n");
  const blocks = testBlocks(content);
  assert.deepEqual(
    blocks.map((b) => [b.name, b.line]),
    [
      ["a", 1],
      ["b", 4],
    ],
  );
  assert.match(blocks[0].body, /one\(\)/);
  assert.doesNotMatch(blocks[0].body, /two\(\)/);
});
