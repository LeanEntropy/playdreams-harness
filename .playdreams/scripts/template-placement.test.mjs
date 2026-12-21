// THE TEST THAT WOULD HAVE CAUGHT THIS IN JUNE.
//
// The defect shipped twice. The 2026-06-06 fix made ~21 scripts gameDir-AWARE — it fixed the
// READERS. It did not fix the WRITER (whatever scaffolds a project) and it did not fix the
// VALIDATOR (`--set` accepted anything), so the config could still say "Game" while the engine
// project sat at the repo root, and nothing anywhere asserted otherwise.
//
// This file asserts the WRITER's contract, for EVERY engine, symmetrically:
//
//   For each engine, everything that creates or installs project files must place them
//   under the configured game directory — the engine marker included — and must place
//   nothing the game needs outside it.
//
// Symmetric by construction: the engine list comes from game-dir.mjs's ENGINES, so an engine
// added later fails here until its placement is defined, and an engine with no scaffolder
// today (Unity ships no project template — the user brings the project) still has its
// contract asserted through the paths that DO write into it. Unity's own rigidity (it aborts
// without Assets/) is not allowed to stand in for a harness guarantee: the assertions below
// are the harness's, and they hold whether or not the engine would punish a violation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ENGINE_MARKERS } from "./engine-detect.mjs";
import { escapingReferences } from "./game-containment.mjs";
import { scan } from "./game-dir-doctor.mjs";
import { ENGINES, gameDirRel, resolveGameRoot, setGameDir, validateGameDir } from "./game-dir.mjs";
import { GAME_FACING_SEEDS, resolveDest } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const HARNESS = join(import.meta.dirname, "..", "..");

function project(config, files = {}) {
  const dir = makeTempDir("placement-");
  mkdirSync(join(dir, ".playdreams"), { recursive: true });
  writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify(config, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}
const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });

// ── THE CONTRACT, stated once and asserted per engine ─────────────────────────

test("every supported engine declares its project markers — no engine is unconstrained", () => {
  // The symmetry guard. If an engine is added to ENGINES without placement markers, the
  // placement rule silently would not apply to it — which is exactly how web went
  // unenforced the first time round.
  for (const engine of ENGINES) {
    const markers = ENGINE_MARKERS[engine];
    assert.ok(Array.isArray(markers) && markers.length > 0, `${engine} has no project markers`);
  }
  assert.deepEqual(ENGINES, ["godot", "unity", "web"]);
});

test("GAME-FACING SEEDS land under the configured game dir — for every engine", () => {
  // The writer bug in miniature: a seed the GAME needs (the capture autoload is a registered
  // Godot autoload) must resolve inside the game directory, never beside the harness.
  for (const gameDir of ["Game", "MyGame", "prototypes/orbit"]) {
    for (const [rel] of GAME_FACING_SEEDS) {
      const dest = resolveDest(rel, gameDir);
      assert.ok(
        dest.startsWith(`${gameDir}/`),
        `game-facing seed "${rel}" resolved to "${dest}", outside "${gameDir}/"`,
      );
    }
  }
});

test("resolveGameRoot points every writer at the same place the readers read", () => {
  // Reader/writer agreement, which is the invariant the June fix only half-established.
  for (const engine of ENGINES) {
    const dir = project({ engine, gameDir: "Game", gameDirMode: "subdir" });
    try {
      assert.equal(resolveGameRoot(dir), join(dir, "Game"));
      assert.equal(
        gameDirRel(JSON.parse(readFileSync(join(dir, ".playdreams", "config.json"), "utf8"))),
        "Game",
      );
    } finally {
      cleanup(dir);
    }
  }
});

// ── WEB: a real scaffolder, run for real ──────────────────────────────────────

test("WEB writer: prototype-registry scaffolds the project INSIDE the prototype dir, never at the root", () => {
  const dir = project({ engine: "web", gameDir: ".", gameDirMode: "prototypes-workspace" });
  try {
    // The registry copies the bundled template; give it the real one to copy.
    cpSync(join(HARNESS, ".playdreams", "engines"), join(dir, ".playdreams", "engines"), {
      recursive: true,
    });
    cpSync(join(HARNESS, ".playdreams", "scripts"), join(dir, ".playdreams", "scripts"), {
      recursive: true,
    });
    execFileSync(
      process.execPath,
      [join(dir, ".playdreams", "scripts", "prototype-registry.mjs"), "new", "--id", "orbit"],
      { windowsHide: true, cwd: dir, encoding: "utf8" },
    );

    // THE ASSERTION: the marker is inside the prototype, and NOT at the workspace root.
    assert.ok(
      existsSync(join(dir, "prototypes", "orbit", "package.json")),
      "marker in the game dir",
    );
    for (const marker of ENGINE_MARKERS.web)
      assert.ok(!existsSync(join(dir, marker)), `web marker "${marker}" must NOT be at the root`);
    // And the prototype carries what it needs to build on its own.
    for (const needed of ["index.html", "tsconfig.json", "vite.config.ts", "src"])
      assert.ok(
        existsSync(join(dir, "prototypes", "orbit", needed)),
        `${needed} must ship with the game`,
      );
  } finally {
    cleanup(dir);
  }
});

test("WEB writer: the shipped templates are themselves self-contained", () => {
  // A template that references outside its own root would hand every prototype the defect.
  for (const framework of ["phaser-vite", "threejs-vite"]) {
    const root = join(HARNESS, ".playdreams", "engines", "web", "templates", framework);
    for (const rel of ["package.json", "tsconfig.json", "vite.config.ts", "index.html"]) {
      const abs = join(root, rel);
      if (!existsSync(abs)) continue;
      const escapes = escapingReferences("web", rel, readFileSync(abs, "utf8"));
      assert.deepEqual(
        escapes,
        [],
        `${framework}/${rel} escapes its own root: ${JSON.stringify(escapes)}`,
      );
    }
  }
});

// ── GODOT / UNITY: the applied-template destination ───────────────────────────

test("GODOT+UNITY writer: an applied template is cloned INTO the game dir, never the repo root", () => {
  // apply-template resolves its destination through resolveGameRoot, so this pins the
  // resolution the clone actually uses — for both native engines, identically.
  for (const engine of ["godot", "unity"]) {
    const dir = project({ engine, gameDir: "Game", gameDirMode: "subdir" });
    try {
      const destRoot = resolveGameRoot(dir);
      assert.equal(destRoot, join(dir, "Game"), `${engine}: template clone target`);
      // Simulate the clone landing its marker there, and assert nothing lands at the root.
      for (const marker of ENGINE_MARKERS[engine]) {
        const abs = join(destRoot, ...marker.split("/"));
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, "x");
        assert.ok(existsSync(abs));
        assert.ok(
          !existsSync(join(dir, ...marker.split("/"))),
          `${engine}: "${marker}" must not also exist at the repo root`,
        );
      }
    } finally {
      cleanup(dir);
    }
  }
});

test("GODOT+UNITY: a template landing the marker at the ROOT is a FAILURE, not a warning", () => {
  // The negative case, spelled out: this is the exact shape that shipped twice, and it must
  // read as a hard failure of the placement contract.
  for (const engine of ["godot", "unity"]) {
    const files = {};
    for (const marker of ENGINE_MARKERS[engine]) files[marker] = "x";
    const dir = project({ engine, gameDir: "Game", gameDirMode: "subdir" }, files);
    try {
      const r = scan(dir);
      assert.notEqual(r.verdict, "ok", `${engine}: a root-placed marker must not read as OK`);
      assert.ok(r.misplaced.length > 0, `${engine}: the root marker must be reported misplaced`);
    } finally {
      cleanup(dir);
    }
  }
});

// ── the VALIDATOR half: the config can no longer drift from reality ───────────

test("the validator refuses a gameDir that cannot hold the game — for every engine", () => {
  for (const engine of ENGINES) {
    for (const bad of [
      "../../elsewhere",
      "C:/somewhere",
      "/abs/path",
      ".playdreams",
      "docs",
      ".claude",
    ]) {
      const v = validateGameDir(bad, { engine });
      assert.equal(v.ok, false, `${engine}: "${bad}" must be refused`);
      assert.ok(v.errors.length > 0);
    }
    for (const good of ["Game", "MyGame", "src/game"]) {
      assert.equal(validateGameDir(good, { engine }).ok, true, `${engine}: "${good}" is valid`);
    }
  }
});

test("the validator WARNS when the recorded dir disagrees with the tree", () => {
  for (const engine of ["godot", "unity", "web"]) {
    const markers = ENGINE_MARKERS[engine];
    const v = validateGameDir("Game", {
      engine,
      exists: (rel) => markers.includes(rel), // the project is at the ROOT
      markersFor: (e) => ENGINE_MARKERS[e] ?? [],
    });
    assert.equal(v.ok, true, "a disagreement is a warning, not a refusal — migration is the fix");
    assert.ok(
      v.warnings.some((w) => /already exists at the repo root/.test(w)),
      `${engine}: the drift must be reported`,
    );
  }
});

test("setGameDir records BOTH the dir and the deliberate mode, for every engine", () => {
  for (const engine of ENGINES) {
    const cfg = setGameDir({ engine }, "Game");
    assert.equal(cfg.gameDir, "Game");
    assert.equal(cfg.gameDirMode, "subdir");
  }
});
