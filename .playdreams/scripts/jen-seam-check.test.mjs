import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkFile } from "./jen-seam-check.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const dir = makeTempDir("jen-seam-check-");
const N = 16;
const wave = (t) => Math.round(128 + 100 * Math.sin((2 * Math.PI * t) / N));

function fixture(name, px) {
  const data = Buffer.alloc(N * N * 4);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) data.set([...px(x, y), 255], (y * N + x) * 4);
  const path = join(dir, name);
  writeFileSync(path, encodePng({ width: N, height: N, data }));
  return path;
}

const seamless = fixture("seamless.png", (x, y) => [wave(x), wave(y), 90]);
const hardX = fixture("hard-x.png", (x) => [x * 16, 90, 90]);
const hardY = fixture("hard-y.png", (x, y) => [wave(x), y * 16, 90]);

test("a periodic pattern tiles in both directions", () => {
  const { pairs, v } = checkFile(seamless, "tile");
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 2);
  assert.ok(pairs.every((p) => p.edgeDelta < p.baseline));
});

test("a hard left/right seam fails and names the pair", () => {
  const { v } = checkFile(hardX, "tile");
  assert.equal(v.status, "fail");
  assert.match(v.reason, /left\/right/);
  assert.doesNotMatch(v.reason, /top\/bottom/);
});

test("wrap mode checks left/right only: a top/bottom seam is the poles", () => {
  assert.equal(checkFile(hardY, "tile").v.status, "fail");
  const { pairs, v } = checkFile(hardY, "wrap");
  assert.equal(v.status, "pass");
  assert.deepEqual(
    pairs.map((p) => p.pair),
    ["left/right"],
  );
});

test("unreadable input is unverifiable, never a pass", () => {
  const junk = join(dir, "junk.png");
  writeFileSync(junk, "not a png");
  assert.equal(checkFile(junk, "tile").v.status, "unverifiable");
});
