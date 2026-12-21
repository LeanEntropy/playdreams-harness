import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blenderPreflight } from "./blender-bin.mjs";
import { ENGINE_FORMAT, main, propVerdict } from "./blender-prop.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const clean = {
  object: "Crate",
  tris: 12,
  ngons: 0,
  nonManifoldEdges: 0,
  boundaryEdges: 0,
  looseVerts: 0,
  looseEdges: 0,
  zeroAreaFaces: 0,
};

test("a clean prop under budget passes; boundary edges alone do not fail", () => {
  assert.equal(propVerdict([clean], { triBudget: 100 }).status, "pass");
  assert.equal(propVerdict([{ ...clean, boundaryEdges: 4 }]).status, "pass");
});

test("n-gons, non-manifold edges, loose geometry and the budget each fail by name", () => {
  const v = propVerdict([{ ...clean, ngons: 2, nonManifoldEdges: 1, looseVerts: 3 }], {
    triBudget: 10,
  });
  assert.equal(v.status, "fail");
  for (const s of ["2 n-gon", "1 non-manifold", "3 loose vert", "12 triangles over the 10 budget"])
    assert.ok(v.reason.includes(s), `${s} missing from: ${v.reason}`);
});

test("no meshes is unverifiable, never a pass", () => {
  assert.equal(propVerdict([]).status, "unverifiable");
});

test("each engine has an export format", () => {
  assert.deepEqual(ENGINE_FORMAT, { godot: "glb", web: "glb", unity: "fbx" });
});

test("a bad budget, engine or extension fails before Blender is looked for", () => {
  const base = ["--model", "x.obj", "--engine", "godot", "--out", "x.glb"];
  assert.equal(main([...base, "--tri-budget", "abc"]), 1);
  assert.equal(main(["--model", "x.obj", "--engine", "unreal", "--out", "x.glb"]), 1);
  assert.equal(main(["--model", "x.obj", "--engine", "unity", "--out", "x.glb"]), 1);
});

const pre = blenderPreflight();
test("real Blender: a cube audits clean and exports a GLB", {
  skip: !pre.ok && "Blender not installed",
}, () => {
  const dir = makeTempDir("pd-prop-test-");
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
    const out = join(dir, "cube.glb");
    assert.equal(
      main(["--model", obj, "--engine", "godot", "--out", out, "--tri-budget", "12"]),
      0,
    );
    assert.ok(existsSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an exported prop is recorded as rendered by Blender, naming its in-project source", async () => {
  const { recordProp } = await import("./blender-prop.mjs");
  const { loadIndex } = await import("./art-registry.mjs");
  const { triangleGlb } = await import("./lib/glb-testkit.mjs");
  const { mkdirSync } = await import("node:fs");
  const root = makeTempDir("prop-rec-");
  mkdirSync(join(root, "art"), { recursive: true });
  writeFileSync(join(root, "art", "crate.glb"), triangleGlb());
  const r = recordProp(root, {
    out: join(root, "art", "crate.glb"),
    model: join(root, "src", "crate.blend"),
    engine: "godot",
    format: "glb",
    tris: 12,
  });
  assert.ok(r.artId, r.error);
  const rec = loadIndex(root).records.get(r.artId);
  assert.equal(rec.origin, "rendered");
  assert.equal(rec.file.kind, "model");
  assert.equal(rec.generator.provider, "blender");
  assert.equal(rec.generator.params.input, "src/crate.blend");
  const outside = recordProp(root, {
    out: join(root, "art", "crate.glb"),
    model: join(makeTempDir("elsewhere-"), "c.blend"),
    engine: "godot",
    format: "glb",
    tris: 1,
  });
  assert.equal(loadIndex(root).records.get(outside.artId).generator.params.input, null);
  assert.equal(recordProp(null, {}).artId, null);
});
