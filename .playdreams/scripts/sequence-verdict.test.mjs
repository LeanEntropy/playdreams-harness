import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { validateScenario } from "./lib/feature-scenario.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { compareFrames, downscale, loadBurst, sequenceVerdict } from "./sequence-verdict.mjs";

const W = 64;
const H = 48;
const FPS = 30;

// One synthetic frame: a gradient backdrop, a "lotus" square whose size follows the bloom progress,
// an optional stray "petal" node, and optional corner noise (for the mask test).
function frame({ progress, petal = false, noise = 0 }) {
  const data = Buffer.alloc(W * H * 4);
  const half = Math.round(4 + 12 * Math.min(1, Math.max(0, progress)));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      let rgb = [20 + x * 2, 40 + y * 2, 90];
      if (Math.abs(x - 32) <= half && Math.abs(y - 24) <= half) rgb = [240, 200, 220];
      if (petal && x >= 50 && x < 58 && y >= 4 && y < 12) rgb = [255, 0, 0];
      if (noise && x < 8 && y < 6) rgb = [(x * 37 + noise * 91) % 256, (y * 53 + noise) % 256, 0];
      data.set([...rgb, 255], o);
    }
  return { width: W, height: H, data };
}

// A burst: the bloom starts at frame `start`, lasts `durFrames`, sampled every `interval` frames.
function burst({
  start = 10,
  durFrames = 12,
  n = 16,
  interval = 2,
  petalAfterEnd = false,
  noisy = false,
  drop = null,
  eventShift = {},
} = {}) {
  const frames = [];
  for (let i = 0; i < n; i++) {
    const f = i * interval;
    const progress = (f - start) / durFrames;
    frames.push({
      image: frame({
        progress,
        petal: petalAfterEnd && f >= start + durFrames,
        noise: noisy ? i + 1 : 0,
      }),
      frame: f,
      tMs: f * 33,
    });
  }
  const events = [
    { name: "bloom_start", frame: start },
    { name: "bloom_end", frame: start + durFrames + (eventShift.bloom_end ?? 0) },
  ]
    .filter((e) => e.name !== drop)
    .map((e) => ({ ...e, tMs: e.frame * 33 }));
  return { fixedFps: FPS, frames, events };
}

const spec = (over = {}) => ({
  schema: "feature-scenario/1",
  entry: { scene: "res://scenes/streak.tscn", args: ["--route=victory"] },
  fixedFps: FPS,
  burst: { frames: 16, intervalFrames: 2 },
  events: ["bloom_start", "bloom_end"],
  tolerances: { frameDelta: 8, maxDiffFraction: 0.01, eventMs: 100 },
  ...over,
});

const REF = burst();

test("identical bursts pass", () => {
  const r = sequenceVerdict(burst(), REF, spec());
  assert.equal(r.status, "pass", r.reasons.join("; "));
  assert.equal(r.verdict.checked, 16);
});

test("a burst shifted in time is aligned by its events and passes", () => {
  const r = sequenceVerdict(burst({ start: 14 }), REF, spec());
  assert.equal(r.status, "pass", r.reasons.join("; "));
  assert.equal(Math.round(r.offsetMs), Math.round((4 * 1000) / FPS));
  assert.ok(
    r.verdict.checked >= 8 && r.verdict.checked < 16,
    "the tail past the candidate window is uncovered",
  );
});

test("a sped-up animation fails (event late/early and frames differ)", () => {
  const r = sequenceVerdict(burst({ durFrames: 6 }), REF, spec());
  assert.equal(r.status, "fail");
  assert.ok(r.reasons.some((x) => /bloom_end is early/.test(x)));
  assert.ok(r.worst[0].diffFraction > 0.01);
});

test("a node that reappears after the bloom fails on the frames, naming the worst ones", () => {
  const r = sequenceVerdict(burst({ petalAfterEnd: true }), REF, spec());
  assert.equal(r.status, "fail");
  assert.ok(r.reasons.some((x) => /pixels differ/.test(x)));
  assert.ok(r.worst.length > 0 && r.worst[0].ref >= 11);
});

test("a missing event fails", () => {
  const r = sequenceVerdict(burst({ drop: "bloom_end" }), REF, spec());
  assert.equal(r.status, "fail");
  assert.match(r.verdict.reason, /missing event\(s\): bloom_end/);
});

test("an event late beyond tolerance fails; within tolerance passes", () => {
  const late = sequenceVerdict(burst({ eventShift: { bloom_end: 6 } }), REF, spec());
  assert.equal(late.status, "fail");
  assert.ok(late.reasons.some((x) => /bloom_end is late by 200 ms/.test(x)));
  const near = sequenceVerdict(burst({ eventShift: { bloom_end: 2 } }), REF, spec());
  assert.equal(near.status, "pass", near.reasons.join("; "));
});

test("events out of order fail", () => {
  const b = burst();
  b.events.reverse();
  b.events[0].frame = 30;
  b.events[1].frame = 2;
  assert.equal(
    sequenceVerdict(
      b,
      REF,
      spec({ tolerances: { frameDelta: 8, maxDiffFraction: 0.01, eventMs: 60000 } }),
    ).status,
    "fail",
  );
});

test("a masked region is ignored; the same noise unmasked fails", () => {
  const masks = [
    { rect: [0, 0, 0.15, 0.15], justification: "the debug fps counter changes every run" },
  ];
  assert.equal(sequenceVerdict(burst({ noisy: true }), REF, spec({ masks })).status, "pass");
  assert.equal(sequenceVerdict(burst({ noisy: true }), REF, spec()).status, "fail");
});

test("an unjustified mask is rejected by the schema and makes the verdict unverifiable", () => {
  const masks = [{ rect: [0, 0, 0.15, 0.15], justification: "noise" }];
  assert.ok(validateScenario(spec({ masks })).errors.some((e) => /justification/.test(e)));
  const r = sequenceVerdict(burst({ noisy: true }), REF, spec({ masks }));
  assert.equal(r.status, "unverifiable");
});

test("an empty or blank burst is unverifiable, never a pass", () => {
  assert.equal(sequenceVerdict({ frames: [], events: [] }, REF, spec()).status, "unverifiable");
  const flat = { width: W, height: H, data: Buffer.alloc(W * H * 4, 255) };
  const blank = { ...REF, frames: REF.frames.map((f) => ({ ...f, image: flat })) };
  assert.equal(sequenceVerdict(blank, REF, spec()).status, "unverifiable");
  assert.equal(sequenceVerdict(REF, blank, spec()).status, "unverifiable");
});

test("a reference lacking an expected event is unverifiable", () => {
  assert.equal(
    sequenceVerdict(burst(), burst({ drop: "bloom_end" }), spec()).status,
    "unverifiable",
  );
});

test("downscale keeps aspect and compareFrames on identical frames is zero", () => {
  const big = frame({ progress: 0.5 });
  const s = downscale(big, 32);
  assert.deepEqual([s.width, s.height], [32, 24]);
  const c = compareFrames(s, s, { frameDelta: 0 });
  assert.equal(c.diffFraction, 0);
  assert.equal(c.meanDelta, 0);
});

test("loadBurst reads plain png names beside the file and refuses a path escape", () => {
  const dir = makeTempDir("pd-seqv-");
  writeFileSync(path.join(dir, "f0.png"), encodePng(frame({ progress: 0 })));
  writeFileSync(
    path.join(dir, "b.json"),
    JSON.stringify({ fixedFps: 30, frames: [{ png: "f0.png", frame: 0, tMs: 0 }], events: [] }),
  );
  assert.equal(loadBurst(path.join(dir, "b.json")).frames[0].image.width, W);
  mkdirSync(path.join(dir, "x"));
  writeFileSync(path.join(dir, "x", "b.json"), JSON.stringify({ frames: [{ png: "../f0.png" }] }));
  assert.throws(() => loadBurst(path.join(dir, "x", "b.json")), /plain file name/);
});
