import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAlignment, planAlignment, widestRun } from "./jen-frames-align.mjs";

// A 32x32 frame: an 8-wide, 10-tall body whose left edge is x and bottom is y, plus an optional
// 1px-tall, 6-wide "projectile" to the right.
function body(x, y, projectile = false) {
  const data = Buffer.alloc(32 * 32 * 4);
  for (let yy = y - 9; yy <= y; yy++)
    for (let xx = x; xx < x + 8; xx++) data[(yy * 32 + xx) * 4 + 3] = 255;
  if (projectile)
    for (let xx = x + 12; xx < x + 18 && xx < 32; xx++) data[((y - 5) * 32 + xx) * 4 + 3] = 255;
  return { width: 32, height: 32, data };
}

test("the widest run skips a thin projectile", () => {
  const occ = new Int32Array([0, 5, 5, 5, 0, 1, 1, 0]);
  assert.deepEqual(widestRun(occ, 2), { start: 1, end: 3, center: 2 });
  assert.equal(widestRun(new Int32Array(4), 1), null);
});

test("two drifting rows land on one baseline and one centre", () => {
  const frames = [body(4, 20), body(6, 20, true), body(10, 26), body(12, 26)];
  const { shifts, report } = planAlignment(frames, {
    rows: [
      [0, 1],
      [2, 3],
    ],
  });
  assert.equal(shifts[0].dy, shifts[1].dy, "one dy per row");
  assert.ok(report.baselineSpreadBefore >= 6);
  assert.equal(report.baselineSpreadAfter, 0);
  assert.ok(report.centerSpreadAfter <= 1);
  const out = applyAlignment(frames, shifts);
  assert.equal(new Set(out.map((f) => `${f.width}x${f.height}`)).size, 1);
  assert.ok(out[0].width >= 32 && out[0].height >= 32);
});

test("an airborne row keeps its height by borrowing its neighbour's shift", () => {
  const frames = [body(8, 26), body(8, 26), body(8, 12), body(8, 12)];
  const { shifts } = planAlignment(frames, {
    rows: [
      [0, 1],
      [2, 3],
    ],
    airborneRows: [1],
  });
  assert.equal(shifts[2].dy, shifts[0].dy);
});

test("an empty frame is reported, not crashed on, and not shifted", () => {
  const blank = { width: 32, height: 32, data: Buffer.alloc(32 * 32 * 4) };
  const { shifts, empty } = planAlignment([body(4, 20), blank], { rows: [[0, 1]] });
  assert.deepEqual(empty, [1]);
  assert.deepEqual(shifts[1], { dx: 0, dy: 0 });
});
