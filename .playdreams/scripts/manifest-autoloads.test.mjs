// @policy-test
// A HARNESS AUTOLOAD SHIPS ONLY IF LISTED THREE TIMES. install-into.mjs copies autoloads/*.gd by
// managed.files, seeds them by SEED_IF_ABSENT, and routes them into the game dir (engine-tagged) by
// GAME_FACING_SEEDS. game_state.gd was in none of them, so the GameState autoload the boot-smoke
// skill scaffolds against never reached a game project. Dev-repo only — deliberately NOT in
// managed.files, because an installed project keeps its own autoloads in the same folder.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GAME_FACING_SEEDS, registeredAutoloads, SEED_IF_ABSENT } from "./install-into.mjs";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const MANIFEST = join(REPO_ROOT, ".playdreams", "template-manifest.json");
const AUTOLOADS = "autoloads/";

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const files = (manifest.managed.files || []).map((p) => p.replaceAll("\\", "/"));
const onDisk = readdirSync(join(REPO_ROOT, AUTOLOADS))
  .filter((n) => n.endsWith(".gd"))
  .map((n) => AUTOLOADS + n);
// A HELPER SEED is not an autoload: it declares `beside: <owner seed>` and ships next to that
// owner, which preloads it by a bare relative file name (capture_flow.gd beside screenshot.gd).
// Every rule below still binds every real autoload; a helper is held to its own rules instead.
const isHelper = (p) => Boolean(GAME_FACING_SEEDS.get(p)?.beside);
const autoloadSeeds = [...GAME_FACING_SEEDS].filter(([p]) => !isHelper(p));

test("MANIFEST POLICY: every autoloads/*.gd on disk is in managed.files", () => {
  const missing = onDisk.filter((p) => !files.includes(p));
  assert.deepEqual(
    missing,
    [],
    `not in managed.files, so never shipped:\n  ${missing.join("\n  ")}`,
  );
});

test("MANIFEST POLICY: every autoloads/*.gd is a Godot-tagged game-facing seed", () => {
  const missing = onDisk.filter(
    (p) => GAME_FACING_SEEDS.get(p)?.engine !== "godot" || (!isHelper(p) && !SEED_IF_ABSENT.has(p)),
  );
  assert.deepEqual(
    missing,
    [],
    `not in SEED_IF_ABSENT + GAME_FACING_SEEDS (engine: godot):\n  ${missing.join("\n  ")}`,
  );
});

test("MANIFEST POLICY: every game-facing seed is registered by install, not just copied", () => {
  // Screenshot was copied but never registered, so run-capture's --capture reached no autoload.
  const unregistered = autoloadSeeds.filter(([, s]) => !s.register).map(([p]) => p);
  assert.deepEqual(unregistered, [], `missing register: true:\n  ${unregistered.join("\n  ")}`);
});

test("MANIFEST POLICY: every game-facing seed exists and is registered under its autoload name", () => {
  const registered = registeredAutoloads(readFileSync(join(REPO_ROOT, "project.godot"), "utf8"));
  for (const [rel, { autoload }] of autoloadSeeds) {
    assert.ok(existsSync(join(REPO_ROOT, rel)), `${rel} listed but missing on disk`);
    assert.equal(registered.get(autoload), rel, `project.godot must register ${autoload}=${rel}`);
  }
});

test("MANIFEST POLICY: a helper seed ships beside a registered autoload that preloads it relatively", () => {
  const helpers = [...GAME_FACING_SEEDS].filter(([p]) => isHelper(p));
  assert.ok(helpers.length > 0, "capture_flow.gd is the known helper; an empty set checks nothing");
  for (const [rel, seed] of helpers) {
    const owner = GAME_FACING_SEEDS.get(seed.beside);
    assert.ok(owner?.register && !owner.beside, `${rel}: beside must name a registered autoload`);
    assert.equal(seed.engine, owner.engine, `${rel}: a helper ships to its owner's engine only`);
    assert.ok(!seed.register && !seed.autoload, `${rel}: a helper is never registered`);
    assert.ok(existsSync(join(REPO_ROOT, rel)), `${rel} listed but missing on disk`);
    const base = rel.split("/").pop();
    const ownerSrc = readFileSync(join(REPO_ROOT, seed.beside), "utf8");
    assert.ok(
      ownerSrc.includes(`preload("${base}")`),
      `${seed.beside} must preload "${base}" by a bare relative name, so it resolves wherever install puts the pair`,
    );
  }
});
