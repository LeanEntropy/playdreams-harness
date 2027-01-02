// A finding never stops a build: a Godot project with every finding at once, and with the other
// platform broken, still reaches the real build command, for every platform. The build tools are stand-ins.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, test } from "node:test";
import { confirmSecret } from "./lib/build-secrets.mjs";
import { runBuild, smallHarness } from "./lib/build-tools-testkit.mjs";
import { elf64, KB4 } from "./lib/elf-testkit.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { iosUploadFindings } from "./lib/ios-upload-findings.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { sha256 } from "./teardown-leak-core.mjs";

const COPIED = Buffer.alloc(4096, 7);
// Android: no app ID, a filter that drops every addon. iOS: placeholder ID, no icon, no team, wrong mode.
const PRESETS = `[preset.0]
name="Android"
platform="Android"
[preset.0.options]
gradle_build/export_format=0

[preset.1]
name="Android Release"
platform="Android"
exclude_filter="addons/*"
[preset.1.options]
gradle_build/export_format=1

[preset.2]
name="iOS"
platform="iOS"
[preset.2.options]
application/bundle_identifier="com.example.game"
application/export_project_only=false
icons/app_store_1024x1024=""

[preset.3]
name="Windows Desktop"
platform="Windows Desktop"
exclude_filter="addons/*"
[preset.3.options]
custom_template/release="res://template.bin"
custom_template/debug="res://template.bin"
`;

let root;
let game;
const put = (rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

before(() => {
  root = smallHarness(["export-android.mjs", "export-ios.mjs", "export-windows.mjs"]);
  game = join(root, "Game");
  put(
    "Game/project.godot",
    '[application]\nconfig/name="Tiny"\nrun/main_scene="res://missing.tscn"\nconfig/features=PackedStringArray("4.6")\n\n[autoload]\nSave="*res://save.gd"\n',
  );
  put("Game/export_presets.cfg", PRESETS);
  put("Game/template.bin", "x");
  // Declared for three platforms; the smoke build of all but one failed.
  const verdict = { status: "fail", detail: "failed: ios, android", failed: ["ios", "android"] };
  const declared = ["web", "ios", "android"];
  put(".playdreams/var/state/export-smoke.json", JSON.stringify({ declared, verdict }));
  put(".playdreams/var/state/scope-state.json", JSON.stringify({ targets: declared }));
  // A feature whose contract can't even be read, and a file copied from a studied game.
  put("docs/features/F-ONE.contract.json", "{ broken");
  put("Game/art/hero.png", COPIED);
  const files = [{ path: "hero.png", sha256: sha256(COPIED) }];
  put(
    ".playdreams/var/teardown/ref/manifest.json",
    JSON.stringify({ identity: "ref@1", root: "x", files }),
  );
  spawnSync("git", ["init", "-q"], { cwd: root });
});

/** The saved test-build result of one platform. */
const saved = (platform) =>
  JSON.parse(readFileSync(join(root, ".playdreams/var/state/export-smoke.json"), "utf8")).targets[
    platform
  ];

const warned = (r, ...expected) => {
  for (const re of expected) assert.match(r.text, re);
  assert.doesNotMatch(r.text, /BLOCKED|REFUSED/);
};

test("Android release: built and kept, with every finding as a warning", () => {
  const r = runBuild(root, "export-android.mjs", ["--release", "--project", game]);
  assert.deepEqual(r.builds, ["--export-release Android Release"], r.text);
  assert.equal(r.status, 0, r.text);
  assert.ok(existsSync(join(game, ".export/android/release.aab")));
  warned(r, /WARNING: .*Godot 4\.6/, /WARNING: .*studied game/, /WARNING: .*feature/i);
  assert.doesNotMatch(r.text, /failed: ios|iOS/, "nothing about the other platform");
  assert.equal(saved("android").status, "pass", "it counts as the test build");
  assert.equal(saved("android").by, "export-android.mjs --release");
  assert.notEqual(saved("ios").status, "pass");
});

test("Android test build: built and kept", () => {
  const r = runBuild(root, "export-android.mjs", ["--project", game]);
  assert.deepEqual(r.builds, ["--export-debug Android"], r.text);
  assert.equal(r.status, 0, r.text);
});

test("Android: a library without 16 KB pages is a warning, an unreadable app a note", () => {
  const STANDIN_APP = zip([{ name: "base/lib/arm64-v8a/libads.so", body: elf64(KB4) }]);
  for (const args of [["--release"], []]) {
    const run = (env) =>
      runBuild(root, "export-android.mjs", [...args, "--project", game], { env });
    const r = run({ STANDIN_APP });
    assert.equal(r.status, 0, r.text);
    warned(r, /WARNING: 1 native file\(s\) .*libads\.so.*1 February 2027/);
    const unread = run({});
    assert.equal(unread.status, 0, unread.text);
    assert.match(unread.text, /\] 16 KB memory pages were not checked: /);
  }
});

test("iOS: the Xcode project is made, with every finding as a warning", () => {
  const r = runBuild(root, "export-ios.mjs", ["--project", game], { env: { APPLE_TEAM_ID: "" } });
  assert.deepEqual(r.builds, ["--export-release iOS"], r.text);
  assert.equal(r.status, 0, r.text);
  warned(r, /WARNING: .*placeholder/, /WARNING: .*app_store_1024/, /WARNING: .*team/);
  assert.doesNotMatch(r.text, /failed: android/);
  assert.equal(saved("ios").by, "export-ios.mjs");
  const kept = iosUploadFindings(root, Date.now() + 1000).join("\n");
  assert.match(kept, /placeholder[\s\S]*app_store_1024/, "the upload will refuse because of them");
});

test("Windows: the release build is reached, whatever the checks and the phone platforms say", () => {
  const r = runBuild(root, "export-windows.mjs", ["--release", "--project", game]);
  assert.ok(r.builds.includes("--export-release Windows Desktop"), r.text);
  assert.doesNotMatch(r.text, /BLOCKED|REFUSED|failed: ios/);
});

test("a key in a file only Android packs stops Android, and iOS builds", () => {
  // Put together here, so that no scanner takes this test for a leak.
  put(
    "Game/store/upload.json",
    JSON.stringify({ k: `sk_${"live"}_${"aB3dE5gH7jK9mN1pQ4sT6vW8"}` }),
  );
  const file = join(game, "export_presets.cfg");
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace('platform="iOS"', 'platform="iOS"\nexclude_filter="store/*"'));
  const android = () => runBuild(root, "export-android.mjs", ["--release", "--project", game]);
  const stopped = android();
  assert.deepEqual([stopped.status, stopped.builds], [1, []], stopped.text);
  assert.match(stopped.text, /STOPPED: a password or key is inside this android build/);
  assert.match(stopped.text, /a Stripe secret key in store\/upload\.json/);
  rmSync(join(game, ".export/ios"), { recursive: true, force: true });
  const ios = runBuild(root, "export-ios.mjs", ["--project", game]);
  assert.deepEqual([ios.status, ios.builds.length], [0, 1], ios.text);

  const found = { file: "store/upload.json", name: "a Stripe secret key" };
  confirmSecret(root, { ...found, platform: "android", step: "build", reason: "test" });
  const allowed = android();
  assert.deepEqual([allowed.status, allowed.builds.length], [0, 1], allowed.text);
  assert.match(allowed.text, /WARNING: a Stripe secret key is inside the app .*as you allowed/);
  assert.equal(android().status, 1, "the yes was for one build");
  rmSync(join(game, "store"), { recursive: true });
});

test("a build tool that really fails stays an error", () => {
  const env = { STANDIN_FAIL: "Android Release" };
  const r = runBuild(root, "export-android.mjs", ["--release", "--project", game], { env });
  assert.notEqual(r.status, 0);
  assert.match(r.text, /godot exited 1/);
});
