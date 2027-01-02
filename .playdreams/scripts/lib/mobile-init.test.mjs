import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DEFAULT_MAJOR, MAJORS, packagesFor, resolveMajor } from "./capacitor-majors.mjs";
import { loadRelease } from "./js-release-config.mjs";
import { listSite } from "./js-release-manifest.mjs";
import { activityFile, STYLES_FILE } from "./mobile-fullscreen.mjs";
import { gameManifest, initMobile } from "./mobile-init.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// The parts of Capacitor's own template that init edits (the same in 8.7.1 and 9.2.0).
const TEMPLATE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:theme="@style/AppTheme">

        <activity
            android:name=".MainActivity"
            android:launchMode="singleTask"
            android:exported="true">
        </activity>
    </application>
</manifest>
`;
const put = (file, body) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
};
const json = (file) => JSON.parse(readFileSync(file, "utf8"));

function workspace() {
  const root = makeTempDir("mobinit-");
  put(join(root, "prototypes/my-game/package.json"), "{}\n");
  return root;
}

/** Stands in for npm and the Capacitor CLI: writes what they would write. */
const fakeTools = (log = []) => ({
  log,
  install(dir) {
    log.push("install");
    const { dependencies, devDependencies } = json(join(dir, "package.json"));
    const packages = {};
    for (const [n, version] of Object.entries({ ...dependencies, ...devDependencies })) {
      packages[`node_modules/${n}`] = { version };
      put(join(dir, "node_modules", n, "package.json"), JSON.stringify({ version }));
    }
    put(join(dir, "package-lock.json"), JSON.stringify({ packages }));
  },
  addAndroid(dir) {
    log.push("add");
    assert.ok(existsSync(join(dir, "www/index.html")), "cap add needs a page to copy");
    put(join(dir, "android/app/build.gradle"), "// gradle\n");
    put(join(dir, "android/app/src/main/AndroidManifest.xml"), TEMPLATE);
    const { appId } = json(join(dir, "capacitor.config.json"));
    put(join(dir, STYLES_FILE), '<style name="AppTheme.NoActionBar"></style>');
    const java = "public class MainActivity extends BridgeActivity {}\n";
    put(join(dir, activityFile(appId)), java);
  },
});
const init = (root, extra = {}, tools = fakeTools()) =>
  initMobile({ root, id: "my-game", appId: "com.studio.mygame", node: "24.24.0", tools, ...extra });
const mobile = (root, ...p) => join(root, "release/my-game/mobile", ...p);

test("the generated pins are exact and equal the table, with the CLI in devDependencies", () => {
  for (const major of [undefined, 8, 9]) {
    const root = workspace();
    init(root, { major });
    const want = major ?? DEFAULT_MAJOR;
    const { dependencies, devDependencies } = json(mobile(root, "package.json"));
    assert.deepEqual({ dependencies, devDependencies }, packagesFor(want));
    assert.equal(resolveMajor(mobile(root)).version, MAJORS[want].version);
  }
});

test("the Android project is marked as a game, with backup and orientation set explicitly", () => {
  const root = workspace();
  init(root, { orientation: "landscape", name: "My Game" });
  const xml = readFileSync(mobile(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(xml, /<application[^>]*\sandroid:appCategory="game"/);
  assert.match(xml, /<application[^>]*\sandroid:allowBackup="true"/);
  assert.match(xml, /<activity[^>]*\sandroid:screenOrientation="userLandscape"/);
  const cap = json(mobile(root, "capacitor.config.json"));
  assert.deepEqual(
    [cap.appId, cap.appName, cap.webDir, cap.plugins.SystemBars.insetsHandling, cap.server],
    ["com.studio.mygame", "My Game", "www", "css", undefined],
  );
  assert.match(readFileSync(mobile(root, ".gitignore"), "utf8"), /^node_modules\/\r?\n^www\/$/m);
  const { config } = loadRelease(root, "my-game");
  assert.equal(config.name, "My Game");
  assert.deepEqual(config.mobile, {
    appId: "com.studio.mygame",
    orientation: "landscape",
    versionCodeOffset: 0,
    capacitor: DEFAULT_MAJOR,
  });
});

test("a new app starts in full screen, with the safe areas given to the page", () => {
  const root = workspace();
  init(root);
  const text = (file) => readFileSync(mobile(root, file), "utf8");
  const { SystemBars } = JSON.parse(text("capacitor.config.json")).plugins;
  assert.deepEqual(SystemBars, { insetsHandling: "css", hidden: true });
  assert.match(text(activityFile("com.studio.mygame")), /BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE/);
  assert.match(text(STYLES_FILE), /windowBackground.*black/);
});

test("each orientation has its own Android value, and an edited template is refused, not guessed", () => {
  const value = (o) => /screenOrientation="(\w+)"/.exec(gameManifest(TEMPLATE, o))[1];
  assert.deepEqual(["landscape", "portrait", "any"].map(value), [
    "userLandscape",
    "userPortrait",
    "fullUser",
  ]);
  const once = gameManifest(TEMPLATE, "any");
  assert.equal(gameManifest(once, "any"), once, "applying it twice changes nothing");
  assert.match(gameManifest(TEMPLATE.replace('"true"', '"false"'), "any"), /allowBackup="true"/);
  assert.throws(() => gameManifest("<manifest/>", "any"), /AndroidManifest/);
});

test("a second init changes nothing and installs nothing", () => {
  const root = workspace();
  init(root);
  writeFileSync(mobile(root, "android/app/build.gradle"), "// edited by the user\n");
  const before = listSite(root);
  const tools = fakeTools();
  const r = init(root, { name: "Other", orientation: "portrait", major: 8 }, tools);
  assert.equal(r.created, false);
  assert.deepEqual(tools.log, []);
  assert.deepEqual(listSite(root), before);
});

test("another app ID is refused while mobile/ exists, and changes nothing", () => {
  const root = workspace();
  init(root);
  const before = listSite(root);
  const tools = fakeTools();
  assert.throws(
    () => init(root, { appId: "com.other.game" }, tools),
    /com\.other\.game.*com\.studio\.mygame.*never change/,
  );
  assert.deepEqual([tools.log, listSite(root)], [[], before]);
  assert.equal(init(root, { appId: undefined }).created, false, "leaving it out is fine");
});

const forget = (root, change = (m) => delete m.capacitor) => {
  const file = join(root, "release/my-game/release.json");
  const config = json(file);
  change(config.mobile);
  writeFileSync(file, JSON.stringify(config));
};
const pinned = (root) => json(mobile(root, "package.json")).dependencies["@capacitor/core"];

test("a lost mobile folder comes back with the Capacitor major it had", () => {
  const root = workspace();
  init(root, { major: 8 });
  assert.equal(loadRelease(root, "my-game").config.mobile.capacitor, 8);
  rmSync(mobile(root), { recursive: true });
  init(root);
  assert.equal(pinned(root), MAJORS[8].version);
  rmSync(mobile(root), { recursive: true });
  init(root, { major: 9 });
  assert.equal(pinned(root), MAJORS[9].version, "naming another major is a choice, so it counts");
  assert.equal(loadRelease(root, "my-game").config.mobile.capacitor, 9);
});

test("an older release.json without the major: read from mobile/, else --capacitor is asked for", () => {
  const root = workspace();
  init(root, { major: 8 });
  forget(root);
  rmSync(mobile(root, "node_modules"), { recursive: true }); // a fresh clone
  const again = init(root);
  assert.deepEqual([again.created, again.recorded], [false, 8]);
  assert.equal(loadRelease(root, "my-game").config.mobile.capacitor, 8);
  assert.equal(init(root).recorded, undefined, "written once");

  forget(root);
  rmSync(mobile(root), { recursive: true });
  const tools = fakeTools();
  assert.throws(() => init(root, {}, tools), /--capacitor 8 or --capacitor 9/);
  assert.deepEqual([tools.log, existsSync(mobile(root))], [[], false]);
  init(root, { major: 8 });
  assert.equal(pinned(root), MAJORS[8].version);
});

test("an unfinished mobile folder names the major it had, so moving it away loses nothing", () => {
  const root = workspace();
  init(root, { major: 8 });
  forget(root);
  rmSync(mobile(root, "android"), { recursive: true });
  assert.throws(() => init(root), /Move it away.*--capacitor 8/);
});

test("a saved major the harness does not know is refused, not replaced", () => {
  const root = workspace();
  init(root);
  rmSync(mobile(root), { recursive: true });
  forget(root, (m) => (m.capacitor = 10));
  assert.throws(() => init(root), /Capacitor 10.*8 or 9/);
});

test("an existing web release keeps its settings", () => {
  const root = workspace();
  const config = {
    schema: 1,
    source: "prototypes/my-game",
    name: "Web Name",
    version: "2.1.0",
    web: { base: "/games/x/", pwa: true },
    budgets: { initialJsGzipKB: 900, totalMB: 20 },
  };
  put(join(root, "release/my-game/release.json"), JSON.stringify(config));
  init(root);
  const { mobile: block, ...rest } = loadRelease(root, "my-game").config;
  assert.deepEqual(rest, config);
  assert.equal(json(mobile(root, "capacitor.config.json")).appName, "Web Name");
  assert.equal(block.orientation, "any");
});

test("a failed install leaves no mobile folder, and the next init works", () => {
  const root = workspace();
  const broken = { ...fakeTools(), addAndroid: () => assert.fail("no network") };
  assert.throws(() => init(root, {}, broken), /no network/);
  assert.equal(existsSync(mobile(root)), false);
  assert.deepEqual(readdirSync(join(root, "release/my-game/builds")), [".gitignore"]);
  assert.equal(init(root).created, true);
});

test("a lost mobile folder is made again from the saved settings, never from the defaults", () => {
  const root = workspace();
  const now = () => 30_000_000 * 60_000;
  init(root, { orientation: "landscape", lastVersionCode: "50000000", now });
  const saved = () => loadRelease(root, "my-game").config.mobile;
  const first = saved();
  assert.deepEqual([first.orientation, first.versionCodeOffset], ["landscape", 20_000_001]);
  const lose = () => rmSync(mobile(root), { recursive: true });

  lose();
  const tools = fakeTools();
  assert.throws(() => init(root, { appId: "com.other.game", now }, tools), /com\.studio\.mygame/);
  assert.deepEqual([tools.log, saved()], [[], first], "a different app ID changes nothing");

  init(root, { appId: undefined, now });
  assert.deepEqual(saved(), first, "every saved value is kept");
  assert.equal(json(mobile(root, "capacitor.config.json")).appId, "com.studio.mygame");
  const xml = readFileSync(mobile(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
  assert.match(xml, /screenOrientation="userLandscape"/);

  lose();
  init(root, { lastVersionCode: "41", orientation: "portrait", now });
  assert.deepEqual(saved(), { ...first, orientation: "portrait" }, "the offset never goes down");
  lose();
  init(root, { lastVersionCode: "60000000", now });
  assert.equal(saved().versionCodeOffset, 30_000_001, "but it can go up");
});

test("refusals come before anything is written or installed", () => {
  const cases = [
    [{ appId: undefined }, /--app-id/],
    [{ appId: "mygame" }, /two parts/],
    [{ orientation: "up" }, /orientation/],
    [{ major: 7 }, /8 or 9/],
    [{ major: 10 }, /8 or 9/],
    [{ node: "22.22.0" }, /Node 24.*fnm exec --using 24/s],
    [{ lastVersionCode: "12x" }, /--last-version-code/],
    [{ lastVersionCode: "2100000001" }, /--last-version-code/],
  ];
  for (const [change, want] of cases) {
    const root = workspace();
    const tools = fakeTools();
    assert.throws(() => init(root, change, tools), want);
    assert.deepEqual(tools.log, []);
    assert.equal(existsSync(join(root, "release")), false, JSON.stringify(change));
  }
  assert.equal(init(workspace(), { major: 8, node: "22.22.0" }).created, true);
});

test("a mobile folder that is not a finished project is left alone", () => {
  const root = workspace();
  put(mobile(root, "notes.txt"), "mine");
  assert.throws(() => init(root), /mobile/);
  assert.deepEqual(readdirSync(mobile(root)), ["notes.txt"]);
});

test("--last-version-code raises the offset only as far as an earlier app needs", () => {
  const now = () => 30_000_000 * 60_000;
  const offset = (lastVersionCode) => {
    const root = workspace();
    init(root, { lastVersionCode, now });
    return loadRelease(root, "my-game").config.mobile.versionCodeOffset;
  };
  assert.equal(offset("41"), 0, "today's codes are already higher");
  assert.equal(offset("30000000"), 1);
  assert.equal(offset("50000000"), 20_000_001);
});
