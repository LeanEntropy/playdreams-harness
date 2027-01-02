import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applySimulationSpeed,
  canvasRatio,
  convertParticleSystem,
  crossCheck,
  gravityPxPerSec2,
  percentGoneAt,
  pxPerUnit,
} from "./unity-vfx-convert.mjs";

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

// Reported Vita -> Comfy numbers (insight I338).
const VITA = {
  viewportHeightPx: 1280,
  orthographicSize: 9.8,
  canvasRefWidth: 1080,
  canvasRefHeight: 1920,
  godotWidth: 720,
};

test("pxPerUnit: k = viewportHeight / (2 x ortho)", () => {
  near(pxPerUnit(1280, 9.8), 65.31);
});

test("canvasRatio: 1080x1920 -> 720x1280 is 0.6667", () => {
  near(canvasRatio(720, 1080), 0.6667, 0.0001);
});

test("gravity: modifier 6 -> about 3844 px/s^2 (world-space, not canvas-scaled)", () => {
  near(gravityPxPerSec2(6, pxPerUnit(1280, 9.8)), 3844, 1);
});

test("crossCheck passes for consistent Vita numbers", () => {
  const r = crossCheck(VITA);
  near(r.k, 65.31);
  near(r.ratio, 0.6667, 0.0001);
});

test("crossCheck passes when a known sprite maps consistently", () => {
  // 98 canvas px at 0.6667 = 65.33 Godot px; 1 Unity unit at k = 65.31 px.
  assert.doesNotThrow(() => crossCheck({ ...VITA, sprite: { canvasPx: 98, worldUnits: 1 } }));
});

test("crossCheck throws on a mismatched canvas/camera setup", () => {
  assert.throws(() => crossCheck({ ...VITA, godotWidth: 800 }), /cross-check/i);
  // A measured px-per-unit that disagrees with the camera numbers.
  assert.throws(() => crossCheck({ ...VITA, measuredPxPerUnit: 100 }), /cross-check/i);
});

test("crossCheck throws when a known sprite maps inconsistently", () => {
  assert.throws(() => crossCheck({ ...VITA, sprite: { canvasPx: 200, worldUnits: 1 } }), /sprite/i);
});

test("crossCheck rejects non-positive inputs", () => {
  assert.throws(() => crossCheck({ ...VITA, orthographicSize: 0 }), /orthographicSize/);
});

test("simulationSpeed 2 halves lifetimes, doubles speeds, quadruples gravity", () => {
  const r = applySimulationSpeed({ lifetime: 1.2, speed: 300, gravity: 1000 }, 2);
  near(r.lifetime, 0.6, 1e-9);
  near(r.speed, 600, 1e-9);
  near(r.gravity, 4000, 1e-9);
});

test("simulationSpeed 1 is identity", () => {
  assert.deepEqual(applySimulationSpeed({ lifetime: 1, speed: 2, gravity: 3 }, 1), {
    lifetime: 1,
    speed: 2,
    gravity: 3,
  });
});

test("convertParticleSystem: speed/size canvas-scaled, gravity world-scaled, simSpeed applied", () => {
  const r = convertParticleSystem(VITA, {
    startLifetime: 1,
    startSpeed: 900,
    startSize: 60,
    gravityModifier: 6,
    simulationSpeed: 2,
  });
  near(r.lifetime, 0.5, 1e-9);
  near(r.initialVelocity, 1200, 1e-6);
  near(r.scale, 40, 1e-6); // size is not time-based
  near(r.gravity, 3844.1 * 4, 4);
});

test("percentGoneAt: lifetime-expired pieces count as gone", () => {
  const pieces = [{ lifetime: 0.5 }, { lifetime: 1 }, { lifetime: 2 }, { lifetime: 3 }];
  assert.equal(percentGoneAt(pieces, 0), 0);
  assert.equal(percentGoneAt(pieces, 1.01), 50);
  assert.equal(percentGoneAt(pieces, 10), 100);
});

test("percentGoneAt: pieces leaving the bounds count as gone (simulated at 60 fps)", () => {
  const pieces = [
    { lifetime: 10, x: 0, y: 0, vx: 0, vy: 0 },
    { lifetime: 10, x: 0, y: 0, vx: 0, vy: -2000 },
  ];
  // gravity 4000 px/s^2 pulls both down; bottom edge at 500 px.
  const opts = { gravity: 4000, bounds: { minX: -1000, maxX: 1000, minY: -10000, maxY: 500 } };
  assert.equal(percentGoneAt(pieces, 0.3, opts), 0);
  assert.equal(percentGoneAt(pieces, 0.6, opts), 50);
  assert.equal(percentGoneAt(pieces, 1.6, opts), 100);
});

test("percentGoneAt: linear damping slows a piece so it stays in bounds longer", () => {
  const pieces = [{ lifetime: 10, x: 0, y: 0, vx: 3000, vy: 0 }];
  const bounds = { minX: -1000, maxX: 1000, minY: -1000, maxY: 1000 };
  assert.equal(percentGoneAt(pieces, 0.5, { bounds }), 100);
  assert.equal(percentGoneAt(pieces, 0.5, { bounds, damping: 6000 }), 0);
});

test("percentGoneAt: empty input is 0", () => {
  assert.equal(percentGoneAt([], 1), 0);
});
