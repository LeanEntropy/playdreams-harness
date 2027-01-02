import assert from "node:assert/strict";
import { test } from "node:test";
import { DIFF_CELL_CAP, hunks, mapUnchangedLines, overCap } from "./line-diff.mjs";

// mapUnchangedLines(before, after)[j] is the before-index of after-line j when that line is
// unchanged, else -1 (changed or new).
const map = (a, b) => mapUnchangedLines(a, b);

test("identical files map every line to itself", () => {
  assert.deepEqual(map(["a", "b", "c"], ["a", "b", "c"]), [0, 1, 2]);
});

test("an inserted line is changed; the rest map across the shift", () => {
  assert.deepEqual(map(["a", "b", "c"], ["a", "x", "b", "c"]), [0, -1, 1, 2]);
});

test("a deleted line shifts later lines back", () => {
  assert.deepEqual(map(["a", "b", "c", "d"], ["a", "c", "d"]), [0, 2, 3]);
});

test("a line moved across several lines is changed at its new place", () => {
  const before = ["func a():", "\tOS.execute(x)", "\tpass", "func b():", "\tpass"];
  const after = ["func a():", "\tpass", "func b():", "\tOS.execute(x)", "\tpass"];
  const m = map(before, after);
  assert.equal(m[3], -1, "the moved line must not map to its old position");
  assert.deepEqual(m, [0, 2, 3, -1, 4]);
});

test("a duplicated line: the copy is changed, the original maps", () => {
  const m = map(["a", "L", "b"], ["a", "L", "L", "b"]);
  assert.equal(m.filter((x) => x === -1).length, 1);
  assert.deepEqual(
    m.filter((x) => x !== -1),
    [0, 1, 2],
  );
});

test("an edited line is changed", () => {
  assert.deepEqual(map(["a", "b", "c"], ["a", "b2", "c"]), [0, -1, 2]);
});

test("empty sides", () => {
  assert.deepEqual(map([], ["a"]), [-1]);
  assert.deepEqual(map(["a"], []), []);
  assert.deepEqual(map([], []), []);
});

test("over the cell cap the whole middle counts as changed, prefix and suffix still map", () => {
  const n = Math.ceil(Math.sqrt(DIFF_CELL_CAP)) + 1;
  const mid = (tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`);
  const before = ["head", ...mid("a"), "tail"];
  const after = ["head", ...mid("b"), "tail"];
  after[1 + Math.floor(n / 2)] = before[1 + Math.floor(n / 2)]; // a shared line in the middle
  const m = map(before, after);
  assert.equal(m[0], 0);
  assert.equal(m[m.length - 1], before.length - 1);
  assert.ok(
    m.slice(1, -1).every((x) => x === -1),
    "the capped middle is all changed",
  );
});

// hunks(before, after): positions are in `before`; before[baseStart..baseEnd) becomes `add`.
test("hunks: identical input has none", () => {
  assert.deepEqual(hunks(["a", "b"], ["a", "b"]), []);
});

test("hunks: an insertion, a deletion and an edit each become one hunk", () => {
  assert.deepEqual(hunks(["a", "c"], ["a", "b", "c"]), [
    { baseStart: 1, baseEnd: 1, del: [], add: ["b"] },
  ]);
  assert.deepEqual(hunks(["a", "b", "c"], ["a", "c"]), [
    { baseStart: 1, baseEnd: 2, del: ["b"], add: [] },
  ]);
  assert.deepEqual(hunks(["a", "b", "c", "d", "e"], ["x", "b", "c", "D", "e"]), [
    { baseStart: 0, baseEnd: 1, del: ["a"], add: ["x"] },
    { baseStart: 3, baseEnd: 4, del: ["d"], add: ["D"] },
  ]);
});

test("hunks: changes at the file edges", () => {
  assert.deepEqual(hunks(["a"], ["a", "z"]), [{ baseStart: 1, baseEnd: 1, del: [], add: ["z"] }]);
  assert.deepEqual(hunks([], ["a"]), [{ baseStart: 0, baseEnd: 0, del: [], add: ["a"] }]);
  assert.deepEqual(hunks(["a"], []), [{ baseStart: 0, baseEnd: 1, del: ["a"], add: [] }]);
});

test("hunks: over the cell cap returns null, and overCap says so", () => {
  const n = Math.ceil(Math.sqrt(DIFF_CELL_CAP)) + 1;
  const before = Array.from({ length: n }, (_, i) => `a${i}`);
  const after = Array.from({ length: n }, (_, i) => `b${i}`);
  assert.equal(overCap(before, after), true);
  assert.equal(hunks(before, after), null);
  assert.equal(overCap(["a"], ["b"]), false);
});
