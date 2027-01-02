// proof-freshness: the code-only fingerprint, its cache (a wrong "unchanged" is worse than a slow
// answer), and the once-per-code-version memory.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  blockOnce,
  CODE_HASH_CACHE,
  codeRevision,
  PROOF_GATE,
  staleProof,
} from "./proof-freshness.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function project(files = {}) {
  const root = makeTempDir("pfresh-");
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  for (const [rel, body] of Object.entries({
    "Game/project.godot": "[application]\n",
    "Game/main.gd": "extends Node\n",
    "Game/ui/menu.tscn": "[gd_scene]\n",
    ...files,
  }))
    w(rel, body);
  const rev = (o = {}) => codeRevision({ root, engine: "godot", gameDir: "Game", ...o });
  return { root, w, rev };
}
// Hashing "10 s from now" makes fresh files old enough for the cache to trust them.
const later = { now: () => Date.now() + 10_000 };
const readCache = (root) => JSON.parse(readFileSync(join(root, CODE_HASH_CACHE), "utf8"));

test("the code revision moves on source and project files, never on docs, data or sidecars", () => {
  const { w, rev } = project();
  let last = rev().revision;
  const same = (rel) => {
    w(rel, `${rel} v2\n`);
    assert.equal(rev().revision, last, `${rel} is not code`);
  };
  const moves = (rel) => {
    w(rel, `${rel} v2\n`);
    const now = rev().revision;
    assert.notEqual(now, last, `${rel} is code`);
    last = now;
  };
  for (const f of ["docs/GDD.md", "README.md", "Game/README.md", "Game/a.png.import"]) same(f);
  for (const f of ["Game/main.gd.uid", "Game/levels.json", "Game/a.csv", "other/x.gd"]) same(f);
  for (const f of ["Game/.godot/x.gd", "Game/build/x.gd", "Game/node_modules/x.cs"]) same(f);
  same("Game/android/build/assets/main.gd");
  same("Game/android/build-4.7.1.stable/assets/main.gd");
  for (const f of ["Game/main.gd", "Game/project.godot", "Game/ui/menu.tscn"]) moves(f);
  moves("Game/scripts/build/tower.gd"); // a tool folder's name deeper in the game is game code
  moves("Game/New.GD");
});

test("Unity: scripts, scenes and package manifests are code; Library and .meta are not", () => {
  const { w, rev } = project();
  const unity = () => rev({ engine: "unity" }).revision;
  let last = unity();
  for (const f of ["Assets/A.cs", "Assets/M.unity", "Packages/manifest.json"]) {
    w(`Game/${f}`, "x");
    assert.notEqual(unity(), last, f);
    last = unity();
  }
  for (const f of ["Library/A.cs", "Assets/A.cs.meta", "Assets/data.json"]) {
    w(`Game/${f}`, "x");
    assert.equal(unity(), last, f);
  }
  assert.throws(() => rev({ engine: "unreal" }), /unknown engine/);
});

test("cache: a hit reads nothing; a changed, added or deleted file is seen", () => {
  const { root, w, rev } = project();
  const first = rev(later);
  assert.equal(first.hashed, 3);
  assert.deepEqual(rev(), { revision: first.revision, files: 3, hashed: 0 });
  w("Game/main.gd", "extends Node2D\n");
  const edited = rev(later);
  assert.equal(edited.hashed, 1);
  assert.notEqual(edited.revision, first.revision);
  w("Game/new.gd", "extends Node\n");
  const added = rev(later);
  assert.notEqual(added.revision, edited.revision);
  rmSync(join(root, "Game/new.gd"));
  assert.equal(rev(later).revision, edited.revision);
  assert.equal("new.gd" in readCache(root).entries, false, "a deleted file leaves the cache");
});

test("cache: a same-size edit is seen, with a new or a preserved modified time", () => {
  const { root, w, rev } = project();
  const f = join(root, "Game/main.gd");
  const old = new Date(Date.now() - 60_000);
  utimesSync(f, old, old);
  const first = rev(later);
  assert.equal(rev().hashed, 0, "control: the entry is trusted");
  const { mtime, mtimeMs, size } = statSync(f);
  w("Game/main.gd", "extends Nope\n");
  assert.equal(statSync(f).size, size);
  const sameSize = rev();
  assert.notEqual(sameSize.revision, first.revision, "same size, new modified time");
  w("Game/main.gd", "extends Node\n");
  utimesSync(f, mtime, mtime);
  assert.equal(rev(later).revision, first.revision, "control: restored and cached again");
  w("Game/main.gd", "extends Nope\n");
  utimesSync(f, mtime, mtime);
  assert.equal(statSync(f).mtimeMs, mtimeMs, "control: size and mtime are unchanged");
  assert.equal(rev().revision, sameSize.revision, "the change time gives it away");
});

test("cache: an edit in the same clock tick as the cache write is re-hashed", () => {
  const { root, w, rev } = project();
  const first = rev(); // real clock: every file is younger than the racy window
  const cache = readCache(root);
  w("Game/main.gd", "extends Nope\n");
  // The worst case: the edit left every stat field exactly as the cache recorded it.
  const { mtimeMs, ctimeMs, ino, size } = statSync(join(root, "Game/main.gd"));
  const at = Math.ceil(ctimeMs);
  Object.assign(cache.entries["main.gd"], { mtimeMs, ctimeMs, ino, size, at });
  writeFileSync(join(root, CODE_HASH_CACHE), JSON.stringify(cache));
  assert.notEqual(rev().revision, first.revision);
});

test("cache: damaged content means a full hash; trustCache:false reads all and heals it", () => {
  const { root, rev } = project();
  const first = rev(later);
  const good = readCache(root);
  const entry = good.entries["main.gd"];
  for (const damage of [
    "{ not json",
    "[]",
    JSON.stringify({ ...good, entries: null }),
    JSON.stringify({ ...good, version: 0 }),
    JSON.stringify({ ...good, gameDir: "Other" }),
  ]) {
    writeFileSync(join(root, CODE_HASH_CACHE), damage);
    assert.deepEqual(rev(later), first, damage);
  }
  const partly = { ...good.entries, "main.gd": { ...entry, hash: 7 }, "project.godot": null };
  writeFileSync(join(root, CODE_HASH_CACHE), JSON.stringify({ ...good, entries: partly }));
  assert.deepEqual(rev(later), { ...first, hashed: 2 });
  const forged = { ...good.entries, "main.gd": { ...entry, hash: "0".repeat(64) } };
  writeFileSync(join(root, CODE_HASH_CACHE), JSON.stringify({ ...good, entries: forged }));
  assert.deepEqual(rev({ ...later, trustCache: false }), first);
  assert.equal(readCache(root).entries["main.gd"].hash, entry.hash);
});

test("staleProof: names the sections on other code and those that carry no code version", () => {
  const on = (codeRevision) => ({ ok: true, provenance: { codeRevision } });
  assert.deepEqual(staleProof({ smoke: on("a"), tests: on("b"), capture: { ok: true } }, "a"), {
    stale: ["tests"],
    unknown: ["capture"],
  });
  assert.deepEqual(staleProof(null, "a"), { stale: [], unknown: [] });
});

test("blockOnce: once per feature and revision, also after other revisions; stamp:false spends nothing", () => {
  const { root } = project();
  const once = (revision, o = {}) => blockOnce({ root, featureId: "f1", revision, ...o });
  assert.equal(once("a", { stamp: false }), true);
  assert.equal(once("a"), true);
  assert.equal(once("a"), false);
  assert.equal(once("a", { stamp: false }), false);
  assert.equal(once("b"), true);
  assert.equal(once("a"), false, "going back to a reported version does not stop the turn again");
  assert.equal(once("a", { featureId: "f2" }), true);
});

test("blockOnce: a memory that cannot be saved never blocks (it would block every turn)", () => {
  const { root } = project();
  mkdirSync(join(root, PROOF_GATE), { recursive: true });
  assert.equal(blockOnce({ root, featureId: "f1", revision: "a" }), false);
});

test("speed: 3,000 unchanged files, median of 11 runs", (t) => {
  const { root, w, rev } = project();
  for (let i = 0; i < 2997; i++) w(`Game/s${i % 60}/f${i}.gd`, `extends Node\nvar n := ${i}\n`);
  const cold = performance.now();
  assert.equal(rev(later).hashed, 3000);
  const coldMs = performance.now() - cold;
  const runs = Array.from({ length: 11 }, () => {
    const at = performance.now();
    assert.equal(rev().hashed, 0);
    return performance.now() - at;
  }).sort((a, b) => a - b);
  t.diagnostic(
    `code revision over 3,000 files: median ${runs[5].toFixed(0)} ms, worst ${runs[10].toFixed(0)} ms, uncached ${coldMs.toFixed(0)} ms (goal: median under 300 ms)`,
  );
  assert.ok(runs[5] < 1000, `median ${runs[5]} ms`);
  rmSync(root, { recursive: true, force: true });
});
