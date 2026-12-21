import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { blenderPreflight } from "./blender-bin.mjs";
import { buildSheet, main, unionBox } from "./blender-sprites.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

function frame(w, h, pixels) {
  const data = Buffer.alloc(w * h * 4);
  for (const [x, y] of pixels) data[(y * w + x) * 4 + 3] = 255;
  return { width: w, height: h, data };
}
const meta = {
  view: "iso8",
  frames: [{ azimuth: 0 }, { azimuth: 45 }],
  elevation: 30,
  orthoScale: 2,
  pxPerUnit: 8,
};

test("one union crop keeps every direction the same size and registered", () => {
  const a = frame(16, 16, [
    [4, 4],
    [5, 8],
  ]);
  const b = frame(16, 16, [[10, 6]]);
  assert.deepEqual(unionBox([a, b]), { minX: 4, minY: 4, maxX: 10, maxY: 8 });
  const r = buildSheet([a, b], meta, "hero", 1);
  assert.equal(r.ok, true);
  assert.equal(r.cells[0].width, r.cells[1].width);
  assert.equal(r.cells[0].width, 9);
  assert.equal(r.contract.source, "blender-sprites");
  assert.deepEqual(r.contract.directions, [0, 45]);
  assert.equal(r.contract.pxPerUnit, 8);
});

test("a direction that rendered empty fails: the model is out of frame", () => {
  const r = buildSheet([frame(8, 8, [[1, 1]]), frame(8, 8, [])], meta, "hero", 0);
  assert.equal(r.ok, false);
  assert.match(r.reason, /direction\(s\) 1 rendered empty/);
});

test("a written sheet is registered as one rendered record, cost basis free", () => {
  const root = makeTempDir("pd-sprites-reg-");
  const tmp = join(root, "raw");
  mkdirSync(tmp);
  const shots = [frame(8, 8, [[2, 2]]), frame(8, 8, [[5, 5]])].map((f, i) => {
    const path = join(tmp, `d${i}.png`);
    writeFileSync(path, encodePng(f));
    return { path, azimuth: i * 45 };
  });
  const result = { ...meta, frames: shots };
  const code = main(["--model", "hero.glb", "--out", join(root, "art", "hero")], {
    root,
    preflight: () => ({ ok: true, bin: "blender-stub" }),
    run: () => ({ ok: true, result }),
  });
  assert.equal(code, 0);
  const recs = [...loadIndex(root).records.values()];
  assert.equal(recs.length, 1);
  const [rec] = recs;
  assert.equal(rec.origin, "rendered");
  assert.equal(rec.file.path, "art/hero/hero.png");
  assert.equal(rec.generator.tool, "blender-sprites");
  assert.equal(rec.generator.op, "render");
  assert.equal(rec.cost.basis, "free");
  assert.equal(rec.cost.estUsd, 0);
  assert.equal(rec.generator.params.view, "iso8");
  assert.equal(rec.generator.params.elevation, 30);
  assert.equal(rec.generator.params.orthoScale, 2);
});

const pre = blenderPreflight();
test("real Blender: a cube renders 8 iso directions into one sheet", {
  skip: !pre.ok && "Blender not installed",
}, () => {
  const dir = makeTempDir("pd-sprites-test-");
  try {
    const obj = join(dir, "cube.obj");
    const v = [
      [-1, -1, -1],
      [1, -1, -1],
      [1, 1, -1],
      [-1, 1, -1],
      [-1, -1, 1],
      [1, -1, 1],
      [1, 1, 1],
      [-1, 1, 1],
    ];
    const f = [
      [1, 2, 3, 4],
      [5, 8, 7, 6],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 8, 4],
      [4, 8, 5, 1],
    ];
    writeFileSync(
      obj,
      `${v.map((p) => `v ${p.join(" ")}`).join("\n")}\n${f.map((q) => `f ${q.join(" ")}`).join("\n")}\n`,
    );
    const out = join(dir, "out");
    const code = main([
      "--model",
      obj,
      "--out",
      out,
      "--name",
      "cube",
      "--size",
      "64",
      "--render",
      "workbench",
    ]);
    assert.equal(code, 0);
    const sheet = JSON.parse(readFileSync(join(out, "cube.sheet.json"), "utf8"));
    assert.equal(sheet.frameCount, 8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
