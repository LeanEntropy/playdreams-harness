// sprite-record-io (plan 2026-11-20 §6.2-6.3, S1): one committed bundle per sprite at
// art/sprites/<id>/. Saves land only in the resolved target through resolveWritePath, guard `rev`
// (If-Match), leave an unchanged record byte-identical, and verify the pool on read.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveWriteTarget, targetForRoot } from "./art-write-root.mjs";
import { snapshotTree, worktreeLayout } from "./lib/art-write-testkit.mjs";
import { sampleSprite, sha, spriteProject } from "./lib/sprite-record-testkit.mjs";
import { bundlePaths, listSprites, readSprite, saveSprite } from "./sprite-record-io.mjs";

const NOW = Date.parse("2026-11-20T10:00:00Z");
const code = (c) => (e) => e?.code === c;
const opts = (extra = {}) => ({ now: NOW, capBytes: 1024, ...extra });
const none = new Map();

test("bundlePaths names the committed bundle under art/sprites/<id>/", () => {
  const p = bundlePaths("/r", "cafe-sparrow");
  assert.equal(p.dir, "art/sprites/cafe-sparrow");
  assert.equal(p.json, "art/sprites/cafe-sparrow/cafe-sparrow.sprite.json");
  assert.equal(p.framesDir, "art/sprites/cafe-sparrow/frames");
  assert.equal(p.sourcesDir, "art/sprites/cafe-sparrow/sources");
  assert.throws(() => bundlePaths("/r", "../evil"), code("BAD_ID"));
});

test("a saved record reads back equal, with every pool frame verified", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const r = saveSprite(targetForRoot(root), doc, frames, none, opts());
  assert.deepEqual(r, {
    path: bundlePaths(root, doc.id).json,
    rev: 1,
    changed: true,
    localSources: [],
  });
  const back = readSprite(root, r.path);
  assert.deepEqual(back.missing, []);
  assert.equal(back.doc.rev, 1);
  assert.equal(back.doc.lineage.updatedAt, new Date(NOW).toISOString());
  assert.deepEqual({ ...back.doc, rev: 0, lineage: doc.lineage }, doc);
  for (const [k, b] of frames)
    assert.deepEqual(readFileSync(join(root, "art/sprites/cafe-sparrow/frames", `${k}.png`)), b);
});

test("a missing or altered pool frame is reported in `missing`", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const { path } = saveSprite(targetForRoot(root), doc, frames, none, opts());
  const [k1, k2] = [...frames.keys()];
  rmSync(join(root, "art/sprites/cafe-sparrow/frames", `${k1}.png`));
  writeFileSync(join(root, "art/sprites/cafe-sparrow/frames", `${k2}.png`), "tampered");
  assert.deepEqual(readSprite(root, path).missing.sort(), [k1, k2].sort());
});

test("a frame id collision with different bytes is refused", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const [k] = frames.keys();
  const t = targetForRoot(root);
  const wrong = new Map(frames).set(k, Buffer.from("other bytes"));
  assert.throws(() => saveSprite(t, doc, wrong, none, opts()), code("FRAME_COLLISION"));
  // Bytes already on disk under the same id but different content: refused, not overwritten.
  mkdirSync(join(root, "art/sprites/cafe-sparrow/frames"), { recursive: true });
  writeFileSync(join(root, "art/sprites/cafe-sparrow/frames", `${k}.png`), "squatter");
  assert.throws(() => saveSprite(t, doc, frames, none, opts()), code("FRAME_COLLISION"));
  assert.equal(
    readFileSync(join(root, "art/sprites/cafe-sparrow/frames", `${k}.png`), "utf8"),
    "squatter",
  );
  assert.equal(existsSync(join(root, bundlePaths(root, doc.id).json)), false);
});

test("a pool frame with no bytes given or on disk is refused", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const partial = new Map([...frames].slice(1));
  assert.throws(
    () => saveSprite(targetForRoot(root), doc, partial, none, opts()),
    code("BAD_SPRITE"),
  );
});

test("If-Match: a stale rev is a 409 REVISION_CONFLICT", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const t = targetForRoot(root);
  saveSprite(t, doc, frames, none, opts({ ifMatchRev: 0 }));
  assert.throws(
    () => saveSprite(t, { ...doc, displayName: "x" }, frames, none, opts({ ifMatchRev: 0 })),
    (e) => e.code === "REVISION_CONFLICT" && e.status === 409,
  );
  const r = saveSprite(t, { ...doc, displayName: "x" }, frames, none, opts({ ifMatchRev: 1 }));
  assert.equal(r.rev, 2);
  assert.equal(r.changed, true);
});

test("an unchanged save leaves every byte and the rev unchanged", () => {
  const root = spriteProject("s1-io-");
  const { doc, frames } = sampleSprite();
  const t = targetForRoot(root);
  saveSprite(t, doc, frames, none, opts());
  const before = snapshotTree(root, [".playdreams"]);
  const again = readSprite(root, bundlePaths(root, doc.id).json).doc;
  const r = saveSprite(t, again, new Map(), none, opts({ now: NOW + 60_000, ifMatchRev: 1 }));
  assert.deepEqual(r, {
    path: bundlePaths(root, doc.id).json,
    rev: 1,
    changed: false,
    localSources: [],
  });
  assert.deepEqual(snapshotTree(root, [".playdreams"]), before);
});

test("a save lands only in the resolved target checkout, via resolveWritePath", () => {
  const L = worktreeLayout("s1-io-wt-");
  const target = resolveWriteTarget(L.main, { workdir: L.a }, { runGit: L.runGit });
  const mainBefore = snapshotTree(L.main, [".playdreams", ".git"]);
  const { doc, frames } = sampleSprite();
  saveSprite(target, doc, frames, none, opts());
  assert.ok(existsSync(join(L.a, bundlePaths(L.a, doc.id).json)));
  assert.deepEqual(snapshotTree(L.main, [".playdreams", ".git"]), mainBefore);
  assert.throws(
    () => saveSprite({ root: L.a }, doc, frames, none, opts()),
    code("WORKDIR_REQUIRED"),
  );
});

test("a bundle dir that links outside the target is refused", (t) => {
  const root = spriteProject("s1-io-");
  const outside = spriteProject("s1-io-out-");
  mkdirSync(join(root, "art"), { recursive: true });
  try {
    symlinkSync(outside, join(root, "art", "sprites"), "junction");
  } catch {
    t.skip("cannot create a link here");
    return;
  }
  const { doc, frames } = sampleSprite();
  assert.throws(
    () => saveSprite(targetForRoot(root), doc, frames, none, opts()),
    code("PATH_ESCAPE"),
  );
  assert.deepEqual([...snapshotTree(outside).keys()], []);
});

test(".gdignore is written when the Godot gameDir is the repo root, not otherwise", () => {
  const { doc, frames } = sampleSprite();
  const atRoot = spriteProject("s1-io-", { engine: "godot", gameDir: "." });
  saveSprite(targetForRoot(atRoot), doc, frames, none, opts());
  assert.ok(existsSync(join(atRoot, "art", "sprites", ".gdignore")));
  const sub = spriteProject("s1-io-", { engine: "godot", gameDir: "Game" });
  saveSprite(targetForRoot(sub), doc, frames, none, opts());
  assert.equal(existsSync(join(sub, "art", "sprites", ".gdignore")), false);
});

test("a store-held source clip is copied in, hash-checked; one over the cap stays local", () => {
  const root = spriteProject("s1-io-");
  const store = join(root, ".playdreams", "var", "jen", "sprite-studio", "clips");
  mkdirSync(store, { recursive: true });
  const clip = Buffer.from("mp4-bytes");
  writeFileSync(join(store, "take.mp4"), clip);
  const { doc, frames } = sampleSprite();
  const t = targetForRoot(root);
  const src = new Map([["s1", { abs: join(store, "take.mp4"), sha256: sha(clip), ext: "mp4" }]]);
  const r = saveSprite(t, doc, frames, src, opts());
  const rel = `art/sprites/cafe-sparrow/sources/s1-${sha(clip).slice(0, 12)}.mp4`;
  assert.deepEqual(readFileSync(join(root, rel)), clip);
  const back = readSprite(root, r.path).doc;
  assert.equal(back.sources.s1.path, rel);
  assert.equal(back.sources.s1.sha256, sha(clip));
  assert.equal(back.sources.s1.local, undefined);

  const bad = new Map([["s1", { ...src.get("s1"), sha256: "c".repeat(64) }]]);
  assert.throws(() => saveSprite(t, doc, frames, bad, opts()), code("SOURCE_CHANGED"));
  const badExt = new Map([["s1", { ...src.get("s1"), ext: "../mp4" }]]);
  assert.throws(() => saveSprite(t, doc, frames, badExt, opts()), code("BAD_SPRITE"));

  const big = spriteProject("s1-io-");
  const bigStore = join(big, ".playdreams", "var", "jen", "sprite-studio", "clips");
  mkdirSync(bigStore, { recursive: true });
  writeFileSync(join(bigStore, "take.mp4"), clip);
  const bigSrc = new Map([
    ["s1", { abs: join(bigStore, "take.mp4"), sha256: sha(clip), ext: "mp4" }],
  ]);
  const rb = saveSprite(targetForRoot(big), doc, frames, bigSrc, opts({ capBytes: 4 }));
  assert.deepEqual(rb.localSources, ["s1"]);
  const kept = readSprite(big, rb.path).doc.sources.s1;
  assert.equal(kept.local, true);
  assert.equal(kept.path, ".playdreams/var/jen/sprite-studio/clips/take.mp4");
  assert.equal(existsSync(join(big, "art/sprites/cafe-sparrow/sources")), false);
});

test("listSprites lists every readable bundle with its states and a thumbnail frame", () => {
  const root = spriteProject("s1-io-");
  const t = targetForRoot(root);
  const a = sampleSprite("cafe-sparrow");
  const b = sampleSprite("ember", [Buffer.from("e1")]);
  b.doc.states = [
    { ...b.doc.states[1], frames: [{ frame: [...b.frames.keys()][0], durationMs: 50 }] },
  ];
  saveSprite(t, a.doc, a.frames, none, opts());
  saveSprite(t, b.doc, b.frames, none, opts());
  mkdirSync(join(root, "art/sprites/broken"), { recursive: true });
  writeFileSync(join(root, "art/sprites/broken/broken.sprite.json"), "{nope");
  const list = listSprites(root);
  assert.deepEqual(
    list.map((s) => [s.id, s.displayName, s.states]),
    [
      ["cafe-sparrow", "Café sparrow", ["fly", "idle"]],
      ["ember", "Café sparrow", ["idle"]],
    ],
  );
  assert.equal(list[0].path, bundlePaths(root, "cafe-sparrow").json);
  assert.equal(
    list[0].thumbFrame,
    `art/sprites/cafe-sparrow/frames/${[...a.frames.keys()][0]}.png`,
  );
  assert.deepEqual(listSprites(spriteProject("s1-io-")), []);
});
