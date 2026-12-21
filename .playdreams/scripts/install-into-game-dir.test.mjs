// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GAME_FACING_SEEDS,
  includeCodeTemplatesFor,
  install,
  resolveDest,
  seedAllowedForEngine,
  seedEngineTag,
} from "./install-into.mjs";
import { SHOT, shotFs } from "./install-into-testkit.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// --- game-facing seeds shift by config.gameDir (3a) ---

test("resolveDest shifts only GAME_FACING_SEEDS, and only when gameDir is set", () => {
  assert.ok(GAME_FACING_SEEDS.has(SHOT));
  assert.equal(resolveDest(SHOT, "Game"), `Game/${SHOT}`);
  assert.equal(resolveDest(SHOT, "."), SHOT, "default gameDir leaves the path alone");
  assert.equal(resolveDest(SHOT), SHOT, "absent gameDir leaves the path alone");
  // a non-game-facing path is NEVER shifted, whatever gameDir says
  assert.equal(
    resolveDest(".playdreams/scripts/paths.mjs", "Game"),
    ".playdreams/scripts/paths.mjs",
  );
  assert.equal(resolveDest("CLAUDE.md", "Game"), "CLAUDE.md");
  assert.equal(
    resolveDest(SHOT.replaceAll("/", "\\"), "Game"),
    `Game/${SHOT}`,
    "windows sep input",
  );
});

test("resolveDest: capture_flow.gd lands BESIDE screenshot.gd, wherever that resolves (B02)", () => {
  const FLOW = "autoloads/capture_flow.gd";
  assert.equal(resolveDest(FLOW, "."), FLOW);
  assert.equal(resolveDest(FLOW, "Game"), `Game/${FLOW}`);
  const pg = '[autoload]\n\nScreenshot="*res://tools/capture/screenshot.gd"\n';
  assert.equal(resolveDest(SHOT, "Game", { projectGodot: pg }), "Game/tools/capture/screenshot.gd");
  assert.equal(
    resolveDest(FLOW, "Game", { projectGodot: pg }),
    "Game/tools/capture/capture_flow.gd",
    "screenshot.gd preloads it by a relative path, so it follows a moved autoload",
  );
  assert.equal(seedAllowedForEngine(FLOW, "unity"), false, "GDScript stays out of other engines");
});

test("install with gameDir writes a game-facing seed INTO the game dir, not the repo root", () => {
  const fsLike = shotFs();
  install({ fsLike, sourceRoot: ".", targetRoot: "target", gameDir: "Game", engine: "godot" });
  assert.ok(`target/Game/${SHOT}` in fsLike._f, "autoload lands where project.godot resolves it");
  assert.ok(!(`target/${SHOT}` in fsLike._f), "and NOT at the repo root, where it is inert");
});

test("install reports a stale root-level game-facing seed but never deletes it", () => {
  const fsLike = shotFs({ [`target/${SHOT}`]: "left by an older install\n" });
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    gameDir: "Game",
    engine: "godot",
  });
  assert.deepEqual(report.staleRootSeeds, [SHOT]);
  assert.equal(fsLike._f[`target/${SHOT}`], "left by an older install\n", "never deleted");
  assert.ok(`target/Game/${SHOT}` in fsLike._f, "and the correct copy is installed");
});

// --- engine awareness: one engine's artifacts never reach another engine's project ---

test("seedAllowedForEngine: engine-tagged seeds match their engine, fail CLOSED on unknown", () => {
  assert.equal(seedEngineTag(SHOT), "godot");
  assert.equal(seedEngineTag(SHOT.replaceAll("/", "\\")), "godot", "windows sep input");
  assert.equal(seedEngineTag("CLAUDE.md"), null, "untagged seeds are engine-neutral");
  assert.equal(seedAllowedForEngine(SHOT, "godot"), true);
  assert.equal(seedAllowedForEngine(SHOT, "unity"), false);
  assert.equal(seedAllowedForEngine(SHOT, "web"), false);
  assert.equal(seedAllowedForEngine(SHOT, null), false, "unknown engine gets no tagged seed");
  assert.equal(seedAllowedForEngine("CLAUDE.md", null), true, "neutral seeds are unaffected");
});

test("install: a Unity/web project never receives the GDScript autoload; Godot still does", () => {
  for (const engine of ["unity", "web", null]) {
    const fsLike = shotFs();
    const report = install({
      fsLike,
      sourceRoot: ".",
      targetRoot: "target",
      gameDir: "Game",
      engine,
    });
    assert.ok(!(`target/Game/${SHOT}` in fsLike._f), `${engine}: not written into the game dir`);
    assert.ok(!(`target/${SHOT}` in fsLike._f), `${engine}: not written at the repo root either`);
    assert.deepEqual(report.wrongEngineSeeds, [], `${engine}: nothing on disk to report`);
  }
  const godot = shotFs();
  install({
    fsLike: godot,
    sourceRoot: ".",
    targetRoot: "target",
    gameDir: "Game",
    engine: "godot",
  });
  assert.ok(`target/Game/${SHOT}` in godot._f, "the Godot project is unaffected");
});

test("install: a CUSTOMIZED wrong-engine seed on disk is kept and named, never deleted", () => {
  const fsLike = shotFs({ [`target/Game/${SHOT}`]: "left by an engine-blind install\n" });
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    gameDir: "Game",
    engine: "unity",
  });
  // Known engine: settled as engine-foreign. Matches no stock hash -> unproven -> kept + named.
  assert.deepEqual(report.engineForeignKept, [`Game/${SHOT}`]);
  assert.deepEqual(report.engineForeignRemoved, []);
  assert.deepEqual(report.wrongEngineSeeds, []);
  assert.equal(fsLike._f[`target/Game/${SHOT}`], "left by an engine-blind install\n");
});

test("install: a wrong-engine seed with an UNKNOWN engine is reported, never deleted", () => {
  const fsLike = shotFs({ [`target/Game/${SHOT}`]: "extends Node\n" });
  const report = install({
    fsLike,
    sourceRoot: ".",
    targetRoot: "target",
    gameDir: "Game",
    engine: null,
  });
  assert.deepEqual(report.wrongEngineSeeds, [`Game/${SHOT}`]);
  assert.equal(fsLike._f[`target/Game/${SHOT}`], "extends Node\n", "even a stock copy stays");
});

test("install: engine omitted never falls back to the harness's own config", () => {
  // A first install into an empty directory has no target config yet. The harness's config.json
  // is the HARNESS repo's engine, not the target's: engine-tagged seeds fail closed, and an
  // explicit engine is what seeds Godot files.
  const fsLike = shotFs({
    ".playdreams/config.json": JSON.stringify({ engine: "godot" }),
  });
  install({ fsLike, sourceRoot: ".", targetRoot: "target", gameDir: "Game" });
  assert.ok(!(`target/Game/${SHOT}` in fsLike._f), "no source-config fallback");
  const explicit = shotFs({
    ".playdreams/config.json": JSON.stringify({ engine: "godot" }),
  });
  install({
    fsLike: explicit,
    sourceRoot: ".",
    targetRoot: "target",
    gameDir: "Game",
    engine: "godot",
  });
  assert.ok(`target/Game/${SHOT}` in explicit._f);

  // A RE-install over a project that already declares Unity must not resurrect it.
  const unity = shotFs({
    ".playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "target/.playdreams/config.json": JSON.stringify({ engine: "unity" }),
  });
  install({ fsLike: unity, sourceRoot: ".", targetRoot: "target", gameDir: "Game" });
  assert.ok(!(`target/Game/${SHOT}` in unity._f), "target config wins over the source seed");
});

test("install: scope-state supplies the engine when config.json does not", () => {
  const fsLike = shotFs({
    "target/.playdreams/var/state/scope-state.json": JSON.stringify({
      engine: { engine: "unity" },
    }),
  });
  install({ fsLike, sourceRoot: ".", targetRoot: "target", gameDir: "Game" });
  assert.ok(!(`target/Game/${SHOT}` in fsLike._f));
});

test("includeCodeTemplatesFor: the Godot-only tree is withheld from unity AND web", () => {
  assert.equal(includeCodeTemplatesFor("godot"), true);
  assert.equal(includeCodeTemplatesFor("unity"), false);
  assert.equal(includeCodeTemplatesFor("web"), false, "web is the defect this closes");
  // Installation fails OPEN: an undetermined engine still gets the files.
  assert.equal(includeCodeTemplatesFor(null), true);
  assert.equal(includeCodeTemplatesFor(undefined), true);
});
