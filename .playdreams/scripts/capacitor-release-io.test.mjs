// The Capacitor branch of the release gates: what is recorded, and that a JS game's AAB is no longer
// refused for having no project.godot. The rules themselves are tested in lib/release-app.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import {
  capacitorHome,
  gradeCapacitorAab,
  isCapacitorProject,
  runCapacitorCli,
} from "./capacitor-release-io.mjs";
import { runReleaseGates } from "./export-release-gates.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { mobileWorkspace, standInJdk } from "./lib/mobile-build-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { latestRecordFor, readRecords, sha256File } from "./release-verify-core.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const PAGE = "<!doctype html><head></head>";
const XML = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.studio.mygame" android:versionCode="30000000" android:versionName="1.0.0">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:appCategory="0"><activity android:name=".MainActivity" android:exported="true">
    <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
  </activity></application></manifest>`;

function build({ entries = {}, xml = XML, kept } = {}) {
  const w = mobileWorkspace();
  const body = {
    "base/assets/public/index.html": PAGE,
    "base/assets/capacitor.config.json": "{}",
    "base/dex/classes.dex": "dex",
    ...entries,
  };
  const aab = zip(
    Object.entries(body).map(([name, b]) => ({ name, body: b })),
    "g.aab",
  );
  const files = [{ path: "index.html", sha256: sha256(PAGE) }];
  const verdict = { sha256: sha256File(aab), versionCode: 30000000, files, ...kept };
  writeFileSync(join(dirname(aab), "verdict.json"), JSON.stringify(verdict));
  return {
    ...w,
    aab,
    grade: () => gradeCapacitorAab(aab, w.mobile, { dump: async () => ({ ok: true, xml }) }),
  };
}

test("a JS game's mobile folder is recognised, and nothing else is", () => {
  const { root, mobile } = mobileWorkspace();
  assert.equal(isCapacitorProject(mobile), true);
  const { id, dir, root: found } = capacitorHome(mobile);
  assert.deepEqual([id, dir, found], ["my-game", "release", root]);
  for (const dir of [null, root, makeTempDir("nocap-")])
    assert.equal(isCapacitorProject(dir), false);
});

test("the manifest gate compares with the project, and does not ask a game for native code", async () => {
  const { manifest } = await build().grade();
  assert.equal(manifest.status, "pass", JSON.stringify(manifest.rows));
  assert.deepEqual([manifest.packageName, manifest.versionCode], ["com.studio.mygame", 30000000]);
  assert.ok(manifest.projectChecked > 0);
  const arm32 = await build({ entries: { "base/lib/armeabi-v7a/libx.so": "x" } }).grade();
  assert.equal(arm32.manifest.status, "fail");
  const wrong = await build({ kept: { versionCode: 5 } }).grade();
  assert.equal(wrong.manifest.status, "fail");
  const billing = await build({ entries: { "base/dex/classes.dex": "com/android/billingclient" } });
  assert.equal((await billing.grade()).manifest.status, "fail", "needs the BILLING permission");
});

test("a key inside the app is recorded by name, for the upload to ask about", async () => {
  const body = `k="sk_${"live"}_${"aB3dE5gH7jK9mN1pQ4sT6vW8"}"`;
  const { audit } = await build({ entries: { "base/assets/public/a.js": body } }).grade();
  const found = { file: "base/assets/public/a.js", name: "a Stripe secret key" };
  assert.deepEqual(audit.secretsInApp, [found]);
  assert.deepEqual((await build().grade()).audit.secretsInApp, []);
});

test("a verdict.json about another file is not believed", async () => {
  const { audit } = await build({ kept: { sha256: "sha256:other" } }).grade();
  assert.equal(audit.projectChecked, 0);
  assert.match(audit.rows.find((r) => r.id === "game-files").text, /not compared/);
});

const row = (status) => ({ id: "x", status, text: "t" });
const graded = (status, more) => ({
  status,
  ok: status === "pass",
  rows: [row(status)],
  checked: 1,
  projectChecked: 1,
  ...more,
});

test("the release gates record a JS game's verdicts under its own engine", async () => {
  const w = build();
  const root = makeTempDir("gates-");
  const go = (manifest, audit) =>
    runReleaseGates(w.aab, w.mobile, {
      track: "internal",
      log() {},
      artifactPath: "/kept/g.aab",
      recordOpts: { root },
      capacitorGradeFn: async () => ({ manifest, audit }),
      // Art without a known origin: a warning on the internal track.
      placeholderFn: () => ({ ok: true, reason: "warned", items: [], binding: "artifact" }),
    });
  const good = graded("pass", {
    manifestDigest: "sha256:1",
    packageName: "com.a.b",
    versionCode: 3,
  });
  assert.equal((await go(good, graded("pass"))).pass, true);
  const kept = latestRecordFor(readRecords(root), sha256File(w.aab));
  assert.deepEqual(
    [kept.engine, kept.artifactPath, kept.versionCode, kept.manifestGate.ok, kept.packageAudit.ok],
    ["capacitor", "/kept/g.aab", 3, true, true],
  );
  assert.match((await go(graded("fail"), graded("pass"))).reason, /manifest gate FAILED/);
  assert.match((await go(good, graded("unverifiable"))).reason, /package audit FAILED/);
});

test("the two gate commands give pass, fail and unverifiable, and record only real answers", async () => {
  const { aab, mobile, root } = build();
  const run = (status) =>
    runCapacitorCli(
      "audit",
      { aab, project: mobile },
      { log() {}, grade: async () => ({ audit: graded(status) }) },
    );
  assert.equal(await run("unverifiable"), 2);
  assert.deepEqual(readRecords(root), []);
  assert.equal(await run("fail"), 1);
  assert.equal(await run("pass"), 0);
  assert.equal(latestRecordFor(readRecords(root), sha256File(aab)).packageAudit.ok, true);
  for (const script of ["audit-package.mjs", "verify-manifest.mjs"]) {
    const args = [
      join(HARNESS_ROOT, ".playdreams/scripts", script),
      aab,
      "--project",
      mobile,
      "--no-record",
    ];
    const r = spawnSync(process.execPath, args, {
      encoding: "utf8",
      // A file that exists: without one the real jar is downloaded, into this checkout.
      env: { ...process.env, BUNDLETOOL_JAR: aab, JAVA_HOME: standInJdk() },
    });
    assert.doesNotMatch(r.stdout + r.stderr, /project\.godot/, script);
    assert.match(r.stdout, /manifest gate:|not signed/, basename(script));
  }
});
