// REAL temp dirs: the harness's own LICENSE, NOTICE and LICENSES/ land under .playdreams/ on every
// engine and profile, an update refreshes them there, eject removes them with .playdreams/, and
// nothing licence-related is written at (or taken from) the game's root, where the game's own
// LICENSE lives.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { eject } from "./eject.mjs";
import { harnessOwnedRoots, planMoves } from "./game-dir-doctor.mjs";
import { install, resolveDest } from "./install-into.mjs";
import { REPO_ROOT } from "./install-into-testkit.mjs";
import { isHarnessHomed } from "./lib/harness-home.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const GAME_LICENSE = "MIT License\n\nCopyright (c) the game's own author\n";
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => readFileSync(join(root, rel), "utf8");
const has = (root, rel) => existsSync(join(root, rel));

function makeSource({ licenceText = "MIT third party v1\n" } = {}) {
  const src = makeTempDir("licence-src-");
  put(src, "LICENSE", "Apache License\nVersion 2.0\n");
  put(src, "NOTICE", "PlayDreams Harness\nLicence text: LICENSES/a.txt\n");
  put(src, "LICENSES/a.txt", licenceText);
  put(src, ".playdreams/scripts/shared.mjs", "export const x = 1;\n");
  const files = ["LICENSE", "NOTICE", ".playdreams/scripts/shared.mjs"];
  const manifest = { templateVersion: "9.9.9", managed: { directories: ["LICENSES/"], files } };
  put(src, ".playdreams/template-manifest.json", `${JSON.stringify(manifest)}\n`);
  const profile = { include: ["LICENSE", "NOTICE", "LICENSES/"], entries: [] };
  put(src, ".playdreams/profiles/art/profile.json", `${JSON.stringify(profile)}\n`);
  return src;
}

function makeGame() {
  const t = makeTempDir("licence-game-");
  put(t, "LICENSE", GAME_LICENSE);
  return t;
}

const runInstall = (src, t, extra) =>
  install({ sourceRoot: src, targetRoot: t, gitTracked: () => new Set(), ...extra });

function assertPlaced(src, t) {
  for (const rel of ["LICENSE", "NOTICE", "LICENSES/a.txt"])
    assert.equal(read(t, `.playdreams/${rel}`), read(src, rel), `.playdreams/${rel}`);
  assert.equal(read(t, "LICENSE"), GAME_LICENSE, "the game's own LICENSE is untouched");
  assert.equal(has(t, "NOTICE"), false, "no NOTICE at the game root");
  assert.equal(has(t, "LICENSES"), false, "no LICENSES/ at the game root");
}

test("resolveDest homes LICENSE, NOTICE and LICENSES/ under .playdreams/, whatever gameDir is", () => {
  for (const gd of [".", "Game"]) {
    assert.equal(resolveDest("LICENSE", gd), ".playdreams/LICENSE");
    assert.equal(resolveDest("NOTICE", gd), ".playdreams/NOTICE");
    assert.equal(resolveDest("LICENSES\\a.txt", gd), ".playdreams/LICENSES/a.txt");
  }
  assert.equal(isHarnessHomed("docs/LICENSE"), false);
  assert.equal(resolveDest("CLAUDE.md", "Game"), "CLAUDE.md");
});

for (const [label, opts] of [
  ["godot", { engine: "godot" }],
  ["unity", { engine: "unity" }],
  ["web", { engine: "web" }],
  ["art profile", { engine: null, profile: "art" }],
]) {
  test(`${label}: install places the licence files under .playdreams/; an update refreshes them there`, () => {
    const src = makeSource();
    const t = makeGame();
    const report = runInstall(src, t, opts);
    assertPlaced(src, t);
    assert.deepEqual(report.staleRootSeeds, [], "the game's root LICENSE is not a stale seed");

    put(src, "LICENSES/a.txt", "MIT third party v2\n");
    runInstall(src, t, opts);
    assert.equal(read(t, ".playdreams/LICENSES/a.txt"), "MIT third party v2\n");
    assertPlaced(src, t);
  });
}

test("switching install profile never settles the game's root LICENSE", () => {
  const src = makeSource();
  const t = makeGame();
  // A game licensed with the very same Apache text: bytes match the source, still the game's.
  put(t, "LICENSE", read(src, "LICENSE"));
  runInstall(src, t, { engine: "godot", profile: "art" });
  assert.equal(read(t, "LICENSE"), read(src, "LICENSE"));
  runInstall(src, t, { engine: "godot", profile: "full" });
  assert.equal(has(t, "LICENSE"), true, "switching profile never deletes the root LICENSE");
});

test("eject removes the harness licence files with .playdreams/ and keeps the game's LICENSE", () => {
  const src = makeSource();
  const t = makeGame();
  runInstall(src, t, { engine: "godot" });
  const res = eject({
    root: t,
    apply: true,
    noGitCheck: true,
    backupRoot: makeTempDir("licence-backup-"),
  });
  assert.ok(res.remove.includes(".playdreams"));
  assert.equal(has(t, ".playdreams/LICENSE"), false);
  assert.equal(has(t, ".playdreams/NOTICE"), false);
  assert.equal(read(t, "LICENSE"), GAME_LICENSE);
});

test("game-dir doctor: a root LICENSE/NOTICE/LICENSES is the game's, and moves with it", () => {
  const owned = harnessOwnedRoots(REPO_ROOT, undefined, "godot");
  for (const n of ["LICENSE", "NOTICE", "LICENSES"]) assert.equal(owned.has(n), false, n);
  const t = makeGame();
  put(
    t,
    ".playdreams/template-manifest.json",
    read(REPO_ROOT, ".playdreams/template-manifest.json"),
  );
  put(t, "project.godot", "[application]\n");
  put(t, "main.gd", "extends Node\n");
  const { moves } = planMoves(t, ["project.godot"], "Game", { engine: "godot" });
  assert.ok(moves.includes("LICENSE"), `moves: ${moves.join(", ")}`);
});
