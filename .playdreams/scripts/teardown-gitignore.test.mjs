import assert from "node:assert/strict";
import { test } from "node:test";
import { BEGIN, END, ignorePattern, withIgnoredPaths } from "./teardown-gitignore.mjs";

test("patterns are anchored and literal", () => {
  assert.equal(ignorePattern("Game/art/a.png"), "/Game/art/a.png");
  assert.equal(ignorePattern("Game\\x[1]*.png"), "/Game/x\\[1\\]\\*.png");
});

test("the block is appended once, merged, sorted, and idempotent; other lines are untouched", () => {
  const first = withIgnoredPaths("node_modules/\n", ["b.png", "a.png"]);
  assert.equal(first, `node_modules/\n\n${BEGIN}\n/a.png\n/b.png\n${END}\n`);
  assert.equal(withIgnoredPaths(first, ["a.png"]), null);
  const merged = withIgnoredPaths(`${first}tail/\n`, ["c.png"]);
  assert.equal(merged, `node_modules/\n\n${BEGIN}\n/a.png\n/b.png\n/c.png\n${END}\ntail/\n`);
});

test("CRLF files keep CRLF; an absent .gitignore gets just the block", () => {
  const crlf = withIgnoredPaths("x/\r\n", ["a.png"]);
  assert.equal(crlf, `x/\r\n\r\n${BEGIN}\r\n/a.png\r\n${END}\r\n`);
  assert.equal(withIgnoredPaths("", ["a.png"]), `${BEGIN}\n/a.png\n${END}\n`);
});
