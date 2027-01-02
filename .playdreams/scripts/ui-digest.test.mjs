import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { colourPng } from "./lib/reference-stage-fixture.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { startFeature } from "./scope-state-cli.mjs";
import { readUiBaseline, stampUiBaseline, UI_BASELINE } from "./ui-baseline.mjs";
import { diffUiFiles, UI_HASH_CACHE, UI_POLICY, uiFiles, uiSnapshot } from "./ui-digest.mjs";

const SCOPE_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");

function project(gameDir = ".") {
  const root = makeTempDir("pd-uid-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  const g = gameDir === "." ? "" : `${gameDir}/`;
  w(".playdreams/config.json", JSON.stringify({ engine: "godot", gameDir }));
  w(`${g}project.godot`, "[application]\n");
  w(`${g}scenes/ui/menu.tscn`, "[gd_scene]\n");
  w(`${g}art/hero.png`, colourPng(1));
  w(`${g}scripts/player.gd`, "extends Node\n");
  return { root, w, g };
}

test("one policy: the classifier's Jen set; harness paths, caches and import sidecars excluded", () => {
  const { root, w } = project();
  w(".playdreams/seed/art-direction.json", "{}"); // Jen-class by basename, but harness state
  w("art/.import/hero.png-abc.stex", "x"); // engine cache inside a Jen-class dir
  w("art/hero.png.import", "[remap]\n"); // import sidecar
  w("scenes/ui/menu.tscn.uid", "uid://x\n");
  w("art/ui/panel.png.meta", "guid: 1\n");
  assert.deepEqual(uiFiles(root), ["art/hero.png", "scenes/ui/menu.tscn"]);
});

test("import sidecar churn never changes the digest; CRLF flips do not either", () => {
  const { root, w } = project();
  const before = uiSnapshot(root).uiDigest;
  w("art/hero.png.import", "[remap]\nimporter=texture\n");
  w("art/hero.png.import", "[remap]\nimporter=texture\nreimported=1\n");
  w("scripts/player.gd", "extends Node2D\n"); // dev-class
  w("scenes/ui/menu.tscn", "[gd_scene]\r\n");
  assert.equal(uiSnapshot(root).uiDigest, before);
  w("scenes/ui/menu.tscn", "[gd_scene load_steps=2]\n");
  assert.notEqual(uiSnapshot(root).uiDigest, before);
});

test("git-ignored UI assets are INCLUDED (the engine loads them); git init/commit does not move the digest", () => {
  const { root, w } = project();
  const before = uiSnapshot(root);
  const git = (...a) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-C", root, ...a], {
      windowsHide: true,
      stdio: "pipe",
    });
  git("init", "-q");
  w(".gitignore", "art/generated/\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  assert.equal(
    uiSnapshot(root).uiDigest,
    before.uiDigest,
    "no-git -> git transition is a non-event",
  );
  w("art/generated/bg.png", colourPng(2));
  assert.ok(uiFiles(root).includes("art/generated/bg.png"), "ignored, but shipped by the engine");
  assert.notEqual(uiSnapshot(root).uiDigest, before.uiDigest);
});

test("hash cache: an old, unchanged file is not re-read; a same-size edit with a new mtime is", () => {
  const { root, w } = project();
  const old = new Date(Date.now() - 60_000);
  for (const f of ["art/hero.png", "scenes/ui/menu.tscn"]) utimesSync(path.join(root, f), old, old);
  const first = uiSnapshot(root);
  assert.equal(first.hashed, 2);
  const cache = JSON.parse(readFileSync(path.join(root, UI_HASH_CACHE), "utf8"));
  assert.equal(cache.policy, UI_POLICY);
  const second = uiSnapshot(root);
  assert.equal(second.hashed, 0, "every entry came from the cache");
  assert.equal(second.uiDigest, first.uiDigest);
  w("scenes/ui/menu.tscn", "[gd_scenX]\n"); // same size, fresh mtime
  const third = uiSnapshot(root);
  assert.equal(third.hashed, 1);
  assert.notEqual(third.uiDigest, first.uiDigest);
});

test("racy-git rule: a same-size edit that keeps the SAME mtime right after hashing is re-read", () => {
  const { root } = project();
  const f = path.join(root, "scenes/ui/menu.tscn");
  const sec = Math.floor(Date.now() / 1000) - 1; // a whole second (the cache compares exact mtimes)
  utimesSync(f, sec, sec);
  // The hash moment is pinned 1 s after that mtime, inside the 2 s racy window. On the real clock
  // the margin was whatever remained of the current second (0-1000 ms), so a stall before hashing
  // under a loaded full suite aged the mtime out of the window and the test judged the stall.
  const first = uiSnapshot(root, { now: () => sec * 1000 + 1000 });
  assert.equal(statSync(f).mtimeMs, sec * 1000);
  writeFileSync(f, "[gd_scenX]\n"); // same size
  utimesSync(f, sec, sec); // and the exact mtime the cache recorded
  assert.notEqual(
    uiSnapshot(root).uiDigest,
    first.uiDigest,
    "a too-fresh cache entry is never trusted",
  );
});

test("deleting the LAST UI file is a change: the baseline's list catches it", () => {
  const { root } = project();
  const b = stampUiBaseline(root, "F-1");
  rmSync(path.join(root, "art"), { recursive: true });
  rmSync(path.join(root, "scenes"), { recursive: true });
  const cur = uiSnapshot(root);
  assert.equal(cur.count, 0);
  assert.notEqual(cur.uiDigest, b.uiDigest);
  assert.deepEqual(diffUiFiles(b.files, cur.files).removed, [
    "art/hero.png",
    "scenes/ui/menu.tscn",
  ]);
});

test("stampUiBaseline records digest, file list, policy and (absent git) a null revision", () => {
  const { root } = project("Game");
  const b = stampUiBaseline(root, "F-2", { now: () => new Date("2026-10-17T00:00:00.000Z") });
  assert.equal(b.policy, UI_POLICY);
  assert.deepEqual(Object.keys(b.files), ["Game/art/hero.png", "Game/scenes/ui/menu.tscn"]);
  assert.equal(b.gitRevision, null);
  assert.deepEqual(readUiBaseline(root), b);
});

test("startFeature: fresh lifecycle; refuses to restart an in-flight feature", () => {
  const s = { feature: { id: "F-1", status: "built", fixAttempts: 2 } };
  assert.throws(() => startFeature(s, "F-1"), /in flight/);
  const n = startFeature(s, "F-2", { title: "Shop" });
  assert.deepEqual(
    { id: n.feature.id, title: n.feature.title, status: n.feature.status },
    { id: "F-2", title: "Shop", status: null },
  );
  assert.equal(n.feature.fixAttempts, 0);
  assert.equal(startFeature({ feature: { id: "F-1", status: "done" } }, "F-1").feature.id, "F-1");
});

test("CLI: set-feature --start writes the ledger feature AND its UI baseline", () => {
  const { root, w } = project();
  w(SCOPE_STATE, JSON.stringify({ lane: "production", feature: { id: null, status: null } }));
  execFileSync(process.execPath, [SCOPE_CLI, "set-feature", "--start", "F-9"], {
    windowsHide: true,
    cwd: root,
    env: spawnEnvForTests(),
    stdio: "pipe",
  });
  assert.equal(JSON.parse(readFileSync(path.join(root, SCOPE_STATE), "utf8")).feature.id, "F-9");
  const b = JSON.parse(readFileSync(path.join(root, UI_BASELINE), "utf8"));
  assert.equal(b.featureId, "F-9");
  assert.equal(b.count, 2);
});
