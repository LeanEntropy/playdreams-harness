// The release command's order, warnings and refusals, with stand-ins for Gradle.
// Real builds are in mobile-release-real.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { ledgerPath } from "../publish-ledger.mjs";
import { sha256File } from "../release-verify-core.mjs";
import { elf64, KB4 } from "./elf-testkit.mjs";
import { fakeSteps, mobileWorkspace, put } from "./mobile-build-testkit.mjs";
import { buildRelease } from "./mobile-release-build.mjs";
import { zip } from "./zip-testkit.mjs";

const MIN = 30_000_000;
const PASSWORD = ["throw", "away", "pass"].join("-");
const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";
const env = {
  [`${KEY}_PATH`]: "/keys/up.jks",
  [`${KEY}_USER`]: "up",
  [`${KEY}_PASSWORD`]: PASSWORD,
};

function release({ change = {}, minute = MIN, ...workspace } = {}) {
  const w = mobileWorkspace(workspace);
  put(join(w.mobile, "android/app/build.gradle"), "android {}\n");
  const log = [];
  const calls = {};
  const steps = {
    ...fakeSteps("game", log),
    key: () => log.push("key"),
    bundletool: async () => log.push("bundletool"),
    gradle(o) {
      log.push(`gradle ${o.vars.PLAYDREAMS_VERSION_CODE}`);
      calls.gradle = o;
      put(o.log, "log");
      put(o.to, `aab ${o.vars.PLAYDREAMS_VERSION_CODE}`);
    },
    async verify(o) {
      log.push(`verify ${o.code}`);
      calls.verify = { ...o, sha: sha256File(o.file) };
      return { status: "pass", rows: [{ id: "x", status: "pass", text: "fine" }] };
    },
    async gates(file, project, o) {
      log.push(`gates ${o.track}`);
      calls.gates = { file, project, ...o, sha: sha256File(file) };
      return { pass: true };
    },
    ...change,
  };
  const go = (o = {}) =>
    buildRelease({
      root: w.root,
      id: "my-game",
      dir: "release",
      env,
      steps,
      machine() {},
      now: () => minute * 60_000,
      ...o,
    });
  const mobileConfig = () => JSON.parse(readFileSync(join(w.home, "release.json"), "utf8")).mobile;
  const builds = () =>
    existsSync(join(w.home, "builds"))
      ? readdirSync(join(w.home, "builds")).filter((n) => n !== ".gitignore")
      : [];
  return { ...w, go, log, calls, steps, mobileConfig, builds };
}

test("one command makes a signed AAB, and the checks see the very file that is kept", async () => {
  const r = release();
  const out = await r.go();
  assert.equal(out.verdict.status, "pass");
  assert.equal(basename(out.folder), `android-${MIN}`);
  assert.deepEqual(r.log, [
    "key",
    "bundletool",
    "site ./",
    "sync",
    `gradle ${MIN}`,
    `verify ${MIN}`,
    "gates internal",
  ]);
  const sha = sha256File(out.file);
  assert.deepEqual([r.calls.verify.sha, r.calls.gates.sha], [sha, sha]);
  assert.equal(r.calls.gates.artifactPath, out.file, "the record names the place it is kept at");
  const kept = JSON.parse(readFileSync(join(out.folder, "verdict.json"), "utf8"));
  assert.deepEqual([kept.sha256, kept.versionCode, kept.variant], [sha, MIN, "release"]);
  assert.deepEqual(readdirSync(out.folder).sort(), [basename(out.file), "verdict.json"].sort());
});

test("the key reaches Gradle by name and in its environment, and is written nowhere", async () => {
  const r = release();
  await r.go();
  const { vars, keep } = r.calls.gradle;
  assert.deepEqual(keep, [`${KEY}_PATH`, `${KEY}_USER`, `${KEY}_PASSWORD`]);
  assert.equal(vars[`${KEY}_PASSWORD`], PASSWORD);
  const { vars: _v, scrub: _s, env: _e, ...rest } = r.calls.gradle;
  assert.ok(!JSON.stringify(rest).includes(PASSWORD));
  for (const f of readdirSync(r.root, { recursive: true, withFileTypes: true }))
    if (f.isFile()) assert.ok(!readFileSync(join(f.parentPath, f.name)).includes(PASSWORD), f.name);
});

test("only the first release says what its number commits to, and nothing waits for an answer", async () => {
  const r = release();
  const said = [];
  const say = (m) => said.push(m);
  await r.go({ say });
  assert.equal(r.mobileConfig().versionCodeLast, MIN);
  await r.go({ say });
  assert.equal(said.filter((l) => /^first release of com\.studio\.mygame/.test(l)).length, 1);
});

test("codes rise across two builds, a failure and a fresh clone", async () => {
  const r = release();
  const codes = [(await r.go()).code, (await r.go()).code];
  const { gradle } = r.steps;
  r.steps.gradle = () => assert.fail("no disk");
  await assert.rejects(r.go(), /no disk/);
  r.steps.gradle = gradle;
  codes.push((await r.go()).code);
  // A fresh clone has release.json and no builds.
  rmSync(join(r.home, "builds"), { recursive: true });
  codes.push((await r.go({ now: () => (MIN + 10) * 60_000 })).code);
  assert.deepEqual(codes, [MIN, MIN + 1, MIN + 2, MIN + 10]);
  // Even one whose clock is wrong stays above the newest release, with every other record lost.
  rmSync(join(r.home, "builds"), { recursive: true });
  assert.equal((await r.go({ now: () => 1000 })).code, MIN + 11);
});

test("a clock behind the publish ledger gives a number above it, with a warning", async () => {
  const r = release();
  const row = { kind: "publish", artifact: { versionCode: MIN + 100 } };
  mkdirSync(dirname(ledgerPath(r.root)), { recursive: true });
  writeFileSync(ledgerPath(r.root), `${JSON.stringify(row)}\n`);
  const said = [];
  assert.equal((await r.go({ warn: (m) => said.push(m) })).code, MIN + 101);
  assert.match(said.join(), /ahead of this computer's clock/);
  assert.equal((await r.go({ lastVersionCode: String(MIN + 200) })).code, MIN + 201);
  assert.equal(r.mobileConfig().versionCodeOffset, 201);
});

test("--last-version-code raises the offset and never lowers it", async () => {
  const r = release();
  assert.equal((await r.go({ lastVersionCode: "50000000" })).code, 50_000_001);
  assert.equal((await r.go({ lastVersionCode: "7" })).code, 50_000_002);
  assert.equal(r.mobileConfig().versionCodeOffset, 20_000_001);
  await assert.rejects(r.go({ lastVersionCode: "x" }), /--last-version-code must be/);
});

test("a release with findings is kept, with the most important first; a failed build is not", async () => {
  const bad = { id: "x", status: "fail", text: "debugging is on" };
  const unsure = { id: "s", status: "unverifiable", text: "signature unread" };
  const change = {
    verify: async () => ({ status: "fail", rows: [unsure, bad] }),
    gates: async () => ({ pass: false, reason: "r", findings: [{ rank: 1, text: "no billing" }] }),
  };
  const r = release({ change });
  const said = [];
  const out = await r.go({ warn: (m) => said.push(m) });
  const want = ["debugging is on", "no billing", "signature unread"];
  assert.deepEqual([out.verdict.status, out.findings], ["pass", want]);
  assert.deepEqual(said.slice(-3), want);
  assert.match(out.verdict.detail, /with 3 warning\(s\)/);
  const kept = JSON.parse(readFileSync(join(out.folder, "verdict.json"), "utf8"));
  assert.deepEqual(kept.findings, want);

  const broken = release({ change: { gradle: () => assert.fail("Gradle broke") } });
  await assert.rejects(broken.go(), /Gradle broke/);
  assert.deepEqual(broken.builds(), []);
  const page = readFileSync(join(broken.mobile, "www/index.html"), "utf8");
  assert.doesNotMatch(page, /<\/head>game/);
});

test("a library without 16 KB pages is a warning that goes with the release", async () => {
  const app = readFileSync(zip([{ name: "base/lib/arm64-v8a/libads.so", body: elf64(KB4) }]));
  const out = await release({ change: { gradle: (o) => put(o.to, app) } }).go();
  assert.deepEqual([out.verdict.status, existsSync(out.file)], ["pass", true]);
  assert.match(out.findings.join(), /^1 native .*base\/lib\/arm64-v8a\/libads\.so/);
});

test("a missing key stops before anything is changed; an unknown Capacitor does not", async () => {
  const r = release();
  r.steps.key = () => assert.fail("no key");
  await assert.rejects(r.go(), /no key/);
  assert.deepEqual(r.builds(), []);
  assert.equal(existsSync(join(r.mobile, "android/app/playdreams.gradle")), false);
  const said = [];
  const out = await release({ version: "10.0.0" }).go({ warn: (m) => said.push(m) });
  assert.equal(out.verdict.status, "pass");
  assert.match(said.join(), /10\.0\.0 has not been tested/);
});

test("only the newest three releases are kept, and debug builds are left alone", async () => {
  const r = release();
  put(join(r.home, "builds/debug-20260101T000000000Z/x"));
  for (let n = 0; n < 4; n++) await r.go();
  assert.deepEqual(r.builds().sort(), [
    `android-${MIN + 1}`,
    `android-${MIN + 2}`,
    `android-${MIN + 3}`,
    "debug-20260101T000000000Z",
  ]);
});
