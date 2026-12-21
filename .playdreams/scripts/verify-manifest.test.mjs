import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseUnityApplicationId } from "./unity-release-io.mjs";
import {
  runUnityManifestCli,
  UNITY_TARGET_SDK_FLOOR,
  verifyUnityManifest,
} from "./unity-verify-manifest.mjs";
import {
  expectedPackageFromPresets,
  iapEnabledInProject,
  manifestChecks,
  manifestIdentity,
  parseManifestXml,
  readAabAbis,
  verifyReleaseManifest,
} from "./verify-manifest.mjs";

// ── FIXTURES ────────────────────────────────────────────────────────────────────────────────────
// The 4.7 fixtures are REAL: verbatim `bundletool dump manifest` decodes of a genuine field project's
// (Godot 4.7.stable) release AABs, stored under __fixtures__/verify-manifest/ with full provenance
// headers. Re-extract with: node .playdreams/scripts/bundletool.mjs -- dump manifest --bundle <aab>.
//
//  - GODOT_47_REAL              ← Game/.export/android/release.aab (vc4): the launchable build. Its
//    launcher is the real Godot <activity-alias> 'com.godot.game.GodotAppLauncher' whose intent-filter
//    carries MAIN + DEFAULT + LAUNCHER — exactly the alias mechanism `aapt dump badging` misses and
//    bundletool sees. Passes every hard assertion.
//  - GODOT_47_UNLAUNCHABLE_REAL ← dist/release.aab (vc1): a genuine earlier export whose
//    launcher alias declares MAIN + DEFAULT but NO LAUNCHER category — installs with no launcher icon,
//    unlaunchable. A real-bytes reproduction of the exact defect this gate exists to catch (three such
//    AABs shipped to Play unlaunchable), not a synthesised one.
const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "__fixtures__", "verify-manifest");
const readFx = (name) => readFileSync(join(FX, name), "utf8");
const GODOT_47_REAL = readFx("godot-4.7-launchable.release.manifest.xml");
const GODOT_47_UNLAUNCHABLE_REAL = readFx(
  "godot-4.7-unlaunchable-default-only.release.manifest.xml",
);

// TODO(WS-A5): a genuine Godot 4.6 export is still PENDING — this box has 4.6.2 + templates + SDK/JDK,
// but no 4.6 project carries an "Android Release" (export_format=1) preset, no Godot Android gradle
// build template is installed, and no release/upload keystore is configured, so no 4.6 AAB can be
// produced here without a multi-step setup. Until one exists, GODOT_46_REPRESENTATIVE below is a
// hand-authored, clearly-labelled stand-in (NOT a real export). Godot 4.6 emits the SAME alias-launcher
// mechanism the real 4.7 fixture proves; the representative fixture pins that expectation. Swap it for
// a real `bundletool dump manifest` decode of a signed 4.6 AAB once the toolchain is set up.
const GODOT_46_REPRESENTATIVE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="4" android:versionName="0.1.0" package="com.example.game">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <uses-permission android:name="com.android.vending.BILLING"/>
  <application android:label="Example Game" android:icon="@mipmap/icon" android:allowBackup="false" android:extractNativeLibs="false">
    <activity android:name="com.godot.game.GodotApp" android:exported="false" android:launchMode="singleTask">
    </activity>
    <activity-alias android:name="com.godot.game.GodotAppMainActivity" android:exported="true" android:targetActivity="com.godot.game.GodotApp">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity-alias>
  </application>
</manifest>`;

const check = (res, name) => res.checks.find((c) => c.name === name);

// ── the core gate, real 4.7 + representative 4.6 ──────────────────────────────────────────────────

for (const [ver, xml, pkg] of [
  ["4.6 (representative)", GODOT_46_REPRESENTATIVE, "com.example.game"],
  ["4.7 (real)", GODOT_47_REAL, "com.example.game"],
]) {
  test(`Godot ${ver}: GOOD alias-launcher manifest passes every hard assertion`, () => {
    const res = manifestChecks(xml, {
      requireBilling: true,
      release: true,
      expectedPackage: pkg,
      abis: ["arm64-v8a"],
    });
    assert.equal(res.ok, true, JSON.stringify(res.checks, null, 2));
    assert.equal(check(res, "launchable-entry").ok, true);
    assert.match(check(res, "launchable-entry").evidence, /activity-alias/);
    assert.equal(check(res, "permission:INTERNET").ok, true);
    assert.equal(check(res, "permission:BILLING").ok, true);
    assert.equal(check(res, "release-hygiene:not-debuggable").ok, true);
    assert.equal(check(res, "versionCode").ok, true);
    assert.equal(check(res, "package-name").ok, true);
    assert.equal(check(res, "sdk-versions").ok, true);
    assert.equal(check(res, "abi:arm64-v8a").ok, true);
  });
}

// The real 4.7 launcher is specifically an <activity-alias>, not a bare <activity> — pin that the gate
// resolves it by name off genuine Godot output.
test("Godot 4.7 (real): launcher resolves to the real activity-alias by name", () => {
  const res = manifestChecks(GODOT_47_REAL, { requireBilling: true });
  assert.match(check(res, "launchable-entry").evidence, /GodotAppLauncher/);
});

// ── REAL negative: the genuine unlaunchable export (MAIN+DEFAULT, no LAUNCHER) ─────────────────────

test("FAIL (REAL): genuine unlaunchable AAB — alias has MAIN+DEFAULT but NO LAUNCHER category", () => {
  // Un-mutated real bytes: dist/release.aab as shipped. The exact shipped-to-Play defect.
  const res = manifestChecks(GODOT_47_UNLAUNCHABLE_REAL, {
    release: true,
    expectedPackage: "com.example.game",
  });
  assert.equal(res.ok, false);
  assert.equal(check(res, "launchable-entry").ok, false);
  assert.match(check(res, "launchable-entry").evidence, /NO exported\+enabled/);
  // everything else about the build is fine — it is ONLY the missing LAUNCHER category that sinks it.
  assert.equal(check(res, "permission:INTERNET").ok, true);
  assert.equal(check(res, "package-name").ok, true);
  assert.equal(manifestIdentity(GODOT_47_UNLAUNCHABLE_REAL).versionCode, 1);
});

// ── negative cases: mutations of the REAL 4.7 manifest ────────────────────────────────────────────

test("FAIL: no MAIN+LAUNCHER anywhere ⇒ launchable-entry fails, gate fails (launcher-less fixture)", () => {
  const xml = GODOT_47_REAL.replace(
    /<activity-alias[\s\S]*?<\/activity-alias>/,
    `<activity-alias android:exported="true" android:name="com.godot.game.GodotAppLauncher"></activity-alias>`,
  );
  const res = manifestChecks(xml, { requireBilling: true, release: true });
  assert.equal(res.ok, false);
  assert.equal(check(res, "launchable-entry").ok, false);
  assert.match(check(res, "launchable-entry").evidence, /NO exported\+enabled/);
});

test("FAIL: launcher exists but is NOT exported ⇒ not a valid entry point", () => {
  const xml = GODOT_47_REAL.replace(
    'android:exported="true" android:name="com.godot.game.GodotAppLauncher"',
    'android:exported="false" android:name="com.godot.game.GodotAppLauncher"',
  );
  const res = manifestChecks(xml, { requireBilling: true });
  assert.equal(check(res, "launchable-entry").ok, false);
  assert.equal(res.ok, false);
});

test("FAIL: launcher present but android:enabled=false ⇒ not launchable", () => {
  const xml = GODOT_47_REAL.replace(
    '<activity-alias android:exported="true" android:name="com.godot.game.GodotAppLauncher"',
    '<activity-alias android:exported="true" android:enabled="false" android:name="com.godot.game.GodotAppLauncher"',
  );
  assert.equal(check(manifestChecks(xml, {}), "launchable-entry").ok, false);
});

test("FAIL: BILLING missing WHEN required ⇒ gate fails; absent-when-not-required is fine", () => {
  const noBilling = GODOT_47_REAL.replace(
    /\s*<uses-permission android:name="com.android.vending.BILLING"\/>/,
    "",
  );
  const req = manifestChecks(noBilling, { requireBilling: true });
  assert.equal(check(req, "permission:BILLING").ok, false);
  assert.match(check(req, "permission:BILLING").evidence, /IAP plugin/);
  assert.equal(req.ok, false);
  const notReq = manifestChecks(noBilling, { requireBilling: false });
  assert.equal(check(notReq, "permission:BILLING"), undefined);
});

test("FAIL: INTERNET missing ⇒ gate fails (always required)", () => {
  const xml = GODOT_47_REAL.replace(
    /\s*<uses-permission android:name="android.permission.INTERNET"\/>/,
    "",
  );
  const res = manifestChecks(xml, { requireBilling: false });
  assert.equal(check(res, "permission:INTERNET").ok, false);
  assert.equal(res.ok, false);
});

test("FAIL: debuggable=true on release ⇒ fails; release=false skips the check", () => {
  const xml = GODOT_47_REAL.replace(
    'android:allowBackup="false"',
    'android:allowBackup="false" android:debuggable="true"',
  );
  const rel = manifestChecks(xml, { requireBilling: true, release: true });
  assert.equal(check(rel, "release-hygiene:not-debuggable").ok, false);
  assert.equal(rel.ok, false);
  const dbg = manifestChecks(xml, { requireBilling: true, release: false });
  assert.equal(check(dbg, "release-hygiene:not-debuggable"), undefined);
});

test("FAIL: versionCode absent ⇒ fails; =0 ⇒ fails", () => {
  const noVc = GODOT_47_REAL.replace(' android:versionCode="4"', "");
  assert.equal(check(manifestChecks(noVc, {}), "versionCode").ok, false);
  const zeroVc = GODOT_47_REAL.replace('android:versionCode="4"', 'android:versionCode="0"');
  assert.equal(check(manifestChecks(zeroVc, {}), "versionCode").ok, false);
});

// ── expanded Tier-0 hygiene ───────────────────────────────────────────────────────────────────────

test("package-name: mismatch fails; no expected supplied ⇒ skipped (advisory, not a fail)", () => {
  const mismatch = manifestChecks(GODOT_47_REAL, { expectedPackage: "com.other.app" });
  assert.equal(check(mismatch, "package-name").ok, false);
  assert.equal(mismatch.ok, false);
  const skipped = manifestChecks(GODOT_47_REAL, {});
  assert.equal(check(skipped, "package-name").skipped, true);
  assert.equal(skipped.ok, true, "a skipped advisory check never drags ok false");
});

test("abi:arm64-v8a: missing arm64 fails; null abis ⇒ skipped", () => {
  const noArm64 = manifestChecks(GODOT_47_REAL, { abis: ["armeabi-v7a", "x86_64"] });
  assert.equal(check(noArm64, "abi:arm64-v8a").ok, false);
  assert.equal(noArm64.ok, false);
  const skipped = manifestChecks(GODOT_47_REAL, {});
  assert.equal(check(skipped, "abi:arm64-v8a").skipped, true);
});

test('large-screen: the real Godot 4.7 decode declares appCategory="0" (CATEGORY_GAME) and passes', () => {
  const c = check(manifestChecks(GODOT_47_REAL, {}), "large-screen:app-category-game");
  assert.equal(c.ok, true, c.evidence);
  assert.ok(!c.skipped);
});

test("sdk-versions: present+sane passes; absent uses-sdk ⇒ skipped", () => {
  assert.equal(check(manifestChecks(GODOT_47_REAL, {}), "sdk-versions").ok, true);
  const noSdk = GODOT_47_REAL.replace(/\s*<uses-sdk[^>]*\/>/, "");
  assert.equal(check(manifestChecks(noSdk, {}), "sdk-versions").skipped, true);
});

test("cleartext: usesCleartextTraffic=true with no NSC fails; with a NSC it passes", () => {
  const bad = GODOT_47_REAL.replace(
    'android:allowBackup="false"',
    'android:allowBackup="false" android:usesCleartextTraffic="true"',
  );
  assert.equal(check(manifestChecks(bad, {}), "cleartext-traffic").ok, false);
  const withNsc = bad.replace(
    'android:usesCleartextTraffic="true"',
    'android:usesCleartextTraffic="true" android:networkSecurityConfig="@xml/nsc"',
  );
  assert.equal(check(manifestChecks(withNsc, {}), "cleartext-traffic").ok, true);
});

test("CONNECTED checks are always skipped (never a silent pass) and never affect ok", () => {
  const res = manifestChecks(GODOT_47_REAL, {
    requireBilling: true,
    expectedPackage: "com.example.game",
  });
  assert.equal(check(res, "versionCode-monotonic-vs-play").skipped, true);
  assert.equal(check(res, "upload-key-cert").skipped, true);
  assert.match(check(res, "versionCode-monotonic-vs-play").evidence, /CONNECTED CHECK/);
});

// ── parsing helpers ───────────────────────────────────────────────────────────────────────────────

test("MAIN and LAUNCHER in SEPARATE intent-filters do NOT count as a launcher", () => {
  const xml = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="2">
    <uses-permission android:name="android.permission.INTERNET"/>
    <application>
      <activity android:name="A" android:exported="true">
        <intent-filter><action android:name="android.intent.action.MAIN"/></intent-filter>
        <intent-filter><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
      </activity>
    </application>
  </manifest>`;
  assert.equal(check(manifestChecks(xml, {}), "launchable-entry").ok, false);
});

test("manifestIdentity reads packageName + versionCode off the real manifest", () => {
  assert.deepEqual(manifestIdentity(GODOT_47_REAL), {
    packageName: "com.example.game",
    versionCode: 4,
  });
});

test("parseManifestXml handles the real dump: leading comment, self-closing tags, nesting, namespaced attrs", () => {
  const manifest = parseManifestXml(GODOT_47_REAL).children.find((c) => c.tag === "manifest");
  assert.equal(manifest.attrs["android:versionCode"], "4");
  const app = manifest.children.find((c) => c.tag === "application");
  assert.ok(app.children.some((c) => c.tag === "activity-alias"));
});

test("iapEnabledInProject detects godot-iap in the [editor_plugins] enabled array", () => {
  const on = `[editor_plugins]\n\nenabled=PackedStringArray("res://addons/gut/plugin.cfg", "res://addons/godot-iap/plugin.cfg")\n\n[gui]`;
  assert.equal(iapEnabledInProject(on), true);
  const off = `[editor_plugins]\n\nenabled=PackedStringArray("res://addons/gut/plugin.cfg")\n`;
  assert.equal(iapEnabledInProject(off), false);
  assert.equal(iapEnabledInProject(""), false);
});

test("expectedPackageFromPresets: single distinct id → that id; ambiguous/absent → null", () => {
  const one = `[preset.0.options]\npackage/unique_name="com.x.y"\n[preset.1.options]\npackage/unique_name="com.x.y"`;
  assert.equal(expectedPackageFromPresets(one), "com.x.y");
  const two = `package/unique_name="com.a.b"\npackage/unique_name="com.c.d"`;
  assert.equal(expectedPackageFromPresets(two), null);
  assert.equal(expectedPackageFromPresets(""), null);
});

test("readAabAbis extracts distinct abis from base/lib/<abi>/*.so (injected entry list)", () => {
  const entries = [
    "base/lib/arm64-v8a/libgodot_android.so",
    "base/lib/arm64-v8a/libGodotGameAnalytics.so",
    "base/lib/armeabi-v7a/libgodot_android.so",
    "assetPackInstallTime/assets/x.gdc",
  ];
  const abis = readAabAbis("x.aab", { listEntriesFn: () => entries });
  assert.deepEqual(abis.sort(), ["arm64-v8a", "armeabi-v7a"]);
});

// ── verifyReleaseManifest wiring (stubbed decode — no bundletool, no network) ──────────────────────

test("verifyReleaseManifest: stubbed dump (real 4.7 xml) → runs the gate, stamps identity + digest", async () => {
  const res = await verifyReleaseManifest("x.aab", {
    requireBilling: true,
    expectedPackage: "com.example.game",
    log: () => {},
    dumpManifestFn: async () => ({ ok: true, xml: GODOT_47_REAL }),
    readAbisFn: () => ["arm64-v8a"],
  });
  assert.equal(res.ok, true, JSON.stringify(res.checks, null, 2));
  assert.equal(res.packageName, "com.example.game");
  assert.equal(res.versionCode, 4);
  assert.match(res.manifestDigest, /^sha256:[0-9a-f]{64}$/);
});

test("verifyReleaseManifest records HOW MUCH of the verdict came from the project", async () => {
  // The denominator the manifest verdict is actually about. `checked` counts every hard assertion,
  // and it is nonzero on a run with no project at all — the launcher, permission, hygiene and
  // versionCode checks all read the manifest alone. `projectChecked` counts the inputs derived from
  // the GAME, and a gate that derived none of them could not have detected a missing BILLING
  // permission or a package-name mismatch, which are two of the three things it is for.
  const run = (opts) =>
    verifyReleaseManifest("x.aab", {
      log: () => {},
      dumpManifestFn: async () => ({ ok: true, xml: GODOT_47_REAL }),
      readAbisFn: () => ["arm64-v8a"],
      ...opts,
    });

  const full = await run({ requireBilling: true, expectedPackage: "com.example.game" });
  assert.equal(full.projectChecked, 2);
  assert.deepEqual(full.projectDerived, ["requireBilling", "expectedPackage"]);
  assert.ok(full.checked > 0);

  // NOTHING DERIVED IS THE VACUOUS SHAPE, and it reports 0 rather than inheriting `checked`.
  const vacuous = await run({});
  assert.equal(vacuous.projectChecked, 0);
  assert.ok(
    vacuous.checked > 0,
    "the manifest-only assertions still ran — which is exactly why `checked` cannot stand in",
  );

  // A DERIVED `false` COUNTS, and only the caller can say so. `requireBilling:false` read out of a
  // real project.godot with no IAP plugin is a derivation; the identical `false` from a project that
  // was never opened is not, and the inference above deliberately does not credit it.
  const derivedFalse = await run({ requireBilling: false, projectDerived: ["requireBilling"] });
  assert.equal(derivedFalse.projectChecked, 1);
});

test("verifyReleaseManifest fails CLOSED when bundletool can't be resolved (offline/no jar)", async () => {
  const res = await verifyReleaseManifest("x.aab", {
    log: () => {},
    dumpManifestFn: async () => ({ ok: false, reason: "unverifiable" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.match(res.reason, /unverifiable/);
});

// ── UNITY BRANCH (B17) — a Unity AAB is GRADED from its own contents, never refused ─────────────────
// A bundletool-style decode of a Unity 6 release manifest (synthetic, but the real shape: Gradle
// merges <uses-sdk>; the launcher is UnityPlayerActivity; the billing library adds BILLING).
const UNITY_XML = ({
  billing = true,
  targetSdk = "36",
  internet = true,
} = {}) => `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="12" android:versionName="1.2.0" package="com.studio.revive">
  ${targetSdk === null ? "" : `<uses-sdk android:minSdkVersion="23" android:targetSdkVersion="${targetSdk}"/>`}
  ${internet ? '<uses-permission android:name="android.permission.INTERNET"/>' : ""}
  ${billing ? '<uses-permission android:name="com.android.vending.BILLING"/>' : ""}
  <application android:label="Revive" android:appCategory="game" android:extractNativeLibs="false">
    <activity android:name="com.unity3d.player.UnityPlayerActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;

const unityAabBytes = ({ billingDex = true } = {}) =>
  unityZip({
    "base/manifest/AndroidManifest.xml": "\u0008proto com.android.vending.BILLING",
    "base/dex/classes.dex": billingDex
      ? "dex\n035 Lcom/unity3d/player/UnityPlayerActivity; Lcom/android/billingclient/api/BillingClient;"
      : "dex\n035 Lcom/unity3d/player/UnityPlayerActivity;",
    "base/lib/arm64-v8a/libunity.so": "so",
    "base/lib/arm64-v8a/libmain.so": "so",
    "base/lib/arm64-v8a/libil2cpp.so": "so",
    "base/assets/bin/Data/data.unity3d": "data",
  });

const gradeUnity = (xml, buf, extra = {}) =>
  verifyUnityManifest("revive.aab", {
    log: () => {},
    dumpManifestFn: async () => ({ ok: true, xml }),
    readFileFn: () => buf,
    ...extra,
  });

test("UNITY: a Unity AAB is GRADED from its own dex + manifest (billing derived from the bundle)", async () => {
  const res = await gradeUnity(UNITY_XML(), unityAabBytes());
  assert.equal(res.status, "pass", JSON.stringify(res.checks, null, 2));
  assert.equal(res.ok, true);
  assert.equal(res.engine, "unity");
  assert.equal(res.requireBilling, true, "BillingClient classes in the base dex require BILLING");
  assert.ok(res.checks.some((c) => c.name === "permission:BILLING" && c.ok));
  assert.ok(res.checks.some((c) => c.name === "targetSdk" && c.ok));
  assert.equal(res.packageName, "com.studio.revive");
  assert.equal(res.versionCode, 12);
  assert.deepEqual(res.abis, ["arm64-v8a"]);
  assert.ok(res.projectChecked >= 1, "the billing requirement was DERIVED — not a vacuous verdict");
});

test("UNITY: billing classes without the BILLING permission FAIL (graded, not refused)", async () => {
  const res = await gradeUnity(UNITY_XML({ billing: false }), unityAabBytes());
  assert.equal(res.status, "fail");
  assert.ok(res.checks.some((c) => c.name === "permission:BILLING" && !c.ok));
});

test("UNITY: no billing in the dex ⇒ BILLING not required, INTERNET advisory", async () => {
  const res = await gradeUnity(
    UNITY_XML({ billing: false, internet: false }),
    unityAabBytes({ billingDex: false }),
  );
  assert.equal(res.status, "pass", JSON.stringify(res.checks, null, 2));
  assert.equal(res.requireBilling, false);
  assert.ok(res.checks.some((c) => c.name === "permission:INTERNET" && c.skipped));
});

test("UNITY: targetSdk below the Play floor FAILS; an absent targetSdk is UNVERIFIABLE", async () => {
  assert.equal(UNITY_TARGET_SDK_FLOOR, 36, "Play requires targetSdk 36 since 2026-08-31");
  for (const t of ["33", "35"]) {
    const low = await gradeUnity(UNITY_XML({ targetSdk: t }), unityAabBytes());
    assert.equal(low.status, "fail", `targetSdk ${t} is below the Play floor`);
    assert.ok(low.checks.some((c) => c.name === "targetSdk" && !c.ok && !c.unverifiable));
  }
  const absent = await gradeUnity(UNITY_XML({ targetSdk: null }), unityAabBytes());
  assert.equal(absent.status, "unverifiable");
  assert.equal(absent.ok, false);
});

test("UNITY: an unreadable base dex is UNVERIFIABLE, never 'no billing'", async () => {
  const res = await gradeUnity(UNITY_XML(), Buffer.from("not a zip"), {
    readAbisFn: () => ["arm64-v8a"],
  });
  assert.equal(res.status, "unverifiable");
  assert.equal(res.ok, false);
  assert.equal(res.projectChecked, 0);
});

test("UNITY: an undecodable manifest is UNVERIFIABLE (blocked), never a pass", async () => {
  const res = await verifyUnityManifest("x.aab", {
    log: () => {},
    dumpManifestFn: async () => ({ ok: false, reason: "no bundletool" }),
  });
  assert.equal(res.status, "unverifiable");
  assert.equal(res.ok, false);
});

test("UNITY: the CLI branch records NOTHING when unverifiable, and records a graded verdict", async () => {
  const recorded = [];
  const recordFn = (r) => recorded.push(r);
  const stub = (status) => async () => ({ status, ok: status === "pass", checks: [] });
  const quiet = console.error;
  console.error = () => {};
  try {
    const u = await runUnityManifestCli(
      { aab: "x.aab", project: "p" },
      { verifyFn: stub("unverifiable"), recordFn },
    );
    assert.equal(u, 2);
    assert.equal(recorded.length, 0);
    const f = await runUnityManifestCli(
      { aab: "x.aab", project: "p", record: false },
      { verifyFn: stub("fail"), recordFn },
    );
    assert.equal(f, 1);
  } finally {
    console.error = quiet;
  }
});

test("UNITY: applicationIdentifier › Android is read from ProjectSettings.asset", () => {
  const asset =
    "PlayerSettings:\n  productName: Revive\n  applicationIdentifier:\n    Android: com.studio.revive\n    Standalone: com.Unity-Technologies.x\n  buildNumber:\n    iPhone: 0\n";
  assert.equal(parseUnityApplicationId(asset), "com.studio.revive");
  assert.equal(parseUnityApplicationId("PlayerSettings:\n  productName: x\n"), null);
});

// Minimal STORED-only ZIP writer (the AAB container) — real local headers + central directory, so
// the production readers (listAabEntries / readAabEntriesBytes) run end to end on it.
function unityZip(entries) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [n, data] of Object.entries(entries)) {
    const name = Buffer.from(n);
    const bytes = Buffer.from(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt32LE(bytes.length, 18);
    lh.writeUInt32LE(bytes.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt32LE(bytes.length, 20);
    ch.writeUInt32LE(bytes.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    centrals.push(Buffer.concat([ch, name]));
    locals.push(Buffer.concat([lh, name, bytes]));
    off += locals.at(-1).length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
