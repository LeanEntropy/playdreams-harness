// Store <-> sprite record (plan 2026-11-20 §6.3, S2): a store character becomes a record (one state
// per action with a selection, per-position durations, the source clip and its provenance) and a
// record hydrates a store character that saves back to the same bytes.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { targetForRoot } from "./art-write-root.mjs";
import {
  C,
  clipTake,
  FLY_CLIP,
  GENERATED,
  select,
  twoActionStore,
} from "./lib/sprite-record-store-testkit.mjs";
import { sampleSprite, sha, spriteProject } from "./lib/sprite-record-testkit.mjs";
import { makeRepo, STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { readSprite, saveSprite } from "./sprite-record-io.mjs";
import { validateSprite } from "./sprite-record-schema.mjs";
import { spriteToStore, storeToSprite } from "./sprite-record-store.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { movePosition, readSelection } from "./sprite-studio-selection.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { takeFrames } from "./sprite-studio-takes.mjs";

const T = Date.parse("2026-11-20T10:00:00Z");
const LINKED = "w-0123456789ab";

test("a two-action store character becomes a two-state record with sources and provenance", () => {
  const { root, fly } = twoActionStore("s2-two-");
  const { doc, frames, sources } = storeToSprite(root, C);
  validateSprite(doc);
  assert.deepEqual([doc.id, doc.displayName], [C, "Café sparrow"]);
  assert.deepEqual(
    doc.states.map((s) => [s.name, s.direction, s.fps, s.loop]),
    [
      ["fly", "pingpong", 12, true],
      ["land", "forward", 24, true],
    ],
  );
  const [flyS, landS] = doc.states;
  // A legacy selection: the hold 2,2 is one entry of round(2 × 1000 / 12) ms; events follow it.
  assert.deepEqual(
    flyS.frames.map((e) => e.durationMs),
    [83, 167, 83],
  );
  assert.deepEqual(flyS.events, [{ name: "flap", pos: 1 }]);
  assert.deepEqual(flyS.source, {
    ref: flyS.source.ref,
    inSec: 0,
    outSec: 0.067,
    sampledFps: 30,
    cleanRecipeHash: fly.recipeHash,
  });
  assert.deepEqual(
    landS.frames.map((e) => e.durationMs),
    [20, 30],
  );
  assert.equal(landS.source.sampledFps, 24);
  const flySrc = doc.sources[flyS.source.ref];
  const g = flySrc.generation;
  assert.equal(flySrc.sha256, sha(FLY_CLIP));
  assert.deepEqual(
    [g.model, g.provider, g.prompt, g.negativePrompt, g.seed, g.costUsd, g.requestId],
    [
      "wan-2.5",
      "fal",
      { user: "a sparrow flaps", sent: GENERATED.request.prompt },
      "blur",
      7,
      0.13,
      "req-1",
    ],
  );
  // The store-held clip is handed to saveSprite to copy; the gallery clip is referenced in place.
  assert.deepEqual([...sources.keys()], [flyS.source.ref]);
  assert.equal(sources.get(flyS.source.ref).ext, "mp4");
  const landSrc = doc.sources[landS.source.ref];
  assert.deepEqual([landSrc.path, landSrc.artId], ["art/ui/wip/land.mp4", "a-land"]);
  // Every pool frame has bytes; the pool holds 3 fly + 2 land frames.
  assert.equal(Object.keys(doc.frames).length, 5);
  for (const id of Object.keys(doc.frames)) assert.ok(frames.has(id), id);
  assert.equal(doc.frames[flyS.frames[0].frame].w, 32);
});

test("a legacy selection's runs become one entry each of round(run × 1000 / fps) ms", () => {
  const { root } = makeRepo("s2-legacy-");
  const t = clipTake(root, {
    actionId: "walk",
    count: 3,
    size: 16,
    clip: Buffer.from("c"),
    record: {},
  });
  select(root, "walk", t.takeId, { frames: [1, 1, 1, 2, 3, 3], fps: 7 });
  const { doc } = storeToSprite(root, C);
  assert.deepEqual(
    doc.states[0].frames.map((e) => e.durationMs),
    [429, 143, 286],
  );
});

function loadedRecord(prefix) {
  const bundle = spriteProject(`${prefix}b-`);
  const { doc, frames } = sampleSprite(C);
  const saved = saveSprite(targetForRoot(bundle), doc, frames, new Map(), { now: T });
  const { root } = makeRepo(`${prefix}s-`);
  const onDisk = readSprite(bundle, saved.path).doc;
  return { bundle, root, saved, onDisk, bytes: readFileSync(join(bundle, saved.path)) };
}

test("record → store → record with no edit is byte-identical, 20 ms and 30 ms included", () => {
  const { bundle, root, saved, onDisk, bytes } = loadedRecord("s2-same-");
  assert.deepEqual(spriteToStore(root, onDisk, bundle).characterId, C);
  const sel = readSelection(root, { characterId: C, actionId: "fly" });
  assert.deepEqual(sel.durationsMs, [20, 30, 42]);
  assert.equal(sel.pingpong, true);
  const out = storeToSprite(root, C, { prior: onDisk });
  const r = saveSprite(targetForRoot(bundle), out.doc, out.frames, out.sources, {
    now: T + 60_000,
    ifMatchRev: onDisk.rev,
  });
  assert.equal(r.changed, false);
  assert.equal(r.rev, saved.rev);
  assert.deepEqual(readFileSync(join(bundle, saved.path)), bytes);
});

test("record → store → move one frame → record keeps both durations exact", () => {
  const { bundle, root, onDisk } = loadedRecord("s2-edit-");
  spriteToStore(root, onDisk, bundle);
  const sel = readSelection(root, { characterId: C, actionId: "fly" });
  const moved = movePosition(sel, 1, 0); // [b 30, a 20, a 42]
  select(root, "fly", sel.takeId, {
    frames: moved.frames,
    fps: moved.fps,
    pingpong: moved.pingpong,
    events: moved.events,
    durationsMs: moved.durationsMs,
  });
  const { doc } = storeToSprite(root, C, { prior: onDisk });
  const [a, b] = Object.keys(onDisk.frames);
  assert.deepEqual(doc.states[0].frames, [
    { frame: b, durationMs: 30 },
    { frame: a, durationMs: 20 },
    { frame: a, durationMs: 42 },
  ]);
  assert.deepEqual(doc.states[0].events, [{ name: "flap", pos: 0 }]);
  assert.equal(doc.states[0].direction, "pingpong");
  assert.deepEqual(doc.states[1], onDisk.states[1]); // the one-frame idle state survives as is
  const r = saveSprite(targetForRoot(bundle), doc, new Map(), new Map(), { now: T + 1 });
  assert.equal(r.changed, true);
});

test("a store-held clip is copied into the bundle; a clean checkout with no store plays it", () => {
  const { root } = twoActionStore("s2-copy-");
  const bundle = spriteProject("s2-copy-b-");
  const out = storeToSprite(root, C);
  const r = saveSprite(targetForRoot(bundle), out.doc, out.frames, out.sources, { now: T });
  const ref = out.doc.states[0].source.ref;
  const rec = readSprite(bundle, r.path).doc;
  assert.match(rec.sources[ref].path, /^art\/sprites\/sparrow\/sources\//);
  // A clean checkout: the bundle alone, and a store that has never seen this sprite.
  const clean = spriteProject("s2-copy-clean-");
  cpSync(join(bundle, "art"), join(clean, "art"), { recursive: true });
  const back = readSprite(clean, r.path);
  assert.deepEqual(back.missing, []);
  assert.deepEqual(readFileSync(join(clean, back.doc.sources[ref].path)), FLY_CLIP);
  const store = join(clean, STORE_REL);
  mkdirSync(store, { recursive: true });
  initStore(store, STORE_DEPS);
  spriteToStore(store, back.doc, clean);
  const sel = readSelection(store, { characterId: C, actionId: "fly" });
  const take = takeFrames(store, { characterId: C, actionId: "fly", takeId: sel.takeId });
  assert.ok(take.clipUrl, "the loaded fly take has its clip");
  assert.ok(existsSync(join(paths(store).takeDir(C, "fly", sel.takeId), "clip.mp4")));
});

test("a clip over the cap stays local with local: true", () => {
  // The store lives in the repo's own studio home, so a local clip is named relative to it.
  const { repo: bundle, root } = twoActionStore("s2-cap-");
  const out = storeToSprite(root, C);
  const ref = out.doc.states[0].source.ref;
  const r = saveSprite(targetForRoot(bundle), out.doc, out.frames, out.sources, {
    now: T,
    capBytes: 4,
  });
  assert.deepEqual(r.localSources, [ref]);
  const kept = readSprite(bundle, r.path).doc.sources[ref];
  assert.equal(kept.local, true);
  assert.ok(kept.path.startsWith(".playdreams/var/jen/sprite-studio/sparrow/actions/fly/"));
  assert.equal(existsSync(join(bundle, "art/sprites/sparrow/sources")), false);
});

test("per-checkout selection state: each checkout saves and loads its own", () => {
  const { root } = makeRepo("s2-checkout-");
  const t = clipTake(root, {
    actionId: "walk",
    count: 4,
    size: 16,
    clip: Buffer.from("c"),
    record: {},
  });
  select(root, "walk", t.takeId, { frames: [1, 2], fps: 10 });
  const target = { checkoutId: LINKED };
  select(root, "walk", t.takeId, { frames: [4, 3, 2], fps: 10, durationsMs: [5, 6, 7] }, target);
  const ms = (d) => d.states[0].frames.map((e) => e.durationMs);
  assert.deepEqual(ms(storeToSprite(root, C).doc), [100, 100]);
  assert.deepEqual(ms(storeToSprite(root, C, { checkoutId: LINKED }).doc), [5, 6, 7]);
  // A load into the linked checkout sets that checkout's selection only.
  const { bundle, onDisk } = loadedRecord("s2-checkout-l-");
  const { root: r2 } = makeRepo("s2-checkout-2-");
  spriteToStore(r2, onDisk, bundle, { checkoutId: LINKED });
  assert.equal(readSelection(r2, { characterId: C, actionId: "fly" }), null);
  assert.deepEqual(
    readSelection(r2, { characterId: C, actionId: "fly", checkoutId: LINKED }).durationsMs,
    [20, 30, 42],
  );
  assert.equal(storeToSprite(r2, C).doc.states.length, 0);
  assert.deepEqual(
    storeToSprite(r2, C, { checkoutId: LINKED, prior: onDisk }).doc.states,
    onDisk.states,
  );
});
