// @policy-exempt: unit test of the Android build; it walks only its own temp workspaces
import assert from "node:assert/strict";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { HARNESS_ROOT } from "../paths.mjs";
import { buildFile, initScript } from "./build-process.mjs";
import { ASIDE } from "./build-secrets.mjs";
import { elf64, KB4 } from "./elf-testkit.mjs";
import { spawn, spawnSync } from "./env-child.mjs";
import { gradleApp, gradleAppUntil, gradleError } from "./gradle-run.mjs";
import { listBuilds } from "./js-release-builds.mjs";
import { buildDebug, checkMachine } from "./mobile-build.mjs";
import { APK, fakeSteps, mobileWorkspace, put } from "./mobile-build-testkit.mjs";
import { SHELL } from "./mobile-shell.mjs";
import { pidAlive } from "./proc-identity.mjs";
import { spawnEnvForTests } from "./test-tmp.mjs";
import { zip } from "./zip-testkit.mjs";

const build = (root, steps = fakeSteps(), extra = {}) =>
  buildDebug({ root, id: "my-game", dir: "release", env: {}, steps, machine: () => {}, ...extra });
const kept = (home) => readdirSync(join(home, "builds")).filter((n) => n !== ".gitignore");

test("a build is checked, recorded and kept, and the prototype is not touched", () => {
  const { root, home, mobile } = mobileWorkspace();
  const steps = fakeSteps();
  const r = build(root, steps);
  assert.equal(r.verdict.status, "pass");
  assert.deepEqual(steps.log, ["site ./", "sync", "gradle", "verify"]);
  assert.deepEqual(listBuilds(home, "debug"), [r.folder]);
  assert.equal(r.file, join(r.folder, "my-game-debug.apk"));
  const record = JSON.parse(readFileSync(join(r.folder, "verdict.json"), "utf8"));
  assert.deepEqual(
    [record.variant, record.capacitor, record.file],
    ["debug", "9.2.0", "my-game-debug.apk"],
  );
  assert.match(record.sha256, /^sha256:[0-9a-f]{64}$/);
  assert.ok(
    record.files.some((f) => f.path === SHELL),
    "the app has the native shell",
  );
  assert.match(readFileSync(join(mobile, "www/index.html"), "utf8"), /playdreams-shell/);
  assert.deepEqual(readdirSync(join(root, "prototypes/my-game")), ["package.json"]);
});

test("nothing of an earlier game stays in the app", () => {
  const { root, mobile } = mobileWorkspace();
  put(join(mobile, "www/old-level.json"));
  build(root);
  assert.equal(existsSync(join(mobile, "www/old-level.json")), false);
});

test("an app that fails a check is kept with a warning, and a failed build leaves nothing", () => {
  const { root, home } = mobileWorkspace();
  const steps = { ...fakeSteps(), gradle: ({ to }) => put(to, "something else") };
  const said = [];
  const r = build(root, steps, { warn: (m) => said.push(m) });
  assert.deepEqual([r.verdict.status, r.findings, kept(home).length], ["pass", ["game"], 1]);
  assert.match(r.verdict.detail, /^with 1 warning\(s\): .*my-game-debug\.apk$/);
  assert.ok(said.includes("game"));
  const record = JSON.parse(readFileSync(join(r.folder, "verdict.json"), "utf8"));
  assert.deepEqual(record.findings, ["game"]);
  const failing = { ...fakeSteps(), gradle: () => assert.fail("disk full") };
  assert.throws(() => build(root, failing), /disk full/);
  assert.equal(kept(home).length, 1, "no lock and no work folder is left");
  assert.equal(build(root).verdict.status, "pass");
});

test("a library without 16 KB pages is a warning that goes with the app", () => {
  const { root } = mobileWorkspace();
  const app = zip([{ name: "lib/arm64-v8a/libads.so", body: elf64(KB4) }], "a.apk");
  const verify = () => ({ status: "pass", rows: [] });
  const r = build(root, { ...fakeSteps(), verify, gradle: ({ to }) => cpSync(app, to) });
  assert.deepEqual([r.verdict.status, existsSync(r.file)], ["pass", true]);
  assert.match(r.findings.join(), /^1 native .*lib\/arm64-v8a\/libads\.so/);
});

test("the game of a failed build does not stay in the project, where a live run would pack it", () => {
  const { root, home, mobile } = mobileWorkspace();
  const inApp = join(mobile, "android/app/src/main/assets/public");
  const key = `sk_${"live"}_${"aB3dE5gH7jK9mN1pQ4sT6vW8"}`;
  const secret = {
    ...fakeSteps("refused game"),
    gradle: ({ to }) => cpSync(zip([{ name: "assets/public/a.js", body: key }], "a.apk"), to),
  };
  const broken = { ...fakeSteps("refused game"), gradle: () => assert.fail("disk full") };
  for (const [steps, why] of [
    [secret, /a Stripe secret key in assets\/public\/a\.js[\s\S]*set aside/],
    [broken, /disk full/],
  ]) {
    assert.throws(() => build(root, steps), why);
    for (const dir of [join(mobile, "www"), inApp]) {
      assert.deepEqual(readdirSync(dir), ["index.html"], dir);
      assert.doesNotMatch(readFileSync(join(dir, "index.html"), "utf8"), /refused game/);
    }
  }
  const aside = readdirSync(join(home, "builds", ASIDE));
  assert.deepEqual(aside.sort(), [".gitignore", "my-game-debug.apk"]);
  build(root);
  assert.match(readFileSync(join(inApp, "index.html"), "utf8"), /game/, "one that passed stays");
});

test("a killed live run's permission is taken out before the app is built", () => {
  const { root, mobile } = mobileWorkspace();
  const file = join(mobile, "android/app/src/main/AndroidManifest.xml");
  const clean = readFileSync(file, "utf8");
  const mark = `    <!-- capacitor:local-network -->
    <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />
`;
  writeFileSync(file, clean.replace("</manifest>", `${mark}</manifest>`));
  build(root);
  assert.equal(readFileSync(file, "utf8"), clean);
});

test("a project that is missing or not installed is refused; a doubtful version is a warning", () => {
  const { root, home, mobile } = mobileWorkspace();
  const steps = fakeSteps();
  rmSync(join(mobile, "node_modules/@capacitor/cli"), { recursive: true });
  assert.throws(() => build(root, steps), /npm ci/);
  const file = join(home, "release.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  delete config.mobile;
  writeFileSync(file, JSON.stringify(config));
  assert.throws(() => build(root, steps), /no Android project yet.*init/);
  assert.deepEqual(steps.log, []);
  const mixed = mobileWorkspace();
  put(join(mixed.mobile, "node_modules/@capacitor/cli/package.json"), '{"version":"9.0.0"}');
  for (const [w, why] of [
    [mixed, /npm ci/],
    [mobileWorkspace({ version: "7.4.0" }), /too old/],
    [mobileWorkspace({ version: "10.0.0" }), /10\.0\.0 has not been tested/],
  ]) {
    const said = [];
    const r = build(w.root, steps, { warn: (m) => said.push(m) });
    assert.equal(r.verdict.status, "pass");
    assert.match(said.join(), why);
  }
});

test("a computer that cannot build is refused with the fix, before any building", () => {
  const env = { JAVA_HOME: "Z:/none", ANDROID_SDK_ROOT: HARNESS_ROOT };
  assert.throws(
    () => checkMachine({ major: 9, env, warn() {}, node: "22.1.0" }),
    /Node 24.*Build Tools 36\.0\.0/s,
  );
});

// ── Gradle ──
function gradle(run) {
  const { mobile, home } = mobileWorkspace();
  const android = join(mobile, "android");
  const to = join(home, "out.apk");
  const go = () =>
    gradleApp({
      android,
      task: "assembleDebug",
      type: ".apk",
      to,
      log: join(home, "g.log"),
      env: {},
      run: (...a) => run(android, ...a),
    });
  return { android, to, go };
}

test("Gradle runs by its full path, without a daemon and without silent downloads", () => {
  let call;
  const g = gradle((android, cmd, args, opts) => {
    call = { cmd, args, opts };
    put(join(android, APK), "new");
    return { status: 0 };
  });
  g.go();
  assert.ok(isAbsolute(call.cmd), call.cmd);
  assert.deepEqual(call.args, [
    "assembleDebug",
    "--no-daemon",
    "-Pandroid.builder.sdkDownload=false",
    "--init-script",
    initScript(),
  ]);
  assert.ok(existsSync(initScript()));
  assert.equal(call.opts.env.PLAYDREAMS_BUILD_FILE, buildFile(join(g.android, "../..")));
  assert.ok(!call.opts.stdio.includes("pipe"));
  assert.equal(readFileSync(g.to, "utf8"), "new");
});

test("Gradle says it worked but makes no file: the old app is not taken for a new one", () => {
  const g = gradle(() => ({ status: 0 }));
  put(join(g.android, APK), "old");
  assert.throws(g.go, /made no \.apk/);
  assert.equal(existsSync(g.to), false);
});

test("two apps where one was expected are refused by name", () => {
  const g = gradle((android) => {
    put(join(android, APK));
    put(join(android, "app/build/outputs/apk/demo/debug/app-demo-debug.apk"));
    return { status: 0 };
  });
  assert.throws(g.go, /made 2 \.apk files.*app-demo-debug\.apk/);
});

test("a failed Gradle build says what went wrong, not everything", () => {
  const log =
    "lots\n* What went wrong:\nSDK location not found.\n\n* Try:\n> Run with --stacktrace\n";
  assert.equal(gradleError(log), "SDK location not found.");
  assert.equal(gradleError("a\nb"), "a\nb");
  const g = gradle((_, _cmd, _args, opts) => {
    writeFileSync(opts.stdio[1], log);
    return { status: 1 };
  });
  assert.throws(g.go, /SDK location not found\.$/);
});

test("stopping a build ends every process it started, and nothing else", {
  timeout: 60_000,
}, async () => {
  const { mobile, home } = mobileWorkspace();
  const pids = join(home, "pids");
  const inner = `require("fs").appendFileSync(${JSON.stringify(pids)}, process.pid + " "); setTimeout(() => {}, 60000)`;
  const outer = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(inner)}], { stdio: "ignore" }); ${inner}`;
  const node = (code) => spawn(process.execPath, ["-e", code], { stdio: "ignore" });
  const mine = node("setTimeout(() => {}, 60000)");
  let stop;
  const build = gradleAppUntil({
    android: join(mobile, "android"),
    task: "assembleDebug",
    type: ".apk",
    to: join(home, "x.apk"),
    log: join(home, "g.log"),
    env: {},
    stopped: new Promise((r) => (stop = r)),
    start: () => node(outer),
  });
  const read = () => (existsSync(pids) ? readFileSync(pids, "utf8").trim().split(" ") : []);
  while (read().length < 2) await new Promise((r) => setTimeout(r, 50));
  stop();
  await assert.rejects(build, /was stopped/);
  await new Promise((r) => setTimeout(r, 200));
  if (process.platform === "win32")
    assert.deepEqual(
      read().map((p) => pidAlive(Number(p))),
      [false, false],
    );
  assert.equal(pidAlive(mine.pid), true);
  mine.kill();
});

test("two overlapping builds each hold their own game", { timeout: 120_000 }, async () => {
  const { root, home } = mobileWorkspace();
  const lib = (f) =>
    JSON.stringify(pathToFileURL(join(HARNESS_ROOT, ".playdreams/scripts/lib", f)).href);
  const body = `
    import { buildDebug } from ${lib("mobile-build.mjs")};
    import { fakeSteps } from ${lib("mobile-build-testkit.mjs")};
    const [root, game] = process.argv.slice(1);
    const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const real = fakeSteps(game);
    const slow = (f) => (o) => { nap(400); f(o); nap(400); };
    const steps = { ...real, sync: slow(real.sync), gradle: slow(real.gradle) };
    const r = buildDebug({ root, id: "my-game", dir: "release", env: {}, steps, machine() {} });
    console.log(r.folder);
    process.exitCode = r.verdict.status === "pass" ? 0 : 1;`;
  const one = (game) =>
    new Promise((done) => {
      const args = ["--input-type=module", "-e", body, root, game];
      const child = spawn(process.execPath, args, { env: spawnEnvForTests() });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => done({ code, out }));
    });
  const both = await Promise.all([one("first"), one("second")]);
  assert.deepEqual(
    both.map((b) => b.code),
    [0, 0],
    both.map((b) => b.out).join("\n"),
  );
  const [a, b] = listBuilds(home, "debug").map((d) =>
    readFileSync(join(d, "my-game-debug.apk"), "utf8"),
  );
  assert.notEqual(a, b);
});

test("the lock of a build that was killed is taken over", () => {
  const { root, home } = mobileWorkspace();
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  put(join(home, "builds/.android-lock"), JSON.stringify({ pid, what: "build", token: "t" }));
  assert.equal(build(root).verdict.status, "pass");
});
