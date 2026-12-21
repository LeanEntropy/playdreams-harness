// sprite-record-schema (plan 2026-11-20 §6.2, S1): the record's shape and rules. Readers refuse an
// unknown format or version, frame ids are content-derived, states reference the pool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleSprite, sha } from "./lib/sprite-record-testkit.mjs";
import {
  frameIdOf,
  SPRITE_FORMAT,
  SPRITE_VERSION,
  validateSprite,
} from "./sprite-record-schema.mjs";

const bad = (re) => (e) => e?.code === "BAD_SPRITE" && (!re || re.test(e.message));
const clone = (v) => JSON.parse(JSON.stringify(v));

test("a valid record validates and survives a JSON round trip unchanged", () => {
  const { doc } = sampleSprite();
  assert.equal(SPRITE_FORMAT, "pd-sprite");
  assert.equal(SPRITE_VERSION, 1);
  const back = validateSprite(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(back, doc);
});

test("frameIdOf is f- plus the first 16 hex of the sha256", () => {
  const h = sha(Buffer.from("x"));
  assert.equal(frameIdOf(h), `f-${h.slice(0, 16)}`);
  assert.throws(() => frameIdOf("nothex"), bad());
});

test("an unknown format or version is refused, never converted", () => {
  for (const patch of [
    { format: "aseprite" },
    { version: 2 },
    { version: "1" },
    { format: null },
  ]) {
    const doc = { ...sampleSprite().doc, ...patch };
    assert.throws(() => validateSprite(doc), bad(/format|version/));
  }
  assert.throws(() => validateSprite(null), bad());
});

test("a pool key that is not the frame id of its sha256 is refused", () => {
  const { doc } = sampleSprite();
  const [k] = Object.keys(doc.frames);
  const d = clone(doc);
  d.frames[k].sha256 = "b".repeat(64);
  assert.throws(() => validateSprite(d), bad(/frame id/));
});

test("pool files stay inside the bundle's frames dir", () => {
  const { doc } = sampleSprite();
  const [k] = Object.keys(doc.frames);
  for (const file of ["../escape.png", `frames/../${k}.png`, `frames/${k}.jpg`, "x.png"]) {
    const d = clone(doc);
    d.frames[k].file = file;
    assert.throws(() => validateSprite(d), bad(), file);
  }
});

test("states must reference pool frames, sources and valid timing", () => {
  const { doc } = sampleSprite();
  const cases = [
    (d) => {
      d.states[0].frames[0].frame = `f-${"0".repeat(16)}`;
    },
    (d) => {
      d.states[0].frames[0].durationMs = 0;
    },
    (d) => {
      d.states[0].frames[0].durationMs = 1.5;
    },
    (d) => {
      d.states[0].frames[0].durationMs = 60001;
    },
    (d) => {
      d.states[0].direction = "backwards";
    },
    (d) => {
      d.states[0].fps = 0;
    },
    (d) => {
      d.states[0].source.ref = "s9";
    },
    (d) => {
      d.states[0].events[0].pos = 3;
    },
    (d) => {
      d.states[1].name = "fly";
    },
    (d) => {
      d.states[0].frames = [];
    },
    (d) => {
      d.frames[Object.keys(d.frames)[0]].from.source = "s9";
    },
  ];
  for (const [i, mutate] of cases.entries()) {
    const d = clone(doc);
    mutate(d);
    assert.throws(() => validateSprite(d), bad(), `case ${i}`);
  }
});

test("ids, kinds, canvas, pivot and rev are checked", () => {
  const { doc } = sampleSprite();
  for (const patch of [
    { id: "../evil" },
    { id: "Cafe" },
    { kind: "monster" },
    { canvas: { width: 0, height: 10 } },
    { pivot: { x: 2, y: 0, anchorType: "foot" } },
    { pivot: { x: 0.5, y: 1, anchorType: "toe" } },
    { rev: -1 },
    { rev: 1.5 },
  ])
    assert.throws(() => validateSprite({ ...clone(doc), ...patch }), bad(), JSON.stringify(patch));
});

test("a source clip may be kept local, and its sha256 must be a hash", () => {
  const { doc } = sampleSprite();
  const d = clone(doc);
  d.sources.s1.local = true;
  assert.equal(validateSprite(d).sources.s1.local, true);
  d.sources.s1.sha256 = "short";
  assert.throws(() => validateSprite(d), bad());
  const e = clone(doc);
  e.sources.s1.local = "yes";
  assert.throws(() => validateSprite(e), bad());
});
