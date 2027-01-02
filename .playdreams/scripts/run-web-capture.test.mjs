import assert from "node:assert/strict";
import { test } from "node:test";
import { parseViewport } from "./run-web-capture.mjs";

test("parseViewport parses WxH", () => {
  assert.deepEqual(parseViewport("390x844"), { width: 390, height: 844 });
  assert.deepEqual(parseViewport("1920X1080"), { width: 1920, height: 1080 });
  assert.deepEqual(parseViewport("  800x600  "), { width: 800, height: 600 }, "trims whitespace");
});

test("parseViewport returns null for malformed input (caller falls back to default)", () => {
  assert.equal(parseViewport("banana"), null);
  assert.equal(parseViewport("390"), null);
  assert.equal(parseViewport("390x"), null);
  assert.equal(parseViewport("x844"), null);
  assert.equal(parseViewport(""), null);
  assert.equal(parseViewport(null), null);
  assert.equal(parseViewport(undefined), null);
});
