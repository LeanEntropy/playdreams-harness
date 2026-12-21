import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  loadShots,
  SHOT_DEFAULT_SIM_MS,
  SHOT_DEFAULT_VIEWPORT,
  shotSidecar,
  validateShotRegistry,
  viewportForShot,
} from "./web-shots.mjs";

const hero = {
  id: "hero",
  camera: { pos: [0, 12, 13], look: [0, 0.4, 0], fov: 55 },
  viewport: { width: 1280, height: 720 },
  dpr: 1,
  simTimeMs: 1000,
  input: "frozen",
  doc: "the review framing",
};

test("validateShotRegistry accepts a well-formed registry", () => {
  const v = validateShotRegistry({ version: 1, shots: [hero, { id: "mobile", dpr: 3 }] });
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(v.shots.length, 2);
});

test("validateShotRegistry rejects a non-object registry", () => {
  assert.equal(validateShotRegistry([hero]).ok, false);
  assert.equal(validateShotRegistry(null).ok, false);
  assert.equal(validateShotRegistry("hero").ok, false);
});

test("validateShotRegistry rejects a missing or unsupported version/shots", () => {
  assert.equal(validateShotRegistry({ shots: "hero" }).ok, false);
  const v = validateShotRegistry({ version: 2, shots: [] });
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /unsupported shots.json version 2/);
});

// The point of the registry: a misspelled key that is silently ignored is exactly
// how two "identical" shots end up with a different framing.
test("validateShotRegistry rejects unknown keys rather than ignoring them", () => {
  const v = validateShotRegistry({ shots: [{ ...hero, fov: 40 }] });
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /unknown key "fov"/);
  const c = validateShotRegistry({ shots: [{ id: "a", camera: { position: [0, 1, 2] } }] });
  assert.equal(c.ok, false);
  assert.match(c.errors[0], /unknown camera key "position"/);
});

test("validateShotRegistry rejects bad ids and duplicates", () => {
  assert.match(validateShotRegistry({ shots: [{ id: "-bad" }] }).errors[0], /must match/);
  assert.match(validateShotRegistry({ shots: [{ id: 7 }] }).errors[0], /must match/);
  const dup = validateShotRegistry({ shots: [{ id: "hero" }, { id: "hero" }] });
  assert.match(dup.errors[0], /duplicate shot id "hero"/);
});

test("validateShotRegistry rejects malformed camera/viewport/dpr/simTimeMs/input", () => {
  const bad = (shot) => validateShotRegistry({ shots: [{ id: "s", ...shot }] }).errors[0];
  assert.match(bad({ camera: { pos: [0, 1] } }), /camera.pos must be 3 numbers/);
  assert.match(bad({ camera: { look: [0, 1, "z"] } }), /camera.look must be 3 numbers/);
  assert.match(bad({ camera: { fov: 200 } }), /camera.fov/);
  assert.match(bad({ camera: {} }), /camera declares nothing/);
  assert.match(bad({ viewport: { width: 0, height: 720 } }), /viewport must be/);
  assert.match(bad({ viewport: { width: 12.5, height: 720 } }), /viewport must be/);
  assert.match(bad({ dpr: 0 }), /dpr must be/);
  assert.match(bad({ dpr: 5 }), /dpr must be/);
  assert.match(bad({ simTimeMs: -1 }), /simTimeMs must be/);
  assert.match(bad({ simTimeMs: 1.5 }), /simTimeMs must be/);
  assert.match(bad({ input: "live" }), /input must be "frozen"/);
  assert.match(bad({ doc: 3 }), /doc must be a string/);
});

test("a failed validation hands back no shots (fail closed)", () => {
  assert.deepEqual(validateShotRegistry({ shots: [{ id: "s", nope: 1 }] }).shots, []);
});

test("viewportForShot: the shot owns viewport and DPR, with documented defaults", () => {
  assert.deepEqual(viewportForShot(hero), { width: 1280, height: 720, deviceScaleFactor: 1 });
  assert.deepEqual(viewportForShot({ id: "m", dpr: 3 }), {
    ...SHOT_DEFAULT_VIEWPORT,
    deviceScaleFactor: 3,
  });
});

// Byte-identical sidecars across runs are what makes "same shot" checkable, so the
// record must carry no timestamp and no run-varying field.
test("shotSidecar is stable across runs and carries the framing", () => {
  const a = shotSidecar(hero, viewportForShot(hero), true);
  const b = shotSidecar(hero, viewportForShot(hero), true);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.deepEqual(a, {
    shot: "hero",
    camera: hero.camera,
    viewport: { width: 1280, height: 720 },
    dpr: 1,
    simTimeMs: 1000,
    input: "frozen",
    apply: null,
    appliedByTemplate: true,
  });
  assert.equal(
    shotSidecar({ id: "m" }, viewportForShot({ id: "m" }), false).simTimeMs,
    SHOT_DEFAULT_SIM_MS,
  );
});

test("loadShots reports a missing registry instead of throwing", () => {
  const dir = makeTempDir("pd-shots-");
  try {
    const r = loadShots(dir);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], /no shots.json at/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadShots reports invalid JSON instead of throwing", () => {
  const dir = makeTempDir("pd-shots-");
  try {
    writeFileSync(path.join(dir, "shots.json"), "{ nope");
    const r = loadShots(dir);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadShots reads and validates a real registry", () => {
  const dir = makeTempDir("pd-shots-");
  try {
    writeFileSync(path.join(dir, "shots.json"), JSON.stringify({ version: 1, shots: [hero] }));
    const r = loadShots(dir);
    assert.equal(r.ok, true);
    assert.equal(r.shots[0].id, "hero");
    assert.equal(r.path, path.join(dir, "shots.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The templates ship the registries a fresh prototype starts from — a typo there
// would break every new prototype's first comparison-grade capture.
test("both shipped template shots.json files validate", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const t of ["threejs-vite", "phaser-vite"]) {
    const r = loadShots(path.join(root, "engines", "web", "templates", t));
    assert.deepEqual(r.errors, [], `${t}/shots.json`);
    assert.ok(r.shots.length > 0);
  }
});
