import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  compareRgba,
  godotShotSidecar,
  loadGodotShots,
  resolveShot,
  SHOT_DEFAULT_FPS,
  SHOT_DEFAULT_SIM_MS,
  shotHash,
  validateShotRegistry,
} from "./godot-shots.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const hero = {
  id: "hero",
  scene: "res://scenes/main.tscn",
  camera: { node: "View/Camera" },
  viewport: { width: 1280, height: 720 },
  simTimeMs: 2000,
  fps: 60,
  seed: 1,
  input: "frozen",
  doc: "the follow cam",
};
const reg = (...shots) => ({ version: 1, shots });
const errorsOf = (...shots) => validateShotRegistry(reg(...shots)).errors.join("\n");

test("a full Godot shot validates", () => {
  const r = validateShotRegistry(reg(hero));
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.shots[0].id, "hero");
});

test("unknown keys fail closed at every level (a misspelling never silently drops)", () => {
  assert.match(errorsOf({ ...hero, simTime: 1 }), /unknown key "simTime"/);
  assert.match(
    errorsOf({ ...hero, camera: { node: "A", angle: 3 } }),
    /unknown camera key "angle"/,
  );
  assert.match(validateShotRegistry({ shots: [], extra: 1 }).errors[0], /unknown top-level key/);
  assert.match(errorsOf({ ...hero, viewport: { width: 1, height: 1, dpr: 2 } }), /exactly/);
});

test("scene is required and must be a res:// scene", () => {
  const { scene, ...noScene } = hero;
  assert.match(errorsOf(noScene), /scene is required/);
  assert.match(errorsOf({ ...hero, scene: "scenes/main.tscn" }), /scene is required/);
  assert.equal(validateShotRegistry(reg({ id: "a", scene: "res://a.scn" })).ok, true, scene);
});

test("camera: node is exclusive; pos picks 2D or 3D and the matching extras", () => {
  assert.match(errorsOf({ ...hero, camera: { node: "C", fov: 50 } }), /exclusive/);
  assert.match(errorsOf({ ...hero, camera: { node: "/root/C" } }), /relative/);
  assert.match(errorsOf({ ...hero, camera: {} }), /needs `node` or `pos`/);
  const ok3 = { ...hero, camera: { pos: [0, 10, 10], look: [0, 0, 0], fov: 50 } };
  const ok2 = { ...hero, camera: { pos: [320, 180], zoom: 2 } };
  assert.equal(validateShotRegistry(reg(ok3)).ok, true);
  assert.equal(validateShotRegistry(reg(ok2)).ok, true);
  assert.match(errorsOf({ ...hero, camera: { pos: [0, 1, 2], zoom: 2 } }), /2D only/);
  assert.match(errorsOf({ ...hero, camera: { pos: [0, 1], fov: 50 } }), /3D only/);
  assert.match(errorsOf({ ...hero, camera: { pos: [0, 1, 2], fov: 200 } }), /fov/);
  assert.match(errorsOf({ ...hero, camera: { pos: [0] } }), /2 \(Camera2D\) or 3/);
});

test("timing, seed, input and apply are type-checked", () => {
  assert.match(errorsOf({ ...hero, simTimeMs: -1 }), /simTimeMs/);
  assert.match(errorsOf({ ...hero, fps: 0 }), /fps/);
  assert.match(errorsOf({ ...hero, fps: 30.5 }), /fps/);
  assert.match(errorsOf({ ...hero, seed: -3 }), /seed/);
  assert.match(errorsOf({ ...hero, input: "live" }), /frozen/);
  assert.match(errorsOf({ ...hero, apply: "setupHero" }), /res:\/\/ \.gd/);
  assert.equal(
    validateShotRegistry(reg({ ...hero, apply: "res://tests/visual/hero.gd" })).ok,
    true,
  );
});

test("duplicate ids, bad ids and versions are errors", () => {
  assert.match(errorsOf(hero, hero), /duplicate shot id "hero"/);
  assert.match(errorsOf({ ...hero, id: "Hero shot" }), /must match/);
  assert.match(validateShotRegistry({ version: 2, shots: [] }).errors[0], /version 2/);
  assert.equal(validateShotRegistry([]).ok, false);
});

test("loadGodotShots reads <gameDir>/shots.json and fails closed when missing or malformed", () => {
  const dir = makeTempDir("gshots-");
  assert.match(loadGodotShots(dir).errors[0], /no shots\.json/);
  writeFileSync(path.join(dir, "shots.json"), "{ nope");
  assert.match(loadGodotShots(dir).errors[0], /not valid JSON/);
  writeFileSync(path.join(dir, "shots.json"), JSON.stringify(reg(hero)));
  const r = loadGodotShots(dir);
  assert.equal(r.ok, true);
  assert.equal(r.path, path.join(dir, "shots.json"));
});

test("resolveShot makes every default explicit and derives frames from simTimeMs x fps", () => {
  const r = resolveShot({ id: "a", scene: "res://a.tscn" });
  assert.equal(r.fps, SHOT_DEFAULT_FPS);
  assert.equal(r.simTimeMs, SHOT_DEFAULT_SIM_MS);
  assert.equal(r.frames, Math.round((SHOT_DEFAULT_SIM_MS * SHOT_DEFAULT_FPS) / 1000));
  assert.deepEqual(r.viewport, { width: 1280, height: 720 });
  assert.equal(r.seed, 0);
  assert.equal(r.camera, null);
  assert.equal(r.apply, null);
  assert.equal(resolveShot({ ...hero, simTimeMs: 1000, fps: 30 }).frames, 30);
  assert.equal("doc" in resolveShot(hero), false);
});

test("shotHash ignores key order and doc, and changes with anything that changes the frame", () => {
  const a = resolveShot(hero);
  const reordered = resolveShot(Object.fromEntries(Object.entries(hero).reverse()));
  assert.equal(shotHash(a), shotHash(reordered));
  assert.equal(shotHash(a), shotHash(resolveShot({ ...hero, doc: "other words" })));
  assert.notEqual(shotHash(a), shotHash(resolveShot({ ...hero, seed: 2 })));
  assert.notEqual(shotHash(a), shotHash(resolveShot({ ...hero, simTimeMs: 2001 })));
});

test("the sidecar is a pure function of its inputs (no timestamp) and carries the repro facts", () => {
  const facts = {
    info: {
      godot: "4.7.1-stable",
      renderer: "forward_plus",
      window: [1280, 720],
      canvas: [1280, 720],
    },
    project: { commit: "abc", dirty: false },
    png: { sha256: "ff", width: 1280, height: 720 },
  };
  const s = godotShotSidecar(resolveShot(hero), facts);
  assert.equal(JSON.stringify(s), JSON.stringify(godotShotSidecar(resolveShot(hero), facts)));
  assert.equal(s.shotHash, shotHash(resolveShot(hero)));
  assert.equal(s.godot, "4.7.1-stable");
  assert.equal(s.project.commit, "abc");
  assert.equal(s.def.frames, 120);
  assert.equal(/time|date/i.test(Object.keys(s).join(",")), false);
});

test("compareRgba is exact by default and honours a stated tolerance", () => {
  const img = (vals) => ({ width: 2, height: 1, data: Uint8Array.from(vals) });
  const a = img([10, 10, 10, 255, 20, 20, 20, 255]);
  assert.equal(compareRgba(a, img([10, 10, 10, 255, 20, 20, 20, 255])).same, true);
  const b = img([10, 10, 11, 255, 20, 20, 20, 255]);
  assert.deepEqual(
    {
      same: compareRgba(a, b).same,
      diff: compareRgba(a, b).diffPixels,
      max: compareRgba(a, b).maxDelta,
    },
    { same: false, diff: 1, max: 1 },
  );
  assert.equal(compareRgba(a, b, { channelTolerance: 1 }).same, true);
  assert.equal(compareRgba(a, b, { maxDiffRatio: 0.5 }).same, true);
  assert.match(compareRgba(a, { width: 1, height: 1, data: new Uint8Array(4) }).reason, /size/);
});
