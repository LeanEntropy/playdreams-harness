import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { resolveJdk } from "./android-toolchain.mjs";
import { diagnose, exitVerdict, render } from "./capacitor-doctor.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const put = (file, body = "x") => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
};
const JAVA = (v) => ({ status: 0, stdout: "", stderr: `openjdk version "${v}" 2026-01-20\n` });

/** A machine that is ready for `major`, on disk, with fake tool answers. Change one thing per test. */
function machine(major = 9) {
  const root = makeTempDir("capdoc-");
  const jdk = join(root, "jdk");
  const sdk = join(root, "sdk");
  for (const t of ["java", "java.exe", "keytool", "keytool.exe", "jarsigner", "jarsigner.exe"])
    put(join(jdk, "bin", t));
  for (const p of ["android-36", "android-37.0"]) put(join(sdk, "platforms", p, "android.jar"));
  for (const v of ["35.0.0", "36.0.0"])
    put(join(sdk, "build-tools", v, "source.properties"), `Pkg.UserSrc=false\nPkg.Revision=${v}\n`);
  const studio = join(root, "product-info.json");
  put(studio, JSON.stringify({ dataDirectoryName: "AndroidStudio2026.1.4" }));
  const store = join(root, "upload.jks");
  put(store);
  const calls = [];
  const m = {
    root,
    major,
    node: "24.24.0",
    studioFiles: [studio],
    env: {
      JAVA_HOME: jdk,
      ANDROID_SDK_ROOT: sdk,
      GODOT_ANDROID_KEYSTORE_RELEASE_PATH: store,
      GODOT_ANDROID_KEYSTORE_RELEASE_USER: "upload",
      GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: ["throw", "away", "pass"].join("-"),
    },
    java: JAVA("21.0.10"),
    keytool: { status: 0, stdout: "ok", stderr: "" },
    calls,
    sdk,
    studio,
  };
  m.run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return /keytool/.test(cmd) ? m.keytool : m.java;
  };
  return m;
}
const look = (m) => {
  const d = diagnose(m);
  return { ...d, code: exitVerdict(d).status, text: render(d) };
};
const row = (d, id) => d.rows.find((r) => r.id === id);

test("a complete machine is ready for a debug and a release build on both majors", () => {
  for (const major of [8, 9]) {
    const d = look(machine(major));
    assert.deepEqual(
      [d.debug, d.release, d.studio, d.code],
      ["pass", "pass", "pass", "pass"],
      d.text,
    );
    assert.match(d.text, /Debug build: ready/);
  }
});

test("old Node is named, with the command that uses the right one", () => {
  const d = look({ ...machine(9), node: "22.22.0" });
  assert.deepEqual([d.debug, d.release, d.code], ["fail", "fail", "fail"]);
  assert.match(d.text, /Node 22\.22\.0.*24/);
  assert.match(d.text, /fnm exec --using 24/);
  assert.equal(look({ ...machine(8), node: "22.22.0" }).debug, "pass");
});

test("Java: the JDK the build will use is asked, not the one on PATH", () => {
  const m = machine();
  const d = look(m);
  assert.equal(d.debug, "pass");
  assert.ok(m.calls[0].cmd.startsWith(m.env.JAVA_HOME), m.calls[0].cmd);
  const old = Object.assign(machine(), { java: JAVA("1.8.0_401") });
  assert.equal(look(old).debug, "fail");
  assert.match(look(old).text, /Java 8.*JAVA_HOME/s);
  const newer = Object.assign(machine(), { java: JAVA("25.0.1") });
  assert.deepEqual([look(newer).debug, look(newer).code], ["unverifiable", "unverifiable"]);
});

test("an unreadable tool is `not verified`, never ready", () => {
  for (const java of [
    { status: 0, stdout: "", stderr: "hello" },
    { status: 1, stdout: "", stderr: "" },
    { status: null, error: Object.assign(new Error("x"), { code: "ETIMEDOUT" }) },
  ]) {
    const d = look(Object.assign(machine(), { java }));
    assert.deepEqual(
      [d.debug, d.release, d.code],
      ["unverifiable", "unverifiable", "unverifiable"],
    );
    assert.match(d.text, /Debug build: not verified/);
    assert.doesNotMatch(d.text, /Debug build: ready/);
  }
});

test("missing Build Tools: another version does not count, and an unreadable one is not a pass", () => {
  const m = machine(9);
  writeFileSync(join(m.sdk, "build-tools/36.0.0/source.properties"), "Pkg.Revision=36.0.0-rc5\n");
  assert.equal(row(look(m), "build-tools").status, "fail");
  writeFileSync(join(m.sdk, "build-tools/36.0.0/source.properties"), "garbage");
  assert.equal(row(look(m), "build-tools").status, "unverifiable");
  const none = machine(9);
  none.env.ANDROID_SDK_ROOT = join(none.root, "empty-sdk");
  put(
    join(none.env.ANDROID_SDK_ROOT, "build-tools/36.1.0/source.properties"),
    "Pkg.Revision=36.1.0\n",
  );
  const d = look(none);
  assert.deepEqual(
    [row(d, "build-tools").status, row(d, "platform").status, d.debug],
    ["fail", "fail", "fail"],
  );
  assert.match(d.text, /build-tools;36\.0\.0/);
});

test("the release key: missing, wrong password, wrong alias, too short to scan for", () => {
  const without = machine();
  delete without.env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD;
  const w = look(without);
  assert.deepEqual(
    [w.debug, w.release, w.code],
    ["pass", "fail", "pass"],
    "a debug build needs no key",
  );
  assert.match(w.text, /GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD/);
  assert.equal(exitVerdict(w, { release: true }).status, "fail");

  const say = (stdout) =>
    look(Object.assign(machine(), { keytool: { status: 1, stdout, stderr: "" } }));
  assert.match(
    say("keytool error: java.io.IOException: keystore password was incorrect").text,
    /password is wrong/,
  );
  assert.match(
    say("keytool error: java.lang.Exception: Alias <upload> does not exist").text,
    /no key named/,
  );
  const odd = say("keytool error: something else");
  assert.deepEqual([odd.release, odd.debug, odd.code], ["unverifiable", "pass", "unverifiable"]);

  const short = machine();
  short.env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD = "abc123";
  assert.match(look(short).text, /8 characters/);
  assert.equal(look(short).release, "unverifiable", "it can still sign");
});

test("the password reaches keytool through the environment only, and is never printed", () => {
  const m = machine();
  const d = look(m);
  const secret = m.env.GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD;
  const used = m.calls.filter((c) => /keytool/.test(c.cmd));
  assert.ok(used.length > 0);
  for (const c of used) assert.ok(!c.args.join(" ").includes(secret));
  assert.ok(!d.text.includes(secret));
});

test("Android Studio: an old, missing or unreadable one never blocks a build", () => {
  const m = machine(9);
  writeFileSync(m.studio, JSON.stringify({ dataDirectoryName: "AndroidStudio2026.1.2" }));
  const old = look(m);
  assert.deepEqual([old.debug, old.studio, old.code], ["pass", "fail", "pass"]);
  assert.match(old.text, /2026\.1\.2.*2026\.1\.4/);
  writeFileSync(m.studio, "{");
  assert.deepEqual(
    [look(m).debug, look(m).studio, look(m).code],
    ["pass", "unverifiable", "unverifiable"],
  );
  assert.match(look({ ...m, studioFiles: [] }).text, /Android Studio: not found/);
});

function cli(args, env = {}, root = makeTempDir("capdoc-empty-")) {
  const base = spawnEnvForTests();
  for (const k of Object.keys(base)) if (/KEYSTORE/.test(k)) delete base[k];
  const r = spawnSync(
    process.execPath,
    [join(HARNESS_ROOT, ".playdreams/scripts/capacitor-doctor.mjs"), ...args, "--root", root],
    { encoding: "utf8", env: { ...base, ...env }, keepEnv: Object.keys(env) },
  );
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("CLI: works in an empty workspace, and an empty machine is not ready", () => {
  const empty = makeTempDir("capdoc-none-");
  const r = cli([], { JAVA_HOME: empty, ANDROID_SDK_ROOT: empty, ANDROID_HOME: empty });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Capacitor 9/);
  assert.doesNotMatch(r.out, /build: ready/);
  assert.match(cli(["--capacitor", "8"], { ANDROID_SDK_ROOT: empty }).out, /Capacitor 8/);
  assert.match(cli(["--capacitor", "7"]).out, /8 or 9/);
  assert.match(cli(["--id", "my-game"]).out, /web-release\.mjs init/);
});

test("CLI: --id checks the project's own major, and packages that are not installed", () => {
  const root = makeTempDir("capdoc-proj-");
  put(join(root, "prototypes/my-game/package.json"), "{}");
  const release = {
    schema: 1,
    source: "prototypes/my-game",
    name: "G",
    version: "1.0.0",
    web: { base: "./", pwa: false },
    budgets: { initialJsGzipKB: 1, totalMB: 1 },
  };
  const file = join(root, "release/my-game/release.json");
  put(file, JSON.stringify(release));
  assert.match(cli(["--id", "my-game"], {}, root).out, /mobile-release\.mjs init/);
  release.mobile = { appId: "com.studio.g", orientation: "any", versionCodeOffset: 0 };
  put(file, JSON.stringify(release));
  const packages = Object.fromEntries(
    ["core", "cli", "android"].map((n) => [`node_modules/@capacitor/${n}`, { version: "8.7.1" }]),
  );
  put(join(root, "release/my-game/mobile/package-lock.json"), JSON.stringify({ packages }));
  const r = cli(["--id", "my-game"], {}, root);
  assert.match(r.out, /Capacitor 8/);
  assert.match(r.out, /npm ci/);
  assert.notEqual(r.code, 0);
});

// ── the real keytool, with a key made for this test and thrown away ──
const jdk = resolveJdk();
const keytool = jdk && join(jdk, "bin", process.platform === "win32" ? "keytool.exe" : "keytool");
const noKeytool = !(keytool && existsSync(keytool)) && "no JDK on this machine";

function realKey({ store = "store-pass-1", key = store, type = "PKCS12" }) {
  const file = join(makeTempDir("capdoc-key-"), "throwaway.ks");
  const r = spawnSync(
    keytool,
    [
      "-genkeypair",
      "-keystore",
      file,
      "-storetype",
      type,
      "-alias",
      "upload",
      "-keyalg",
      "RSA",
      "-dname",
      "CN=Throwaway",
      "-storepass",
      store,
      "-keypass",
      key,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { file, store, key };
}

test("REAL KEYTOOL: a good key is ready; a wrong password, alias or key password is not", {
  skip: noKeytool,
  timeout: 120_000,
}, () => {
  const check = (k, change = {}) => {
    const m = machine();
    // The fake machine answers for java; keytool is the real one.
    m.run = (cmd, args, opts) =>
      /keytool/.test(cmd) ? spawnSync(keytool, args, { ...opts, encoding: "utf8" }) : m.java;
    Object.assign(m.env, {
      GODOT_ANDROID_KEYSTORE_RELEASE_PATH: k.file,
      GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: k.store,
      ...change,
    });
    return look(m);
  };
  const good = realKey({});
  assert.equal(check(good).release, "pass", check(good).text);
  const wrong = check(good, { GODOT_ANDROID_KEYSTORE_RELEASE_PASSWORD: "not-the-password" });
  assert.equal(wrong.release, "fail");
  assert.match(wrong.text, /password is wrong/);
  assert.match(
    check(good, { GODOT_ANDROID_KEYSTORE_RELEASE_USER: "other" }).text,
    /no key named "other"/,
  );
  // The build signs with one password for the file and the key: a second one would fail later.
  const two = check(realKey({ key: "another-pass-2", type: "JKS" }));
  assert.equal(two.release, "fail", two.text);
  assert.match(two.text, /key.*own password/);
});
