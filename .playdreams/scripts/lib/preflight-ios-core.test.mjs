import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { collect } from "../preflight-ios.mjs";
import { ATT_RECORD } from "./att-evidence.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const TEAM = { APPLE_TEAM_ID: "TEAM000001" };
const APP_ID = "ca-app-pub-1234567890123456~111";

function preset(extra = {}) {
  const opts = {
    "application/export_project_only": "true",
    "application/bundle_identifier": '"com.studio.game"',
    "application/short_version": '"1.2.0"',
    "application/min_ios_version": '"15.0"',
    "application/export_method_release": "0",
    "application/targeted_device_family": "0",
    "icons/app_store_1024x1024": '"res://icon.png"',
    "privacy/tracking_enabled": "false",
    ...extra,
  };
  const body = Object.entries(opts)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  return `[preset.0]\n\nname="iOS"\nplatform="iOS"\n\n[preset.0.options]\n\n${body}\n`;
}

const TRACKING = {
  "privacy/tracking_enabled": "true",
  "application/additional_plist_content":
    '"<key>NSUserTrackingUsageDescription</key><string>ads</string>"',
  "privacy/collected_data/advertising_data/collected": "true",
};

function project({
  presetText = preset(),
  projectGodot = "",
  config = null,
  files = {},
  att = null,
}) {
  const root = makeTempDir("pd-preflight-ios-");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write("export_presets.cfg", presetText);
  write("project.godot", projectGodot);
  write("icon.png", "png");
  if (config) write(".playdreams/config.json", JSON.stringify(config));
  if (att) write(ATT_RECORD, JSON.stringify(att));
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  return root;
}

const byId = (r, id) => r.checks.filter((c) => c.id === id);
const one = (r, id) => {
  const hits = byId(r, id);
  assert.equal(hits.length, 1, `expected exactly one ${id} check, got ${hits.length}`);
  return hits[0];
};

test("no release block and no tracking: core runs, att-not-declared, no admob checks", async () => {
  const r = await collect({ root: project({}), env: TEAM });
  assert.ok(r.checks.length > 0);
  assert.equal(one(r, "att-not-declared").severity, "ok");
  assert.deepEqual(
    r.checks.filter((c) => c.id.startsWith("admob-")),
    [],
  );
  assert.equal(r.blockers, 0, JSON.stringify(r.checks.filter((c) => c.severity === "blocker")));
  assert.equal(r.ready, true);
});

test("tracking declared without NSUserTrackingUsageDescription blocks att-string", async () => {
  const presetText = preset({ ...TRACKING, "application/additional_plist_content": '""' });
  const r = await collect({ root: project({ presetText }), env: TEAM });
  assert.equal(one(r, "att-string").severity, "blocker");
  assert.equal(r.ready, false);
});

test("unattested ATT blocks external and warns internal", async () => {
  const root = project({ presetText: preset(TRACKING) });
  const ext = await collect({ root, env: TEAM, distribution: "external" });
  assert.equal(one(ext, "att-prompt").severity, "blocker");
  const int = await collect({ root, env: TEAM, distribution: "internal" });
  assert.equal(one(int, "att-prompt").severity, "warning");
  assert.equal(one(int, "att-string").severity, "ok");
  assert.equal(int.ready, true);
});

test("an ATT record for another AdMob app id is expired", async () => {
  const entry = (admobIosAppId) => ({
    version: "1.2.0",
    device: "iPhone 15 / iOS 26.1",
    locale: "en-US",
    observed: "prompt-shown",
    witness: "Dana",
    notes: "",
    admobIosAppId,
    recordedAt: "2026-11-01T00:00:00.000Z",
  });
  const projectGodot = `[admob]\n\ngeneral/ios/app_id="${APP_ID}"\n`;
  const stale = project({
    presetText: preset(TRACKING),
    projectGodot,
    att: [entry("ca-app-pub-1234567890123456~999")],
  });
  const r = await collect({ root: stale, env: TEAM });
  assert.equal(one(r, "att-prompt").severity, "blocker");
  assert.match(one(r, "att-prompt").message, /expired/);
  const fresh = project({ presetText: preset(TRACKING), projectGodot, att: [entry(APP_ID)] });
  assert.equal(one(await collect({ root: fresh, env: TEAM }), "att-prompt").severity, "ok");
});

test("admob unit under another publisher blocks", async () => {
  const root = project({
    projectGodot: `[admob]\n\ngeneral/ios/app_id="${APP_ID}"\n`,
    config: {
      release: {
        ios: {
          admob: {
            units: [{ file: "scripts/ads.gd", const: "REWARDED_IOS" }],
            testFlag: { file: "scripts/ads.gd", const: "USE_TEST_IDS" },
          },
        },
      },
    },
    files: {
      "scripts/ads.gd":
        'const USE_TEST_IDS: bool = false\nconst REWARDED_IOS: String = "ca-app-pub-9999999999999999/123"\n',
    },
  });
  const r = await collect({ root, env: TEAM });
  assert.equal(one(r, "admob-app-id").severity, "ok");
  const units = byId(r, "admob-units").filter((c) => c.severity === "blocker");
  assert.equal(units.length, 1);
  assert.match(units[0].message, /publisher/);
});

test("an admob test flag set to true blocks", async () => {
  const root = project({
    projectGodot: `[admob]\n\ngeneral/ios/app_id="${APP_ID}"\n`,
    config: {
      release: {
        ios: { admob: { units: [], testFlag: { file: "ads.gd", const: "USE_TEST_IDS" } } },
      },
    },
    files: { "ads.gd": "const USE_TEST_IDS = true\n" },
  });
  const r = await collect({ root, env: TEAM });
  assert.equal(one(r, "admob-units").severity, "blocker");
});

test("missing icon file blocks icons", async () => {
  const presetText = preset({ "icons/iphone_120x120": '"res://icons/missing.png"' });
  const r = await collect({ root: project({ presetText }), env: TEAM });
  assert.equal(one(r, "icons").severity, "blocker");
  assert.match(one(r, "icons").message, /iphone_120x120/);
});

test("secrets check names variables and never values", async () => {
  const r = await collect({ root: project({}), env: { APPLE_TEAM_ID: "VALUE-MARKER" } });
  assert.ok(r.checks.length > 0);
  for (const c of r.checks) {
    assert.ok(!String(c.message).includes("VALUE-MARKER"), c.id);
    assert.ok(!String(c.fix ?? "").includes("VALUE-MARKER"), c.id);
  }
  const secrets = one(r, "secrets");
  assert.equal(secrets.severity, "warning");
  assert.match(secrets.message, /IOS_DIST_P12_BASE64/);
  assert.doesNotMatch(secrets.message, /APPLE_TEAM_ID/);
});

test("preset blockers are re-emitted", async () => {
  const presetText = preset({ "application/bundle_identifier": '""' });
  const r = await collect({ root: project({ presetText }), env: TEAM });
  const hits = r.checks.filter((c) => /^preset-\d+$/.test(c.id) && c.severity === "blocker");
  assert.ok(hits.length > 0);
  assert.ok(hits.some((c) => /bundle_identifier/.test(c.message)));
  assert.equal(r.ready, false);
});

test("a non-App-Store export method blocks", async () => {
  const presetText = preset({ "application/export_method_release": "1" });
  const r = await collect({ root: project({ presetText }), env: TEAM });
  assert.equal(one(r, "export-method").severity, "blocker");
});

test("a misspelled stack blocks", async () => {
  const root = project({ config: { release: { ios: { stacks: ["native-plugin"] } } } });
  const r = await collect({ root, env: TEAM });
  const cfg = byId(r, "release-config");
  assert.equal(cfg.length, 1);
  assert.equal(cfg[0].severity, "blocker");
  assert.equal(r.ready, false);
});

test("no iOS preset at all blocks rather than passing", async () => {
  const r = await collect({ root: project({ presetText: "" }), env: TEAM });
  assert.equal(r.ready, false);
  assert.ok(r.blockers > 0);
});
