import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { EXTERNAL_CONFIRM_PHRASE, INSTALL_RECORD } from "./lib/testflight-policy.mjs";
import { iosFastfileContent } from "./store-deploy-fastfile-ios.mjs";
import { attestInstall, betaLaneArgs, parseArgs, run } from "./store-testflight.mjs";

const ENV = {
  APPLE_TEAM_ID: "TEAM000001",
  APPLE_APP_BUNDLE_ID: "com.studio.game",
  APPLE_ASC_KEY_ID: "k",
  APPLE_ASC_ISSUER_ID: "i",
  APPLE_ASC_KEY_P8_BASE64: "p",
};
const TRACKING = {
  "privacy/tracking_enabled": "true",
  "application/additional_plist_content":
    '"<key>NSUserTrackingUsageDescription</key><string>ads</string>"',
  "privacy/collected_data/advertising_data/collected": "true",
};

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

const INSTALL = (buildNumber) => ({
  bundleId: "com.studio.game",
  shortVersion: "1.2.0",
  buildNumber,
  device: "iPhone 15",
  witness: "Dana",
  recordedAt: "2026-11-12T00:00:00Z",
});

function project({ optedIn = false, presetExtra = {}, installs = null } = {}) {
  const root = makeTempDir("pd-store-testflight-");
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write("export_presets.cfg", preset(presetExtra));
  write("project.godot", "");
  write("icon.png", "png");
  if (optedIn)
    write(
      ".playdreams/config.json",
      JSON.stringify({ release: { ios: { testflightExternal: true } } }),
    );
  if (installs) write(INSTALL_RECORD, JSON.stringify(installs));
  return root;
}

const EXTERNAL = (root, extra = []) => [
  "--external",
  "--build-number",
  "7",
  "--short-version",
  "1.2.0",
  "--groups",
  "A,B",
  "--confirm",
  EXTERNAL_CONFIRM_PHRASE,
  "--project",
  root,
  ...extra,
];

// A harness that records output and fails the test if anything is spawned or probed.
function io({ allowSpawn = false } = {}) {
  const lines = [];
  const spawned = [];
  return {
    lines,
    spawned,
    opts: {
      env: ENV,
      log: (s) => lines.push(String(s)),
      error: (s) => lines.push(String(s)),
      detectFn: () => {
        if (!allowSpawn) throw new Error("detectTool must not run");
        return { ruby: true, bundler: false, fastlane: true };
      },
      spawnFn: (cmd, args, opts) => {
        if (!allowSpawn) throw new Error("spawn must not run");
        spawned.push({ cmd, args, env: opts.env });
        return { status: 0 };
      },
    },
  };
}

test("attest-install refuses a non-person witness and records bundle/version/build", () => {
  const root = project();
  const args = parseArgs([
    "--attest-install",
    "--short-version",
    "1.2.0",
    "--build-number",
    "7",
    "--device",
    "iPhone 15",
    "--witness",
    "CI",
    "--i-saw-it",
    "--project",
    root,
  ]);
  const refused = attestInstall({ root, args });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /PERSON/);
  assert.equal(attestInstall({ root, args: { ...args, witness: "Dana", sawIt: false } }).ok, false);
  const ok = attestInstall({ root, args: { ...args, witness: "Dana" }, now: () => "T" });
  assert.equal(ok.ok, true, ok.reason);
  const saved = JSON.parse(readFileSync(join(root, INSTALL_RECORD), "utf8"));
  assert.deepEqual(saved, [
    {
      bundleId: "com.studio.game",
      shortVersion: "1.2.0",
      buildNumber: "7",
      device: "iPhone 15",
      witness: "Dana",
      recordedAt: "T",
    },
  ]);
});

test("refuses external without install evidence for that build", async () => {
  const root = project({ optedIn: true, installs: [INSTALL("6")] });
  const h = io();
  assert.equal(await run(EXTERNAL(root), h.opts), 1);
  assert.match(h.lines.join("\n"), /installed/);
});

test("refuses external when preflight-ios reports a blocker", async () => {
  const root = project({ optedIn: true, presetExtra: TRACKING, installs: [INSTALL("7")] });
  const h = io();
  assert.equal(await run(EXTERNAL(root), h.opts), 1);
  assert.match(h.lines.join("\n"), /preflight/);
  assert.match(h.lines.join("\n"), /att-prompt/);
});

test("refuses external on a default project before any spawn", async () => {
  const root = project({ installs: [INSTALL("7")] });
  const h = io();
  assert.equal(await run(EXTERNAL(root), h.opts), 1);
  assert.match(h.lines.join("\n"), /release\.ios\.testflightExternal/);
});

test("opted-in project with phrase builds the distribute-only argv", () => {
  const a = betaLaneArgs({
    external: true,
    buildNumber: "7",
    shortVersion: "1.2.0",
    groups: ["A", "B"],
    changelog: "hi",
  });
  assert.deepEqual(a.slice(0, 2), ["ios", "beta"]);
  for (const s of ["external:true", "groups:A,B", "build_number:7", "app_version:1.2.0"])
    assert.ok(a.includes(s), s);
  assert.ok(!a.some((x) => x.startsWith("ipa:")));
});

test("internal argv carries ipa: and external:false", () => {
  const a = betaLaneArgs({ ipa: "/x/game.ipa", external: false });
  assert.ok(a.includes("ipa:/x/game.ipa"));
  assert.ok(a.includes("external:false"));
  assert.ok(!a.some((x) => x.startsWith("groups:")));
});

test("--dry-run prints argv and spawns nothing", async () => {
  const root = project({ optedIn: true, installs: [INSTALL("7")] });
  const h = io();
  assert.equal(await run(EXTERNAL(root, ["--dry-run"]), h.opts), 0);
  assert.match(h.lines.join("\n"), /external:true/);
  const hi = io();
  assert.equal(await run(["--ipa", "/x/game.ipa", "--dry-run", "--project", root], hi.opts), 0);
  assert.match(hi.lines.join("\n"), /ipa:\/x\/game\.ipa/);
});

test("the confirm phrase reaches the child only for an allowed external send", async () => {
  const root = project({ optedIn: true, installs: [INSTALL("7")] });
  const h = io({ allowSpawn: true });
  assert.equal(await run(EXTERNAL(root), h.opts), 0);
  assert.equal(h.spawned[0].env.PLAYDREAMS_TESTFLIGHT_CONFIRM, EXTERNAL_CONFIRM_PHRASE);
  const hi = io({ allowSpawn: true });
  hi.opts.env = { ...ENV, PLAYDREAMS_TESTFLIGHT_CONFIRM: EXTERNAL_CONFIRM_PHRASE };
  assert.equal(await run(["--ipa", "/x/game.ipa", "--project", root], hi.opts), 0);
  assert.equal(hi.spawned[0].env.PLAYDREAMS_TESTFLIGHT_CONFIRM, undefined);
  assert.ok(hi.spawned[0].args.includes("external:false"));
});

test("a Fastfile without the private home folder: the key folder at risk is named, nothing is refused", async () => {
  const root = project();
  const keys = join(root, "home/.appstoreconnect/private_keys");
  mkdirSync(keys, { recursive: true });
  mkdirSync(join(root, "fastlane"), { recursive: true });
  const send = async (fastfile) => {
    writeFileSync(join(root, "fastlane/Fastfile"), fastfile);
    const h = io({ allowSpawn: true });
    Object.assign(h.opts, { env: { ...ENV, USERPROFILE: join(root, "home") }, platform: "win32" });
    assert.equal(await run(["--ipa", join(root, "game.ipa"), "--project", root], h.opts), 0);
    assert.equal(h.spawned.length, 1);
    return h.lines.join("\n");
  };
  assert.ok((await send("lane :beta do")).includes(`WARNING: fastlane may delete ${keys}`));
  assert.doesNotMatch(await send(iosFastfileContent()), /WARNING/, "it says so itself");
});

test("bad arguments throw", () => {
  assert.throws(() => parseArgs([]), /--ipa|--external|--attest-install/);
  assert.throws(() => parseArgs(["--external", "--groups"]), /needs a value/);
  assert.throws(() => parseArgs(["--bogus"]), /unknown/);
});
