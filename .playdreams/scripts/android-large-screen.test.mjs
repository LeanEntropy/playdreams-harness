// Unit tests for the Android 16 large-screen game-category check (android-large-screen.mjs) and its
// wiring into both Tier-0 graders (Godot manifestChecks, Unity unityManifestChecks).
import assert from "node:assert/strict";
import { test } from "node:test";
import { appCategoryGameCheck, CHECK_NAME, isGameCategory } from "./android-large-screen.mjs";
import { unityManifestChecks } from "./unity-verify-manifest.mjs";
import { manifestChecks } from "./verify-manifest.mjs";

// A launchable, release-clean manifest varying only the two inputs the rule reads.
const XML = ({ category, targetSdk = "36", isGame = null } = {}) => `<?xml version="1.0"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.x.y" android:versionCode="5">
  ${targetSdk === null ? "" : `<uses-sdk android:minSdkVersion="24" android:targetSdkVersion="${targetSdk}"/>`}
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:label="X"${category === undefined ? "" : ` android:appCategory="${category}"`}${isGame === null ? "" : ` android:isGame="${isGame}"`}>
    <activity android:name="A" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;

const pick = (res) => res.checks.find((c) => c.name === CHECK_NAME);

test("isGameCategory: source label and compiled enum (0) are game; others are not", () => {
  for (const v of ["game", "GAME", "0", "0x0"]) assert.equal(isGameCategory(v), true, v);
  for (const v of [undefined, "", "video", "2", "productivity", "-1"])
    assert.equal(isGameCategory(v), false, String(v));
});

test("present: appCategory=game passes at targetSdk 36 and with targetSdk unknown", () => {
  assert.equal(appCategoryGameCheck(XML({ category: "game" })).ok, true);
  const noSdk = appCategoryGameCheck(XML({ category: "game", targetSdk: null }));
  assert.equal(noSdk.ok, true);
  assert.equal(noSdk.unverifiable, undefined);
});

test('compiled enum: appCategory="0" (how bundletool prints CATEGORY_GAME) passes the gate', () => {
  const c = pick(manifestChecks(XML({ category: "0" }), {}));
  assert.equal(c.ok, true, c.evidence);
  assert.ok(!c.skipped);
});

test("absent at targetSdk 36 / 37: HARD FAIL with the fix in the evidence", () => {
  for (const t of ["36", "37"]) {
    const c = appCategoryGameCheck(XML({ targetSdk: t }));
    assert.equal(c.ok, false);
    assert.ok(!c.skipped && !c.unverifiable);
    assert.match(c.evidence, /appCategory absent/);
    assert.match(c.evidence, /package\/app_category=2/);
  }
});

test("wrong value at targetSdk 36: FAIL; isGame=true alone does not count", () => {
  const wrong = appCategoryGameCheck(XML({ category: "video" }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.evidence, /appCategory=video/);
  const legacy = appCategoryGameCheck(XML({ isGame: "true" }));
  assert.equal(legacy.ok, false);
  assert.match(legacy.evidence, /isGame=true is deprecated/);
});

test("absent below targetSdk 36: advisory WARN (skipped), not a failure", () => {
  const c = appCategoryGameCheck(XML({ targetSdk: "35" }));
  assert.equal(c.ok, true);
  assert.equal(c.skipped, true);
  assert.match(c.evidence, /^WARN: .*becomes a FAIL at targetSdk 36/);
});

test("absent with targetSdk unknown: UNVERIFIABLE, never a pass", () => {
  const c = appCategoryGameCheck(XML({ targetSdk: null }));
  assert.equal(c.ok, false);
  assert.equal(c.unverifiable, true);
});

test("Godot gate: missing category at 36 fails the whole manifest gate; game passes it", () => {
  assert.equal(manifestChecks(XML({ targetSdk: "36" }), {}).ok, false);
  assert.equal(manifestChecks(XML({ category: "game" }), {}).ok, true);
  assert.equal(manifestChecks(XML({ targetSdk: "35" }), {}).ok, true, "below 36 stays advisory");
});

test("Unity gate: fail at 36, unverifiable when targetSdk is unknown, pass when declared", () => {
  const dex = [{ name: "base/dex/classes.dex", bytes: Buffer.from("dex Lcom/unity3d/player;") }];
  assert.equal(unityManifestChecks(XML({}), { dexFiles: dex }).status, "fail");
  assert.equal(unityManifestChecks(XML({ category: "game" }), { dexFiles: dex }).status, "pass");
  const unknown = unityManifestChecks(XML({ targetSdk: null, category: "audio" }), {
    dexFiles: dex,
  });
  assert.equal(unknown.status, "unverifiable");
  assert.equal(pick(unknown).unverifiable, true);
});
