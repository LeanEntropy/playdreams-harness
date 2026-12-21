// Task 16 — window, stride and events. The ONE order model (selectWindow, with selectStride as its
// whole-clip case), the stride the sheet records, named events bound to play-order positions, the
// neutral contract that refuses a bad event, the selection round-trip and staleness, and every
// adapter carrying the events over a sheet that stays byte-identical when there are none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rectBuilderCs, unitySliceManifest } from "./emit-unity-rect-anim.mjs";
import { importFixtureTake, makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import {
  addEvent,
  clearFrames,
  moveFrame,
  newPicker,
  removeEvent,
  selectStride,
  selectWindow,
  setFps,
  setPingpong,
  toggleFrame,
} from "./sprite-studio-assets/picker-state.js";
import { godotEventsMeta, spriteFramesTres } from "./sprite-studio-emit-godot.mjs";
import { phaserAnim, phaserAnimsFile } from "./sprite-studio-emit-phaser.mjs";
import { approveClean } from "./sprite-studio-matte.mjs";
import { assertCompleteSheet } from "./sprite-studio-neutral.mjs";
import { hashRecipe, selectionRecipe } from "./sprite-studio-recipes.mjs";
import { readSelection, saveSelection, validateSelection } from "./sprite-studio-selection.mjs";
import { buildSheet, readSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

// --- the order model -----------------------------------------------------------------------------

test("selectWindow builds the order over [in, out] at step, and records the step as stride", () => {
  const s = newPicker({ frameCount: 16 });
  assert.deepEqual(
    selectWindow(s, { loopIn: 2, loopOut: 10, step: 1 }).order,
    [2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
  const c = selectWindow(s, { loopIn: 2, loopOut: 10, step: 2 });
  assert.deepEqual([c.order, c.stride], [[2, 4, 6, 8, 10], 2]);
  // clamped, crossed bounds tolerated, and a bad step floors to 1
  assert.deepEqual(
    selectWindow(s, { loopIn: 10, loopOut: 2, step: 0 }).order,
    [2, 3, 4, 5, 6, 7, 8, 9, 10],
  );
  assert.deepEqual(selectWindow(s, { loopIn: 0, loopOut: 99 }).order.length, 16);
});

test("selectStride is the whole-clip window and records the same stride (step = skip + 1)", () => {
  const s = newPicker({ frameCount: 16 });
  const a = selectStride(s, { start: 1, skip: 1 });
  assert.deepEqual([a.order, a.stride], [[1, 3, 5, 7, 9, 11, 13, 15], 2]);
  assert.equal(selectStride(s, { start: 3, skip: 2 }).stride, 3);
  assert.equal(selectStride(s, {}).stride, 1);
});

test("a per-position hand edit resets stride to 1 and clears events; clearFrames empties all", () => {
  let s = selectWindow(newPicker({ frameCount: 16 }), { loopIn: 2, loopOut: 10, step: 2 });
  s = addEvent(s, { name: "hit", pos: 1 });
  assert.deepEqual([s.stride, s.events.length], [2, 1]);
  const moved = moveFrame(s, 0, 2);
  assert.deepEqual([moved.stride, moved.events], [1, []]);
  const toggled = toggleFrame(s, 3);
  assert.deepEqual([toggled.stride, toggled.events], [1, []]);
  assert.deepEqual(clearFrames(s).order, []);
});

test("setFps / setPingpong keep the order, so they keep stride and events", () => {
  let s = selectWindow(newPicker({ frameCount: 16 }), { loopIn: 1, loopOut: 8, step: 2 });
  s = addEvent(s, { name: "step", pos: 1 });
  const f = setPingpong(setFps(s, 6), true);
  assert.deepEqual([f.stride, f.events], [2, [{ name: "step", pos: 1 }]]);
});

test("addEvent refuses an out-of-range position or a bad name; removeEvent drops one", () => {
  const base = selectWindow(newPicker({ frameCount: 16 }), { loopIn: 1, loopOut: 6, step: 1 }); // order len 6
  assert.equal(addEvent(base, { name: "x", pos: 6 }), base, "pos == length is off the end");
  assert.equal(addEvent(base, { name: "x", pos: -1 }), base, "negative pos");
  assert.equal(addEvent(base, { name: "bad name", pos: 0 }), base, "space in name");
  assert.equal(addEvent(base, { name: "", pos: 0 }), base, "empty name");
  const one = addEvent(base, { name: "footstep-left", pos: 2 });
  assert.deepEqual(one.events, [{ name: "footstep-left", pos: 2 }]);
  const two = addEvent(one, { name: "footstep_right", pos: 4 });
  assert.deepEqual(removeEvent(two, 0).events, [{ name: "footstep_right", pos: 4 }]);
  assert.equal(removeEvent(two, 9), two, "out-of-range index is a no-op");
});

// --- the neutral contract ------------------------------------------------------------------------

const good = () => ({
  format: "sprite-studio-neutral",
  formatVersion: 1,
  name: "walk",
  sheet: "walk",
  frameCount: 2,
  columns: 2,
  rows: 1,
  cellWidth: 40,
  cellHeight: 60,
  sheetWidth: 84,
  sheetHeight: 64,
  fps: 8,
  loop: true,
  pivot: { x: 0.5, y: 0.9 },
  characterId: "hero",
  actionId: "walk",
  kind: "loop",
  canvas: { width: 40, height: 60, anchorType: "center", anchorX: 20, anchorY: 54 },
  pixelsPerUnit: 60,
  page: { image: "walk.png", sha256: "a".repeat(64), width: 84, height: 64 },
  frames: [
    { index: 0, sourceFrame: 1, x: 2, y: 2, w: 40, h: 60 },
    { index: 1, sourceFrame: 2, x: 44, y: 2, w: 40, h: 60 },
  ],
  order: [0, 1, 1],
  sourceFps: 24,
  stride: 2,
  pingpong: false,
  events: [{ name: "hit", pos: 1 }],
  registration: { baked: true, recipeVersion: 1, anchorAction: "walk", anchorHash: "h" },
  texture: { filter: "nearest", mipmaps: false, padding: 2, extrude: 1 },
  provenance: { matteVerdict: "keyed-accepted" },
  fingerprint: "f",
  source: "sprite-studio",
});

test("assertCompleteSheet accepts valid events and rejects every malformed one", () => {
  assert.equal(assertCompleteSheet(good()).events.length, 1);
  const broke = (events, why) =>
    assert.throws(
      () => assertCompleteSheet({ ...good(), events }),
      (e) => e.code === "BAD_FIELD",
      why,
    );
  broke([{ name: "hit", pos: 3 }], "pos past the order end is rejected, not clamped");
  broke([{ name: "hit", pos: -1 }], "negative pos");
  broke([{ name: "hit" }], "missing pos");
  broke([{ pos: 0 }], "missing name");
  broke([{ name: "bad name", pos: 0 }], "name with a space");
  broke([{ name: "a".repeat(65), pos: 0 }], "name too long");
  broke(["hit"], "an event that is not an object");
  broke([{ name: "hit", pos: 1.5 }], "non-integer pos");
});

// --- the selection recipe --------------------------------------------------------------------------

test("selectionRecipe drops a default stride/events so eventless hashes are unchanged", () => {
  const base = { cleanHash: "c", selectedSourceFrames: [1, 2, 3], pingpong: false };
  assert.equal(
    hashRecipe(selectionRecipe(base)),
    hashRecipe(selectionRecipe({ ...base, stride: 1, events: [] })),
  );
  assert.notEqual(
    hashRecipe(selectionRecipe(base)),
    hashRecipe(selectionRecipe({ ...base, stride: 2 })),
  );
  assert.notEqual(
    hashRecipe(selectionRecipe(base)),
    hashRecipe(selectionRecipe({ ...base, events: [{ name: "hit", pos: 0 }] })),
  );
});

// --- persistence, the sheet, and staleness ---------------------------------------------------------

const IDS = { characterId: "hero", actionId: "walk" };
const rev = (root) => readCharacter(root, "hero").rev;
const save = (root, over = {}) =>
  saveSelection(root, {
    ...IDS,
    takeId: "t-001",
    frames: [2, 4, 6, 8],
    fps: 8,
    pingpong: false,
    ifMatchRev: rev(root),
    now: NOW,
    ...over,
  });

test("validateSelection defaults, accepts and refuses stride/events", () => {
  assert.deepEqual(validateSelection({ frames: [1, 2], fps: 8, pingpong: false }, 4).stride, 1);
  assert.deepEqual(validateSelection({ frames: [1, 2], fps: 8, pingpong: false }, 4).events, []);
  const ok = validateSelection(
    { frames: [1, 2, 3], fps: 8, pingpong: false, stride: 2, events: [{ name: "hit", pos: 2 }] },
    4,
  );
  assert.deepEqual([ok.stride, ok.events], [2, [{ name: "hit", pos: 2 }]]);
  const bad = (over) =>
    assert.throws(
      () => validateSelection({ frames: [1, 2, 3], fps: 8, pingpong: false, ...over }, 4),
      (e) => e.code === "BAD_FIELD",
    );
  bad({ stride: 0 });
  bad({ stride: 2.5 });
  bad({ events: [{ name: "hit", pos: 3 }] }); // pos == frames.length is off the end
  bad({ events: [{ name: "bad name", pos: 0 }] });
  bad({ events: "hit" });
});

test("a saved stride/events round-trips through the selection and into the built sheet", () => {
  const { root } = makeRepo("ss-t16-build-");
  importFixtureTake(root, { count: 8, size: 96 });
  save(root, { stride: 2, events: [{ name: "hit", pos: 1 }] });
  const got = readSelection(root, IDS);
  assert.deepEqual([got.stride, got.events], [2, [{ name: "hit", pos: 1 }]]);
  approveClean(root, { ...IDS, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
  const { sheet } = buildSheet(root, { ...IDS, ifMatchRev: rev(root), now: NOW });
  assert.deepEqual([sheet.stride, sheet.events], [2, [{ name: "hit", pos: 1 }]]);
});

test("adding an event to the saved selection makes the built sheet stale (the existing rule)", () => {
  const { root } = makeRepo("ss-t16-stale-");
  importFixtureTake(root, { count: 8, size: 96 });
  save(root);
  approveClean(root, { ...IDS, takeId: "t-001", ifMatchRev: rev(root), now: NOW });
  buildSheet(root, { ...IDS, ifMatchRev: rev(root), now: NOW });
  assert.equal(readSheet(root, IDS).stale, false);
  save(root, { events: [{ name: "hit", pos: 1 }] });
  assert.equal(readSheet(root, IDS).stale, true, "the sheet is older than its selection now");
});

// --- adapters carry events; eventless output is byte-identical --------------------------------------

const godotMeta = (over = {}) => ({
  name: "walk",
  fps: 8,
  loop: true,
  cellWidth: 96,
  cellHeight: 96,
  canvas: { anchorX: 50, anchorY: 84 },
  page: { image: "walk.png" },
  frames: [
    { index: 0, x: 3, y: 3, w: 96, h: 96 },
    { index: 1, x: 103, y: 3, w: 96, h: 96 },
  ],
  order: [0, 1, 1],
  events: [],
  ...over,
});

test("Godot: events ride as one resource metadata line; no events -> byte-identical .tres", () => {
  const eventless = godotMeta();
  const withEv = godotMeta({ events: [{ name: "hit", pos: 1 }] });
  assert.equal(godotEventsMeta([eventless]), null);
  assert.equal(
    spriteFramesTres({ characterId: "hero", sheets: [eventless] }),
    spriteFramesTres({ characterId: "hero", sheets: [{ ...eventless, events: [] }] }),
  );
  const tres = spriteFramesTres({ characterId: "hero", sheets: [withEv] });
  assert.match(
    tres,
    /metadata\/sprite_studio_events = \{\n"walk": \[\{\n"name": "hit",\n"position": 1\n\}\]\n\}/,
  );
  // the eventless resource has no such line at all
  assert.equal(
    /sprite_studio_events/.test(spriteFramesTres({ characterId: "hero", sheets: [eventless] })),
    false,
  );
});

const rectMeta = (over = {}) => ({
  name: "walk",
  page: { image: "walk.png" },
  pixelsPerUnit: 42,
  pivot: { x: 0.5, y: 0.9 },
  sheetWidth: 200,
  sheetHeight: 100,
  frames: [
    { index: 0, x: 2, y: 2, w: 40, h: 60 },
    { index: 1, x: 44, y: 2, w: 40, h: 60 },
  ],
  order: [0, 1, 1],
  fps: 8,
  loop: true,
  events: [],
  ...over,
});

test("Unity: manifest carries per-action events; eventless manifest is byte-identical; builder sets AnimationEvents", () => {
  const eventless = unitySliceManifest("hero", [rectMeta()]);
  assert.equal("events" in eventless.actions[0], false, "no events key when there are none");
  assert.equal(
    JSON.stringify(unitySliceManifest("hero", [rectMeta()])),
    JSON.stringify(unitySliceManifest("hero", [rectMeta({ events: [] })])),
  );
  const withEv = unitySliceManifest("hero", [rectMeta({ events: [{ name: "hit", pos: 1 }] })]);
  assert.deepEqual(withEv.actions[0].events, [{ name: "hit", pos: 1 }]);
  const cs = rectBuilderCs("hero");
  assert.match(cs, /struct EventDef \{ public string name; public int pos; \}/);
  assert.match(cs, /AnimationUtility\.SetAnimationEvents\(clip, evts\)/);
  assert.match(
    cs,
    /new AnimationEvent \{ time = a\.events\[i\]\.pos \/ a\.fps, functionName = a\.events\[i\]\.name \}/,
  );
});

const phaserMeta = (over = {}) => ({
  name: "walk",
  page: { image: "walk.png" },
  pivot: { x: 0.5, y: 0.9 },
  sheetWidth: 200,
  sheetHeight: 100,
  frames: [
    { index: 0, x: 2, y: 2, w: 40, h: 60 },
    { index: 1, x: 44, y: 2, w: 40, h: 60 },
  ],
  order: [0, 1, 1],
  fps: 8,
  loop: true,
  events: [],
  ...over,
});

test("Phaser: an events array rides on the anim; eventless anims are byte-identical", () => {
  assert.equal("events" in phaserAnim(phaserMeta()), false);
  assert.equal(
    JSON.stringify(phaserAnim(phaserMeta())),
    JSON.stringify(phaserAnim(phaserMeta({ events: [] }))),
  );
  const withEv = phaserAnim(phaserMeta({ events: [{ name: "hit", pos: 1 }] }));
  assert.deepEqual(withEv.events, [{ name: "hit", index: 1 }]);
  // the whole anims file stays byte-identical for an eventless character
  assert.equal(
    JSON.stringify(phaserAnimsFile([phaserMeta()])),
    JSON.stringify(phaserAnimsFile([phaserMeta({ events: [] })])),
  );
});
