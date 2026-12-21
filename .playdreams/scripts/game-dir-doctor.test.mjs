// The doctor: the self-containment scan, the MOVE TEST, and the migration. The two parts
// that matter most are proved against real filesystems, not fakes: `git mv` preserving
// tracking (harness insight #113), and the move test actually copying the tree out and
// finding what a static scan cannot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  findMarkers,
  fix,
  gameFiles,
  gameRoots,
  harnessOwnedRoots,
  placementSettled,
  planMoves,
  projectRootOf,
  prove,
  rehomeGameFacingSeeds,
  runCombined,
  scan,
  trackedUnder,
  trackingVerdict,
} from "./game-dir-doctor.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function seed(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

function gitProject(files, config) {
  const dir = makeTempDir("gamedoctor-");
  seed(dir, files);
  mkdirSync(join(dir, ".playdreams", "var", "state"), { recursive: true });
  if (config) writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify(config));
  const git = (...args) =>
    execFileSync("git", args, { windowsHide: true, cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@t.t");
  git("config", "user.name", "t");
  git("add", "-A");
  git("commit", "-qm", "seed");
  return { dir, git };
}

const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });

// A game at the REPO ROOT — the reported defect. It contains .playdreams/, so it is not
// separable from the harness at all.
const GODOT_ROOT = {
  "project.godot": 'config_version=5\nconfig/features=PackedStringArray("4.6")\n',
  "scripts/player.gd": 'extends Node\nvar s = preload("res://scenes/main.tscn")\n',
  "scenes/main.tscn":
    '[gd_scene]\n[ext_resource type="Script" path="res://scripts/player.gd" id="1"]\n',
  "docs/GDD.md": "# GDD\n",
  "README.md": "# repo\n",
};

// A correctly-shaped, self-contained game under Game/.
const GODOT_CONTAINED = {
  "Game/project.godot": "config_version=5\n",
  "Game/scripts/player.gd": 'extends Node\nvar s = preload("res://scenes/main.tscn")\n',
  "Game/scenes/main.tscn": '[ext_resource type="Texture2D" path="res://art/hero.png" id="1"]\n',
  "Game/art/hero.png": "PNG",
};
const SUBDIR_CFG = { engine: "godot", gameDir: "Game", gameDirMode: "subdir" };

// ── the containment scan ──────────────────────────────────────────────────────

test("scan: a self-contained game under Game/ is OK", () => {
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "ok");
    assert.deepEqual(r.escapes, []);
    assert.deepEqual(r.harnessInside, []);
    assert.deepEqual(r.roots, ["Game"]);
  } finally {
    cleanup(dir);
  }
});

test("scan: the reported defect — a game rooted at the repo root is NOT PORTABLE", () => {
  const { dir } = gitProject(GODOT_ROOT, { engine: "godot" });
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "unrecorded-root");
    assert.ok(r.notes.some((n) => /NOT portable/.test(n)));
    assert.ok(r.notes.some((n) => /contains the harness/.test(n)));
    assert.deepEqual(r.misplaced, ["project.godot"]);
  } finally {
    cleanup(dir);
  }
});

test("scan: a RECORDED repo-root project is grandfathered but still reported non-portable", () => {
  // It must keep working (the gate never blocks it) — and it genuinely cannot satisfy
  // the rule, so the doctor says so plainly rather than pretending it is fine.
  const { dir } = gitProject(GODOT_ROOT, {
    engine: "godot",
    gameDir: ".",
    gameDirMode: "repo-root",
  });
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "not-portable");
    assert.ok(r.notes.some((n) => /GRANDFATHERED/.test(n)));
  } finally {
    cleanup(dir);
  }
});

test("scan: finds an ESCAPING REFERENCE inside a well-placed game", () => {
  const { dir } = gitProject(
    {
      ...GODOT_CONTAINED,
      "Game/scenes/level.tscn":
        '[ext_resource type="Texture2D" path="../../shared-art/x.png" id="1"]\n',
    },
    SUBDIR_CFG,
  );
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "not-portable");
    assert.equal(r.escapes.length, 1);
    assert.equal(r.escapes[0].file, "scenes/level.tscn");
    assert.equal(r.escapes[0].ref, "../../shared-art/x.png");
  } finally {
    cleanup(dir);
  }
});

test("scan: finds a HARNESS FILE inside the game directory", () => {
  const { dir } = gitProject(
    { ...GODOT_CONTAINED, "Game/CLAUDE.md": "# rules\n", "Game/.playdreams/config.json": "{}" },
    SUBDIR_CFG,
  );
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "not-portable");
    const offenders = r.harnessInside.map((h) => h.offender).sort();
    assert.deepEqual(offenders, [".playdreams", "CLAUDE.md"]);
  } finally {
    cleanup(dir);
  }
});

test("scan: a web prototypes workspace checks EACH prototype independently", () => {
  const { dir } = gitProject(
    {
      "prototypes/orbit/package.json": JSON.stringify({ dependencies: { phaser: "^4" } }),
      "prototypes/orbit/src/main.ts": 'import Phaser from "phaser";\nimport { a } from "./boot";',
      "prototypes/dash/package.json": JSON.stringify({ dependencies: { phaser: "^4" } }),
      "prototypes/dash/src/main.ts": 'import shared from "../../../tooling/shared";',
    },
    { engine: "web", gameDir: ".", gameDirMode: "prototypes-workspace" },
  );
  try {
    const r = scan(dir);
    assert.deepEqual(r.roots, ["prototypes/dash", "prototypes/orbit"]);
    assert.equal(r.verdict, "not-portable");
    assert.equal(r.escapes.length, 1);
    assert.equal(r.escapes[0].game, "prototypes/dash", "only the offending prototype is flagged");
    // And the NAME is never held against a web prototype.
    assert.deepEqual(r.nameAdvisories, []);
  } finally {
    cleanup(dir);
  }
});

test("scan: a non-preferred Godot directory name is an ADVISORY, not a verdict", () => {
  const { dir } = gitProject(
    { "MyGame/project.godot": "config_version=5\n", "MyGame/scripts/p.gd": "extends Node\n" },
    { engine: "godot", gameDir: "MyGame", gameDirMode: "subdir" },
  );
  try {
    const r = scan(dir);
    assert.equal(r.verdict, "ok", "the name does not make it non-portable");
    assert.equal(r.nameAdvisories.length, 1);
    assert.match(r.nameAdvisories[0], /preference, not a requirement/);
  } finally {
    cleanup(dir);
  }
});

test("scan: an unknown engine reports rather than guesses", () => {
  const { dir } = gitProject(GODOT_ROOT, {});
  try {
    assert.equal(scan(dir).verdict, "unknown-engine");
  } finally {
    cleanup(dir);
  }
});

test("gameFiles / gameRoots / findMarkers: the walk skips deps but NOT harness dirs", () => {
  const dir = makeTempDir("gamewalk-");
  try {
    seed(dir, {
      "Game/src/a.ts": "x",
      "Game/node_modules/p/i.js": "x",
      "Game/.playdreams/config.json": "{}",
      ".playdreams/code-templates/m/project.godot": "x",
    });
    const files = gameFiles(join(dir, "Game"));
    assert.ok(files.includes("src/a.ts"));
    assert.ok(files.includes(".playdreams/config.json"), "a harness dir inside the game IS walked");
    assert.ok(!files.some((f) => f.includes("node_modules")), "dependency trees are skipped");
    assert.deepEqual(
      findMarkers(dir, "godot"),
      ["Game/project.godot"].filter(() => false),
    );
    assert.deepEqual(gameRoots(dir, { gameDir: "Game", gameDirMode: "subdir" }), ["Game"]);
  } finally {
    cleanup(dir);
  }
});

test("projectRootOf: a marker path implies its project root", () => {
  assert.equal(projectRootOf("godot", "project.godot"), "");
  assert.equal(projectRootOf("godot", "Game/project.godot"), "Game");
  assert.equal(projectRootOf("unity", "Game/ProjectSettings/ProjectVersion.txt"), "Game");
});

// ── THE MOVE TEST ─────────────────────────────────────────────────────────────

test("prove: FAILS when the copied game still carries the harness (a repo-root game)", () => {
  // The acceptance test, run against the exact shape the user complained about: copying
  // the "game" copies .playdreams/ with it, so it is not separable. No engine needed —
  // the copy itself proves it.
  const { dir } = gitProject(GODOT_ROOT, {
    engine: "godot",
    gameDir: ".",
    gameDirMode: "repo-root",
  });
  try {
    const r = prove(dir);
    assert.equal(r.status, "fail");
    assert.match(r.detail, /still contains \.playdreams\/ — it is not separable/);
  } finally {
    cleanup(dir);
  }
});

test("prove: a contained Godot game reaches the engine step (SKIPPED without a binary, never a pass)", () => {
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  const saved = { bin: process.env.GODOT_BIN, ed: process.env.GODOT_EDITOR_PATH };
  process.env.GODOT_BIN = undefined;
  delete process.env.GODOT_BIN;
  delete process.env.GODOT_EDITOR_PATH;
  try {
    const r = prove(dir);
    assert.equal(r.status, "skipped", "no binary → SKIPPED, and never reported as a pass");
    assert.match(r.detail, /--headless --path .* --import --quit/);
  } finally {
    if (saved.bin !== undefined) process.env.GODOT_BIN = saved.bin;
    if (saved.ed !== undefined) process.env.GODOT_EDITOR_PATH = saved.ed;
    cleanup(dir);
  }
});

test("prove: the copy is REAL — the isolated tree contains the game and nothing else", () => {
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  delete process.env.GODOT_BIN;
  delete process.env.GODOT_EDITOR_PATH;
  try {
    let seen = 0;
    const r = prove(dir, "Game", {
      onCopy: (copy, tmp) => {
        seen++;
        assert.ok(existsSync(join(copy, "project.godot")), "the game came across");
        assert.ok(existsSync(join(copy, "art", "hero.png")), "its assets came across");
        assert.ok(!existsSync(join(tmp, ".playdreams")), "the harness did NOT");
        assert.ok(!existsSync(join(copy, ".playdreams")));
      },
    });
    assert.equal(seen, 1);
    assert.ok(!existsSync(r.tmp), "the out-of-project copy never outlives the run");
  } finally {
    cleanup(dir);
  }
});

test("prove: an exit-0 Godot run that logged resource errors is a FAIL, not a pass", () => {
  // THE REGRESSION THIS PINS: on the first live run this reported PASS while the import
  // logged "Error importing 'res://art/hero.png'". Godot writes resource failures to
  // STDERR and still exits 0, and the old code read only stdout via execFileSync — so the
  // check could not see the failure it existed to catch.
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  process.env.GODOT_BIN = "fake-godot";
  try {
    for (const stderrText of [
      "ERROR: Error importing 'res://art/hero.png'.",
      "ERROR: Failed to load resource: res://scenes/main.tscn",
      "ERROR: res://scenes/main.tscn:1 - Parse Error: Unrecognized file type",
    ]) {
      const r = prove(dir, "Game", {
        // Exit 0, and the message ONLY on stderr — exactly Godot's real behaviour.
        execFn: () => ({ status: 0, out: `Godot Engine v4.6\n${stderrText}\n` }),
      });
      assert.equal(r.status, "fail", stderrText);
      assert.match(r.detail, /not self-contained/);
    }
  } finally {
    delete process.env.GODOT_BIN;
    cleanup(dir);
  }
});

test("prove: a clean Godot import is a PASS; a non-zero exit is a FAIL", () => {
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  process.env.GODOT_BIN = "fake-godot";
  try {
    assert.equal(
      prove(dir, "Game", { execFn: () => ({ status: 0, out: "Godot Engine v4.6\n" }) }).status,
      "pass",
    );
    assert.equal(prove(dir, "Game", { execFn: () => ({ status: 1, out: "boom" }) }).status, "fail");
  } finally {
    delete process.env.GODOT_BIN;
    cleanup(dir);
  }
});

test("prove: Godot is BOOTED, not just imported — an ext_resource escape only shows on boot", () => {
  // Verified against Godot 4.6.2: `--import` scans assets and never loads the main scene,
  // so a scene pointing at ../../shared-art/x.png imports silently while the game is
  // broken; the BOOT reports "Resource file not found: res://../shared-art/outside.png".
  // The import alone would have been a move test that passes on the exact defect it exists
  // to catch, so both phases run and the boot is the one that proves it.
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  process.env.GODOT_BIN = "fake-godot";
  try {
    const phases = [];
    const r = prove(dir, "Game", {
      execFn: (_cmd, args) => {
        const phase = args.includes("--import") ? "import" : "boot";
        phases.push(phase);
        return {
          status: 0,
          out:
            phase === "boot"
              ? "ERROR: Parse Error: [ext_resource] referenced non-existent resource at: res://../shared-art/outside.png."
              : "Godot Engine v4.6\n",
        };
      },
    });
    assert.deepEqual(phases, ["import", "boot"], "import runs first, then the boot that proves it");
    assert.equal(r.status, "fail");
    assert.match(r.detail, /booted with resource errors/);
  } finally {
    delete process.env.GODOT_BIN;
    cleanup(dir);
  }
});

test("runCombined: BOTH streams are returned, so stderr can never be invisible", () => {
  const r = runCombined(process.execPath, [
    "-e",
    'process.stdout.write("OUT");process.stderr.write("ERR")',
  ]);
  assert.equal(r.status, 0);
  assert.match(r.out, /OUT/);
  assert.match(r.out, /ERR/, "stderr MUST be captured — the false-PASS bug lived here");
});

// ── the plan + the migration ──────────────────────────────────────────────────

test("planMoves: harness infrastructure stays, the game moves", () => {
  const dir = makeTempDir("gameplan-");
  try {
    seed(dir, { ...GODOT_ROOT, ".playdreams/config.json": "{}", "CLAUDE.md": "x" });
    const { dest, moves } = planMoves(dir, ["project.godot"], "Game", { engine: "godot" });
    assert.equal(dest, "Game");
    assert.deepEqual(moves, ["project.godot", "scenes", "scripts"]);
    for (const stays of [".playdreams", "docs", "CLAUDE.md", "README.md"])
      assert.ok(!moves.includes(stays), `${stays} must stay`);
  } finally {
    cleanup(dir);
  }
});

test("harnessOwnedRoots: derived from the real template manifest, not a guess", () => {
  const owned = harnessOwnedRoots();
  for (const n of [".playdreams", "_bmad", "CLAUDE.md", ".mcp.json", "docs", ".git"])
    assert.ok(owned.has(n), n);
  assert.ok(!owned.has("scripts"), "game code is never harness-owned");
});

test("fix: relocates with git mv, PRESERVES TRACKING, and the result is portable", () => {
  const { dir, git } = gitProject(GODOT_ROOT, { engine: "godot" });
  delete process.env.GODOT_BIN;
  delete process.env.GODOT_EDITOR_PATH;
  try {
    assert.ok(git("ls-files").includes("project.godot"));

    const r = fix(dir, { to: "Game" });
    assert.equal(r.fixed, true);

    // The game moved; the harness stayed.
    assert.ok(existsSync(join(dir, "Game", "project.godot")));
    assert.ok(existsSync(join(dir, "Game", "scripts", "player.gd")));
    assert.ok(!existsSync(join(dir, "project.godot")));
    assert.ok(existsSync(join(dir, "docs", "GDD.md")));
    assert.ok(existsSync(join(dir, ".playdreams", "config.json")));

    // THE CHECK: every previously-tracked file is tracked at its NEW path.
    assert.equal(r.verification.tracking.ok, true, r.verification.tracking.reason);
    const after = new Set(git("ls-files").split(/\r?\n/).filter(Boolean));
    assert.ok(after.has("Game/project.godot"));
    assert.ok(after.has("Game/scripts/player.gd"));
    assert.equal(r.fallbacks.length, 0);

    assert.equal(r.verification.engine.ok, true, r.verification.engine.reason);

    // THE POINT OF THE WHOLE EXERCISE: the tree is now separable. Without a Godot binary
    // the engine step is SKIPPED, but the harness-absence half of the move test still ran
    // and no longer fails — which is precisely what changed.
    assert.notEqual(r.verification.portable.status, "fail", r.verification.portable.detail);
    assert.equal(r.verification.containment.ok, true, JSON.stringify(r.verification.containment));

    const cfg = JSON.parse(readFileSync(join(dir, ".playdreams", "config.json"), "utf8"));
    assert.equal(cfg.gameDir, "Game");
    assert.equal(cfg.gameDirMode, "subdir");
    assert.equal(scan(dir).verdict, "ok");
  } finally {
    cleanup(dir);
  }
});

test("fix: an UNTRACKED file moves too, and is reported as not-via-git-mv", () => {
  const { dir } = gitProject(GODOT_ROOT, { engine: "godot" });
  try {
    writeFileSync(join(dir, "scratch.tres"), "local");
    const r = fix(dir, { to: "Game", verify: false });
    assert.ok(existsSync(join(dir, "Game", "scratch.tres")));
    assert.deepEqual(r.fallbacks, ["scratch.tres"]);
    assert.equal(r.verification.tracking.ok, true);
  } finally {
    cleanup(dir);
  }
});

test("fix: reports outside references git mv cannot fix", () => {
  const { dir } = gitProject(
    { ...GODOT_ROOT, ".gitignore": "scripts/generated/\n*.tmp\n" },
    { engine: "godot" },
  );
  try {
    const r = fix(dir, { to: "Game", verify: false });
    assert.ok(r.manualFollowUps.some((f) => /\.gitignore: scripts\/generated\//.test(f)));
  } finally {
    cleanup(dir);
  }
});

test("fix: a move cannot fix an ESCAPING REFERENCE, and says so instead of pretending", () => {
  const { dir } = gitProject(
    {
      ...GODOT_CONTAINED,
      "Game/scenes/level.tscn": '[ext_resource path="../../shared/x.png" id="1"]\n',
    },
    SUBDIR_CFG,
  );
  try {
    const r = fix(dir, { to: "Game", verify: false });
    assert.equal(r.fixed, false);
    assert.match(r.note, /which a move cannot fix/);
    assert.equal(r.escapes.length, 1);
  } finally {
    cleanup(dir);
  }
});

test("trackingVerdict: a dropped index entry is a FAILURE, not a warning", () => {
  assert.equal(trackingVerdict(["a.gd"], ["Game/a.gd"], "Game").ok, true);
  const bad = trackingVerdict(["a.gd", "b.gd"], ["Game/a.gd"], "Game");
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.lost, ["b.gd"]);
  assert.match(bad.reason, /use git mv/);
});

// ── THE WRITER FIX: re-homing a stranded game-facing seed ─────────────────────

test("rehomeGameFacingSeeds: moves a stranded seed into the game dir, keeping it TRACKED", () => {
  // The writer bug: install-into ships the capture autoload before /new-game records the
  // game dir, so on a fresh project it lands at the repo root — a file the GAME needs,
  // outside the game directory, put there by the harness itself.
  const { dir, git } = gitProject(
    { "autoloads/screenshot.gd": "extends Node\n", "Game/project.godot": "config_version=5\n" },
    { engine: "godot" },
  );
  try {
    assert.ok(git("ls-files").includes("autoloads/screenshot.gd"));
    const r = rehomeGameFacingSeeds(dir, ".", "Game");
    assert.deepEqual(r.failed, []);
    assert.deepEqual(r.moved, [
      { from: "autoloads/screenshot.gd", to: "Game/autoloads/screenshot.gd" },
    ]);
    assert.ok(existsSync(join(dir, "Game", "autoloads", "screenshot.gd")));
    assert.ok(!existsSync(join(dir, "autoloads", "screenshot.gd")));
    // git mv, not a plain rename — the index entry must survive (insight #113).
    const tracked = git("ls-files");
    assert.ok(tracked.includes("Game/autoloads/screenshot.gd"));
    assert.ok(!tracked.includes("\nautoloads/screenshot.gd"));
  } finally {
    cleanup(dir);
  }
});

test("rehomeGameFacingSeeds: no-ops safely — same dir, repo-root target, nothing stranded", () => {
  const { dir } = gitProject({ "Game/project.godot": "x" }, { engine: "godot" });
  try {
    assert.deepEqual(rehomeGameFacingSeeds(dir, ".", ".").moved, [], "same dir");
    assert.deepEqual(rehomeGameFacingSeeds(dir, "Game", ".").moved, [], "repo-root target");
    assert.deepEqual(rehomeGameFacingSeeds(dir, ".", "Game").moved, [], "nothing stranded");
  } finally {
    cleanup(dir);
  }
});

test("rehomeGameFacingSeeds: never clobbers a seed already in the game dir", () => {
  const { dir } = gitProject(
    {
      "autoloads/screenshot.gd": "OLD\n",
      "Game/autoloads/screenshot.gd": "CURRENT\n",
    },
    { engine: "godot" },
  );
  try {
    assert.deepEqual(rehomeGameFacingSeeds(dir, ".", "Game").moved, []);
    assert.match(readFileSync(join(dir, "Game", "autoloads", "screenshot.gd"), "utf8"), /CURRENT/);
  } finally {
    cleanup(dir);
  }
});

// ── the non-Write door ────────────────────────────────────────────────────────

test("placementSettled: an EMPTY project with no recorded decision is UNSETTLED", () => {
  const { dir } = gitProject({ "docs/GDD.md": "# GDD\n" }, { engine: "godot" });
  try {
    const s = placementSettled(dir);
    assert.equal(s.settled, false);
    assert.equal(s.verdict, "unrecorded");
  } finally {
    cleanup(dir);
  }
});

test("placementSettled: settled once a self-contained game dir is recorded", () => {
  const { dir } = gitProject(GODOT_CONTAINED, SUBDIR_CFG);
  try {
    assert.equal(placementSettled(dir).settled, true);
  } finally {
    cleanup(dir);
  }
});

test("placementSettled: an unknown engine never blocks a clone", () => {
  const { dir } = gitProject({ "docs/GDD.md": "x" }, {});
  try {
    assert.equal(placementSettled(dir).settled, true);
  } finally {
    cleanup(dir);
  }
});

// ── Existing-game install plan, Task 3: the exact tracking check ──────────────

test("trackedUnder: exact index entries (path, mode, blob), non-ASCII paths unquoted", () => {
  const { dir } = gitProject({
    "art/café.png": "png",
    "Assets/hero.png": "png2",
    "Assets/hero.png.meta": "guid: 1234\n",
  });
  try {
    const before = trackedUnder(dir, ["art", "Assets"]);
    assert.deepEqual(
      before.map((e) => e.path).sort(),
      ["Assets/hero.png", "Assets/hero.png.meta", "art/café.png"],
      "the non-ASCII path is listed exactly, never as a quoted string",
    );
    for (const e of before) {
      assert.equal(e.mode, "100644");
      assert.match(e.blob, /^[0-9a-f]{40,64}$/);
    }
    const moved = (keep) => before.filter(keep).map((e) => ({ ...e, path: `Game/${e.path}` }));
    assert.equal(
      trackingVerdict(
        before,
        moved(() => true),
        "Game",
      ).ok,
      true,
    );
    const noCafe = trackingVerdict(
      before,
      moved((e) => e.path !== "art/café.png"),
      "Game",
    );
    assert.equal(noCafe.ok, false);
    assert.deepEqual(noCafe.lost, ["art/café.png"]);
    const noMeta = trackingVerdict(
      before,
      moved((e) => !e.path.endsWith(".meta")),
      "Game",
    );
    assert.equal(noMeta.ok, false, "a Unity .meta dropped from the index fails the check");
    const changed = moved(() => true).map((e) =>
      e.path.endsWith("hero.png") ? { ...e, blob: "0".repeat(40) } : e,
    );
    const v = trackingVerdict(before, changed, "Game");
    assert.equal(v.ok, false, "a different blob at the new path is not the same file");
    assert.deepEqual(v.changed, ["Assets/hero.png"]);
  } finally {
    cleanup(dir);
  }
});

test("fix: a sparse checkout is refused before any move", () => {
  const { dir, git } = gitProject(GODOT_ROOT, { engine: "godot" });
  try {
    git("config", "core.sparseCheckout", "true");
    const r = fix(dir, { to: "Game", verify: false });
    assert.equal(r.fixed, false);
    assert.match(r.error, /sparse/i);
    assert.ok(existsSync(join(dir, "project.godot")), "nothing moved");
    assert.ok(!existsSync(join(dir, "Game")), "no destination created");
  } finally {
    cleanup(dir);
  }
});

test("fix: a gitlink (submodule) inside the move set is refused before any move", () => {
  const { dir, git } = gitProject(GODOT_ROOT, { engine: "godot" });
  try {
    const sha = git("rev-parse", "HEAD").trim();
    git("update-index", "--add", "--cacheinfo", `160000,${sha},vendor/sub`);
    git("commit", "-qm", "gitlink");
    mkdirSync(join(dir, "vendor", "sub"), { recursive: true }); // a checked-out submodule dir
    const r = fix(dir, { to: "Game", verify: false });
    assert.equal(r.fixed, false);
    assert.match(r.error, /vendor\/sub/);
    assert.ok(existsSync(join(dir, "project.godot")), "nothing moved");
  } finally {
    cleanup(dir);
  }
});

// ── Existing-game install plan, Task 4: the planner decides ownership per file ─

// The harness's own manifest in the fixture, so "harness-owned" is read the way an installed
// project reads it: the seeds under autoloads/ and the visual manifest under tests/.
const FIXTURE_MANIFEST = JSON.stringify({
  managed: {
    directories: [],
    files: ["autoloads/screenshot.gd", "tests/visual/manifest.json", "CLAUDE.md"],
  },
});

test("fix: a game's own autoloads/ and tests/ move with it; every autoload resolves", () => {
  const { dir } = gitProject(
    {
      ...GODOT_ROOT,
      "project.godot":
        'config_version=5\n[autoload]\nPlayer="*res://autoloads/player.gd"\nScreenshot="*res://autoloads/screenshot.gd"\n',
      "autoloads/player.gd": "extends Node\n",
      "autoloads/screenshot.gd": "extends Node\n",
      "tests/test_x.gd": "extends GutTest\n",
      "tests/visual/manifest.json": "{}\n",
      ".playdreams/template-manifest.json": FIXTURE_MANIFEST,
    },
    { engine: "godot" },
  );
  try {
    const r = fix(dir, { to: "Game", verify: false });
    assert.equal(r.fixed, true, r.error);
    for (const f of ["autoloads/player.gd", "tests/test_x.gd", "scripts/player.gd"])
      assert.ok(existsSync(join(dir, "Game", f)), `game file ${f} moved into Game/`);
    const godot = readFileSync(join(dir, "Game", "project.godot"), "utf8");
    const autoloads = [...godot.matchAll(/"\*res:\/\/([^"]+)"/g)].map((m) => m[1]);
    assert.ok(autoloads.length >= 2, "the fixture registers autoloads");
    for (const a of autoloads)
      assert.ok(existsSync(join(dir, "Game", a)), `autoload ${a} resolves`);
    assert.ok(existsSync(join(dir, "tests", "visual", "manifest.json")), "a harness file stays");
    assert.ok(!existsSync(join(dir, "Game", "tests", "visual")), "and is not copied into the game");
    assert.equal(r.verification.tracking.ok, true, r.verification.tracking.reason);
  } finally {
    cleanup(dir);
  }
});

test("fix: a same-engine sibling project beside a root game is never a move source", () => {
  const { dir } = gitProject(
    { ...GODOT_ROOT, "tools/project.godot": "config_version=5\n", "tools/t.gd": "extends Node\n" },
    { engine: "godot" },
  );
  try {
    const r = fix(dir, { to: "Game", verify: false });
    assert.equal(r.fixed, true, r.error);
    assert.ok(existsSync(join(dir, "Game", "project.godot")));
    assert.ok(existsSync(join(dir, "tools", "project.godot")), "the sibling stays where it is");
    assert.ok(!existsSync(join(dir, "Game", "tools")));
  } finally {
    cleanup(dir);
  }
});

test("scan: with two nested projects, the unselected one is a sibling, not misplaced", () => {
  const { dir } = gitProject(
    { "a/project.godot": "config_version=5\n", "b/project.godot": "config_version=5\n" },
    { engine: "godot", gameDir: "a", gameDirMode: "subdir" },
  );
  try {
    const r = scan(dir);
    assert.deepEqual(r.misplaced, []);
    assert.deepEqual(r.siblings, ["b"]);
    assert.notEqual(r.verdict, "misplaced");
    assert.equal(fix(dir, { to: "a", verify: false }).fixed, false, "nothing to move");
    assert.ok(existsSync(join(dir, "b", "project.godot")));
  } finally {
    cleanup(dir);
  }
});

test("fix: a root entry the user deselected stays where it is", () => {
  const { dir } = gitProject({ ...GODOT_ROOT, "art/hero.png": "png" }, { engine: "godot" });
  try {
    const r = fix(dir, { to: "Game", verify: false, exclude: ["art"] });
    assert.equal(r.fixed, true, r.error);
    assert.ok(existsSync(join(dir, "art", "hero.png")), "the deselected entry stays");
    assert.ok(existsSync(join(dir, "Game", "scripts", "player.gd")), "the rest moved");
  } finally {
    cleanup(dir);
  }
});
