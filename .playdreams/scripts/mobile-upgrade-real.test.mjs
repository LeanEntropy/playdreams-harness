// The upgrade from Capacitor 8 to 9 with the real npm, Capacitor migration and Gradle, followed by a
// signed release of the upgraded project. It downloads packages and takes minutes, so it runs on request:
//   PD_TEST_GRADLE=1 node --test .playdreams/scripts/mobile-upgrade-real.test.mjs     (Node 24)
// The upload key is a throwaway one in a temp folder. No store and no phone is involved.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveJdk } from "./android-toolchain.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { initMobile } from "./lib/mobile-init.mjs";
import { buildRelease } from "./lib/mobile-release-build.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { findWebModules, makeWebWorkspace, NO_WEB_MODULES } from "./lib/web-lab-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const node = Number(process.versions.node.split(".")[0]);
const skip =
  (!process.env.PD_TEST_GRADLE && "runs real Android builds (set PD_TEST_GRADLE=1)") ||
  (!findWebModules() && NO_WEB_MODULES) ||
  (node < 24 && "needs Node 24");
const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";
const GRADLE_OPTS = "-Dorg.gradle.workers.max=4";

function throwawayKey() {
  const [store, PW] = [join(makeTempDir("relkey-"), "upload.jks"), randomBytes(18).toString("hex")];
  const args = "-genkeypair -alias upload -storepass:env PW -keypass:env PW -keyalg RSA";
  const more = ["-validity", "30", "-dname", "CN=Throwaway", "-keystore", store];
  const r = spawnSync(join(resolveJdk(process.env), "bin/keytool"), [...args.split(" "), ...more], {
    encoding: "utf8",
    env: { ...process.env, PW },
  });
  assert.equal(r.status, 0, r.stderr);
  return { [`${KEY}_PATH`]: store, [`${KEY}_USER`]: "upload", [`${KEY}_PASSWORD`]: PW };
}

test("REAL UPGRADE: a Capacitor 8 project moves to 9 and still makes a signed release", {
  skip,
  timeout: 3_600_000,
}, async (t) => {
  process.env.GRADLE_OPTS = GRADLE_OPTS;
  const { root } = makeWebWorkspace("phaser");
  const home = join(root, "release/my-game");
  const android = join(home, "mobile/android");
  initMobile({ root, id: "my-game", appId: "io.studio.mygame", orientation: "portrait", major: 8 });
  // As git leaves them on Windows.
  for (const f of ["settings.gradle", "variables.gradle", "build.gradle", "app/build.gradle"]) {
    const text = readFileSync(join(android, f), "utf8").replaceAll("\r\n", "\n");
    writeFileSync(join(android, f), text.replaceAll("\n", "\r\n"));
  }
  assert.match(readFileSync(join(android, "settings.gradle"), "utf8"), /cordova/);
  writeFileSync(join(root, ".gitignore"), "/release/*/builds/\n/release/*/mobile/www/\n");
  const git = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("add", ".gitignore", "release");
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  assert.equal(git(...who, "commit", "-qm", "x").status, 0);

  const script = join(HARNESS_ROOT, ".playdreams/scripts/mobile-release.mjs");
  const args = [script, "upgrade", "--id", "my-game", "--to", "9", "--root", root];
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    env: { ...spawnEnvForTests(), GRADLE_OPTS },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const read = (f) => readFileSync(join(android, f), "utf8");
  assert.doesNotMatch(read("settings.gradle") + read("app/build.gradle"), /cordova/);
  assert.match(read("variables.gradle"), /minSdkVersion = 26/);
  assert.match(read("app/build.gradle"), /apply from: 'playdreams\.gradle'/);
  const manifest = read("app/src/main/AndroidManifest.xml");
  assert.match(manifest, /appCategory="game"/);
  assert.match(manifest, /screenOrientation="userPortrait"/);
  const packages = JSON.parse(readFileSync(join(home, "mobile/package.json"), "utf8"));
  assert.ok(!JSON.stringify(packages).includes("^"), "exact versions only");
  assert.equal(git("log", "--oneline").stdout.trim().split("\n").length, 1, "nothing committed");
  t.diagnostic(git("diff", "--stat").stdout);

  const key = throwawayKey();
  Object.assign(process.env, key);
  t.after(() => {
    for (const k of Object.keys(key)) delete process.env[k];
    rmSync(key[`${KEY}_PATH`], { force: true });
  });
  const said = [];
  const say = (m) => said.push(m);
  const { env } = resolveEnv({ root, warn: () => {} });
  const made = await buildRelease({
    root,
    id: "my-game",
    dir: "release",
    env,
    say,
    warn: say,
  });
  assert.equal(made.verdict.status, "pass", said.join("\n"));
  assert.ok(existsSync(made.file));

  // The hand-off of this real file. Only the phone test is missing.
  const bundle = spawnSync(
    process.execPath,
    [
      join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs"),
      ...["bundle", "--store", "play", "--release", "new", "--project", root],
      ...["--metadata-root", home, "--artifact", made.file],
    ],
    { encoding: "utf8", env: spawnEnvForTests() },
  );
  const result = JSON.parse(bundle.stdout);
  assert.equal(result.readyToUpload, false);
  assert.match(result.verification.reason, /launch|smoke/i);
  assert.doesNotMatch(result.verification.reason, /package audit|manifest/i);
  assert.ok(existsSync(join(home, "store-bundle/play-new/CHECKLIST.md")));
});
