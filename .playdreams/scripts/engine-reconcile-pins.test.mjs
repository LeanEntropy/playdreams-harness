// Re-review F1: only PROJECT-OWNED pins set the high-water mark a binary is compared against — the
// game's project.godot config/features and a RESOLVED scope-state record. config.json and the
// engine map are mirrors (install seeds the one, the harness ships the other with no version), so
// they follow the pins and never block a reconcile.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { reconcileVersionStores } from "./engine-reconcile.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CFG = ".playdreams/config.json";
const MAP = ".playdreams/engine-maps/godot.json";
const SS = ".playdreams/var/state/scope-state.json";

function project({ cfg, map, ss, pg, gate = "resolved" }) {
  const root = makeTempDir("reconcile-pins-");
  mkdirSync(join(root, ".playdreams/engine-maps"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, CFG),
    JSON.stringify({ engine: "godot", engineVersions: { godot: cfg } }),
  );
  writeFileSync(join(root, MAP), JSON.stringify({ engine: "godot", engineVersion: map }));
  writeFileSync(
    join(root, SS),
    JSON.stringify({ engine: { engineGate: gate, engine: "godot", engineVersion: ss } }),
  );
  writeFileSync(
    join(root, "project.godot"),
    `config_version=5\n[application]\nconfig/features=PackedStringArray("${pg}", "Forward Plus")\n`,
  );
  return root;
}
const versions = (root) => [
  JSON.parse(readFileSync(join(root, CFG), "utf8")).engineVersions.godot,
  JSON.parse(readFileSync(join(root, MAP), "utf8")).engineVersion,
  JSON.parse(readFileSync(join(root, SS), "utf8")).engine.engineVersion,
  /PackedStringArray\("([^"]+)"/.exec(readFileSync(join(root, "project.godot"), "utf8"))[1],
];

test("fresh install into a 4.6 game (config + shipped map at 4.7), 4.6 binary: reconciles to 4.6", () => {
  const root = project({ cfg: "4.7", map: "4.7", ss: "4.6", pg: "4.6" });
  const r = reconcileVersionStores({ root, majorMinor: "4.6" });
  assert.equal(r.older, undefined, JSON.stringify(r));
  assert.deepEqual(r.changed.sort(), [CFG, MAP].sort());
  assert.deepEqual(versions(root), ["4.6", "4.6", "4.6", "4.6"]);
});

test("only the shipped engine map is ahead: it is a mirror, never a pin", () => {
  const root = project({ cfg: "4.6", map: "4.7", ss: "4.6", pg: "4.6" });
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.6" }).changed, [MAP]);
  assert.deepEqual(versions(root), ["4.6", "4.6", "4.6", "4.6"]);
});

test("a mirror ahead of a 4.7 binary never flags a 4.7 project as older", () => {
  const root = project({ cfg: "4.8", map: "4.8", ss: "4.7", pg: "4.7" });
  const r = reconcileVersionStores({ root, majorMinor: "4.7" });
  assert.equal(r.older, undefined, JSON.stringify(r));
  assert.deepEqual(versions(root), ["4.7", "4.7", "4.7", "4.7"]);
});

test("project.godot ahead of the binary is a pin: nothing is lowered", () => {
  const root = project({ cfg: "4.7", map: "4.7", ss: "4.7", pg: "4.8" });
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.7" }), {
    changed: [],
    older: { binary: "4.7", project: "4.8" },
  });
  assert.deepEqual(versions(root), ["4.7", "4.7", "4.7", "4.8"]);
});

test("a RESOLVED scope-state ahead of the binary is a pin; the pending intake seed is not", () => {
  const pinned = project({ cfg: "4.7", map: "4.7", ss: "4.8", pg: "4.7" });
  assert.deepEqual(reconcileVersionStores({ root: pinned, majorMinor: "4.7" }).older, {
    binary: "4.7",
    project: "4.8",
  });
  const seed = project({ cfg: "4.6", map: "4.6", ss: "4.7", pg: "4.6", gate: "pending" });
  const r = reconcileVersionStores({ root: seed, majorMinor: "4.6" });
  assert.equal(r.older, undefined, JSON.stringify(r));
  assert.deepEqual(versions(seed), ["4.6", "4.6", "4.6", "4.6"]);
});

test("allowDowngrade still lowers every store, pins included", () => {
  const root = project({ cfg: "4.8", map: "4.8", ss: "4.8", pg: "4.8" });
  assert.equal(
    reconcileVersionStores({ root, majorMinor: "4.7", allowDowngrade: true }).changed.length,
    4,
  );
  assert.deepEqual(versions(root), ["4.7", "4.7", "4.7", "4.7"]);
});

test("no version anywhere (seeded {}, map null, pending seed null), 4.8 game and binary: all read 4.8", () => {
  const root = project({ cfg: undefined, map: null, ss: null, pg: "4.8", gate: "pending" });
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.equal(r.older, undefined, JSON.stringify(r));
  assert.deepEqual(versions(root), ["4.8", "4.8", "4.8", "4.8"]);
});
