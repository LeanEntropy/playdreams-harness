import assert from "node:assert/strict";
import { test } from "node:test";
import { stripGdComments } from "./gdscript-comments.mjs";

test("a # in a string stays: double, single and triple quotes, escaped quotes", () => {
  for (const code of [
    'var c = "#ff0000"; go()',
    "var c = '#ff0000'; go()",
    'var c = """a\n# b "x" c"""; go()',
    "var c = '''a\n# b'''; go()",
    'var c = "a\\"#b"; go()',
    "var c = 'a\\'#b'; go()",
    'var c = "it\'s #1"; go()',
  ])
    assert.equal(stripGdComments(code), code);
});

test("a real comment goes, after a string too, and every line keeps its number", () => {
  assert.equal(
    stripGdComments('# a\nvar c = "#f00" # it\'s "red"\ngo() # x'),
    '\nvar c = "#f00" \ngo() ',
  );
  assert.equal(
    stripGdComments('var c = "open\ngo() # x\r\nend()'),
    'var c = "open\ngo() \r\nend()',
  );
});
