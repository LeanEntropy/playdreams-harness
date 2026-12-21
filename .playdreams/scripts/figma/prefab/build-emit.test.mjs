import assert from "node:assert/strict";
import { test } from "node:test";
import { emitBuildChunks, emitBuildJs } from "./build-emit.mjs";

const PLAN = {
  schema: "prefab-to-figma.plan.v1",
  page: "GUI Pro — SuperCasual",
  gap: 40,
  frames: [
    {
      name: "Button_Blue",
      w: 370,
      h: 160,
      x: 0,
      y: 0,
      bg: "Button_Blue.png",
      texts: [{ t: "TEXT", s: 52, c: "#FFFFFF", a: "center", r: [29, 17, 312, 116], f: "Sen" }],
    },
    { name: "Popup_White", w: 700, h: 900, x: 410, y: 0, bg: "Popup_White.png", texts: [] },
    {
      name: "Label_Only",
      w: 200,
      h: 60,
      x: 0,
      y: 200,
      bg: null,
      texts: [{ t: "Hi", s: 24, c: "#000000", a: "left", r: [0, 0, 200, 60], f: "Cairo" }],
    },
  ],
};

test("emitBuildJs: exact contract — page select, empty bg rect, live text, returns built", () => {
  const js = emitBuildJs(PLAN.frames, PLAN.page);
  assert.match(js, /const PAGE = "GUI Pro — SuperCasual"/);
  assert.match(js, /await figma\.setCurrentPageAsync\(page\)/);
  assert.doesNotMatch(js, /figma\.currentPage =/); // never the sync setter
  assert.match(js, /bg\.name = "bg"/);
  assert.match(js, /bg\.fills = \[\]/); // EMPTY bg rectangle
  assert.match(js, /figma\.createText\(\)/);
  assert.match(js, /resolveFont/);
  assert.match(js, /await resolveFont\(t\.f \|\| "Sen"\)/); // font loaded before mutating
  assert.match(js, /built\.push\(\{ name: f\.name, compId: comp\.id, bgRectId \}\)/);
  assert.match(js, /return \{ page: PAGE, built \};/);
  // idempotent: clears children of an existing component before rebuilding
  assert.match(js, /for \(const ch of \[\.\.\.comp\.children\]\) ch\.remove\(\)/);
});

test("emitBuildChunks: single chunk when small; partitions all frames; under 45000", () => {
  const chunks = emitBuildChunks(PLAN);
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0].names, ["Button_Blue", "Popup_White", "Label_Only"]);
  for (const c of chunks) assert.ok(c.js.length < 45000, `chunk ${c.js.length} >= 45000`);
});

test("emitBuildChunks: a large set stays under 45000 per chunk, no frame lost", () => {
  // 400 synthetic frames -> forces multiple chunks; every one must be < 45000.
  const frames = Array.from({ length: 400 }, (_, i) => ({
    name: `Comp_${i}`,
    w: 300,
    h: 140,
    x: (i % 8) * 340,
    y: Math.floor(i / 8) * 180,
    bg: `Comp_${i}.png`,
    texts: [{ t: "LABEL", s: 40, c: "#FFFFFF", a: "center", r: [20, 20, 260, 100], f: "Sen" }],
  }));
  const chunks = emitBuildChunks({ page: "P", frames });
  assert.ok(chunks.length >= 2, `expected multiple chunks, got ${chunks.length}`);
  for (const c of chunks) assert.ok(c.js.length < 45000, `chunk ${c.js.length} >= 45000`);
  const all = chunks.flatMap((c) => c.names);
  assert.equal(all.length, 400);
  assert.equal(new Set(all).size, 400); // every frame present exactly once
});

test("emitBuildChunks is deterministic", () => {
  assert.equal(JSON.stringify(emitBuildChunks(PLAN)), JSON.stringify(emitBuildChunks(PLAN)));
});
