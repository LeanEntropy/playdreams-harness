// The debug rules, against small stand-in APKs and recorded tool answers. The same rules against APKs
// that Gradle really built are in mobile-debug-real.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { verifyDebugApk, verifyVerdict } from "./capacitor-verify.mjs";
import { parseXmlTree } from "./lib/apk-read.mjs";
import { ASIDE, confirmSecret } from "./lib/build-secrets.mjs";
import { elf64, KB4 } from "./lib/elf-testkit.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { registryScrubNames } from "./lib/env-keys.mjs";
import { mobileWorkspace, standInJdk } from "./lib/mobile-build-testkit.mjs";
import { releaseSecrets } from "./lib/release-scan.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

// Assembled at run time, so no secret-shaped literal sits in the source.
const CANARY = ["fake", "canary", "apk", "7f3a"].join("-");
const secretsOf = (vars) => releaseSecrets({ scrub: registryScrubNames(), env: vars });
const secrets = secretsOf({ OPENAI_API_KEY: CANARY });
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const put = (file, body = "x") => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
};

const A = "A: http://schemas.android.com/apk/res/android:";
// As aapt2 36.0.0 prints a Capacitor 9 app, cut down.
const xmltree = ({
  id = "com.studio.mygame",
  target = 37,
  category = 0,
  http,
  permission,
  net,
} = {}) =>
  `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: manifest (line=2)
    ${A}versionName(0x0101021c)="1.0" (Raw: "1.0")
    A: package="${id}" (Raw: "${id}")
    A: platformBuildVersionCode=37
      E: uses-sdk (line=7)
        ${A}targetSdkVersion(0x01010270)=${target}
${permission ? `      E: uses-permission (line=9)\n        ${A}name(0x01010003)="${permission}" (Raw: "${permission}")\n` : ""}      E: application (line=21)
        ${A}label(0x01010001)=@0x7f0d001c
        ${http === undefined ? "" : `${A}usesCleartextTraffic(0x010104ec)=${http}`}
        ${net === undefined ? "" : `${A}networkSecurityConfig(0x01010527)=${net}`}
        ${category === null ? "" : `${A}appCategory(0x01010545)=${category}`}
          E: activity (line=32)
            ${A}name(0x01010003)="${id}.MainActivity" (Raw: "${id}.MainActivity")
`;
const signature = (sha, dn) => `Verifies
Verified using v2 scheme (APK Signature Scheme v2): true
Signer #1 certificate DN: ${dn}
Signer #1 certificate SHA-256 digest: ${sha}
Signer #1 public key SHA-256 digest: ${"0".repeat(64)}
`;
const DEBUG = "C=US, O=Android, CN=Android Debug";
const CERT = Buffer.from("upload certificate");
const UPLOAD = {
  GODOT_ANDROID_KEYSTORE_RELEASE_USER: "upload",
  GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: ["throw", "away", "pass"].join("-"),
};

const HTML = "<!doctype html><head></head>";
const GAME = { "index.html": HTML, "assets/a.js": "game()", "assets/hero.png": "png" };
const GOOD = {
  ...Object.fromEntries(Object.entries(GAME).map(([n, b]) => [`assets/public/${n}`, b])),
  "assets/public/cordova.js": "",
  "assets/public/cordova_plugins.js": "",
  "assets/capacitor.config.json": '{"appId":"com.studio.mygame"}',
  "classes.dex": "dex",
};
const files = Object.entries(GAME).map(([path, b]) => ({ path, sha256: sha256(b) }));

/** Verify a good debug APK with one thing changed. Returns the result plus `bad`: rows not passed. */
function check({
  entries = {},
  xml,
  sha = "a".repeat(64),
  dn = DEBUG,
  answers = {},
  ...opts
} = {}) {
  const root = makeTempDir("capver-");
  const env = { JAVA_HOME: join(root, "jdk"), ANDROID_SDK_ROOT: join(root, "sdk"), ...opts.vars };
  put(join(env.JAVA_HOME, "bin/java"));
  for (const n of ["apksigner", "apksigner.bat"])
    put(join(env.ANDROID_SDK_ROOT, "build-tools/36.0.0", n));
  if (opts.vars) {
    env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH = join(root, "upload.jks");
    put(env.GODOT_ANDROID_KEYSTORE_RELEASE_PATH);
  }
  const all = Object.entries({ ...GOOD, ...entries }).filter(([, b]) => b !== null);
  const pem = `-----BEGIN CERTIFICATE-----\n${CERT.toString("base64")}\n-----END CERTIFICATE-----\n`;
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  const run = (cmd, args) => {
    if (/aapt2/.test(cmd) && /^res\//.test(args[3])) return ok(answers.res);
    if (/aapt2/.test(cmd) && args[1] === "resources") return answers.resources ?? ok("");
    if (/aapt2/.test(cmd)) return answers.aapt2 ?? ok(xmltree(xml));
    if (/keytool/.test(cmd)) return answers.keytool ?? ok(pem);
    assert.ok(args.includes("verify"));
    return answers.apksigner ?? ok(signature(sha, dn));
  };
  const r = verifyDebugApk({
    file: zip(
      all.map(([name, body]) => ({ name, body })),
      "app-debug.apk",
    ),
    appId: "com.studio.mygame",
    files,
    env,
    secrets,
    run,
    ...opts,
  });
  const bad = r.rows.filter((x) => x.status !== "pass").map((x) => x.id);
  return { ...r, bad, say: (id) => r.rows.find((x) => x.id === id).text };
}

test("a normal debug APK passes every check", () => {
  const r = check();
  assert.deepEqual([r.status, r.bad], ["pass", []]);
  assert.equal(verifyVerdict(r).checked, r.rows.length);
  assert.match(r.say("secrets"), /scanned 7 of 7/);
});

test("a debug APK signed with the upload key fails", () => {
  const r = check({ vars: UPLOAD, sha: sha256(CERT), dn: "CN=My Studio" });
  assert.deepEqual([r.status, r.bad], ["fail", ["signer"]]);
  assert.match(r.say("signer"), /upload key/);
  // Even when that key calls itself Android's debug key.
  assert.equal(check({ vars: UPLOAD, sha: sha256(CERT) }).status, "fail");
  assert.equal(check({ vars: UPLOAD, dn: "CN=My Laptop" }).status, "pass", "another key is fine");
});

test("a key of its own that cannot be compared is a warning, and says so", () => {
  const none = check({ dn: "CN=My Laptop" });
  assert.deepEqual([none.status, none.bad], ["pass", ["signer"]]);
  assert.match(none.say("signer"), /not compared.*none is set up/);
  assert.equal(verifyVerdict(none).checked, none.rows.length - 1);
  const locked = { keytool: { status: 1, stdout: "", stderr: "password was incorrect" } };
  assert.match(
    check({ dn: "CN=X", vars: UPLOAD, answers: locked }).say("signer"),
    /could not be opened/,
  );
  assert.equal(
    check({ vars: UPLOAD, answers: locked }).bad.length,
    0,
    "Android's debug key is known",
  );
});

test("a secret in any file fails, whatever the extension; no value is printed", () => {
  for (const name of ["assets/public/leak.bin", "res/raw/leak", "classes2.dex"]) {
    const r = check({ entries: { [name]: `\0\0${CANARY}\0` }, files: undefined });
    assert.equal(r.status, "fail", name);
    assert.match(r.say("secrets"), new RegExp(`OPENAI_API_KEY in ${name}`));
    assert.ok(!JSON.stringify(r).includes(CANARY));
  }
});

test("with no known secret value it warns and goes on", () => {
  const r = check({ secrets: secretsOf({}) });
  assert.deepEqual([r.status, r.bad], ["pass", ["secrets"]]);
  assert.match(r.say("secrets"), /not verified/);
});

test("the wrong app ID, an old target and a missing game category each fail", () => {
  assert.deepEqual(check({ xml: { id: "com.other.app" } }).bad, ["app-id"]);
  assert.deepEqual(check({ xml: { target: 35 } }).bad, ["target"]);
  assert.deepEqual(check({ xml: { category: null } }).bad, ["game"]);
  assert.deepEqual(check({ xml: { category: 1 } }).bad, ["game"]);
});

test("the game inside must be exactly the web build", () => {
  const cases = [
    [{ "assets/public/assets/a.js": "old()" }, /changed: assets\/a\.js/],
    [{ "assets/public/assets/hero.png": null }, /missing: assets\/hero\.png/],
    [{ "assets/public/assets/old.js": "old()" }, /extra: assets\/old\.js/],
  ];
  for (const [entries, want] of cases) {
    const r = check({ entries });
    assert.deepEqual([r.status, r.bad], ["fail", ["game-files"]]);
    assert.match(r.say("game-files"), want);
  }
  const none = Object.fromEntries(
    Object.keys(GOOD)
      .filter((n) => /public/.test(n))
      .map((n) => [n, null]),
  );
  assert.match(check({ entries: none, files: undefined }).say("game-files"), /no game/);
  assert.match(check({ files: undefined }).say("game-files"), /not compared/);
});

test("what belongs to the web version, or to a live run, is refused", () => {
  const page = (html) => ({ entries: { "assets/public/index.html": html }, files: undefined });
  assert.ok(check({ entries: { "assets/public/sw.js": "x" } }).bad.includes("no-worker"));
  assert.ok(check(page(`${HTML}<link rel="manifest" href="x">`)).bad.includes("no-worker"));
  const register = `${HTML}<script>navigator.serviceWorker.register("./sw.js")</script>`;
  assert.ok(check(page(register)).bad.includes("no-worker"));

  const server = {
    entries: { "assets/capacitor.config.json": '{"server":{"url":"http://localhost:5173"}}' },
  };
  const r = check(server);
  assert.deepEqual([r.status, r.bad], ["fail", ["own-files"]]);
  assert.match(r.say("own-files"), /localhost:5173/);
  assert.equal(check({ ...server, live: true }).status, "pass", "expected in a live run");
  assert.deepEqual(check({ entries: { "assets/capacitor.config.json": null } }).bad, ["own-files"]);
});

test("native code needs a 64-bit ARM version, but only when there is any", () => {
  assert.deepEqual(check({ entries: { "lib/x86_64/liba.so": "x" } }).bad, ["cpu"]);
  assert.deepEqual(check({ entries: { "lib/arm64-v8a/liba.so": "x" } }).bad, []);
});

test("a tool that does not answer is never a pass", () => {
  const dead = { status: null, stdout: "", stderr: "", error: new Error("spawn ENOENT") };
  for (const [name, id] of [
    ["aapt2", "app-id"],
    ["apksigner", "signer"],
  ]) {
    const r = check({ answers: { [name]: dead } });
    assert.deepEqual([r.status, r.bad], ["unverifiable", [id]], name);
    assert.equal(verifyVerdict(r).status, "unverifiable");
  }
  const refused = { status: 1, stdout: "DOES NOT VERIFY\nERROR: tampered", stderr: "" };
  assert.equal(check({ answers: { apksigner: refused } }).status, "fail");
  assert.equal(
    check({ answers: { aapt2: { status: 0, stdout: "", stderr: "" } } }).status,
    "unverifiable",
  );
  const empty = makeTempDir("capver-sdk-");
  put(join(empty, "bin/java"));
  const bare = check({ env: { JAVA_HOME: empty, ANDROID_SDK_ROOT: empty } });
  assert.deepEqual([bare.status, bare.bad], ["unverifiable", ["tools"]]);
});

test("aapt2's tree becomes nested nodes with readable values", () => {
  const [manifest] = parseXmlTree(xmltree()).children;
  assert.equal(manifest.attrs.package, "com.studio.mygame");
  const app = manifest.children.find((c) => c.tag === "application");
  assert.equal(app.children[0].attrs["android:name"], "com.studio.mygame.MainActivity");
});

test("what only a live run may have is refused: http and the local network", () => {
  for (const http of ["true", "0xffffffff"]) {
    const r = check({ xml: { http } });
    assert.deepEqual([r.status, r.bad], ["fail", ["web-access"]], http);
    assert.match(r.say("web-access"), /unencrypted http.*usesCleartextTraffic/);
  }
  assert.deepEqual(check({ xml: { http: "false" } }).bad, []);
  const lan = check({ xml: { permission: "android.permission.ACCESS_LOCAL_NETWORK" } });
  assert.deepEqual([lan.status, lan.bad], ["fail", ["web-access"]]);
  assert.match(lan.say("web-access"), /ACCESS_LOCAL_NETWORK/);
  assert.deepEqual(check({ xml: { permission: "android.permission.VIBRATE" } }).bad, []);
  assert.equal(check({ xml: { http: "true" }, live: true }).status, "pass", "a live run needs it");
});

test("http that is allowed for some addresses in a settings file is found too", () => {
  const binary = Buffer.from("cleartextTrafficPermitted", "utf16le");
  const entries = { "res/xml/network.xml": binary };
  const line = (v) => `E: domain-config (line=3)\n  A: cleartextTrafficPermitted=${v}\n`;
  const r = check({ entries, answers: { res: line('"true" (Raw: "true")') } });
  assert.deepEqual([r.status, r.bad], ["fail", ["web-access"]]);
  assert.match(r.say("web-access"), /res\/xml\/network\.xml/);
  assert.deepEqual(check({ entries, answers: { res: line('"false" (Raw: "false")') } }).bad, []);
  assert.equal(check({ entries, answers: { res: "" } }).status, "fail", "unreadable is not a pass");
});

test("a value that is not plainly false is never taken for false", () => {
  for (const http of ["@0x7f050001", "@bool/net", "@null", "0x1", ""]) {
    const r = check({ xml: { http } });
    assert.deepEqual([r.status, r.bad], ["fail", ["web-access"]], http);
    assert.ok(r.say("web-access").includes(`android:usesCleartextTraffic="${http}"`));
  }
  for (const http of ["false", "0x0", "0"]) assert.deepEqual(check({ xml: { http } }).bad, []);
  const named = check({ xml: { permission: "@0x7f0d0001" } });
  assert.deepEqual(named.bad, ["web-access"], "a permission whose name cannot be read");
});

test("an app for old Android allows http when it does not say so", () => {
  const old = check({ xml: { target: 27 } });
  assert.deepEqual(old.bad, ["target", "web-access"]);
  assert.match(old.say("web-access"), /Android API 27/);
  assert.deepEqual(check({ xml: { target: 27, http: "false" } }).bad, ["target"]);
  assert.deepEqual(check({ xml: { target: 28 } }).bad, ["target"]);
});

test("a network security file that is named but not found is refused", () => {
  const net = "@0x7f110000";
  const missing = check({ xml: { net } });
  assert.deepEqual([missing.status, missing.bad], ["fail", ["web-access"]]);
  assert.match(missing.say("web-access"), /networkSecurityConfig="@0x7f110000".*cannot be read/);
  const resources = {
    status: 0,
    stdout:
      "    resource 0x7f110000 xml/net\n      () (file) res/x1.xml type=XML\n    resource 0x7f110001 xml/b\n      () (file) res/x2.xml type=XML\n",
  };
  const found = { xml: { net }, answers: { resources } };
  assert.deepEqual(check({ ...found, entries: { "res/x1.xml": "bin" } }).bad, []);
  assert.deepEqual(check({ ...found, entries: { "res/x2.xml": "bin" } }).bad, ["web-access"]);
});

// The command itself, as playdreams.gradle calls it: exit 0 lets Gradle keep the file.
const command = (file, project, JAVA_HOME = standInJdk()) => {
  const script = join(HARNESS_ROOT, ".playdreams/scripts/capacitor-verify.mjs");
  const args = [script, "--file", file, "--project", project];
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...spawnEnvForTests(), JAVA_HOME },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test("the command that Gradle runs keeps the app: what it finds is a warning", () => {
  const { mobile } = mobileWorkspace();
  const app = zip([{ name: "base/assets/public/index.html", body: "x" }], "app.aab");
  const r = command(app, mobile);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /not confirmed|ReferenceError|TypeError/);
  assert.match(
    r.out,
    /WARNING: .*it is not signed/,
    "the checks ran, and this stand-in fails them",
  );
  assert.ok(existsSync(app));

  const noJava = command(app, mobile, standInJdk({ jarsigner: false }));
  assert.match(noJava.out, /\[\?\] the signature could not be checked: no Java development kit/);
  assert.doesNotMatch(noJava.out, /\[V\][^\n]*sign/, "an unchecked signature is never a pass");
  assert.equal(noJava.status, 0);
});

test("the command that Gradle runs warns about a library without 16 KB pages", () => {
  const { mobile } = mobileWorkspace();
  const r = command(zip([{ name: "base/lib/arm64-v8a/libads.so", body: elf64(KB4) }]), mobile);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /WARNING: 1 native .*libads\.so.*1 February 2027/);
});

test("an app with a key inside is set aside, until the user allows it", () => {
  const { root, mobile } = mobileWorkspace();
  const key = `sk_${"live"}_${"aB3dE5gH7jK9mN1pQ4sT6vW8"}`;
  const make = () => zip([{ name: "base/assets/public/a.js", body: `k="${key}"` }], "app.aab");
  const app = make();
  const r = command(app, mobile);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /a Stripe secret key in base\/assets\/public\/a\.js/);
  assert.ok(!r.out.includes(key));
  assert.deepEqual(
    [existsSync(app), existsSync(join(dirname(app), ASIDE, "app.aab"))],
    [false, true],
  );
  const found = { file: "base/assets/public/a.js", name: "a Stripe secret key", reason: "test" };
  confirmSecret(root, { ...found, platform: "android", step: "build" });
  assert.equal(command(make(), mobile).status, 0);
});

test("a command that breaks down is a refusal, never a pass", () => {
  const app = zip([{ name: "x", body: "x" }], "app.aab");
  const r = command(app, join(makeTempDir("nowhere-"), "mobile"));
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.out, /\[V\]/);
});
