import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  ENGINES,
  GAME_DIR_DEFAULT,
  GAME_DIR_MODES,
  gameDirMode,
  gameDirRel,
  modeForDir,
  normalizeDir,
  persistConfig,
  placementAction,
  projectEngine,
  readConfig,
  readScopeState,
  resolveGameRoot,
  resolveProjectEngine,
  setGameDir,
  validateGameDir,
} from "./game-dir.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("gameDirRel: absent/empty config → repo root '.'", () => {
  assert.equal(gameDirRel(null), ".");
  assert.equal(gameDirRel({}), ".");
  assert.equal(gameDirRel({ gameDir: "" }), ".");
  assert.equal(gameDirRel({ gameDir: "   " }), ".");
});

test("gameDirRel: explicit gameDir wins", () => {
  assert.equal(gameDirRel({ gameDir: "Game" }), "Game");
  assert.equal(gameDirRel({ gameDir: "src/app" }), "src/app");
});

test("gameDirRel: unityProjectDir is honored as a legacy alias", () => {
  assert.equal(gameDirRel({ unityProjectDir: "Game" }), "Game");
  // gameDir takes precedence over the legacy alias when both are present.
  assert.equal(gameDirRel({ gameDir: "New", unityProjectDir: "Old" }), "New");
});

test("normalizeDir: backslashes, trailing slashes, empty", () => {
  assert.equal(normalizeDir("Game\\"), "Game");
  assert.equal(normalizeDir("a\\b\\"), "a/b");
  assert.equal(normalizeDir("Game/"), "Game");
  assert.equal(normalizeDir(""), ".");
});

test("setGameDir: returns a copy with normalized gameDir; does not mutate", () => {
  const cfg = { engine: "godot" };
  const next = setGameDir(cfg, "Game/");
  assert.equal(next.gameDir, "Game");
  assert.equal(next.engine, "godot");
  assert.equal(cfg.gameDir, undefined); // original untouched
});

// --- gameDirMode: the placement decision, recorded rather than defaulted ---

test("gameDirMode: absent/typo'd → 'unset', never a guessed mode", () => {
  assert.equal(gameDirMode(null), "unset");
  assert.equal(gameDirMode({}), "unset");
  assert.equal(gameDirMode({ gameDir: "Game" }), "unset", "a gameDir alone is not a recorded mode");
  assert.equal(gameDirMode({ gameDirMode: "subdirr" }), "unset");
  for (const m of GAME_DIR_MODES) assert.equal(gameDirMode({ gameDirMode: m }), m);
});

test("modeForDir: '.' implies repo-root, anything else a subdir", () => {
  assert.equal(modeForDir("."), "repo-root");
  assert.equal(modeForDir(""), "repo-root");
  assert.equal(modeForDir("Game"), "subdir");
  assert.equal(modeForDir("src/game/"), "subdir");
});

test("setGameDir: records the mode alongside the dir", () => {
  assert.deepEqual(setGameDir({}, "Game"), { gameDir: "Game", gameDirMode: "subdir" });
  assert.deepEqual(setGameDir({}, "."), { gameDir: ".", gameDirMode: "repo-root" });
  // An explicit repo-root choice is DIFFERENT from an unset default, which is the point.
  assert.equal(gameDirMode(setGameDir({}, ".")), "repo-root");
});

test("setGameDir: prototypes-workspace pins gameDir to '.'", () => {
  const cfg = setGameDir({ engine: "web" }, "whatever", { mode: "prototypes-workspace" });
  assert.equal(cfg.gameDir, ".");
  assert.equal(cfg.gameDirMode, "prototypes-workspace");
  assert.equal(cfg.engine, "web");
});

test("setGameDir: an unknown mode throws rather than being written", () => {
  assert.throws(() => setGameDir({}, "Game", { mode: "somewhere" }), /Unknown gameDirMode/);
});

// --- the SET-TIME VALIDATOR: `--set` used to accept anything at all ---

test("validateGameDir: REFUSES a path that cannot hold the game", () => {
  // Every one of these was silently written to config before, and every reader downstream
  // then resolved against it.
  for (const [bad, why] of [
    ["../../elsewhere", /escapes the repo/],
    ["..", /escapes the repo/],
    ["a/../../b", /escapes the repo/],
    ["C:/somewhere", /absolute path/],
    ["/abs/path", /absolute path/],
    [".playdreams", /harness\/infrastructure/],
    [".claude", /harness\/infrastructure/],
    ["docs", /harness\/infrastructure/],
    ["node_modules", /harness\/infrastructure/],
  ]) {
    const v = validateGameDir(bad);
    assert.equal(v.ok, false, bad);
    assert.match(v.errors[0], why, bad);
  }
});

test("validateGameDir: ACCEPTS a real game directory, any name", () => {
  for (const good of ["Game", "MyGame", "src/game", "prototypes/orbit", "."])
    assert.equal(validateGameDir(good).ok, true, good);
});

test("validateGameDir: warns when the config would disagree with the tree", () => {
  const v = validateGameDir("Game", {
    engine: "godot",
    exists: (rel) => rel === "project.godot", // the project is at the ROOT
    markersFor: () => ["project.godot"],
  });
  assert.equal(v.ok, true, "a disagreement is a warning — migration is the fix, not a refusal");
  assert.match(v.warnings[0], /already exists at the repo root/);
  assert.match(v.warnings[0], /game-dir-doctor\.mjs --fix/);
});

test("validateGameDir: warns that repo-root can never be portable, and on a non-preferred name", () => {
  assert.match(validateGameDir(".").warnings.join("\n"), /can never be portable/);
  const n = validateGameDir("MyGame", { engine: "godot", preferredName: "Game" });
  assert.equal(n.ok, true);
  assert.match(n.warnings.join("\n"), /preference, not a requirement/);
  assert.deepEqual(
    validateGameDir("Game", { engine: "godot", preferredName: "Game" }).warnings,
    [],
  );
});

test("readConfig / resolveGameRoot read a real config.json under a root", () => {
  const dir = makeTempDir("gamedir-");
  try {
    mkdirSync(join(dir, ".playdreams"), { recursive: true });
    // No config → root itself.
    assert.equal(resolveGameRoot(dir), join(dir, "."));
    // gameDir: "Game" → repo/Game.
    writeFileSync(
      join(dir, ".playdreams", "config.json"),
      JSON.stringify({ engine: "godot", gameDir: "Game" }),
    );
    assert.equal(readConfig(dir).gameDir, "Game");
    assert.equal(resolveGameRoot(dir), join(dir, "Game"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GAME_DIR_DEFAULT is '.'", () => {
  assert.equal(GAME_DIR_DEFAULT, ".");
});

// --- projectEngine: the one accessor every engine-aware caller resolves through ---

test("projectEngine: config.json.engine wins, for each supported engine", () => {
  for (const e of ENGINES) assert.equal(projectEngine({ engine: e }, null), e);
  assert.deepEqual(ENGINES, ["godot", "unity", "web"], "the harness supports exactly three");
  assert.equal(
    projectEngine({ engine: "unity" }, { engine: { engine: "godot" } }),
    "unity",
    "config outranks the ledger",
  );
});

test("projectEngine: falls back to scope-state.engine.engine", () => {
  assert.equal(projectEngine(null, { engine: { engine: "web" } }), "web");
  assert.equal(projectEngine({}, { engine: { engine: "unity" } }), "unity");
  assert.equal(
    projectEngine({ engine: "godut" }, { engine: { engine: "godot" } }),
    "godot",
    "a typo'd config falls through rather than being trusted",
  );
});

test("projectEngine: genuinely unknown → null (never a guessed default)", () => {
  assert.equal(projectEngine(null, null), null);
  assert.equal(projectEngine({}, {}), null);
  assert.equal(projectEngine({ engine: "" }, { engine: {} }), null);
  assert.equal(projectEngine({ engine: "unreal" }, null), null, "an unsupported engine is unknown");
  assert.equal(projectEngine(undefined, undefined), null);
});

test("readScopeState / resolveProjectEngine read a real project on disk", () => {
  const dir = makeTempDir("gamedir-engine-");
  try {
    assert.equal(readScopeState(dir), null, "absent ledger never throws");
    assert.equal(resolveProjectEngine(dir), null, "empty project → unknown");

    mkdirSync(join(dir, ".playdreams", "var", "state"), { recursive: true });
    writeFileSync(
      join(dir, ".playdreams", "var", "state", "scope-state.json"),
      JSON.stringify({ engine: { engineGate: "resolved", engine: "unity" } }),
    );
    assert.equal(resolveProjectEngine(dir), "unity", "ledger-only project");

    writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify({ engine: "web" }));
    assert.equal(resolveProjectEngine(dir), "web", "config wins once written");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Existing-game install plan, Task 1: a declined move is a durable, committed decision.
test("setGameDir: --declined-move records placement.decision for repo-root only", () => {
  const next = setGameDir({ engine: "godot" }, ".", { mode: "repo-root", declinedMove: true });
  assert.equal(next.gameDirMode, "repo-root");
  assert.deepEqual(next.placement, { decision: "declined-move" });
  assert.throws(() => setGameDir({}, "Game", { mode: "subdir", declinedMove: true }), /repo-root/);
  // Moving into a subdir later retires the decline: it no longer describes the layout.
  const moved = setGameDir(next, "Game", { mode: "subdir" });
  assert.equal(moved.placement, undefined);
});

test("placementAction: unset -> record; undeclined repo-root -> offer-move; else none", () => {
  assert.equal(placementAction({}), "record");
  assert.equal(placementAction({ gameDir: ".", gameDirMode: "repo-root" }), "offer-move");
  assert.equal(
    placementAction({ gameDirMode: "repo-root", placement: { decision: "declined-move" } }),
    "none",
  );
  assert.equal(placementAction({ gameDir: "Game", gameDirMode: "subdir" }), "none");
});

test("persistConfig: re-reads the write and reports false when it did not stick", () => {
  const dir = makeTempDir("gamedir-persist-");
  try {
    mkdirSync(join(dir, ".playdreams"), { recursive: true });
    const next = {
      engine: "godot",
      gameDir: ".",
      gameDirMode: "repo-root",
      placement: { decision: "declined-move" },
    };
    assert.equal(persistConfig(dir, next), true);
    assert.deepEqual(readConfig(dir), next);
    const lossy = { writeFileSync() {}, readFileSync: () => "{}" };
    assert.equal(persistConfig(dir, next, { fsLike: lossy }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: raw install, a decline in setup, then two setup runs never ask again", async () => {
  const { spawnSync } = await import("node:child_process");
  const { scan } = await import("./game-dir-doctor.mjs");
  const dir = makeTempDir("gamedir-decline-");
  try {
    mkdirSync(join(dir, ".playdreams"), { recursive: true });
    writeFileSync(join(dir, "project.godot"), "config_version=5\n");
    writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify({ engine: "godot" }));
    assert.equal(scan(dir).placement.action, "record", "a raw install leaves placement unrecorded");
    const script = join(import.meta.dirname, "game-dir.mjs");
    const args = [script, "--set", ".", "--mode", "repo-root", "--declined-move"];
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readConfig(dir).placement, { decision: "declined-move" });
    for (const run of [1, 2])
      assert.equal(scan(dir).placement.action, "none", `setup run ${run} must not ask again`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
