// HTTP byte-range parsing and the bounded slice read behind the clip kind. parseRange is the whole
// of the 206/416 decision, pinned here to the boundary — one byte on either side of `start >= size`
// flips 206 to 416, so those two cases are the mutation check the brief asks for.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { parseRange, readSlice } from "./sprite-studio-media-range.mjs";

test("a byte range resolves to an inclusive, in-bounds [start,end] pair", () => {
  assert.deepEqual(parseRange("bytes=0-99", 500), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=100-199", 500), { start: 100, end: 199 });
  // Open-ended start runs to the last byte.
  assert.deepEqual(parseRange("bytes=100-", 500), { start: 100, end: 499 });
  // A suffix names the last N bytes.
  assert.deepEqual(parseRange("bytes=-100", 500), { start: 400, end: 499 });
  // An end past EOF clamps to the last byte — still satisfiable, never 416.
  assert.deepEqual(parseRange("bytes=0-100000", 500), { start: 0, end: 499 });
  // A suffix larger than the file is the whole file.
  assert.deepEqual(parseRange("bytes=-100000", 500), { start: 0, end: 499 });
  // Whitespace around the header value is tolerated.
  assert.deepEqual(parseRange("  bytes=0-99  ", 500), { start: 0, end: 99 });
});

test("the last servable byte is 206 and one past it is 416 (the boundary the seek depends on)", () => {
  const size = 500;
  assert.deepEqual(parseRange(`bytes=${size - 1}-`, size), { start: 499, end: 499 });
  assert.deepEqual(parseRange(`bytes=${size}-`, size), { unsatisfiable: true });
  assert.deepEqual(parseRange(`bytes=${size}-${size + 10}`, size), { unsatisfiable: true });
  // A zero-length suffix is unsatisfiable; so is any range against an empty file.
  assert.deepEqual(parseRange("bytes=-0", size), { unsatisfiable: true });
  assert.deepEqual(parseRange("bytes=0-", 0), { unsatisfiable: true });
});

test("an absent or malformed range yields null — the caller sends the whole 200", () => {
  for (const bad of [
    undefined,
    null,
    7,
    "",
    "bytes=",
    "bytes=-",
    "items=0-1",
    "bytes=abc",
    "bytes=1.5-2",
    "bytes=50-10", // backwards: ignored, not 416
    "bytes=0-99, 200-299", // multi-range: unsupported, fall back to full
  ])
    assert.equal(parseRange(bad, 500), null, String(bad));
});

test("readSlice returns exactly the requested bytes and nothing either side", async () => {
  const dir = makeTempDir("ss-range-read-");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "clip.bin");
  const whole = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  writeFileSync(file, whole);
  assert.deepEqual([...(await readSlice(file, 0, 99))], [...whole.subarray(0, 100)]);
  assert.deepEqual([...(await readSlice(file, 10, 10))], [10]);
  assert.deepEqual([...(await readSlice(file, 200, 255))], [...whole.subarray(200, 256)]);
});
