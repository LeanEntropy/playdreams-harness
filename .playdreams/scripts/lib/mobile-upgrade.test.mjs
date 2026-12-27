import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAJORS, packagesFor, resolveMajor } from "./capacitor-majors.mjs";
import { spawnSync } from "./env-child.mjs";
import { mobileWorkspace, put } from "./mobile-build-testkit.mjs";
import { migrationEnv, UPGRADE_STEPS, upgradeMobile } from "./mobile-upgrade.mjs";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const GRADLE = "android/app/build.gradle";

/** Stands in for npm: installs exactly what package.json asks for, as npm would write it. */
function npmInstall(mobile) {
  const { dependencies, devDependencies } = json(join(mobile, "package.json"));
  const packages = {};
  for (const [name, pin] of Object.entries({ ...dependencies, ...devDependencies })) {
    const version = pin.replace("^", "");
    packages[`node_modules/${name}`] = { version };
    put(join(mobile, "node_modules", name, "package.json"), JSON.stringify({ version }));
  }
  put(join(mobile, "package-lock.json"), JSON.stringify({ packages }));
}

function workspace({ plugins = {} } = {}) {
  const w = mobileWorkspace({ major: 8 });
  const git = (...args) => spawnSync("git", args, { cwd: w.root, encoding: "utf8" });
  const { dependencies, devDependencies } = packagesFor(8);
  put(
    join(w.mobile, "package.json"),
    JSON.stringify({ dependencies: { ...dependencies, ...plugins }, devDependencies }),
  );
  npmInstall(w.mobile);
  put(join(w.mobile, ".gitignore"), "node_modules/\nwww/\n");
  put(join(w.mobile, GRADLE), "// app\r\n");
  put(join(w.mobile, "android/settings.gradle"), "include ':app'\r\n");
  put(join(w.home, "builds/.gitignore"), "*\n");
  git("init", "-q");
  git("add", ".");
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  assert.equal(git(...who, "commit", "-qm", "x").status, 0);
  return { ...w, git };
}

const steps = (log, over = {}) => ({
  ...UPGRADE_STEPS,
  install: ({ mobile }) => {
    log.push("install");
    npmInstall(mobile);
  },
  migrate: ({ mobile }) => {
    log.push("migrate");
    assert.equal(json(join(mobile, "node_modules/@capacitor/cli/package.json")).version, "9.2.0");
    assert.ok(existsSync(join(mobile, "www/index.html")), "its sync needs a page");
    for (const f of [GRADLE, "android/settings.gradle"])
      assert.ok(!readFileSync(join(mobile, f), "utf8").includes("\r"), "it matches \\n only");
    const file = join(mobile, "package.json");
    const p = json(file);
    for (const n of Object.keys(p.dependencies))
      if (n.startsWith("@capacitor/")) p.dependencies[n] = "^9.0.0";
    writeFileSync(file, JSON.stringify(p));
    npmInstall(mobile);
    put(
      join(mobile, "android/gradle/wrapper/gradle-wrapper.properties"),
      "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.8.2-all.zip\n",
    );
    put(join(mobile, "android/build.gradle"), "classpath 'com.android.tools.build:gradle:9.4.1'\n");
  },
  build: () => {
    log.push("build");
    return { folder: "x", file: "x.apk", verdict: { status: "pass" } };
  },
  ...over,
});

const upgrade = (w, over, more = {}) => {
  const log = [];
  const said = [];
  const say = (m) => said.push(m);
  const run = () =>
    upgradeMobile({
      root: w.root,
      id: "my-game",
      to: "9",
      env: {},
      node: "24.1.0",
      machine: () => {},
      steps: steps(log, over),
      say,
      warn: say,
      ...more,
    });
  return { run, log, said };
};

test("the upgrade ends with the table's exact versions, the signing rules and a checked build", () => {
  const w = workspace({ plugins: { "@capacitor/haptics": "8.0.3" } });
  const u = upgrade(w);
  const r = u.run();
  assert.equal(r.verdict.status, "pass");
  assert.deepEqual(u.log, ["install", "migrate", "install", "build"]);
  const p = json(join(w.mobile, "package.json"));
  assert.deepEqual(p.devDependencies, packagesFor(9).devDependencies);
  assert.deepEqual(p.dependencies, {
    ...packagesFor(9).dependencies,
    "@capacitor/haptics": "9.0.0", // what was installed, without a ^
  });
  assert.equal(resolveMajor(w.mobile).version, MAJORS[9].version);
  assert.equal(json(join(w.home, "release.json")).mobile.capacitor, 9);
  assert.match(readFileSync(join(w.mobile, GRADLE), "utf8"), /apply from: 'playdreams\.gradle'/);
  assert.match(u.said.join("\n"), /Android 7.*no more updates/);
  assert.match(u.said.join("\n"), /commit/);
  assert.equal(w.git("log", "--oneline").stdout.trim().split("\n").length, 1, "it never commits");
});

test("it starts only when git can bring everything back", () => {
  const dirty = workspace();
  writeFileSync(join(dirty.mobile, GRADLE), "// my change\n");
  const fresh = workspace();
  put(join(fresh.mobile, "android/new.txt"));
  const none = workspace();
  rmSync(join(none.root, ".git"), { recursive: true, force: true });
  const ignored = workspace();
  put(join(ignored.root, ".git/info/exclude"), "release/\n");
  ignored.git("rm", "-r", "-q", "--cached", "release");
  ignored.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "y");
  for (const [w, say] of [
    [dirty, /not committed/],
    [fresh, /not committed/],
    [none, /git/],
    [ignored, /not in git/],
  ]) {
    const u = upgrade(w);
    assert.throws(u.run, say);
    assert.deepEqual(u.log, []);
  }
});

test("a wrong Node, target or version is refused before anything changes", () => {
  const w = workspace();
  for (const [more, say] of [
    [{ node: "22.1.0" }, /Node 24/],
    [{ to: "10" }, /--to 9/],
    [{ to: undefined }, /--to 9/],
  ]) {
    const u = upgrade(w, {}, more);
    assert.throws(u.run, say);
    assert.deepEqual(u.log, []);
  }
  assert.equal(w.git("status", "--porcelain").stdout, "");
  const nine = mobileWorkspace({ major: 9 });
  const u = upgrade(nine);
  assert.equal(u.run().already, true);
  assert.deepEqual(u.log, []);
});

test("it stops at the first failure, keeps the change to look at, and says how to go back", () => {
  const boom = () => {
    throw new Error("npm says no");
  };
  const silent = ({ mobile }) => npmInstall(mobile); // "succeeds", but leaves Gradle as it was
  for (const [over, say] of [
    [{ migrate: boom }, /npm says no/],
    [{ migrate: silent }, /Gradle/],
    [{ build: () => ({ verdict: { status: "fail", reason: "a check failed" } }) }, null],
  ]) {
    const w = workspace();
    const u = upgrade(w, over);
    if (say) assert.throws(u.run, say);
    else assert.equal(u.run().verdict.status, "fail");
    const text = u.said.join("\n");
    assert.match(text, /git restore .*release\/my-game/);
    assert.match(text, /npm ci/);
    assert.notEqual(w.git("status", "--porcelain").stdout, "", "nothing is undone by itself");
    assert.ok(!existsSync(join(w.home, "builds/.android-lock")), "the lock is let go");
  }
});

test("the migration leaves no Gradle daemon behind, and keeps the user's own options", (t) => {
  const before = process.env.GRADLE_OPTS;
  t.after(() => {
    if (before === undefined) delete process.env.GRADLE_OPTS;
    else process.env.GRADLE_OPTS = before;
  });
  process.env.GRADLE_OPTS = "-Dorg.gradle.workers.max=4";
  const { GRADLE_OPTS } = migrationEnv(process.env);
  assert.equal(GRADLE_OPTS, "-Dorg.gradle.workers.max=4 -Dorg.gradle.daemon=false");
});
