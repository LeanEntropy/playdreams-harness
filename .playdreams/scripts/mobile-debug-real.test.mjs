// The debug lane with the real Vite, Capacitor, Gradle and Android tools, for both majors. It
// downloads packages and takes minutes, so it runs on request:
//   PD_TEST_GRADLE=1 node --test .playdreams/scripts/mobile-debug-real.test.mjs
// Capacitor 9 needs Node 24. No phone is involved: that an app installs and plays is not shown here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJdk } from "./android-toolchain.mjs";
import { readAabEntriesBytes } from "./audit-package-io.mjs";
import { verifyDebugApk } from "./capacitor-verify.mjs";
import { runningBuild } from "./lib/build-process.mjs";
import { MAJORS } from "./lib/capacitor-majors.mjs";
import { spawnCmd, spawnSync } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { listBuilds } from "./lib/js-release-builds.mjs";
import { smokeSite } from "./lib/js-release-smoke.mjs";
import { LIVE, runLive } from "./lib/mobile-live.mjs";
import { pidAlive } from "./lib/proc-identity.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import {
  findWebModules,
  makeWebWorkspace,
  NO_WEB_MODULES,
  startWatchedVite,
} from "./lib/web-lab-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const modules = findWebModules();
const node = Number(process.versions.node.split(".")[0]);
// Assembled at run time, so no secret-shaped literal sits in the source.
const CANARY = ["fake", "canary", "gradle", "7f3a"].join("-");
const PASSWORD = ["throw", "away", "pass"].join("-");
const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";

const cli = (root, args, vars = {}) =>
  new Promise((done) => {
    const script = join(HARNESS_ROOT, ".playdreams/scripts/mobile-release.mjs");
    const child = spawnCmd(process.execPath, [script, ...args, "--id", "my-game", "--root", root], {
      env: { ...spawnEnvForTests(), GRADLE_OPTS: "-Dorg.gradle.workers.max=4", ...vars },
      keepEnv: Object.keys(vars), // the command scrubs its own children again
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => done({ code, out }));
  });

function uploadKey() {
  const store = join(makeTempDir("upkey-"), "upload.jks");
  const jdk = resolveJdk(process.env);
  const args = ["-genkeypair", "-keystore", store, "-alias", "upload", "-storepass:env", "PW"];
  const more = ["-keyalg", "RSA", "-validity", "30", "-dname", "CN=Throwaway"];
  const r = spawnSync(join(jdk, "bin/keytool"), [...args, ...more], {
    encoding: "utf8",
    env: { ...process.env, PW: PASSWORD },
  });
  assert.equal(r.status, 0, r.stderr);
  return store;
}

for (const [major, framework] of [
  [8, "phaser"],
  [9, "three"],
]) {
  const skip =
    (!process.env.PD_TEST_GRADLE && "runs real Android builds (set PD_TEST_GRADLE=1)") ||
    (!modules && NO_WEB_MODULES) ||
    (node < Number(MAJORS[major].node) && `needs Node ${MAJORS[major].node}`);
  test(`REAL GRADLE: Capacitor ${major}, ${framework}`, { skip, timeout: 1_800_000 }, async (t) => {
    const { root, proto } = makeWebWorkspace(framework);
    const home = join(root, "release/my-game");
    const made = await cli(root, [
      "init",
      "--app-id",
      "io.studio.mygame",
      "--capacitor",
      String(major),
    ]);
    assert.equal(made.code, 0, made.out);

    await t.test("a normal game passes, beside a dev server that notices nothing", async () => {
      writeFileSync(join(proto, "public/two words é.txt"), "x");
      const dev = await startWatchedVite(proto);
      const seen = dev.events.length;
      const r = await cli(root, ["debug"]);
      await dev.close();
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /PASS: \d+ of \d+ check/);
      assert.deepEqual(
        dev.events.slice(seen),
        [],
        "sync and Gradle are invisible to the prototype",
      );
    });

    await t.test("the game taken out of the APK plays in a browser", async () => {
      const [folder] = listBuilds(home, "debug");
      const site = makeTempDir("apkgame-");
      const { put } = await import("./lib/mobile-build-testkit.mjs");
      const match = (n) => n.startsWith("assets/public/") && !n.endsWith("/");
      for (const e of readAabEntriesBytes(join(folder, "my-game-debug.apk"), { match }))
        put(join(site, e.name.slice("assets/public/".length)), e.bytes);
      const r = await smokeSite({ site, id: "x", base: "/", playwrightDir: join(modules, "..") });
      assert.deepEqual(
        r.passes.filter((p) => !p.ok),
        [],
      );
    });

    await t.test("a secret in a .bin file stops the build and leaves nothing", async () => {
      const leak = join(proto, "public/leak.bin");
      writeFileSync(leak, `\0\0${CANARY}\0`);
      const r = await cli(root, ["debug"], { OPENAI_API_KEY: CANARY });
      writeFileSync(leak, "harmless");
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /OPENAI_API_KEY in public\/leak\.bin/);
      assert.ok(!r.out.includes(CANARY));
      assert.equal(listBuilds(home, "debug").length, 1);
    });

    await t.test(
      "a settings file that allows http for one address is a warning, and the app is kept",
      async () => {
        const main = join(home, "mobile/android/app/src/main");
        const manifest = join(main, "AndroidManifest.xml");
        const before = readFileSync(manifest, "utf8");
        const config = join(main, "res/xml/net.xml");
        writeFileSync(
          config,
          '<network-security-config><domain-config cleartextTrafficPermitted="true"><domain>localhost</domain></domain-config></network-security-config>',
        );
        writeFileSync(
          manifest,
          before.replace(
            "<application",
            '<application android:networkSecurityConfig="@xml/net" android:usesCleartextTraffic="false"',
          ),
        );
        const r = await cli(root, ["debug"]);
        writeFileSync(manifest, before);
        rmSync(config);
        assert.equal(r.code, 0, r.out);
        assert.match(
          r.out,
          /warning: .*allows unencrypted http in .*networkSecurityConfig.*res\/xml\/net\.xml/,
        );
        assert.equal(listBuilds(home, "debug").length, 2);
      },
    );

    await t.test("a live app has the dev server's address, and leaves nothing behind", async () => {
      const { env, scrub } = resolveEnv({ root, warn: () => {} });
      const pressStop = () => process.listeners("SIGINT").find((l) => l.name === "liveStop")?.();
      const forward = () => Object.assign(async () => {}, { ready: Promise.resolve() });
      let seen;
      const use = {
        ...LIVE,
        phone: () => ({ adb: "none", serial: "none", name: "no phone" }),
        start: async () => ({ ok: true, reused: true, port: 5173, url: "http://127.0.0.1:5173/" }),
        forward,
        unforward() {},
        install({ file, appId }) {
          const ask = { file, appId, files: [], env, secrets: { needles: [], tooShort: [] } };
          seen = [verifyDebugApk({ ...ask, live: true }), verifyDebugApk(ask)];
          setTimeout(pressStop, 10);
          return { started: true };
        },
      };
      process.env.GRADLE_OPTS = "-Dorg.gradle.workers.max=4";
      const opts = { root, id: "my-game", dir: "release", env, scrub, use };
      await runLive(opts);
      const [asLive, asNormal] = seen;
      assert.equal(asLive.status, "pass", JSON.stringify(asLive.rows));
      assert.match(JSON.stringify(asLive.rows), /loads http:\/\/localhost:5173/);
      const bad = asNormal.rows.filter((r) => r.status === "fail").map((r) => r.id);
      assert.ok(bad.includes("web-access") && bad.includes("own-files"), bad.join());

      // Stopped while Gradle is at work: the process that builds ends too.
      let building;
      const timer = setInterval(() => {
        building = runningBuild(home);
        if (building) {
          clearInterval(timer);
          pressStop();
        }
      }, 200);
      await runLive({ ...opts, use: { ...use, install: () => assert.fail("not reached") } });
      assert.ok(building?.identity, "Gradle noted who it is");
      assert.equal(pidAlive(building.pid), false);
      const rest = readdirSync(join(home, "builds")).filter((n) => /^\.(tmp|android)/.test(n));
      assert.deepEqual(rest, []);
    });

    await t.test("a debug app signed with the upload key is a warning", async () => {
      const store = uploadKey();
      const file = join(home, "mobile/android/app/build.gradle");
      const signing = `
android {
    signingConfigs { mine { storeFile file('${store.replaceAll("\\", "/")}'); storePassword '${PASSWORD}'; keyAlias 'upload'; keyPassword '${PASSWORD}' } }
    buildTypes { debug { signingConfig signingConfigs.mine } }
}
`;
      writeFileSync(file, readFileSync(file, "utf8") + signing);
      const vars = {
        [`${KEY}_PATH`]: store,
        [`${KEY}_USER`]: "upload",
        [`${KEY}_PASSWORD`]: PASSWORD,
      };
      const r = await cli(root, ["debug"], vars);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /warning: .*signed with your upload key/);
      assert.ok(!r.out.includes(PASSWORD));
      assert.equal(listBuilds(home, "debug").length, 3);
      const rest = readdirSync(join(home, "builds")).filter((n) => /^\.(tmp|android)/.test(n));
      assert.deepEqual(rest, [], "no work folder and no lock is left");
    });
  });
}
