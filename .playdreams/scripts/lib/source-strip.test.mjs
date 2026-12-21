import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSourceAbsent,
  sourceAbsentVerdict,
  stripGdStringsAndComments,
  stripJsStringsAndComments,
} from "./source-strip.mjs";

test("GD stripper blanks comments and string literals, preserving line numbers", () => {
  const code = [
    "extends Node",
    "# do NOT use Shader.code here",
    'var s = "Shader.code"',
    "var n = 1",
  ].join("\n");
  const out = stripGdStringsAndComments(code);
  assert.equal(out.split("\n").length, 4); // line count preserved
  assert.doesNotMatch(out, /Shader\.code/); // both the comment and the string hit are gone
  assert.match(out, /var n = 1/); // real code survives
});

test("GD stripper handles triple-quoted blocks", () => {
  const code = ['var doc = """', "Shader.code inside a docstring", '"""', "var real = 2"].join(
    "\n",
  );
  const out = stripGdStringsAndComments(code);
  assert.doesNotMatch(out, /Shader\.code/);
  assert.match(out, /var real = 2/);
});

test("JS stripper blanks // /* */ and template literals", () => {
  const code = [
    "const a = 1; // OS.execute mention",
    "/* OS.execute block */",
    "const b = `OS.execute`;",
  ].join("\n");
  const out = stripJsStringsAndComments(code);
  assert.doesNotMatch(out, /OS\.execute/);
  assert.match(out, /const a = 1;/);
});

test("sourceAbsentVerdict: a hit ONLY in a comment reads as absent after stripping", () => {
  const code = "extends Node\n# never call OS.execute\nvar x = 1\n";
  const v = sourceAbsentVerdict(code, "OS.execute", { lang: "gd" });
  assert.equal(v.absent, true);
});

test("sourceAbsentVerdict: a real code hit is reported with its line", () => {
  const code = "extends Node\nvar x = 1\nOS.execute('ls', [])\n";
  const v = sourceAbsentVerdict(code, "OS.execute", { lang: "gd" });
  assert.equal(v.absent, false);
  assert.equal(v.matchLine, 3);
});

test("assertSourceAbsent passes on a comment-only hit and throws on a real one", () => {
  assert.doesNotThrow(() =>
    assertSourceAbsent("# forbids OS.execute\nvar x = 1\n", "OS.execute", { lang: "gd" }),
  );
  assert.throws(
    () => assertSourceAbsent("OS.execute('x', [])\n", "OS.execute", { lang: "gd" }),
    /expected it to be ABSENT/,
  );
});

test("assertSourceAbsent rejects a broken pattern via the positive control", () => {
  assert.throws(
    () =>
      assertSourceAbsent("var x = 1\n", "OS.exceute", {
        lang: "gd",
        positiveControl: "OS.execute('a', [])",
      }),
    /positive control did not match/,
  );
  // a live pattern + a matching control asserts absence cleanly
  assert.doesNotThrow(() =>
    assertSourceAbsent("var x = 1\n", "OS.execute", {
      lang: "gd",
      positiveControl: "OS.execute('a', [])",
    }),
  );
});
