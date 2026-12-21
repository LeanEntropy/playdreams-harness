// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureSeedAutoloads, hashContent, install } from "./install-into.mjs";
import { SHOT, shotFs } from "./install-into-testkit.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
// --- GameState: the boot-smoke progression probe ships AND is registered, Godot only ---

const GS = "autoloads/game_state.gd";
const GS_LINE = 'GameState="*res://autoloads/game_state.gd"';
const SHOT_LINE = 'Screenshot="*res://autoloads/screenshot.gd"';

function gsFs(extra = {}) {
  const fsLike = shotFs({ [GS]: "extends Node\n", ...extra });
  fsLike._f[".playdreams/template-manifest.json"] = JSON.stringify({
    managed: { files: [SHOT, GS], directories: [] },
  });
  return fsLike;
}
const PG = "target/Game/project.godot";
const run = (fsLike, engine, opts = {}) =>
  install({ fsLike, sourceRoot: ".", targetRoot: "target", gameDir: "Game", engine, ...opts });

test("install: a Godot project gets game_state.gd AND a GameState autoload registration", () => {
  const fsLike = gsFs({
    [PG]: '[application]\nconfig/name="G"\n\n[autoload]\n\nScreenshot="*res://autoloads/screenshot.gd"\n\n[display]\nx=1\n',
  });
  const report = run(fsLike, "godot");
  assert.ok(`target/Game/${GS}` in fsLike._f, "the script lands in the game dir");
  const pg = fsLike._f[PG];
  assert.match(
    pg,
    /\[autoload\]\n\nScreenshot="[^"]+"\nGameState="\*res:\/\/autoloads\/game_state\.gd"\n/,
  );
  assert.match(pg, /\[display\]\nx=1\n$/, "the rest of project.godot is untouched");
  assert.deepEqual(report.registeredAutoloads, ["GameState"]);
  // idempotent: a second run neither re-registers nor duplicates the line
  const again = run(fsLike, "godot");
  assert.equal(fsLike._f[PG].split(GS_LINE).length, 2, "registered exactly once");
  assert.deepEqual(again.registeredAutoloads, []);
});

test("install: a project.godot with no [autoload] section gains one", () => {
  const fsLike = gsFs({ [PG]: '[application]\r\nconfig/name="G"\r\n' });
  run(fsLike, "godot");
  assert.equal(
    fsLike._f[PG],
    `[application]\r\nconfig/name="G"\r\n\r\n[autoload]\r\n\r\n${SHOT_LINE}\r\n${GS_LINE}\r\n`,
    "section appended, CRLF preserved",
  );
});

test("install: a Unity/web project gets neither game_state.gd nor a registration", () => {
  for (const engine of ["unity", "web", null]) {
    const fsLike = gsFs({ [PG]: "[application]\n" });
    const report = run(fsLike, engine);
    assert.ok(!(`target/Game/${GS}` in fsLike._f), `${engine}: not written`);
    assert.ok(!(`target/${GS}` in fsLike._f), `${engine}: not at the root either`);
    assert.equal(fsLike._f[PG], "[application]\n", `${engine}: project.godot untouched`);
    assert.deepEqual(report.registeredAutoloads, []);
  }
});

test("install: a game that registers its OWN GameState keeps it — no copy, no sidecar, no edit", () => {
  const own = `[autoload]\n\n${SHOT_LINE}\nGameState="*res://scripts/game_state.gd"\n`;
  const fsLike = gsFs({ [PG]: own, "target/Game/scripts/game_state.gd": "# the game's own\n" });
  const report = run(fsLike, "godot");
  assert.equal(fsLike._f[PG], own, "project.godot untouched");
  assert.equal(fsLike._f["target/Game/scripts/game_state.gd"], "# the game's own\n");
  assert.ok(!("target/Game/scripts/game_state.gd.harness-new" in fsLike._f), "no sidecar");
  assert.ok(!(`target/Game/${GS}` in fsLike._f), "no inert second copy");
  assert.deepEqual(report.projectOwnedAutoloads, [
    { seed: GS, autoload: "GameState", path: "scripts/game_state.gd" },
  ]);
  assert.deepEqual(report.registeredAutoloads, []);
});

test("install: a customized game_state.gd at the seed path is preserved and NOT registered", () => {
  const pg = `[autoload]\n\n${SHOT_LINE}\n`;
  const fsLike = gsFs({ [PG]: pg, [`target/Game/${GS}`]: "# mine, unregistered\n" });
  const report = run(fsLike, "godot");
  assert.equal(fsLike._f[`target/Game/${GS}`], "# mine, unregistered\n");
  assert.equal(fsLike._f[PG], pg, "a file the harness does not own is not wired up");
  assert.deepEqual(report.registeredAutoloads, []);
});

test("install: no project.godot yet → the script ships, registration waits; dry-run writes nothing", () => {
  const fresh = gsFs();
  const report = run(fresh, "godot");
  assert.ok(`target/Game/${GS}` in fresh._f);
  assert.ok(!(PG in fresh._f), "install never creates project.godot");
  assert.deepEqual(report.registeredAutoloads, []);

  const dry = gsFs({ [PG]: "[autoload]\n" });
  const dryReport = run(dry, "godot", { dryRun: true });
  assert.equal(dry._f[PG], "[autoload]\n", "dry-run leaves project.godot alone");
  assert.deepEqual(
    dryReport.registeredAutoloads,
    ["Screenshot", "GameState"],
    "but reports what it would do",
  );
});

// --- Screenshot: registered like GameState, but a MOVED harness copy is still followed ---

test("install: a project.godot with neither autoload gets Screenshot AND GameState", () => {
  const fsLike = gsFs({ [PG]: '[autoload]\n\nRouter="*res://router.gd"\n' });
  const report = run(fsLike, "godot");
  assert.equal(
    fsLike._f[PG],
    `[autoload]\n\nRouter="*res://router.gd"\n${SHOT_LINE}\n${GS_LINE}\n`,
  );
  assert.deepEqual(report.registeredAutoloads, ["Screenshot", "GameState"]);
});

test("install: a Screenshot the project MOVED (stock, at autoload/) is updated there, not re-registered", () => {
  const pg = '[autoload]\n\nScreenshot="*res://autoload/screenshot.gd"\n';
  const fsLike = gsFs({ [PG]: pg, "target/Game/autoload/screenshot.gd": "extends Node\n" });
  const report = run(fsLike, "godot");
  assert.ok(!(`target/Game/${SHOT}` in fsLike._f), "no second copy at the manifest path");
  assert.deepEqual(report.projectOwnedAutoloads, []);
  assert.ok(!fsLike._f[PG].includes(SHOT_LINE), "the moved registration stays the registration");
  assert.deepEqual(report.registeredAutoloads, ["GameState"]);
});

test("install: a game's OWN Screenshot autoload keeps it — no copy, no sidecar, no edit", () => {
  const pg =
    '[autoload]\n\nScreenshot="*res://tools/shot.gd"\nGameState="*res://autoloads/game_state.gd"\n';
  const fsLike = gsFs({ [PG]: pg, "target/Game/tools/shot.gd": "# the game's own capture\n" });
  const report = run(fsLike, "godot");
  assert.equal(fsLike._f[PG], pg, "project.godot untouched");
  assert.equal(fsLike._f["target/Game/tools/shot.gd"], "# the game's own capture\n");
  assert.ok(!("target/Game/tools/shot.gd.harness-new" in fsLike._f), "no sidecar");
  assert.ok(!(`target/Game/${SHOT}` in fsLike._f), "no inert second copy");
  assert.deepEqual(report.projectOwnedAutoloads, [
    { seed: SHOT, autoload: "Screenshot", path: "tools/shot.gd" },
  ]);
});

test("install: a seed script registered under ANOTHER name is not registered a second time", () => {
  const pg =
    '[autoload]\n\nShot="*res://autoloads/screenshot.gd"\nProbe="*res://autoloads/game_state.gd"\n';
  const fsLike = gsFs({ [PG]: pg });
  const report = run(fsLike, "godot");
  assert.equal(fsLike._f[PG], pg, "two names on one script would run two instances");
  assert.deepEqual(report.registeredAutoloads, []);
});

test("ensureSeedAutoloads: registers stock seeds once project.godot exists; skips customized/absent", () => {
  const stock = JSON.stringify({
    [SHOT]: [hashContent("extends Node\n")],
    [GS]: [hashContent("extends Node\n")],
  });
  const fsLike = shotFs({
    "p/.playdreams/seed-hashes.json": stock,
    "p/Game/project.godot": "[application]\n",
    [`p/Game/${SHOT}`]: "extends Node\n",
    [`p/Game/${GS}`]: "# customized\n",
  });
  assert.deepEqual(ensureSeedAutoloads({ fsLike, root: "p", gameDir: "Game" }), ["Screenshot"]);
  assert.equal(fsLike._f["p/Game/project.godot"], `[application]\n\n[autoload]\n\n${SHOT_LINE}\n`);
  assert.deepEqual(ensureSeedAutoloads({ fsLike, root: "p", gameDir: "Game" }), [], "idempotent");
  const noProject = shotFs({ "p/.playdreams/seed-hashes.json": stock });
  assert.deepEqual(ensureSeedAutoloads({ fsLike: noProject, root: "p", gameDir: "Game" }), []);
});
