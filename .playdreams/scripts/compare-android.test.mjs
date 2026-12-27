// Comparing two finished Android builds, with small stand-in files. No Android tool runs.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import { buildFacts, compareBuilds, compareFacts, manifestFacts } from "./compare-android.mjs";
import { parseXmlTree } from "./lib/apk-read.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { manifestNode } from "./manifest-xml.mjs";

const A = "http://schemas.android.com/apk/res/android";
const xml = ({ code = 7, target = 35, permissions = [], plugins = [] }) =>
  `<manifest xmlns:android="${A}" package="com.example.game" android:versionCode="${code}" android:versionName="1.2">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="${target}"/>
  ${permissions.map((p) => `<uses-permission android:name="${p}"/>`).join("\n  ")}
  <application>
    <meta-data android:name="other" android:value="x"/>
    ${plugins.map((p) => `<meta-data android:name="org.godotengine.plugin.${p}" android:value="x"/>`).join("\n    ")}
  </application>
</manifest>`;
const read = (text) => async () => ({ manifest: manifestNode(text) });
const lib = (name) => ({ name, body: "x" });

test("everything that differs is named, and what is the same is said in one line", async () => {
  const before = xml({ permissions: ["INTERNET", "OLD"], plugins: ["v2.Shop"] });
  const after = xml({
    code: 8,
    target: 36,
    permissions: ["INTERNET", "NEW"],
    plugins: ["v2.Shop"],
  });
  const old = zip([lib("lib/arm64-v8a/libgodot.so"), lib("lib/arm64-v8a/libgone.so")], "a.apk");
  const next = zip([lib("lib/arm64-v8a/libgodot.so"), lib("lib/x86_64/libnew.so")], "b.apk");
  const lines = compareFacts(
    await buildFacts(old, { read: read(before) }),
    await buildFacts(next, { read: read(after) }),
  );
  assert.match(lines[0], /^Size: 0\.0 MB -> 0\.0 MB/);
  assert.deepEqual(lines.slice(1), [
    "Native libraries:",
    "  new:  x86_64/libnew.so",
    "  gone: arm64-v8a/libgone.so",
    "Version: 1.2 (7) -> 1.2 (8)",
    "Oldest Android version (minSdk): 24, the same",
    "Target Android version (targetSdk): 35 -> 36",
    "Permissions:",
    "  new:  NEW",
    "  gone: OLD",
    "Godot Android plugins: the same (1)",
  ]);
});

test("a smaller build, and the libraries of an AAB's module", async () => {
  const aab = zip([lib("base/lib/arm64-v8a/libgodot.so"), lib("base/assets/a.so")], "a.aab");
  const facts = await buildFacts(aab, { read: read(xml({})) });
  assert.deepEqual(facts.libs, ["arm64-v8a/libgodot.so"]);
  assert.equal(facts.size, statSync(aab).size);
  const size = compareFacts({ ...facts, size: 60_000_000 }, { ...facts, size: 55_500_000 })[0];
  assert.equal(size, "Size: 60.0 MB -> 55.5 MB (-4.5 MB)");
});

test("what aapt2 prints for an APK gives the same facts", () => {
  const tree = parseXmlTree(`N: android=${A} (line=2)
  E: manifest (line=2)
    A: ${A}:versionCode(0x0101021b)=7
    A: ${A}:versionName(0x0101021c)="1.2" (Raw: "1.2")
    A: package="com.example.game" (Raw: "com.example.game")
      E: uses-sdk (line=7)
        A: ${A}:minSdkVersion(0x0101020c)=24
        A: ${A}:targetSdkVersion(0x01010270)=35
      E: uses-permission (line=9)
        A: ${A}:name(0x01010003)="INTERNET" (Raw: "INTERNET")
      E: application (line=11)
          E: meta-data (line=12)
            A: ${A}:name(0x01010003)="org.godotengine.plugin.v2.Shop" (Raw: "org.godotengine.plugin.v2.Shop")`);
  const manifest = tree.children.find((n) => n.tag === "manifest");
  const same = manifestNode(xml({ permissions: ["INTERNET"], plugins: ["v2.Shop"] }));
  assert.deepEqual(manifestFacts(manifest), manifestFacts(same));
  assert.deepEqual(manifestFacts(manifest).plugins, ["Shop"]);
});

test("a manifest that cannot be read is said, and the rest is still compared", async () => {
  const file = zip([lib("lib/arm64-v8a/libgodot.so")], "a.apk");
  const r = await compareBuilds([file, file], {
    read: async () => ({ problem: "no tools found" }),
  });
  assert.equal(r.code, 0);
  assert.match(r.lines[1], /Native libraries: the same \(1\)/);
  assert.match(
    r.lines[2],
    /^Not compared: version, Android versions, permissions and Godot plugins/,
  );
  assert.deepEqual(r.lines.slice(3), ["  old file: no tools found", "  new file: no tools found"]);
});

test("one file, another kind of file, two kinds, or a damaged one: not compared", async () => {
  const [apk, aab] = [zip([lib("a")], "a.apk"), zip([lib("a")], "a.aab")];
  for (const [files, why] of [
    [[apk], /give two files/],
    [[apk, "b.zip"], /give two files/],
    [[apk, aab], /two APKs or two AABs/],
    [[apk, "missing.apk"], /missing\.apk cannot be read/],
  ]) {
    const r = await compareBuilds(files, { read: read(xml({})) });
    assert.equal(r.code, 2);
    assert.match(r.lines[0], why);
  }
});
