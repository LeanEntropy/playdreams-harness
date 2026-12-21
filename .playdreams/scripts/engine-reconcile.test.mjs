import assert from "node:assert/strict";
import nodeFs, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkTargetTemplates,
  expandSupportedSet,
  reconcileVersionStores,
  rewriteProjectFeatures,
  untestedEngineNotice,
} from "./engine-reconcile.mjs";
import { recordVerified } from "./lib/engine-version.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const rel = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "");

test("rewriteProjectFeatures swaps only the version token, keeps other features", () => {
  const src =
    'config_version=5\n\n[application]\nconfig/features=PackedStringArray("4.6", "GL Compatibility")\n';
  const { text, changed } = rewriteProjectFeatures(src, "4.7");
  assert.ok(changed);
  assert.match(text, /PackedStringArray\("4\.7", "GL Compatibility"\)/);
});
test("rewriteProjectFeatures is a no-op when already aligned", () => {
  const src = 'config/features=PackedStringArray("4.7", "Forward Plus")\n';
  assert.equal(rewriteProjectFeatures(src, "4.7").changed, false);
});
test("rewriteProjectFeatures finds the version token anywhere in the list", () => {
  const { text, changed } = rewriteProjectFeatures(
    'config/features=PackedStringArray("C#", "4.7", "Forward Plus")\n',
    "4.8",
  );
  assert.ok(changed);
  assert.match(text, /PackedStringArray\("C#", "4\.8", "Forward Plus"\)/);
});
test("rewriteProjectFeatures tolerates a patched token", () => {
  const { text } = rewriteProjectFeatures(
    'config/features=PackedStringArray("4.6.2", "GL Compatibility")\n',
    "4.7",
  );
  assert.match(text, /"4\.7", "GL Compatibility"/);
});

test("checkTargetTemplates: present dir for the target full version", () => {
  const env = { GODOT_EXPORT_TEMPLATES: "/t" };
  const fsLike = { existsSync: (p) => rel(p) === "/t/4.7.stable" };
  assert.deepEqual(checkTargetTemplates({ env, full: "4.7.stable", fsLike }), {
    ok: true,
    dir: "/t",
    expected: "4.7.stable",
  });
});
test("checkTargetTemplates: missing → ok false", () => {
  const env = { GODOT_EXPORT_TEMPLATES: "/t" };
  assert.equal(
    checkTargetTemplates({ env, full: "4.7.stable", fsLike: { existsSync: () => false } }).ok,
    false,
  );
});

test("expandSupportedSet is retired: it never writes the stock validator rules", () => {
  let wrote = false;
  const fsLike = {
    existsSync: () => true,
    readFileSync: () => '{"godot_version":"4.6, 4.7"}\n',
    writeFileSync: () => {
      wrote = true;
    },
  };
  assert.deepEqual(expandSupportedSet({ root: ".", majorMinor: "4.8", fsLike }), { changed: [] });
  assert.equal(wrote, false);
});

// A temp project with every store reconcile writes: config.json, the engine map, scope-state and
// project.godot (game dir = root).
function fourStoreProject(version, per = {}) {
  const v = { config: version, map: version, state: version, pg: version, ...per };
  const root = makeTempDir("reconcile4-");
  mkdirSync(join(root, ".playdreams", "engine-maps"), { recursive: true });
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "config.json"),
    JSON.stringify({ engine: "godot", engineVersions: { godot: v.config } }),
  );
  writeFileSync(
    join(root, ".playdreams", "engine-maps", "godot.json"),
    per.mapText ?? JSON.stringify({ engineVersion: v.map }),
  );
  writeFileSync(
    join(root, ".playdreams", "var", "state", "scope-state.json"),
    JSON.stringify({
      schemaVersion: 1,
      engine: { engineGate: "resolved", engine: "godot", engineVersion: v.state },
    }),
  );
  writeFileSync(
    join(root, "project.godot"),
    per.pgText ??
      `config_version=5\n\n[application]\nconfig/features=PackedStringArray("${v.pg}", "GL Compatibility")\n`,
  );
  return root;
}
const fourVersions = (root) => [
  JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8")).engineVersions.godot,
  JSON.parse(readFileSync(join(root, ".playdreams/engine-maps/godot.json"), "utf8")).engineVersion,
  JSON.parse(readFileSync(join(root, ".playdreams/var/state/scope-state.json"), "utf8")).engine
    .engineVersion,
  /PackedStringArray\("([^"]+)"/.exec(readFileSync(join(root, "project.godot"), "utf8"))[1],
];

test("a 4.8 binary moves ALL four stores to 4.8 (no split)", () => {
  const root = fourStoreProject("4.7");
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.equal(r.changed.length, 4, r.changed.join(", "));
  assert.deepEqual(fourVersions(root), ["4.8", "4.8", "4.8", "4.8"]);
});

test("an OLDER binary changes nothing and reports it; allowDowngrade lowers every store", () => {
  const root = fourStoreProject("4.8");
  const r = reconcileVersionStores({ root, majorMinor: "4.7" });
  assert.deepEqual(r, { changed: [], older: { binary: "4.7", project: "4.8" } });
  assert.deepEqual(fourVersions(root), ["4.8", "4.8", "4.8", "4.8"]);
  const down = reconcileVersionStores({ root, majorMinor: "4.7", allowDowngrade: true });
  assert.equal(down.changed.length, 4);
  assert.deepEqual(fourVersions(root), ["4.7", "4.7", "4.7", "4.7"]);
});

test("a below-floor binary writes no store at all", () => {
  const root = fourStoreProject("4.7");
  const r = reconcileVersionStores({ root, majorMinor: "4.5" });
  assert.deepEqual(r.changed, []);
  assert.match(r.refused, /below the godot minimum 4\.6/);
  assert.deepEqual(fourVersions(root), ["4.7", "4.7", "4.7", "4.7"]);
});

// --- Review H1, narrowed by the re-review: the binary is compared against the HIGHEST PIN ---
// config + engine map are mirrors (install's seed, the shipped default), so ahead of the pins they
// follow them; pins ahead of the binary are covered in engine-reconcile-pins.test.mjs.
test("mirrors ahead of the pins follow them: config 4.9 + map 4.9, project.godot 4.7, binary 4.7", () => {
  const root = fourStoreProject("4.7", { config: "4.9", map: "4.9" });
  const r = reconcileVersionStores({ root, majorMinor: "4.7" });
  assert.equal(r.older, undefined, JSON.stringify(r));
  assert.deepEqual(fourVersions(root), ["4.7", "4.7", "4.7", "4.7"]);
});
test("the highest store wins even when it is scope-state alone", () => {
  const root = fourStoreProject("4.7", { state: "4.8" });
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.7" }).older, {
    binary: "4.7",
    project: "4.8",
  });
  assert.deepEqual(fourVersions(root), ["4.7", "4.7", "4.8", "4.7"]);
});

// --- Review M1: all four stores or none ---
const snapshot = (root) =>
  [
    ".playdreams/config.json",
    ".playdreams/engine-maps/godot.json",
    ".playdreams/var/state/scope-state.json",
    "project.godot",
  ].map((f) => readFileSync(join(root, f), "utf8"));

test("a malformed engine map refuses the whole reconcile: no store is written", () => {
  const root = fourStoreProject("4.7", { mapText: "{ not json" });
  const before = snapshot(root);
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.deepEqual(r.changed, []);
  assert.match(r.failed, /engine-maps\/godot\.json/);
  assert.deepEqual(snapshot(root), before);
});

test("a corrupt scope-state refuses the whole reconcile", () => {
  const root = fourStoreProject("4.7");
  writeFileSync(join(root, ".playdreams/var/state/scope-state.json"), "{ nope");
  const before = snapshot(root);
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.deepEqual(r.changed, []);
  assert.match(r.failed, /scope-state\.json/);
  assert.deepEqual(snapshot(root), before);
});

test("a write that fails midway rolls every earlier store back", () => {
  const root = fourStoreProject("4.7");
  const before = snapshot(root);
  const fsLike = {
    ...nodeFs,
    writeFileSync: (p, data) => {
      if (String(p).endsWith("project.godot") && String(data).includes("4.8"))
        throw new Error("disk full");
      return nodeFs.writeFileSync(p, data);
    },
  };
  const r = reconcileVersionStores({ root, majorMinor: "4.8", fsLike });
  assert.deepEqual(r.changed, []);
  assert.match(r.failed, /disk full/);
  assert.deepEqual(snapshot(root), before);
});

test('a "C#"-first config/features is reconciled, not skipped', () => {
  const root = fourStoreProject("4.7", {
    pgText:
      'config_version=5\n\n[application]\nconfig/features=PackedStringArray("C#", "4.7", "Forward Plus")\n',
  });
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.equal(r.changed.length, 4, r.changed.join(", "));
  assert.match(
    readFileSync(join(root, "project.godot"), "utf8"),
    /PackedStringArray\("C#", "4\.8", "Forward Plus"\)/,
  );
  // ...and a "C#"-first project ahead of the binary is not lowered either.
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.7" }).older, {
    binary: "4.7",
    project: "4.8",
  });
});

test("a config/features line with no version token fails instead of reporting success", () => {
  const root = fourStoreProject("4.7", {
    pgText: 'config_version=5\n\n[application]\nconfig/features=PackedStringArray("C#")\n',
  });
  const before = snapshot(root);
  const r = reconcileVersionStores({ root, majorMinor: "4.8" });
  assert.deepEqual(r.changed, []);
  assert.match(r.failed, /project\.godot/);
  assert.deepEqual(snapshot(root), before);
});

test("reconcileVersionStores writes only config engineVersions.godot, and records a forward version", () => {
  const root = makeTempDir("reconcile-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const cp = join(root, ".playdreams", "config.json");
  writeFileSync(
    cp,
    JSON.stringify({ engine: "godot", engineVersions: { godot: "4.6", web: "phaser-4" } }),
  );
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.7" }).changed, [
    ".playdreams/config.json",
  ]);
  assert.deepEqual(JSON.parse(readFileSync(cp, "utf8")).engineVersions, {
    godot: "4.7",
    web: "phaser-4",
  });
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.7" }).changed, []);
  // Old assertion ("4.9 is not recorded") encoded list membership, which the owner overruled: a
  // version at or above the floor is recorded.
  assert.deepEqual(reconcileVersionStores({ root, majorMinor: "4.9" }).changed, [
    ".playdreams/config.json",
  ]);
  assert.equal(JSON.parse(readFileSync(cp, "utf8")).engineVersions.godot, "4.9");
});

// --- Task 5: the one-time untested-engine notice + telemetry ---
const untestedRoot = () => {
  const root = makeTempDir("untested-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  return root;
};
const UNTESTED_49 =
  "[engine] Godot 4.9 is newer than the harness has tested (tested: 4.6, 4.7, 4.8) — accepted; /upgrade-engine 4.9 verifies it";

test("untestedEngineNotice: a forward version returns the line and emits once", () => {
  const root = untestedRoot();
  const calls = [];
  const emit = (d) => calls.push(d);
  assert.equal(untestedEngineNotice({ root, version: "4.9", emit }), UNTESTED_49);
  assert.deepEqual(calls, [{ engine: "godot", version: "4.9", versionClass: "untested-forward" }]);
  assert.equal(untestedEngineNotice({ root, version: "4.9", emit }), UNTESTED_49);
  assert.equal(calls.length, 1, "the second call must not emit again");
});

test("untestedEngineNotice: silent once this project verified the version", () => {
  const root = untestedRoot();
  recordVerified(root, "godot", "4.9", ["import", "smoke", "gut"]);
  assert.equal(untestedEngineNotice({ root, version: "4.9", emit: () => assert.fail() }), "");
});

test("untestedEngineNotice: a tested version is silent; a new major says so", () => {
  const root = untestedRoot();
  const calls = [];
  assert.equal(untestedEngineNotice({ root, version: "4.7", emit: (d) => calls.push(d) }), "");
  assert.equal(untestedEngineNotice({ root, version: "4.8", emit: (d) => calls.push(d) }), "");
  assert.equal(calls.length, 0, "4.7 and 4.8 are tested: no emit");
  assert.match(untestedEngineNotice({ root, version: "5.0", emit: () => {} }), /new major version/);
});

test("untestedEngineNotice: a throwing emit never blocks", () => {
  const root = untestedRoot();
  const emit = () => {
    throw new Error("boom");
  };
  assert.equal(untestedEngineNotice({ root, version: "4.9", emit }), UNTESTED_49);
});
