// The release rules against small stand-in AABs and recorded tool answers. The same rules against apps
// that Gradle really built and signed are in mobile-release-real.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { registryScrubNames } from "./env-keys.mjs";
import { put, standInJdk } from "./mobile-build-testkit.mjs";
import { verifyReleaseApp } from "./release-app.mjs";
import { DEBUG_PEM, UPLOAD_PEM } from "./release-certs-testkit.mjs";
import { releaseSecrets } from "./release-scan.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { zip } from "./zip-testkit.mjs";

const CANARY = ["fake", "canary", "aab", "7f3a"].join("-");
const PASSWORD = ["throw", "away", "pass"].join("-");
const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
// Certificates of throwaway keys that were deleted. A certificate is public.

const xml = ({ code = 30000000, name = "1.0.0", app = "", extra = "", target = 37 } = {}) =>
  `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.studio.mygame" android:versionCode="${code}" android:versionName="${name}">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="${target}"/>${extra}
  <application android:appCategory="0" ${app}></application></manifest>`;
const GAME = { "index.html": "<!doctype html><head></head>", "a.js": "game()" };
const files = Object.entries(GAME).map(([path, b]) => ({ path, sha256: sha256(b) }));
const CONFIG = "base/assets/capacitor.config.json";
const GOOD = {
  ...Object.fromEntries(Object.entries(GAME).map(([n, b]) => [`base/assets/public/${n}`, b])),
  [CONFIG]: '{"appId":"com.studio.mygame"}',
  "META-INF/MANIFEST.MF": "m",
  "META-INF/UPLOAD.SF": "s",
  "META-INF/UPLOAD.RSA": "r",
};

async function check({ entries = {}, manifest = {}, answers = {}, env: more = {}, ...opts } = {}) {
  const root = makeTempDir("relver-");
  const env = {
    JAVA_HOME: standInJdk(),
    [`${KEY}_PATH`]: join(root, "up.jks"),
    [`${KEY}_USER`]: "upload",
    [`${KEY}_PASSWORD`]: PASSWORD,
    ...more,
  };
  put(join(root, "up.jks"));
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  const run = (cmd, args) => {
    if (/jarsigner/.test(cmd)) return answers.jarsigner ?? ok("jar verified.\n");
    if (args.includes("-printcert")) return answers.printcert ?? ok(`Signer\n${UPLOAD_PEM}`);
    if (args.includes("-exportcert")) return answers.exportcert ?? ok(UPLOAD_PEM);
    return assert.fail(args.join(" "));
  };
  const all = Object.entries({ ...GOOD, ...entries }).filter(([, b]) => b !== null);
  const r = await verifyReleaseApp({
    file: zip(
      all.map(([name, body]) => ({ name, body })),
      "app.aab",
    ),
    appId: "com.studio.mygame",
    version: "1.0.0",
    code: 30000000,
    files,
    env,
    secrets: releaseSecrets({ scrub: registryScrubNames(), env: { OPENAI_API_KEY: CANARY } }),
    run,
    dump: async () => answers.dump ?? { ok: true, xml: xml(manifest) },
    ...opts,
  });
  const bad = r.rows.filter((x) => x.status !== "pass").map((x) => x.id);
  return { status: r.status, bad, say: (id) => r.rows.find((x) => x.id === id).text };
}
const fails = async (id, change, says) => {
  const r = await check(change);
  assert.deepEqual([r.status, r.bad], ["fail", [id]], JSON.stringify(change));
  if (says) assert.match(r.say(id), says);
};

test("a good release passes every check", async () => {
  const r = await check();
  assert.deepEqual([r.status, r.bad], ["pass", []]);
});

test("a release that the upload key did not sign is refused", async () => {
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  await fails(
    "signer",
    { answers: { printcert: ok(DEBUG_PEM) } },
    /debug key, not with your upload/,
  );
  await fails("signer", { entries: { "META-INF/UPLOAD.RSA": null } }, /not signed/);
  for (const more of ["OTHER.EC", "OTHER.SF", "SIG-X", "sig-y.txt", "upload.dsa"])
    await fails("signer", { entries: { [`META-INF/${more}`]: "x" } }, /exactly one signature/);
  await fails("signer", { entries: { "META-INF/UPLOAD.SF": null } }, /exactly one signature/);
  await fails(
    "signer",
    { entries: { "META-INF/UPLOAD.SF": null, "META-INF/OTHER.SF": "s" } },
    /exactly one signature/,
  );
  await fails("signer", { answers: { jarsigner: ok("jar is unsigned.\n") } }, /jar is unsigned/);
  const partly = ok("jar verified.\n\nWarning: \nThis jar contains unsigned entries which ...\n");
  await fails("signer", { answers: { jarsigner: partly } }, /not signed/);
  const changed = { status: 1, stdout: "jarsigner: digest error for base/x", stderr: "" };
  await fails("signer", { answers: { jarsigner: changed } }, /digest error/);
});

test("what cannot be checked stops a release instead of passing", async () => {
  const locked = { status: 1, stdout: "keytool error", stderr: "" };
  for (const [id, change] of [
    ["signer", { answers: { exportcert: locked } }],
    ["signer", { env: { [`${KEY}_PATH`]: "" } }],
    ["secrets", { secrets: { needles: [], tooShort: [] } }],
    ["app-id", { answers: { dump: { ok: false, reason: "no bundletool" } } }],
  ]) {
    const r = await check(change);
    assert.deepEqual([r.status, r.bad], ["unverifiable", [id]]);
  }
});

test("a wrong version code or version name is refused", async () => {
  await fails("version-code", { manifest: { code: 30000001 } }, /30000001, not 30000000/);
  await fails("version-code", { manifest: { code: 0 }, code: undefined });
  await fails(
    "version-name",
    { manifest: { name: "1.0" } },
    /1\.0, but release\.json says 1\.0\.0/,
  );
});

test("a build by hand passes, and names what was not compared", async () => {
  const r = await check({ code: undefined, files: undefined });
  assert.deepEqual([r.status, r.bad], ["pass", ["version-code", "game-files"]]);
  assert.match(r.say("version-code"), /not compared/);
  assert.match(r.say("game-files"), /not compared/);
});

test("debugging, live-run settings and unencrypted http are refused", async () => {
  const config = (o) => ({ entries: { [CONFIG]: JSON.stringify(o) } });
  await fails("no-debugging", { manifest: { app: 'android:debuggable="true"' } }, /debuggable/);
  await fails("no-debugging", { manifest: { app: 'android:testOnly="true"' } }, /testOnly/);
  await fails("no-debugging", config({ android: { webContentsDebuggingEnabled: true } }));
  await fails("own-files", config({ server: { url: "http://localhost:5173" } }), /localhost:5173/);
  await fails("own-files", config({ server: { cleartext: true } }), /"server" settings/);
  await fails("web-access", { manifest: { app: 'android:usesCleartextTraffic="true"' } });
  const lan = '<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>';
  await fails("web-access", { manifest: { extra: lan } }, /local network/);
  const net = (v) => ({ entries: { "base/res/xml/n.xml": `cleartextTrafficPermitted\x1a${v}` } });
  await fails("web-access", net("\x04true"), /android:networkSecurityConfig.*res\/xml\/n\.xml/);
  await fails("web-access", net("\x07@bool/x"), /res\/xml\/n\.xml/);
  assert.deepEqual((await check(net("\x05false"))).bad, []);
});

test("only a plain false counts as off", async () => {
  for (const name of ["debuggable", "testOnly"])
    for (const v of ["@bool/on", "@2131034112", "1", ""]) {
      const app = `android:${name}="${v}"`;
      await fails("no-debugging", { manifest: { app } }, new RegExp(app));
    }
  const off = 'android:debuggable="false" android:testOnly="0" android:usesCleartextTraffic="0x0"';
  assert.deepEqual((await check({ manifest: { app: off } })).bad, []);
  const http = 'android:usesCleartextTraffic="@bool/net"';
  await fails("web-access", { manifest: { app: http } }, /@bool\/net/);
  for (const v of ["yes", 1, "true", {}])
    await fails("no-debugging", {
      entries: { [CONFIG]: JSON.stringify({ android: { webContentsDebuggingEnabled: v } }) },
    });
  await fails("version-code", { manifest: { code: "@integer/code" } }, /@integer\/code/);
  const major = '30000000" android:versionCodeMajor="1';
  await fails("version-code", { manifest: { code: major } }, /versionCodeMajor/);
  await fails("version-name", { manifest: { name: "@string/v" } });
  const plain = 'android:usesCleartextTraffic="false"';
  await fails("target", { manifest: { target: "@integer/sdk", app: plain } });
});

test("a network security file must be there, and must not allow http in any module", async () => {
  const app = 'android:networkSecurityConfig="@xml/net" android:usesCleartextTraffic="false"';
  await fails("web-access", { manifest: { app } }, /@xml\/net.*cannot be read/);
  const other = (path, v) => ({
    manifest: { app },
    entries: { "base/res/xml/net.xml": "x", [path]: `cleartextTrafficPermitted\x1a${v}` },
  });
  const night = "base/res/xml-v31/net.xml";
  assert.deepEqual((await check(other(night, "\x05false"))).bad, []);
  await fails("web-access", other(night, "\x04true"));
  await fails("web-access", other(night, "\x0a@bool/plain"));
  const second = await check(other("extra/res/xml/net.xml", "\x04true"));
  assert.deepEqual([second.status, second.bad], ["fail", ["modules", "web-access"]]);
  assert.match(second.say("web-access"), /extra\/res/);
});

test("a secret anywhere in the file is refused, also outside the base module", async () => {
  for (const name of ["base/assets/public/a.png", "base/resources.pb", "extra/dex/x.dex"]) {
    const r = await check({ entries: { [name]: `\0${CANARY}\0` } });
    assert.equal(r.status, "fail");
    assert.match(r.say("secrets"), new RegExp(`OPENAI_API_KEY in ${name}`));
    assert.ok(!r.say("secrets").includes(CANARY));
  }
});

test("stale game files, a service worker and 32-bit-only code are refused", async () => {
  await fails("game-files", { entries: { "base/assets/public/old.js": "x" } }, /extra: old\.js/);
  const worker = await check({ entries: { "base/assets/public/sw.js": "x" } });
  assert.ok(worker.bad.includes("no-worker"));
  await fails("cpu", { entries: { "base/lib/armeabi-v7a/libx.so": "x" } }, /arm64/);
});

test("a file that is no app is a failure", async () => {
  const file = join(makeTempDir("relver-"), "x.aab");
  put(file, "not a zip");
  assert.deepEqual((await check({ file })).bad, ["file"]);
});

test("a bundle with a second module, or anything else beside the app, is refused", async () => {
  const names = ["extra/assets/a.js", "extra/manifest/AndroidManifest.xml", "note.txt"];
  for (const name of names)
    await fails("modules", { entries: { [name]: "x" } }, /does not have: (extra|note\.txt)/);
  const usual = { "BundleConfig.pb": "x", "BUNDLE-METADATA/a/b": "x", "META-INF/services/x": "x" };
  assert.equal((await check({ entries: usual })).status, "pass");
});

test("a key password too short to look for is refused, and not repeated", async () => {
  const short = ["s0", "rt!"].join("");
  const secrets = releaseSecrets({
    scrub: registryScrubNames(),
    env: { OPENAI_API_KEY: CANARY, [`${KEY}_PASSWORD`]: short },
  });
  const r = await check({ secrets, env: { [`${KEY}_PASSWORD`]: short } });
  assert.equal(r.status, "fail");
  const text = r.say("secrets");
  assert.match(text, /_PASSWORD\) is too short.*at least 8 characters/);
  assert.ok(!text.includes(short));
});

test("a version code at or below one already used is refused", async () => {
  await fails("version-code", { code: undefined, least: 30000001 }, /below 30000001/);
  assert.equal((await check({ least: 30000000 })).status, "pass");
});

test("a version code above what the owner confirmed is refused", async () => {
  await fails("version-code", { most: 29999999 }, /above 29999999.*owner has not confirmed/);
  assert.equal((await check({ most: 30000000 })).status, "pass");
});
