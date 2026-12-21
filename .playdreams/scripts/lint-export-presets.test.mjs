// Unit tests for the export_presets.cfg addons-exclude lint. Pure, no network,
// no disk — every case feeds a string to lintExportPresets and asserts the
// {level, findings} verdict.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  globAnchor,
  godotGlobMatches,
  lintExportPresets,
  parseExcludeFilters,
} from "./lint-export-presets.mjs";

const RELEASE_AAB = `
[preset.0]

name="Android"
platform="Android"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter="addons/*"
export_path="../build/game.aab"

[preset.0.options]

gradle_build/use_gradle_build=true
gradle_build/export_format=1
keystore/release="ci-release.keystore"
keystore/release_user="ci"
`;

const DEBUG_APK = `
[preset.0]

name="Android Debug"
platform="Android"
runnable=true
exclude_filter="addons/*"
export_path="../build/game-debug.apk"

[preset.0.options]

gradle_build/use_gradle_build=true
gradle_build/export_format=0
keystore/debug=""
keystore/release=""
keystore/release_user=""
`;

const NARROW_BY_NAME = `
[preset.0]

name="Android"
platform="Android"
exclude_filter="addons/gut,addons/editor_helper"

[preset.0.options]

gradle_build/export_format=1
`;

test("addons/* in a RELEASE/AAB preset -> block", () => {
  const r = lintExportPresets(RELEASE_AAB);
  assert.equal(r.level, "block");
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].release, true);
  assert.deepEqual(r.findings[0].patterns, ["addons/*"]);
});

test("addons/* in a DEBUG-only preset -> warn", () => {
  const r = lintExportPresets(DEBUG_APK);
  assert.equal(r.level, "warn");
  assert.equal(r.findings[0].release, false);
});

test("narrow by-name exclude (addons/gut) -> ok", () => {
  const r = lintExportPresets(NARROW_BY_NAME);
  assert.equal(r.level, "ok");
  assert.equal(r.findings.length, 0);
});

test("malformed content -> ok (fail open)", () => {
  assert.equal(lintExportPresets(undefined).level, "ok");
  assert.equal(lintExportPresets(null).level, "ok");
  assert.equal(lintExportPresets(12345).level, "ok");
  assert.equal(lintExportPresets({}).level, "ok");
  // Contains the trigger substring but is structurally garbage — no key/value.
  assert.equal(lintExportPresets("[[[ exclude_filter <<< no equals >>>").level, "ok");
});

// ── Extra coverage: pattern shapes, prefixes, multi-preset, fragments ─────────

test("res:// prefix and trailing-slash forms are broad", () => {
  for (const ef of ["res://addons/*", "addons/", "addons", "addons/**", "res://addons/"]) {
    const r = lintExportPresets(
      `[preset.0]\nname="Android"\nexclude_filter="${ef}"\n[preset.0.options]\ngradle_build/export_format=1\n`,
    );
    assert.equal(r.level, "block", `expected block for ${ef}`);
  }
});

test("whole-tree catch-all (*) is broad too", () => {
  const r = lintExportPresets(
    '[preset.0]\nname="Android"\nexclude_filter="*"\n[preset.0.options]\ngradle_build/export_format=1\n',
  );
  assert.equal(r.level, "block");
});

test("empty exclude_filter -> ok", () => {
  const r = lintExportPresets(
    '[preset.0]\nname="Android"\nexclude_filter=""\n[preset.0.options]\ngradle_build/export_format=1\n',
  );
  assert.equal(r.level, "ok");
});

test("multi-preset: benign Web preset + broad release Android -> block on the Android one", () => {
  const cfg = `
[preset.0]
name="Web"
platform="Web"
exclude_filter=""
[preset.0.options]
custom_template/release=""

[preset.1]
name="Android"
platform="Android"
exclude_filter="addons/*, *.tmp"
[preset.1.options]
gradle_build/export_format=1
`;
  const r = lintExportPresets(cfg);
  assert.equal(r.level, "block");
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].preset, "preset.1");
});

test("release detected via keystore/release even without export_format=1", () => {
  const cfg = `[preset.0]\nname="Android"\nexclude_filter="addons/*"\n[preset.0.options]\nkeystore/release="rel.keystore"\n`;
  assert.equal(lintExportPresets(cfg).level, "block");
});

test("release detected via preset name -> block", () => {
  const cfg = `[preset.0]\nname="Android Release"\nexclude_filter="addons/*"\n[preset.0.options]\ngradle_build/export_format=0\n`;
  assert.equal(lintExportPresets(cfg).level, "block");
});

test("Edit fragment (bare exclude_filter line, no section) -> warn, cannot confirm release", () => {
  const r = lintExportPresets('exclude_filter="addons/*"\n');
  assert.equal(r.level, "warn");
  assert.equal(r.findings[0].preset, null);
});

// ── Godot's anchored glob semantics, generalized beyond the addons case (I093) ──
// The rule that used to live only inside isBroadAddons: an exclude_filter token is matched against the
// RES-RELATIVE path, whole-string, case-insensitively, with `*` spanning `/`. So it is ANCHORED at the
// first path segment — which is why `tools/*` looked correct while a level editor at `dev/tools/`
// shipped to players for several releases.

test("godotGlobMatches: `*` spans slashes, so an anchored token covers its whole subtree", () => {
  assert.equal(godotGlobMatches("tools/*", "tools/editor.gd"), true);
  assert.equal(godotGlobMatches("tools/*", "tools/deep/nested/editor.gd"), true, "* spans /");
  assert.equal(godotGlobMatches("tools/*", "tools"), false, "the dir itself is not `tools/<x>`");
});

test("godotGlobMatches: THE TRAP — an anchored token does not match the same dir nested deeper", () => {
  assert.equal(godotGlobMatches("tools/*", "dev/tools/editor.gd"), false);
  assert.equal(godotGlobMatches("tools/*", "src/tools/editor.gd"), false);
  // A leading wildcard is what actually floats a token to any depth.
  assert.equal(godotGlobMatches("*tools/*", "dev/tools/editor.gd"), true);
});

test("godotGlobMatches: case-insensitive, res:// tolerant, and never crashes on a junk token", () => {
  assert.equal(godotGlobMatches("Tools/*", "tools/editor.gd"), true);
  assert.equal(godotGlobMatches("res://tools/*", "tools/editor.gd"), true);
  assert.equal(godotGlobMatches("", "tools/editor.gd"), false);
  assert.equal(godotGlobMatches("[[[", "tools/editor.gd"), false, "unparseable ⇒ matches nothing");
});

test("globAnchor reports the literal leading segments a token is pinned to", () => {
  assert.deepEqual(globAnchor("tools/*"), ["tools"]);
  assert.deepEqual(globAnchor("addons/gut/*"), ["addons", "gut"]);
  assert.deepEqual(globAnchor("*/tools/*"), [], "a leading wildcard means no anchor");
  assert.deepEqual(globAnchor("res://dev/"), ["dev"]);
});

test("parseExcludeFilters returns each preset's tokens with its release classification", () => {
  const cfg = `
[preset.0]
name="Android"
platform="Android"
exclude_filter="tools/*, dev/*"

[preset.0.options]
gradle_build/export_format=1
`;
  const parsed = parseExcludeFilters(cfg);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].preset, "preset.0");
  assert.equal(parsed[0].release, true);
  assert.deepEqual(parsed[0].patterns, ["tools/*", "dev/*"]);
});

test("parseExcludeFilters is absent-tolerant and never throws", () => {
  assert.deepEqual(parseExcludeFilters(""), []);
  assert.deepEqual(parseExcludeFilters(undefined), []);
  assert.deepEqual(parseExcludeFilters("[preset.0]\nname=\"X\""), [], "no exclude_filter ⇒ no rows");
});
