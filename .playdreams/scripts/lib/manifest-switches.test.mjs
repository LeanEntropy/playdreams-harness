// A store build has to say plainly that debugging and unencrypted http are off. The Godot manifests are
// real decodes. The Unity one has the attributes of a real Unity 6 build's merged manifest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { unityManifestChecks } from "../unity-verify-manifest.mjs";
import { manifestChecks } from "../verify-manifest.mjs";

const fixture = (name) =>
  readFileSync(
    fileURLToPath(new URL(`../__fixtures__/verify-manifest/${name}`, import.meta.url)),
    "utf8",
  );
const GODOT = fixture("godot-4.7-launchable.release.manifest.xml");
const UNITY = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="12" package="com.studio.revive">
  <uses-sdk android:minSdkVersion="31" android:targetSdkVersion="36"/>
  <application android:appCategory="0" android:appComponentFactory="androidx.core.app.CoreComponentFactory" android:enableOnBackInvokedCallback="false" android:extractNativeLibs="true" android:icon="@mipmap/app_icon" android:label="@string/app_name">
    <activity android:name="com.unity3d.player.UnityPlayerGameActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;
const DEX = [{ name: "classes.dex", bytes: Buffer.from("dex\n035 Lcom/unity3d/player/X;") }];

const ENGINES = {
  godot: { xml: GODOT, grade: (xml, o) => manifestChecks(xml, o), fix: /android\/build/ },
  unity: {
    xml: UNITY,
    grade: (xml, o) => unityManifestChecks(xml, { dexFiles: DEX, ...o }),
    fix: /Assets\/Plugins\/Android/,
  },
};
const DEBUG = "release-hygiene:not-debuggable";
const HTTP = "cleartext-traffic";
const withApp = (xml, attrs) => xml.replace("<application ", () => `<application ${attrs} `);
const find = (r, name) => r.checks.find((c) => c.name === name);
const UNCLEAR = ["@bool/on", "@0x7f050001", "maybe", "", "2"];

for (const [engine, { xml, grade, fix }] of Object.entries(ENGINES)) {
  test(`${engine}: an ordinary release build, which sets neither, passes`, () => {
    assert.doesNotMatch(xml, /android:(debuggable|usesCleartextTraffic)=/);
    const r = grade(xml, { release: true });
    assert.equal(r.ok, true, JSON.stringify(r.checks, null, 2));
  });

  test(`${engine}: a written-out "off" passes, however it is spelled`, () => {
    for (const off of ["false", "0", "0x0"]) {
      const attrs = `android:debuggable="${off}" android:usesCleartextTraffic="${off}"`;
      assert.equal(grade(withApp(xml, attrs), { release: true }).ok, true, off);
    }
  });

  for (const [name, attr] of [
    [DEBUG, "android:debuggable"],
    [HTTP, "android:usesCleartextTraffic"],
  ])
    test(`${engine}: a store build with an unclear or switched-on ${attr} is refused, and told where to fix it`, () => {
      for (const value of [...UNCLEAR, "true", "1", "0xffffffff"]) {
        const r = grade(withApp(xml, `${attr}="${value}"`), { release: true });
        const c = find(r, name);
        assert.equal(r.ok, false, value);
        assert.equal(c.ok, false, value);
        assert.ok(c.evidence.includes(`${attr}="${value}"`), c.evidence);
        assert.match(c.evidence, fix);
      }
    });

  test(`${engine}: a build that is not for a store is not refused for an unclear value`, () => {
    for (const value of UNCLEAR) {
      const attrs = `android:debuggable="${value}" android:usesCleartextTraffic="${value}"`;
      const r = grade(withApp(xml, attrs), { release: false });
      assert.equal(find(r, DEBUG), undefined);
      assert.equal(r.ok, true, value);
    }
  });

  test(`${engine}: without the setting, http depends on the Android version the app targets`, () => {
    const target = (v) => xml.replace(/android:targetSdkVersion="\d+"/, v);
    const at = (v) => find(grade(target(`android:targetSdkVersion="${v}"`), {}), HTTP);
    assert.equal(at(28).ok, true, "off by default since API 28");
    assert.equal(at(27).ok, false);
    assert.match(at(27).evidence, /default.*API 27/);
    const none = find(grade(target(""), {}), HTTP);
    assert.equal(none.ok, false, "no known target: the default is not known either");
    assert.equal(none.unverifiable, true);
  });

  test(`${engine}: a network security file decides instead of the switch, plain or unclear`, () => {
    const file = 'android:networkSecurityConfig="@xml/net"';
    const http = (attrs) => find(grade(withApp(xml, `${file} ${attrs}`), {}), HTTP).ok;
    assert.equal(http('android:usesCleartextTraffic="true"'), true);
    assert.equal(http(""), true);
    assert.equal(http('android:usesCleartextTraffic="@bool/on"'), true);
  });
}
