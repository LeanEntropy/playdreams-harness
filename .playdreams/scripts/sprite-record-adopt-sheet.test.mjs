// S3 (plan 2026-11-20 §6.4): adopting a sheet into a sprite record — the cropped pool, adoptedFrom,
// a linked clip, re-adopting into a prior record, and hints from a page checked against the pixels.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GRID_JSON, project, sheetPng } from "./lib/sprite-adopt-testkit.mjs";
import { fid, sha } from "./lib/sprite-record-testkit.mjs";
import { decodePng } from "./png-codec.mjs";
import { adoptHints, adoptSheet } from "./sprite-record-adopt.mjs";
import { validateSprite } from "./sprite-record-schema.mjs";

function adopted() {
  const root = project({
    "art/sheets/sparrow_fly_cycle.png": sheetPng(3, 2),
    "art/sheets/sparrow_fly_cycle.json": GRID_JSON,
  });
  const rel = "art/sheets/sparrow_fly_cycle.png";
  const hints = adoptHints(root, rel);
  return { root, rel, hints, ...adoptSheet(root, rel, hints, { id: "cafe-sparrow" }) };
}

test("the adopted record carries adoptedFrom (path, sha256, via) and the cropped frame pool", () => {
  const { root, rel, doc, frames } = adopted();
  assert.equal(validateSprite(doc), doc);
  assert.equal(doc.id, "cafe-sparrow");
  assert.equal(doc.rev, 0);
  const png = sheetPng(3, 2);
  assert.deepEqual(doc.adoptedFrom, [{ path: rel, sha256: sha(png), via: "grid-json" }]);
  assert.deepEqual(doc.canvas, { width: 2, height: 2 });
  assert.equal(frames.size, 5);
  for (const [id, buf] of frames) assert.equal(fid(buf), id);
  const [st] = doc.states;
  assert.equal(st.fps, 24);
  assert.deepEqual(
    st.frames.map((e) => e.durationMs),
    [42, 42, 42, 42, 42],
  );
  const fourth = decodePng(frames.get(st.frames[3].frame));
  assert.equal(fourth.width, 2);
  assert.equal(fourth.data[0], 40); // cell 3 (row 2, column 1)
  assert.ok(root);
});

test("a picked source clip is linked to every state with its in/out", () => {
  const { root, rel, hints } = adopted();
  const clip = { path: "art/ui/wip/fly/clip.mp4", sha256: "b".repeat(64), inSec: 1.7, outSec: 2.7 };
  const { doc } = adoptSheet(root, rel, hints, { id: "cafe-sparrow", sourceClip: clip });
  assert.equal(doc.sources.s1.path, clip.path);
  assert.equal(doc.sources.s1.kind, "video");
  assert.deepEqual(
    { ...doc.states[0].source, cleanRecipeHash: undefined },
    { ref: "s1", inSec: 1.7, outSec: 2.7, sampledFps: 24, cleanRecipeHash: undefined },
  );
});

test("re-adopting into `prior` keeps the record id, rev, events and swaps the adoptedFrom entry", () => {
  const { root, rel, doc } = adopted();
  const prior = structuredClone({ ...doc, rev: 3, displayName: "Café sparrow" });
  prior.states[0].events = [{ name: "flap", pos: 2 }];
  writeFileSync(join(root, rel), sheetPng(3, 2, 2, 5)); // the sheet's bytes changed
  const hints = adoptHints(root, rel);
  const again = adoptSheet(root, rel, hints, { id: "something-else", prior });
  assert.equal(again.doc.id, "cafe-sparrow");
  assert.equal(again.doc.rev, 3);
  assert.equal(again.doc.displayName, "Café sparrow");
  assert.deepEqual(again.doc.states[0].events, [{ name: "flap", pos: 2 }]);
  assert.equal(again.doc.adoptedFrom.length, 1);
  assert.equal(again.doc.adoptedFrom[0].sha256, sha(sheetPng(3, 2, 2, 5)));
  assert.notDeepEqual(Object.keys(again.doc.frames), Object.keys(doc.frames));
});

test("hints from outside are checked: a rect past the sheet or a bad frame index is refused", () => {
  const { root, rel, hints } = adopted();
  const wide = { ...hints, rects: [...hints.rects, { x: 6, y: 0, w: 2, h: 2 }] };
  assert.throws(() => adoptSheet(root, rel, wide, { id: "cafe-sparrow" }), { code: "BAD_HINTS" });
  const st = { ...hints.states[0], frames: [0, 9], durations: [42, 42] };
  const badIdx = { ...hints, states: [st] };
  assert.throws(() => adoptSheet(root, rel, badIdx, { id: "cafe-sparrow" }), { code: "BAD_HINTS" });
  const via = { ...hints, source: "guess" };
  assert.throws(() => adoptSheet(root, rel, via, { id: "cafe-sparrow" }), { code: "BAD_HINTS" });
});
