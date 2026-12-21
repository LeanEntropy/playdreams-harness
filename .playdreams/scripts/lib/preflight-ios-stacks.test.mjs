import assert from "node:assert/strict";
import nodeFs, { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { stackChecks } from "./preflight-ios-core.mjs";
import { readReleaseConfig } from "./release-config.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PRESET = (extra = "") =>
  `[preset.0]\n\nname="iOS"\nplatform="iOS"\n\n[preset.0.options]\n\napplication/bundle_identifier="com.studio.game"\n${extra}`;
const FIREBASE_PRESET = PRESET('firebase/ios_config_file="res://GoogleService-Info.plist"\n');

function setup(ios, files = {}) {
  const root = makeTempDir("pd-preflight-stacks-");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  if (ios) write(".playdreams/config.json", JSON.stringify({ release: { ios } }));
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  return { root, gameDir: root, config: readReleaseConfig(root), fsLike: nodeFs };
}

const plist = (bundle) =>
  `<?xml version="1.0"?><plist><dict><key>BUNDLE_ID</key><string>${bundle}</string></dict></plist>`;

test("undeclared stacks produce no checks", async () => {
  const checks = await stackChecks({ ...setup(null), presetText: PRESET() });
  assert.deepEqual(checks, []);
});

test("firebase plist bundle mismatch blocks", async () => {
  const s = setup(
    { stacks: ["firebase"] },
    { "GoogleService-Info.plist": plist("com.someone.else") },
  );
  const checks = await stackChecks({ ...s, presetText: FIREBASE_PRESET });
  const fb = checks.filter((c) => c.id === "firebase-plist");
  assert.equal(fb.length, 1);
  assert.equal(fb[0].severity, "blocker");
  assert.match(fb[0].message, /com\.someone\.else/);
  const ok = setup(
    { stacks: ["firebase"] },
    { "GoogleService-Info.plist": plist("com.studio.game") },
  );
  const good = await stackChecks({ ...ok, presetText: FIREBASE_PRESET });
  assert.ok(good.length > 0);
  assert.ok(good.every((c) => c.severity === "ok"));
});

test("firebase declared in the preset without the plist blocks", async () => {
  const checks = await stackChecks({
    ...setup({ stacks: ["firebase"] }),
    presetText: FIREBASE_PRESET,
  });
  assert.ok(checks.some((c) => c.id === "firebase-plist" && c.severity === "blocker"));
});

test("native plugin missing blocks", async () => {
  const s = setup(
    {
      stacks: ["native-plugins"],
      nativePlugins: [{ path: "ios/plugins/privacy" }, { path: "ios/plugins/present" }],
    },
    { "ios/plugins/present/x.gdip": "[config]" },
  );
  const checks = await stackChecks({ ...s, presetText: PRESET() });
  const plugins = checks.filter((c) => c.id === "native-plugins");
  assert.equal(plugins.length, 2);
  const blocked = plugins.filter((c) => c.severity === "blocker");
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].message, /ios\/plugins\/privacy/);
});

test("a tracked native plugin that git does not track blocks", async () => {
  const s = setup(
    { stacks: ["native-plugins"], nativePlugins: [{ path: "ios/plugins/p", tracked: true }] },
    { "ios/plugins/p/p.gdip": "[config]" },
  );
  const checks = await stackChecks({ ...s, presetText: PRESET(), isTracked: () => false });
  assert.ok(checks.some((c) => c.id === "native-plugins" && c.severity === "blocker"));
});

test("gameanalytics without its secrets file blocks and names the CI secret", async () => {
  const s = setup({ stacks: ["gameanalytics"], gameAnalytics: { secretsFile: "config/ga.tres" } });
  const checks = await stackChecks({ ...s, presetText: PRESET() });
  const ga = checks.filter((c) => c.id === "gameanalytics");
  assert.equal(ga.length, 1);
  assert.equal(ga[0].severity, "blocker");
  assert.match(ga[0].fix, /GAMEANALYTICS_IOS_SECRETS_TRES_BASE64/);
});
