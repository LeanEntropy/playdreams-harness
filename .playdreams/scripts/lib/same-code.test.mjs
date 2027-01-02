import assert from "node:assert/strict";
import { test } from "node:test";
import { containsTheirs } from "./merge-subsumed.mjs";
import { sameCode } from "./same-code.mjs";

test("another layout of the same code is the same", () => {
  assert.ok(sameCode("if (a) {\n    go( );\n}\n\n", "if (a) {\n  go( );\n}\n", "x.mjs"));
  assert.ok(sameCode('  say("A  B");\r\n', 'say("A  B");\n', "x.mjs"));
  assert.ok(sameCode('{"a": 1}', '{\n  "a": 1\n}\n', "x.json"));
});

test("spaces inside a text, a template or a file where indentation counts are content", () => {
  assert.ok(!sameCode('say("A  B");', 'say("A B");', "x.mjs"));
  assert.ok(!sameCode("t = `a\n  b\n`;", "t = `a\nb\n`;", "x.mjs"));
  assert.ok(!sameCode("t = `a\n\nb\n`;", "t = `a\nb\n`;", "x.mjs"));
  assert.ok(!sameCode("const q = '`';\n go();", "const q = '`';\ngo();", "x.mjs"), "unclear: no");
  assert.ok(!sameCode("- a\n  - b", "- a\n- b", "x.md"));
  assert.ok(!sameCode('{"a": "x  y"}', '{"a": "x y"}', "x.json"));
});

test("a line upstream deleted that the project moved elsewhere is not already merged", () => {
  const f = (...l) => `${l.join("\n")}\n`;
  const base = f("start();", "risky();", "middle();", "other();", "end();");
  const theirs = f("start();", "middle();", "other();", "end();");
  const moved = f("start();", "middle();", "other();", "risky();", "extra();", "end();");
  assert.equal(containsTheirs({ ours: moved, base, theirs }).ok, false);
  const gone = f("start();", "middle();", "other();", "extra();", "end();");
  assert.equal(containsTheirs({ ours: gone, base, theirs }).ok, true);
});

test("a deleted line that upstream still has somewhere else does not count as moved", () => {
  const f = (...l) => `${l.join("\n")}\n`;
  const base = f("a();", "log();", "b();", "log();", "c();");
  const theirs = f("a();", "b();", "log();", "c();");
  const ours = f("a();", "b();", "log();", "c();", "mine();");
  assert.equal(containsTheirs({ ours, base, theirs }).ok, true);
});
