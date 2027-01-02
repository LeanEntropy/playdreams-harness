// Choosing a Unity build profile and setting the Android format. The profiles were recorded from
// Unity 6000.7.0f1 (__fixtures__/unity/build/).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import {
  chooseProfile,
  findProfiles,
  isDevelopment,
  parseProfile,
  withAndroidFormat,
} from "./unity-build-profile.mjs";

const fixture = (f) =>
  readFileSync(new URL(`../__fixtures__/unity/build/${f}`, import.meta.url), "utf8");
const PHONE = fixture("android-profile.asset");
const DESKTOP = fixture("windows-profile.asset");

test("findProfiles: reads recorded profiles and skips every other asset", () => {
  const p = makeTempDir("ubp-");
  mkdirSync(join(p, "Assets/Settings"), { recursive: true });
  writeFileSync(join(p, "Assets/Settings/Phone.asset"), PHONE);
  writeFileSync(join(p, "Assets/Desktop.asset"), DESKTOP);
  writeFileSync(join(p, "Assets/Other.asset"), "MonoBehaviour:\n  m_BuildTarget: 13\n");
  writeFileSync(join(p, "Assets/Empty.asset"), "");
  assert.deepEqual(findProfiles(p), [
    {
      rel: "Assets/Desktop.asset",
      buildTarget: 19,
      platform: "4e3c793746204150860bf175a9a41a05",
      development: false,
    },
    {
      rel: "Assets/Settings/Phone.asset",
      buildTarget: 13,
      platform: "b9b35072a6f44c2e863f17467ea3dc13",
      development: false,
    },
  ]);
});

test("chooseProfile: the only fitting one; none, several and a wrong one are refused by name", () => {
  const phone = { rel: "Assets/Phone.asset", ...parseProfile(PHONE) };
  const desktop = { rel: "Assets/Desktop.asset", ...parseProfile(DESKTOP) };
  const headset = { ...phone, rel: "Assets/Headset.asset", platform: "another" };
  const all = [phone, desktop, headset];
  assert.deepEqual(chooseProfile(all, "windows"), { rel: desktop.rel });
  assert.deepEqual(chooseProfile(all, "android-aab"), { rel: phone.rel });
  assert.deepEqual(chooseProfile(all, "android-apk", "Assets\\Headset.asset"), {
    rel: headset.rel,
  });
  assert.match(chooseProfile([phone], "windows").error, /no Windows build profile.*Build Profiles/);
  assert.match(
    chooseProfile([phone, { ...phone, rel: "Assets/P2.asset" }], "android-aab").error,
    /several.*Assets\/Phone\.asset, Assets\/P2\.asset/,
  );
  assert.match(chooseProfile(all, "windows", phone.rel).error, /not for Windows/);
  assert.match(chooseProfile(all, "windows", "Assets/X.asset").error, /no build profile at/);
});

test("chooseProfile: of several, the obvious one for players, and it says which", () => {
  const phone = { rel: "Assets/Phone.asset", ...parseProfile(PHONE) };
  const dev = { ...phone, rel: "Assets/PhoneDev.asset", development: true };
  const store = { ...phone, rel: "Assets/PhoneStore.asset" };
  const one = chooseProfile([dev, phone], "android-apk");
  assert.equal(one.rel, phone.rel);
  assert.match(one.note, /Assets\/Phone\.asset was taken/);
  assert.equal(chooseProfile([dev, phone, store], "android-aab").rel, store.rel);
  assert.equal(chooseProfile([dev, phone, store], "android-aab", dev.rel).rel, dev.rel);
  assert.match(
    chooseProfile([dev, { ...dev, rel: "Assets/D2.asset" }], "android-aab").error,
    /several/,
  );
});

test("withAndroidFormat: sets the format both ways, turns project export off, changes nothing else", () => {
  assert.match(PHONE, /m_BuildAppBundle: 0/);
  const on = withAndroidFormat(PHONE, true);
  assert.equal(on, PHONE.replace("m_BuildAppBundle: 0", "m_BuildAppBundle: 1"));
  assert.equal(withAndroidFormat(on, false), PHONE);
  const exporting = PHONE.replace(/(m_ExportAsGoogleAndroidProject: )0/, "$11");
  assert.equal(withAndroidFormat(exporting, false), PHONE);
  assert.equal(withAndroidFormat(DESKTOP, true), null);
});

test("isDevelopment", () => {
  assert.equal(isDevelopment(PHONE), false);
  assert.equal(isDevelopment(PHONE.replace("m_Development: 0", "m_Development: 1")), true);
});
