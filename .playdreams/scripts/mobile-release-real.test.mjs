// The release lane with the real Vite, Capacitor, Gradle, jarsigner and bundletool, for both majors.
// It takes many minutes, so it runs on request:
//   PD_TEST_GRADLE=1 node --test .playdreams/scripts/mobile-release-real.test.mjs
// Capacitor 9 needs Node 24. The upload key is a throwaway one in a temp folder, with a random password
// that is only ever in the environment. No store and no phone is involved.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJdk } from "./android-toolchain.mjs";
import { ASIDE } from "./lib/build-secrets.mjs";
import { MAJORS } from "./lib/capacitor-majors.mjs";
import { spawnSync, spawnSyncCmd } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { androidEnv } from "./lib/gradle-run.mjs";
import { listBuilds } from "./lib/js-release-builds.mjs";
import { put } from "./lib/mobile-build-testkit.mjs";
import { initMobile } from "./lib/mobile-init.mjs";
import { buildRelease } from "./lib/mobile-release-build.mjs";
import { verifyReleaseApp } from "./lib/release-app.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { findWebModules, makeWebWorkspace, NO_WEB_MODULES } from "./lib/web-lab-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { latestRecordFor, readRecords, sha256File } from "./release-verify-core.mjs";

const modules = findWebModules();
const node = Number(process.versions.node.split(".")[0]);
const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";
const CANARY = ["fake", "canary", "release", "7f3a"].join("-");
const PASSWORD = randomBytes(18).toString("hex");
const GRADLE_OPTS = "-Dorg.gradle.workers.max=4";
const OFFSET = 1000;

function throwawayKey() {
  const store = join(makeTempDir("relkey-"), "upload.jks");
  const args =
    "-genkeypair -alias upload -storepass:env PW -keypass:env PW -keyalg RSA -keysize 2048";
  const more = ["-validity", "30", "-dname", "CN=Throwaway", "-keystore", store];
  const r = spawnSync(join(resolveJdk(process.env), "bin/keytool"), [...args.split(" "), ...more], {
    encoding: "utf8",
    env: { ...process.env, PW: PASSWORD },
  });
  assert.equal(r.status, 0, r.stderr);
  return { [`${KEY}_PATH`]: store, [`${KEY}_USER`]: "upload", [`${KEY}_PASSWORD`]: PASSWORD };
}

// The release tasks whose output is, holds or names an app, and what becomes of it.
const CHECKED = "playdreams.gradle has the finished file checked";
const APP_TASKS = Object.fromEntries(
  [8, 9].map((major) => [
    major,
    {
      packageRelease: CHECKED,
      signReleaseBundle: CHECKED,
      packageReleaseUniversalApk: CHECKED,
      makeApkFromBundleForRelease: "not checked, and playdreams.gradle says so",
      extractApksFromBundleForRelease: "unpacks that one",
      zipApksForRelease: "zips the APK that packageRelease made, after its check",
      packageReleaseBundle: "not signed yet: the input of signReleaseBundle",
      createReleaseApkListingFileRedirect: "a text file",
      createReleaseApksFromBundleListingFileRedirect: "a text file",
      ...(major === 8 ? { asarToCompatSplitsForRelease: "for SDK archives, which it lacks" } : {}),
    },
  ]),
);

/** Every file under `dir` changed since `since` that holds `value`. */
function holding(dir, value, since = 0) {
  const needles = [Buffer.from(value), Buffer.from(value, "utf16le")];
  const hits = [];
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(e.parentPath, e.name);
    try {
      if (!e.isFile() || statSync(file).mtimeMs < since) continue;
      const bytes = readFileSync(file);
      if (needles.some((n) => bytes.includes(n))) hits.push(file);
    } catch {
      /* locked by, or removed by, another program */
    }
  }
  return hits;
}

for (const [major, framework] of [
  [8, "phaser"],
  [9, "three"],
]) {
  const skip =
    (!process.env.PD_TEST_GRADLE && "runs real Android builds (set PD_TEST_GRADLE=1)") ||
    (!modules && NO_WEB_MODULES) ||
    (node < Number(MAJORS[major].node) && `needs Node ${MAJORS[major].node}`);
  test(`REAL RELEASE: Capacitor ${major}, ${framework}`, {
    skip,
    timeout: 3_600_000,
  }, async (t) => {
    process.env.GRADLE_OPTS = GRADLE_OPTS;
    const started = Date.now();
    const { root } = makeWebWorkspace(framework);
    const home = join(root, "release/my-game");
    const mobile = join(home, "mobile");
    const android = join(mobile, "android");
    const main = join(android, "app/src");
    const key = throwawayKey();
    Object.assign(process.env, key); // as the project's .env would
    t.after(() => {
      for (const k of Object.keys(key)) delete process.env[k];
      rmSync(key[`${KEY}_PATH`], { force: true });
    });
    initMobile({ root, id: "my-game", appId: "io.studio.mygame", major });
    const release = JSON.parse(readFileSync(join(home, "release.json"), "utf8"));
    release.mobile.versionCodeOffset = OFFSET;
    writeFileSync(join(home, "release.json"), JSON.stringify(release));

    const said = [];
    const go = () => {
      const { env } = resolveEnv({ root, warn: () => {} });
      const say = (m) => said.push(m);
      return buildRelease({ root, id: "my-game", dir: "release", env, say, warn: say });
    };
    /** Gradle by hand, as Android Studio runs it: nothing from the harness but what is on disk. */
    const byHand = (task, vars = {}) => {
      const outputs = join(android, "app/build/outputs");
      rmSync(outputs, { recursive: true, force: true });
      const work = join(android, "app/build/intermediates");
      for (const f of existsSync(work) ? readdirSync(work, { recursive: true }) : [])
        if (/\.apks$/.test(String(f))) rmSync(join(work, String(f)));
      const wrapper = join(android, process.platform === "win32" ? "gradlew.bat" : "gradlew");
      const args = [...[task].flat(), "--no-daemon", "-Pandroid.builder.sdkDownload=false"];
      const r = spawnSyncCmd(wrapper, args, {
        cwd: android,
        encoding: "utf8",
        maxBuffer: 1 << 28,
        env: { ...androidEnv(process.env), PLAYDREAMS_HARNESS: HARNESS_ROOT, ...vars },
        keepEnv: [...Object.keys(key), "OPENAI_API_KEY"],
      });
      const find = (dir, re) =>
        existsSync(dir)
          ? readdirSync(dir, { recursive: true }).filter((f) => re.test(String(f)))
          : [];
      // A set of apps counts wherever Gradle leaves it: its apps are finished too.
      const sets = find(work, /\.apks$/);
      const made = [...find(outputs, /\.(aab|apk|apks)$/), ...sets];
      return { code: r.status, out: `${r.stdout}${r.stderr}`, made };
    };
    await t.test("every Gradle task that makes a release app is known", () => {
      const list = join(root, "list.gradle");
      put(
        list,
        `gradle.projectsEvaluated { g -> def p = g.rootProject.project(':app')
          p.tasks.register('pdList') { doLast { p.tasks.findAll { it.name =~ /Release/ }.each { task ->
            def base = p.layout.buildDirectory.get().asFile.toURI()
            if (task.outputs.files.files.any { base.relativize(it.toURI()).path =~ /(?i)(^|[\\/_.-])(apks?|aab)([\\/_.-]|\\z)/ })
              println "TASK \${task.name}" } } } }`,
      );
      const r = byHand([":app:pdList", "-q", "-I", list]);
      assert.equal(r.code, 0, r.out);
      const found = [...r.out.matchAll(/^TASK (\w+)/gm)].map((m) => m[1]);
      // A new name here is a new way out: say in playdreams.gradle what becomes of its app.
      assert.deepEqual(found.sort(), Object.keys(APP_TASKS[major]).sort());
    });

    await t.test("Gradle by hand makes the first release too, and asks nothing", () => {
      const r = byHand("bundleRelease");
      assert.equal(r.code, 0, r.out);
      assert.equal(r.made.length, 1);
    });

    let first;
    const verifyFirst = (o) => {
      const { env } = resolveEnv({ root, warn: () => {} });
      const secrets = { needles: [["X", Buffer.from(CANARY)]], tooShort: [] };
      const ask = { appId: "io.studio.mygame", version: "1.0.0", code: first.code, env, secrets };
      return verifyReleaseApp({ file: first.file, ...ask, ...o });
    };

    await t.test("one command makes a signed AAB that passes every check", async () => {
      first = await go();
      assert.equal(first.verdict.status, "pass", said.join("\n"));
      assert.deepEqual(first.findings, []);
      const now = Math.floor(Date.now() / 60_000);
      assert.ok(first.code > now + OFFSET - 60 && first.code <= now + OFFSET, "clock plus offset");
      const kept = latestRecordFor(readRecords(root), sha256File(first.file));
      assert.deepEqual(
        [
          kept.engine,
          kept.versionCode,
          kept.packageName,
          kept.manifestGate.ok,
          kept.packageAudit.ok,
        ],
        ["capacitor", first.code, "io.studio.mygame", true, true],
      );
      assert.equal(kept.artifactPath, first.file);
      assert.ok(
        said.some((l) => /signed with your upload key/.test(l)),
        said.join("\n"),
      );
    });

    const nowhere = () => {
      assert.ok(!said.join("\n").includes(PASSWORD));
      assert.deepEqual(holding(root, PASSWORD), []);
      const gradle = process.env.GRADLE_USER_HOME ?? join(homedir(), ".gradle");
      if (existsSync(gradle)) assert.deepEqual(holding(gradle, PASSWORD, started), []);
    };
    await t.test("the password is in no file and no log", nowhere);

    await t.test("a second release gets a higher code", async () => {
      const second = await go();
      assert.equal(second.verdict.status, "pass", said.join("\n"));
      assert.ok(second.code > first.code);
    });

    await t.test("the finished checks refuse the wrong key, code and a debug build", async () => {
      const { env } = resolveEnv({ root, warn: () => {} });
      const bad = async (o) => {
        const r = await verifyFirst(o);
        assert.equal(r.status, o ? "fail" : "pass");
        return r.rows.filter((x) => x.status === "fail").map((x) => x.id);
      };
      assert.deepEqual(await bad({ env: { ...env, ...throwawayKey() } }), ["signer"]);
      assert.deepEqual(await bad({ code: first.code + 1 }), ["version-code"]);
      const debug = byHand("bundleDebug");
      assert.equal(debug.code, 0, debug.out);
      const file = join(android, "app/build/outputs", String(debug.made[0]));
      const rows = await bad({ file });
      for (const id of ["signer", "no-debugging"]) assert.ok(rows.includes(id), rows.join());
    });

    await t.test("without the key Gradle refuses, before it builds", () => {
      const none = Object.fromEntries(Object.keys(key).map((k) => [k, ""]));
      for (const task of ["bundleRelease", "assembleRelease"]) {
        const r = byHand(task, none);
        assert.notEqual(r.code, 0);
        assert.match(r.out, /needs your upload key.*_PATH.*_USER.*_PASSWORD/);
        assert.deepEqual(r.made, []);
      }
    });

    await t.test("a build by hand is signed, checked, and named as not fully compared", () => {
      const r = byHand("bundleRelease");
      assert.equal(r.code, 0, r.out);
      assert.equal(r.made.length, 1);
      assert.match(r.out, /version code \d+ was not compared/);
    });

    await t.test(
      "an APK made from the bundle is checked too, and a set of them is said to be unchecked",
      () => {
        const one = byHand("packageReleaseUniversalApk");
        assert.equal(one.code, 0, one.out);
        assert.equal(one.made.length, 1);
        assert.match(one.out, /signed with your upload key/);
        const set = byHand("makeApkFromBundleForRelease");
        assert.equal(set.code, 0, set.out);
        assert.match(set.out, /WARNING: release apps from a bundle are not checked here/);
      },
    );

    const text = `<resources><string name="pd_leak">${CANARY}</string></resources>`;
    for (const [where, file, body] of [
      ["main assets", "main/assets/leak.bin", `\0${CANARY}\0`],
      ["release-only assets", "release/assets/leak.bin", `\0${CANARY}\0`],
      ["release-only resources", "release/res/values/leak.xml", text],
    ])
      await t.test(`a secret in ${where} stops the build and sets the AAB or APK aside`, () => {
        const leak = join(main, file);
        put(leak, body);
        for (const task of ["bundleRelease", "assembleRelease", "packageReleaseUniversalApk"]) {
          const r = byHand(task, { OPENAI_API_KEY: CANARY });
          assert.notEqual(r.code, 0, `${task} passed`);
          assert.match(r.out, /STOPPED: a password or key[\s\S]*OPENAI_API_KEY in/);
          assert.ok(!r.out.includes(CANARY));
          assert.equal(r.made.length, 1);
          assert.ok(String(r.made[0]).includes(ASIDE), "kept in the folder that says what it is");
        }
        const set = byHand("makeApkFromBundleForRelease", { OPENAI_API_KEY: CANARY });
        assert.match(set.out, /STOPPED: a password or key/);
        assert.deepEqual(set.made, []);
        rmSync(leak);
      });

    const on = '<resources><bool name="pd_on">true</bool></resources>';
    const open = '<base-config cleartextTrafficPermitted="true" />';
    const net = `<network-security-config>${open}</network-security-config>`;
    for (const [what, attrs, res, body, named] of [
      [
        "settings given as references",
        'android:usesCleartextTraffic="@bool/pd_on" android:testOnly="@bool/pd_on"',
        "values/pd_on.xml",
        on,
        [/usesCleartextTraffic="@/, /testOnly="@/],
      ],
      [
        "http allowed only in the network security file",
        'android:usesCleartextTraffic="false" android:networkSecurityConfig="@xml/pd_net"',
        "xml/pd_net.xml",
        net,
        [/android:networkSecurityConfig/],
      ],
    ])
      await t.test(`${what}: a warning for the AAB and the APK`, (st) => {
        const files = [join(main, "release/AndroidManifest.xml"), join(main, "release/res", res)];
        st.after(() => files.map((f) => rmSync(f)));
        const ns = 'xmlns:android="http://schemas.android.com/apk/res/android"';
        put(files[0], `<manifest ${ns}><application ${attrs} /></manifest>`);
        put(files[1], body);
        for (const task of ["bundleRelease", "assembleRelease"]) {
          const r = byHand(task);
          assert.equal(r.code, 0, r.out);
          for (const re of named) assert.match(r.out, re);
          assert.match(r.out, /WARNING: the app allows|WARNING: debugging is on/);
          assert.equal(r.made.length, 1);
        }
      });

    await t.test("a file added after signing is refused", async () => {
      const changed = join(root, "changed.aab");
      writeFileSync(changed, readFileSync(first.file));
      put(join(root, "base/assets/late.txt"), "late");
      const jar = join(resolveJdk(process.env), "bin/jar");
      const added = spawnSyncCmd(jar, ["uf", changed, "-C", root, "base/assets/late.txt"], {
        encoding: "utf8",
      });
      assert.equal(added.status, 0, added.stderr);
      const r = await verifyFirst({ file: changed });
      assert.equal(r.rows.find((x) => x.id === "signer").status, "fail");
    });

    await t.test(
      "a debug flag or live settings in a release are warnings, and its record fails",
      async () => {
        const gradle = join(android, "app/build.gradle");
        const text = readFileSync(gradle, "utf8");
        writeFileSync(gradle, `${text}\nandroid { buildTypes { release { debuggable true } } }\n`);
        const recorded = (o) => latestRecordFor(readRecords(root), sha256File(o.file));
        const debuggable = await go();
        assert.equal(debuggable.verdict.status, "pass");
        assert.match(
          debuggable.findings.join("\n"),
          /debugging is on, or not plainly off: android:debuggable="true"/,
        );
        assert.equal(recorded(debuggable).manifestGate.ok, false);
        writeFileSync(gradle, text);
        const config = join(mobile, "capacitor.config.json");
        const saved = readFileSync(config, "utf8");
        const live = {
          ...JSON.parse(saved),
          server: { url: "http://localhost:5173", cleartext: true },
        };
        writeFileSync(config, JSON.stringify(live));
        const server = await go();
        assert.match(server.findings.join("\n"), /loads http:\/\/localhost:5173/);
        assert.equal(recorded(server).packageAudit.ok, false);
        writeFileSync(config, saved);
        assert.equal(listBuilds(home, "android")[0], server.folder);
        const rest = readdirSync(join(home, "builds")).filter((n) => /^\.(tmp|android)/.test(n));
        assert.deepEqual(rest, []);
      },
    );

    await t.test("nor is it after builds by hand and refused ones", nowhere);
  });
}
