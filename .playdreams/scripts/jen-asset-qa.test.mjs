import assert from "node:assert/strict";
import { test } from "node:test";
import { qaFiles } from "./jen-asset-qa.mjs";
import { encodePng } from "./png-codec.mjs";

// Two 16x16 cells side by side: a clean square, and the same square with a hole.
function sheet() {
  const w = 32;
  const h = 16;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 3; y < 13; y++)
    for (let x = 3; x < 13; x++)
      for (const ox of [0, 16]) {
        const hole = ox === 16 && x >= 6 && x < 10 && y >= 6 && y < 10;
        if (!hole) data.set([180, 60, 60, 255], (y * w + x + ox) * 4);
      }
  return encodePng({ width: w, height: h, data });
}

test("a sheet is graded by its worst cell, and the cell is named", () => {
  const { units, v } = qaFiles([{ path: "s.png", buf: sheet() }], { grid: { cols: 2, rows: 1 } });
  assert.equal(units.length, 2);
  assert.equal(v.status, "fail");
  assert.equal(v.checked, 2);
  assert.match(v.reason, /s\.png#0,1/);
  assert.doesNotMatch(v.reason, /s\.png#0,0/);
});

test("every alpha unit carries its painted-shadow census, so callers can anchor on the core", () => {
  const { units } = qaFiles([{ path: "s.png", buf: sheet() }], { grid: { cols: 2, rows: 1 } });
  assert.equal(units[0].shadow.status, "clean");
  assert.equal(units[0].shadow.advisory, true, "the census never claims to be a gate");
  assert.deepEqual(units[0].shadow.boxWithoutBand, { minX: 3, minY: 3, maxX: 12, maxY: 12 });
});

test("an unreadable or inkless glyph master is unverifiable, never a pass", () => {
  const files = [{ path: "s.png", buf: sheet() }];
  assert.equal(
    qaFiles(files, { master: { path: "m.png", buf: Buffer.from("nope") } }).v.status,
    "unverifiable",
  );
  const blank = encodePng({ width: 4, height: 4, data: Buffer.alloc(64) });
  assert.equal(qaFiles(files, { master: { path: "m.png", buf: blank } }).v.status, "unverifiable");
  assert.equal(qaFiles(files, { master: { path: "m.png", buf: null } }).v.status, "unverifiable");
});

test("a file that is not a PNG fails as its own unit", () => {
  const { v } = qaFiles([{ path: "x.png", buf: Buffer.from("nope") }], {});
  assert.equal(v.status, "fail");
  assert.match(v.reason, /x\.png/);
});

test("expect alpha on an RGB PNG fails: no alpha channel", () => {
  const rgb = encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]), colorType: 2 });
  const { v } = qaFiles([{ path: "rgb.png", buf: rgb }], {});
  assert.match(v.reason, /no alpha channel/);
});

test("a soft-alpha glow passes, but its shadow census is advisory-unverifiable and said so", () => {
  const [w, h] = [16, 16];
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if ((x - 7.5) ** 2 + (y - 7.5) ** 2 <= 36) data.set([255, 220, 120, 120], (y * w + x) * 4);
  const { units, v } = qaFiles([
    { path: "glow.png", buf: encodePng({ width: w, height: h, data }) },
  ]);
  assert.equal(v.status, "pass", "a legit FX sprite is not made un-passable");
  assert.equal(units[0].shadow.status, "unverifiable");
  assert.equal(units[0].shadow.advisory, true);
  assert.match(v.detail, /shadow census \(advisory\) unverifiable on 1 unit/);
});
