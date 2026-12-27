// The Android build template of another Godot version is named before the export. No Godot, no Gradle.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fullVersion, templateAdvice, templateState } from "./android-template-version.mjs";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const PRESETS = `[preset.0]
name="Android"
[preset.0.options]
gradle_build/use_gradle_build=false
[preset.1]
name="Android Release"
[preset.1.options]
gradle_build/gradle_build_directory=""
gradle_build/android_source_template=""
gradle_build/use_gradle_build=true
`;

function project({ version = "4.7.1.stable", presets = PRESETS, files = {} } = {}) {
  const dir = makeTempDir("tpl-version-");
  const all = {
    "project.godot": "config_version=5\n",
    "export_presets.cfg": presets,
    ...(version === null
      ? {}
      : { "android/build/build.gradle": "// tpl", "android/.build_version": `${version}\n` }),
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const advice = (dir, answer, more = {}) =>
  templateAdvice({
    project: dir,
    preset: "Android Release",
    godot: "godot",
    versionOf: () => answer,
    ...more,
  });

test("fullVersion keeps the patch and .mono, and drops the build name", () => {
  assert.equal(fullVersion("4.8.stable.official.abc123\n"), "4.8.stable");
  assert.equal(fullVersion("4.8.1.stable.mono.official.abc"), "4.8.1.stable.mono");
  assert.equal(fullVersion("4.9.beta2"), "4.9.beta2");
  for (const other of [null, "", "C:/t/android_source.zip 9f8e", "Godot_v4.8-stable_win64.exe"])
    assert.equal(fullVersion(other), null);
});

test("templateState: missing, same, other and unknown", () => {
  assert.equal(templateState(project({ version: null }), "4.8.stable").state, "missing");
  for (const [installed, running, state] of [
    ["4.8.stable", "4.8.stable", "same"],
    ["4.7.1.stable", "4.8.stable", "other"],
    ["4.8.stable", "4.8.1.stable", "other"],
    ["4.8.stable", "4.8.stable.mono", "other"],
    ["C:/own.zip 12ab", "4.8.stable", "unknown"],
    ["4.8.stable", null, "unknown"],
  ])
    assert.equal(templateState(project({ version: installed }), running).state, state, installed);
});

test("another version: both versions, what to save, and the way in the editor", () => {
  const { warnings, notes } = advice(project(), "4.8.stable.official.abc");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /from Godot 4\.7\.1\.stable.*uses Godot 4\.8\.stable/);
  assert.match(warnings[0], /Save your own changes in android\/build/);
  assert.match(warnings[0], /Project > Install Android Build Template/);
  assert.deepEqual(notes, []);
});

test("nothing to say: the same version, no template, a preset without Gradle, no presets", () => {
  const none = { warnings: [], notes: [] };
  assert.deepEqual(advice(project({ version: "4.8.stable" }), "4.8.stable.official.a"), none);
  assert.deepEqual(advice(project({ version: null }), "4.8.stable.official.a"), none);
  assert.deepEqual(advice(project(), "4.8.stable.official.a", { preset: "Android" }), none);
  assert.deepEqual(advice(project({ presets: "" }), "4.8.stable.official.a"), none);
});

test("a program that does not answer, or a project's own template: a note, no warning", () => {
  const silent = advice(project(), null, { godot: "C:/Godot_v4.8-stable_win64.exe" });
  assert.deepEqual([silent.warnings.length, silent.notes.length], [0, 1]);
  for (const [from, to] of [
    ['directory=""', 'directory="res://my_android"'],
    ['template=""', 'template="res://own.zip"'],
  ]) {
    const own = advice(project({ presets: PRESETS.replace(from, to) }), "4.8.stable.official.a");
    assert.deepEqual([own.warnings.length, own.notes.length], [0, 1]);
  }
});

test("Build Tools: only when the template names none and they are not installed", () => {
  const files = { "android/build/dataLib/build.gradle": "android { compileSdk 36 }" };
  const sdk = makeTempDir("tpl-sdk-");
  const at = (f) => advice(project({ version: "4.8.stable", files: f }), "4.8.stable.x", { sdk });
  assert.match(at(files).warnings[0], /Build Tools 35\.0\.0.*sdkmanager/);
  const named = { "android/build/dataLib/build.gradle": "buildToolsVersion = v.buildTools" };
  assert.deepEqual(at(named).warnings, []);
  assert.deepEqual(at({}).warnings, []);
  mkdirSync(join(sdk, "build-tools", "35.0.0"), { recursive: true });
  assert.deepEqual(at(files).warnings, []);
});

/** A stand-in for Godot 4.8: answers --version, refuses everything else with exit code 7. */
function fakeGodot() {
  const dir = makeTempDir("tpl-godot-");
  const win = process.platform === "win32";
  const file = join(dir, win ? "godot.cmd" : "godot");
  const text = win
    ? '@if "%~1"=="--version" (echo 4.8.stable.official.abc& exit /b 0)\r\n@exit /b 7\r\n'
    : '#!/bin/sh\n[ "$1" = "--version" ] && echo 4.8.stable.official.abc && exit 0\nexit 7\n';
  writeFileSync(file, text, { mode: 0o755 });
  return file;
}

test("export-android warns, still starts the export and changes no exit code", () => {
  const script = fileURLToPath(new URL("../export-android.mjs", import.meta.url));
  const env = spawnEnvForTests({ ...process.env, GODOT_BIN: fakeGodot() });
  const run = (version) =>
    spawnSync(process.execPath, [script, "--project", project({ version }), "--release"], {
      encoding: "utf8",
      env,
    });
  const [old, same] = [run("4.7.1.stable"), run("4.8.stable")];
  const text = (r) => r.stdout + r.stderr;
  // Windows cannot run this stand-in: there the version stays unknown, which is a note.
  const win = process.platform === "win32";
  assert.match(text(old), win ? /could not be checked/ : /is from Godot 4\.7\.1\.stable/);
  assert.doesNotMatch(text(same), /is from Godot/);
  // Both got as far as starting the export (on Windows that start itself fails).
  for (const r of [old, same]) assert.match(text(r), /godot exited 7|spawn failed/);
  assert.equal(old.status, same.status);
});
