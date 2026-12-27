// @policy-test
// NO DEFAULT ENGINE VERSION (owner's rule, 2026-12-20): a version comes from what is installed or
// declared, never from a harness default. This guard reads each shipped file that once carried a
// default and asserts, one row per file, that none is back. It first asserts every named file exists,
// so a rename cannot turn it into a guard that checks nothing.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultVersionFor } from "./lib/engine-version.mjs";
import { initState } from "./scope-state.mjs";
import { activeEngineMap } from "./ui-resolve.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENGINE_VERSION = ".playdreams/scripts/lib/engine-version.mjs";
const CONFIG = ".playdreams/config.json";
const GODOT_MAP = ".playdreams/engine-maps/godot.json";
const UNITY_MAP = ".playdreams/engine-maps/unity.json";
const WEB_TRACK = ".playdreams/engines/web/track.json";
const GODOT_MCP_CONFIG = ".playdreams/mcp-servers/godot-game-engineering/_deps/godot/config.ts";
const GODOT_MCP_BUNDLE = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";
const FILES = [
  ENGINE_VERSION,
  CONFIG,
  GODOT_MAP,
  UNITY_MAP,
  WEB_TRACK,
  GODOT_MCP_CONFIG,
  GODOT_MCP_BUNDLE,
];
const read = (rel) => readFileSync(join(REPO, rel), "utf8");

test("every file this guard reads exists", () => {
  for (const rel of FILES) assert.ok(existsSync(join(REPO, rel)), `missing ${rel}`);
});

test(`${ENGINE_VERSION} defines no DEFAULTS table`, () => {
  assert.ok(!/const DEFAULTS\s*=/.test(read(ENGINE_VERSION)), "a DEFAULTS table is back");
});

for (const engine of ["godot", "unity", "web"]) {
  test(`defaultVersionFor("${engine}") is null`, () => {
    assert.equal(defaultVersionFor(engine), null);
  });
}

test(`${CONFIG} ships engineVersions {}`, () => {
  assert.deepEqual(JSON.parse(read(CONFIG)).engineVersions, {});
});

test(`${GODOT_MAP} ships engineVersion null`, () => {
  assert.equal(JSON.parse(read(GODOT_MAP)).engineVersion, null);
});

test(`${UNITY_MAP} ships engineVersion null (the floor "6" is not a project version)`, () => {
  assert.equal(JSON.parse(read(UNITY_MAP)).engineVersion, null);
});

for (const ui of ["ugui", "uitoolkit"])
  test(`ui-resolve activeEngineMap("unity", ${ui}) carries no version`, () => {
    assert.equal(activeEngineMap("unity", { unityUiSystem: ui }).engineVersion, null);
  });

test(`${WEB_TRACK} has no engineVersion key`, () => {
  assert.equal(Object.hasOwn(JSON.parse(read(WEB_TRACK)), "engineVersion"), false);
});

test("initState seeds engine.engineVersion null", () => {
  assert.equal(initState({}).engine.engineVersion, null);
});

test(`${GODOT_MCP_CONFIG} has no GODOT_VERSIONS list`, () => {
  assert.ok(!/GODOT_VERSIONS\s*=/.test(read(GODOT_MCP_CONFIG)), "a GODOT_VERSIONS list is back");
});

for (const rel of [GODOT_MCP_CONFIG, GODOT_MCP_BUNDLE])
  test(`${rel} names no harness default and no versioned fallback path`, () => {
    const text = read(rel);
    assert.ok(!/harness default/i.test(text), "a harness default is named");
    assert.ok(!/GODOT_VERSIONS\s*=/.test(text), "a GODOT_VERSIONS list is back");
    assert.ok(!/Godot_v\d+\.\d+[^"'`\s]*\.exe["'`]/.test(text), "a versioned executable literal");
  });

// Task 5: the vendored Unity toolkit pins no editor version (local edit, logged in ATTRIBUTION.md).
const UNITY_SKILLS = ".playdreams/engines/unity/agent-extensions/unity-skills";
const UT_ENV = `${UNITY_SKILLS}/scenario-unity-expert/scripts/ut_env.py`;
const unityPyFiles = () =>
  readdirSync(join(REPO, UNITY_SKILLS), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("scenario-unity-"))
    .flatMap((d) => {
      const dir = `${UNITY_SKILLS}/${d.name}/scripts`;
      if (!existsSync(join(REPO, dir))) return [];
      return readdirSync(join(REPO, dir))
        .filter((f) => f.endsWith(".py"))
        .map((f) => `${dir}/${f}`);
    });

test(`${UT_ENV} exists and defines no DEFAULT_VERSION`, () => {
  assert.ok(existsSync(join(REPO, UT_ENV)), `missing ${UT_ENV}`);
  assert.ok(!/^DEFAULT_VERSION\s*=/m.test(read(UT_ENV)), "a pinned DEFAULT_VERSION is back");
});

test("the Unity skills ship toolkit scripts to scan", () => {
  assert.ok(unityPyFiles().length >= 10, `only ${unityPyFiles().length} .py files found`);
});

for (const rel of unityPyFiles())
  test(`${rel} uses no ut_env.DEFAULT_VERSION`, () => {
    assert.ok(
      !/ut_env\.DEFAULT_VERSION/.test(read(rel)),
      "a pinned default editor version is used",
    );
  });
