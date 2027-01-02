// A platform that was built or released before is not "unchecked" because an update brought a new record.
// The project is made up: Godot, Android live on Google Play, iOS that Windows can't build, no smoke run.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { SCOPE_STATE, STATE_DIR } from "../paths.mjs";
import { PUBLISH_LEDGER } from "../publish-ledger.mjs";
import { evaluateReleasePolicy } from "../release-policy.mjs";
import { releasePathFor } from "../release-verify-core.mjs";
import { BUILD_VERIFY_REL, EXPORT_SMOKE } from "./build-verify-store.mjs";
import { BUILT_REL, builtBefore, rememberBuilt } from "./built-before.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SHA = "a".repeat(64);
const OLD = "b".repeat(64);
const RELEASE_LEDGER = releasePathFor("/x").replaceAll("\\", "/").split("/x/")[1];
const preset = (platform, options) =>
  `[preset.0]\nname="P"\nplatform="${platform}"\n[preset.0.options]\n${options}\n`;
const upload = (store, over) =>
  JSON.stringify({ kind: "publish", id: "u1", store, artifact: { path: "x" }, ...over });

function project(files = {}) {
  const root = makeTempDir("built-before-");
  const put = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  put(".playdreams/config.json", { engine: "godot", gameDir: "Game" });
  put(SCOPE_STATE, { targets: ["web", "android", "ios"] });
  put("Game/project.godot", "[application]\n");
  for (const [rel, body] of Object.entries(files)) put(rel, body);
  return { root, put };
}

/** The exportSmoke row for a new build of `platform`: "ok", or why it refuses. */
function smoke(root, platform, record = {}) {
  const v = evaluateReleasePolicy({
    root,
    record: { artifactHash: `sha256:${SHA}`, platform, ...record },
    stage: "upload",
    track: "production",
  });
  assert.ok(!v.warnings.some((w) => /test build|smoke/.test(w)), v.warnings.join());
  return v.missing.find((m) => m.id === "exportSmoke")?.reason ?? "ok";
}

const EVIDENCE = {
  "a store upload": { [PUBLISH_LEDGER]: upload("play") },
  "a build in the release record": {
    [RELEASE_LEDGER]: [{ artifactHash: `sha256:${OLD}`, artifactPath: "C:/old/game.aab" }],
  },
  "a build in the build record": {
    [BUILD_VERIFY_REL]: JSON.stringify({ artifact: { path: "C:/old/game.aab", sha256: OLD } }),
  },
  "an .aab in dist": { "dist/v35/game.aab": "x" },
  "an .apk in the game's output folder": { "Game/.export/android/dbg.apk": "x" },
  "a release log": { "docs/release-log.md": "- Build 35 was uploaded to Google Play (internal)\n" },
  "a version code above 1": { "Game/export_presets.cfg": preset("Android", "version/code=35") },
};

for (const [what, files] of Object.entries(EVIDENCE))
  test(`${what} is enough for Android, and says nothing about iOS`, () => {
    const { root } = project(files);
    assert.equal(smoke(root, "android"), "ok");
    assert.equal(smoke(root, "android", { platform: undefined, artifactPath: "new.aab" }), "ok");
    assert.match(smoke(root, "ios"), /run export-smoke/);
  });

test("iOS, web and Windows have their own evidence", () => {
  for (const [platform, files] of [
    ["ios", { [PUBLISH_LEDGER]: upload("apple") }],
    ["ios", { "Game/export_presets.cfg": preset("iOS", 'application/version="7"') }],
    ["web", { "dist/web/index.html": "x", "dist/web/index.wasm": "x" }],
    ["windows", { "Game/.export/windows/Game.exe": "x" }],
  ]) {
    const { root } = project(files);
    assert.ok(builtBefore(root, platform), platform);
    assert.equal(builtBefore(root, "android"), null, platform);
  }
});

test("a new project, a plan, a dry run, a failed upload and the new build itself are no evidence", () => {
  for (const files of [
    {},
    { "Game/export_presets.cfg": preset("Android", "version/code=1") },
    { "docs/release-log.md": "- [ ] upload game.aab\n- Not released on Google Play yet\n" },
    { "docs/publishing.md": "uploaded to Google Play" },
    { "dist/game.aab": "" },
    { [PUBLISH_LEDGER]: upload("play", { dryRun: true }) },
    { [PUBLISH_LEDGER]: `${upload("play")}\n{"kind":"result","id":"u1","status":"failed"}` },
    { [RELEASE_LEDGER]: [{ artifactHash: `sha256:${SHA}`, platform: "android" }] },
  ]) {
    const { root } = project(files);
    assert.match(smoke(root, "android"), /run export-smoke/, JSON.stringify(files));
    assert.equal(existsSync(join(root, BUILT_REL)), false);
  }
  const { root } = project({ "dist/new.aab": "x" });
  const artifactPath = join(root, "dist/new.aab");
  assert.match(smoke(root, "android", { artifactPath }), /run export-smoke/);
});

test("a test build that ran and failed still refuses; one that Windows could not make does not", () => {
  const { root, put } = project(EVIDENCE["an .aab in dist"]);
  const declared = ["web", "android", "ios"];
  const run = (row) =>
    put(EXPORT_SMOKE, { declared, verdict: { status: "unverifiable" }, targets: { android: row } });
  run({ status: "fail", reason: "script error" });
  assert.match(smoke(root, "android"), /script error/);
  run({ status: "unverifiable", reason: "not-buildable-here" });
  assert.equal(smoke(root, "android"), "ok");
});

test("the update remembers it, so a cleaned folder does not reset it", () => {
  const { root } = project(EVIDENCE["an .aab in dist"]);
  rememberBuilt(root);
  rmSync(join(root, "dist"), { recursive: true });
  assert.equal(smoke(root, "android"), "ok");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, BUILT_REL), "utf8"))), [
    "android",
  ]);
  assert.ok(BUILT_REL.startsWith(STATE_DIR));
});
