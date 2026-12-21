import assert from "node:assert/strict";
import { test } from "node:test";
import { contentMargin } from "./ui-style-normalise.mjs";

test("a scalar is the same margin on all four sides", () => {
  assert.deepEqual(contentMargin(12), { left: 12, top: 12, right: 12, bottom: 12 });
  assert.deepEqual(contentMargin(0), { left: 0, top: 0, right: 0, bottom: 0 }, "0 is a VALUE");
  assert.deepEqual(contentMargin("8"), { left: 8, top: 8, right: 8, bottom: 8 });
});

test("an array is [l, t, r, b] — Godot's order, which is what the spec files write", () => {
  assert.deepEqual(contentMargin([1, 2, 3, 4]), { left: 1, top: 2, right: 3, bottom: 4 });
});

test("a short array fills from the first value rather than emitting NaN", () => {
  assert.deepEqual(contentMargin([5]), { left: 5, top: 5, right: 5, bottom: 5 });
  assert.deepEqual(contentMargin([5, 6]), { left: 5, top: 6, right: 5, bottom: 5 });
});

test("a per-side object is taken as written, missing sides default to 0", () => {
  assert.deepEqual(contentMargin({ left: 4, right: 4 }), {
    left: 4,
    top: 0,
    right: 4,
    bottom: 0,
  });
});

test("unset or uninterpretable is null — the ONLY case an emitter may skip", () => {
  for (const v of [null, undefined, {}, [], "wide", true, [Number.NaN]])
    assert.equal(contentMargin(v), null, `expected null for ${JSON.stringify(v)}`);
});
