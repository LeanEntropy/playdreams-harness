// Replacing the Android build template after a Godot upgrade, with small stand-in templates. No Godot runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parseArgs, replaceTemplate } from "./android-template-replace.mjs";
import { readGradleFiles, readJavaPlugins } from "./audit-package-io.mjs";
import { newPlace, templatesDir } from "./lib/android-template-swap.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { listTree } from "./lib/zip-file.mjs";
import { zip } from "./lib/zip-testkit.mjs";

const OLD = {
  "build.gradle": "old gradle\n",
  "config.gradle": "old config\n",
  gradlew: "#!/bin/sh\n",
  "res/values/themes.xml": "<old/>",
  "res/values/colors.xml": "<colors/>",
  "src/main/java/com/godot/game/GodotApp.java": "class GodotApp {}\n",
  "libs/release/godot-lib.aar": "old lib",
};
const NEW = {
  "build.gradle": "new gradle\n",
  "config.gradle": "new config\n",
  gradlew: "#!/bin/sh\n",
  "dataLib/build.gradle": "buildToolsVersion x\n",
  "dataLib/src/main/res/values/themes.xml": "<new/>",
  "dataLib/src/main/java/com/godot/game/GodotApp.java": "class GodotApp {}\n",
  "libs/release/godot-lib.aar": "new lib",
};
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(dir, rel)), { recursive: true });
    fs.writeFileSync(join(dir, rel), body);
  }
};

/** A game with the old template, changed by `mine`, and the templates folder of both versions. */
function setup({
  mine = {},
  version = "4.7.1.stable",
  oldZip = true,
  running = "4.8.stable",
} = {}) {
  const project = makeTempDir("tpl-replace-");
  put(join(project, "android/build"), { ...OLD, ".gdignore": "\n", ...mine });
  if (version) put(project, { "android/.build_version": `${version}\n` });
  const templates = makeTempDir("tpl-replace-zips-");
  const pack = (files, v) => {
    const entries = Object.entries(files).map(([name, body]) => ({ name, body }));
    put(templates, { [`${v}/android_source.zip`]: "" });
    const made = zip([{ name: "libs/", body: "" }, ...entries]);
    fs.copyFileSync(made, join(templates, v, "android_source.zip"));
  };
  if (oldZip) pack(OLD, "4.7.1.stable");
  pack(NEW, running);
  const run = (more = {}) =>
    replaceTemplate({
      project,
      godot: "C:/godot.exe",
      env: { GODOT_EXPORT_TEMPLATES: templates },
      versionOf: () => `${running}.official.abc`,
      ...more,
    });
  const at = (rel) => join(project, "android", rel);
  const recorded = () => fs.readFileSync(at(".build_version"), "utf8").trim();
  return { project, templates, run, at, recorded };
}
const said = (r) => r.lines.join("\n");
const names = (dir) => fs.readdirSync(dir).sort();

test("without --apply: the list, and not one byte changes", async () => {
  const s = setup({
    mine: {
      "config.gradle": "old config\r\n", // only the line ending
      "build.gradle": "old gradle\nmine\n",
      "src/main/java/com/godot/game/GodotApp.java": "class GodotApp { int mine; }\n",
      "src/main/java/com/me/Extra.java": "x",
      "res/values/themes.xml": "<written by godot/>",
      "res/mipmap/icon.webp": "x",
      "libs/plugin.aar": "x",
      "build/outputs/a.apk": "x",
      ".gradle/x": "x",
    },
  });
  fs.rmSync(s.at("build/res/values/colors.xml"));
  const before = listTree(s.project).map((f) => [f, fs.readFileSync(join(s.project, f), "utf8")]);
  const r = await s.run();
  assert.equal(r.code, 0);
  assert.deepEqual(
    listTree(s.project).map((f) => [f, fs.readFileSync(join(s.project, f), "utf8")]),
    before,
  );
  const text = said(r);
  assert.match(text, /is from Godot 4\.7\.1\.stable, this project uses Godot 4\.8\.stable/);
  assert.match(
    text,
    /changed:\n {4}build\.gradle\n {4}src\/.*GodotApp\.java {2}-> {2}now dataLib\/src/,
  );
  assert.match(text, /added:\n {4}src\/main\/java\/com\/me\/Extra\.java {2}-> {2}now dataLib\/src/);
  assert.match(text, /in libs, added by the project or by Godot:\n {4}libs\/plugin\.aar/);
  assert.match(text, /removed:\n {4}res\/values\/colors\.xml/);
  assert.doesNotMatch(text, /config\.gradle|themes\.xml\n|icon\.webp|a\.apk|\.gradle\/x/);
  assert.match(text, /Not compared/);
  assert.match(text, /Nothing was changed\..*--apply/);
});

test("--apply: the new template is clean, the old folder is kept whole, the version is recorded", async () => {
  const s = setup({ mine: { "build.gradle": "mine\n" } });
  const r = await s.run({ apply: true });
  assert.equal(r.code, 0, said(r));
  assert.deepEqual(listTree(s.at("build")), [".gdignore", ...Object.keys(NEW)].sort());
  assert.equal(fs.readFileSync(s.at("build-4.7.1.stable/build.gradle"), "utf8"), "mine\n");
  assert.deepEqual(listTree(s.at("build-4.7.1.stable")), [".gdignore", ...Object.keys(OLD)].sort());
  assert.equal(s.recorded(), "4.8.stable");
  // The checks of a finished build read the new template only.
  put(s.at("build-4.7.1.stable"), { "gradle/wrapper/gradle-wrapper.jar": "x" });
  assert.deepEqual(
    readGradleFiles(s.project)
      .map((f) => f.relPath)
      .sort(),
    ["build/build.gradle", "build/dataLib/build.gradle"],
  );
  assert.deepEqual(readJavaPlugins(s.project), []);
  assert.match(said(r), /The old folder is android\/build-4\.7\.1\.stable/);
  if (process.platform !== "win32")
    assert.ok(fs.statSync(s.at("build/gradlew")).mode & 0o100, "gradlew can run");
  assert.match(
    said(await s.run({ apply: true })),
    /already from Godot 4\.8\.stable: nothing to do/,
  );
});

test("a taken name gets a number, and mono and patch versions are their own", async () => {
  const s = setup({ running: "4.7.1.stable.mono" });
  put(s.at("build-4.7.1.stable"), { "mine.txt": "x" });
  assert.equal((await s.run({ apply: true })).code, 0);
  assert.deepEqual(listTree(s.at("build-4.7.1.stable")), ["mine.txt"]);
  assert.ok(fs.existsSync(s.at("build-4.7.1.stable-2/build.gradle")));
  assert.equal(s.recorded(), "4.7.1.stable.mono");
});

test("old templates not installed, or no record: no comparison, and the old folder is still kept", async () => {
  for (const [options, kept] of [
    [{ oldZip: false }, "build-4.7.1.stable"],
    [{ version: null }, "build-old"],
  ]) {
    const s = setup(options);
    const r = await s.run({ apply: true });
    assert.equal(r.code, 0, said(r));
    assert.match(said(r), /could not be compared/);
    assert.ok(fs.existsSync(s.at(`${kept}/build.gradle`)));
  }
});

test("the new templates are missing or damaged: nothing is touched", async () => {
  const s = setup();
  const file = join(s.templates, "4.8.stable/android_source.zip");
  const good = fs.readFileSync(file);
  const unchanged = () => {
    assert.deepEqual(names(s.at(".")), [".build_version", "build"]);
    assert.equal(s.recorded(), "4.7.1.stable");
    assert.equal(fs.readFileSync(s.at("build/build.gradle"), "utf8"), OLD["build.gradle"]);
  };
  const wrongSum = Buffer.from(good);
  const dirAt = good.readUInt32LE(good.length - 6) + 46 + "libs/".length;
  wrongSum.writeUInt32LE(1, dirAt + 16); // the first file's checksum: found only while unpacking
  for (const bad of [good.subarray(0, 40), wrongSum]) {
    fs.writeFileSync(file, bad);
    assert.equal((await s.run({ apply: true })).code, 1);
    unchanged();
  }
  fs.rmSync(file);
  const r = await s.run({ apply: true });
  assert.equal(r.code, 2);
  assert.match(said(r), /export templates of Godot 4\.8\.stable are not installed/);
  unchanged();
});

test("a rename that fails is undone", async () => {
  for (const failing of ["build", "build.new"]) {
    const s = setup();
    const renameSync = (from, to) => {
      if (from === s.at(failing)) throw Object.assign(new Error("in use"), { code: "EBUSY" });
      fs.renameSync(from, to);
    };
    const r = await s.run({ apply: true, fs: { ...fs, renameSync } });
    assert.equal(r.code, 1);
    assert.match(said(r), /was not replaced\. Close Godot/);
    assert.equal(fs.readFileSync(s.at("build/build.gradle"), "utf8"), OLD["build.gradle"]);
    assert.equal(s.recorded(), "4.7.1.stable");
    assert.equal((await s.run({ apply: true })).code, 0, "and it can be run again");
    assert.deepEqual(names(s.at(".")), [".build_version", "build", "build-4.7.1.stable"]);
  }
});

test("interrupted between two steps, a second run finishes", async () => {
  // after the old folder was renamed
  const a = setup();
  fs.renameSync(a.at("build"), a.at("build-4.7.1.stable"));
  put(a.at("build.new"), { half: "x" });
  assert.match(said(await a.run({ apply: true })), /only the new template is put in place/);
  assert.ok(fs.existsSync(a.at("build/dataLib/build.gradle")));
  // before the version was recorded
  const b = setup();
  await b.run({ apply: true });
  put(b.project, { "android/.build_version": "4.7.1.stable\n" });
  assert.match(said(await b.run()), /in place already/);
  assert.equal(b.recorded(), "4.7.1.stable", "listing records nothing");
  await b.run({ apply: true });
  assert.equal(b.recorded(), "4.8.stable");
  for (const s of [a, b])
    assert.deepEqual(names(s.at(".")), [".build_version", "build", "build-4.7.1.stable"]);
});

test("nothing to do, or not ours to do", async () => {
  const none = setup();
  fs.rmSync(none.at("."), { recursive: true });
  assert.match(said(await none.run({ apply: true })), /no Android build template is installed/);
  const own = setup({ version: "C:/my/android_source.zip [abc]" });
  assert.equal((await own.run({ apply: true })).code, 2);
  assert.equal((await setup().run({ apply: true, versionOf: () => null })).code, 2);
});

test("templatesDir: an own setting, a portable Godot, XDG_DATA_HOME, then the usual place", () => {
  const at = (env, platform, portable = false) =>
    templatesDir("/opt/godot/godot", {
      env,
      platform,
      existsFn: (p) => portable && /_sc_$/.test(p),
    }).replaceAll("\\", "/");
  const env = { HOME: "/home/u", XDG_DATA_HOME: "/data" };
  assert.equal(at({ ...env, GODOT_EXPORT_TEMPLATES: "/own" }, "linux", true), "/own");
  assert.equal(at(env, "linux", true), "/opt/godot/editor_data/export_templates");
  assert.equal(at(env, "linux"), "/data/godot/export_templates");
  assert.equal(at({ HOME: "/home/u" }, "linux"), "/home/u/.local/share/godot/export_templates");
  assert.equal(at({ ...env, APPDATA: "C:/a" }, "win32"), "C:/a/Godot/export_templates");
});

test("newPlace: only for files the new template moved", () => {
  const entries = Object.keys(NEW);
  assert.equal(newPlace("build.gradle", entries), null);
  assert.equal(newPlace("res/raw/a.txt", entries), "dataLib/src/main/res/raw/a.txt");
  assert.equal(newPlace("res/raw/a.txt", Object.keys(OLD)), null);
});

test("parseArgs", () => {
  assert.deepEqual(parseArgs([], "/own"), { project: "/own", apply: false });
  assert.equal(parseArgs(["--apply"], "/own").apply, true);
  for (const bad of [["--aply"], ["--project"], ["--project", "--apply"]])
    assert.throws(() => parseArgs(bad, "/own"), /unknown or incomplete/);
});
