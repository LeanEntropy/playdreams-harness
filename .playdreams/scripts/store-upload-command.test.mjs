// The whole `store-deploy.mjs upload` command, for a new build and for a promotion, up to the point
// where fastlane would call Google Play. fastlane, ruby and bundler are small fakes that write down what
// they were asked. No store, no network and no signing key; the service account file holds nothing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "./lib/env-child.mjs";
import { recordPrompt } from "./lib/owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./lib/release-approval.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { readLedger } from "./publish-ledger.mjs";
import {
  readRecords,
  recordHumanAck,
  recordLaunchSmoke,
  recordManifestGate,
  recordPackageAudit,
  sha256File,
} from "./release-verify-record.mjs";
import { appendMerged } from "./release-verify-writer.mjs";
import { fastfileContent, supplyfileContent } from "./store-deploy.mjs";

const SCRIPT = join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs");
const PACKAGE = "com.studio.mygame";

const put = (file, body) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
};
/** Only the head of a PNG: the checklist reads its size and its colour type. */
function png(width, height, alpha) {
  const b = Buffer.alloc(33);
  b.write("89504e470d0a1a0a0000000d49484452", "hex");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8;
  b[25] = alpha ? 6 : 2;
  return b;
}
/**
 * Writes down what it was asked, and the hash of the app it would send. A file `swap.json` beside the
 * log makes it replace the app in the project first, as a build does that ends in the meantime.
 */
function fakeTool(bin, name, log) {
  const js = put(
    join(bin, `${name}.js`),
    `const fs = require("fs"), a = process.argv.slice(2), log = ${JSON.stringify(log)};
const swap = log + ".swap";
if (a[0] !== "--version" && fs.existsSync(swap)) fs.writeFileSync(fs.readFileSync(swap, "utf8"), "a build nobody checked");
const at = Math.max(a.indexOf("--aab"), a.indexOf("--ipa"));
const sent = at < 0 ? null : fs.readFileSync(a[at + 1], "utf8");
const inside = (dir) => (dir && fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : []);
const texts = a.includes("--metadata_path") ? inside(a[a.indexOf("--metadata_path") + 1]).map((e) => fs.readFileSync(e.parentPath + "/" + e.name, "utf8")).sort() : [];
const info = at < 0 ? null : require("path").join(a[at + 1], "../AppStoreInfo.plist");
const around = { info: info && fs.existsSync(info) ? fs.readFileSync(info, "utf8") : null, env: process.env, folder: inside(".").map((e) => e.name), texts };
fs.appendFileSync(log, JSON.stringify([${JSON.stringify(name)}, ...a, "SENT", sent, around]) + "\\n");
if (a.includes("--ipa") && process.platform === "win32") {
  // As fastlane 2.237.0 does: the key goes into the home folder, which is then deleted as a whole.
  const keys = process.env.HOME + "/.appstoreconnect/private_keys";
  fs.mkdirSync(keys, { recursive: true });
  fs.writeFileSync(keys + "/AuthKey_k.p8", "x");
  if (!fs.existsSync(log + ".fail")) fs.rmSync(keys, { recursive: true });
}
console.log("1.0");
if (fs.existsSync(log + ".fail") && a[0] !== "--version") process.exit(1);`,
  );
  if (process.platform === "win32")
    return put(join(bin, `${name}.cmd`), `@"${process.execPath}" "${js}" %*\r\n`);
  const sh = put(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
}

const GATE = { checked: 3, projectChecked: 3, manifestDigest: "sha256:m" };
Object.assign(GATE, { packageName: PACKAGE, versionCode: 7 });
const WALK = { blankFrameCheck: "pass", framesWalked: ["boot", "menu"], deviceType: "physical" };

function project({ engine = "godot" } = {}) {
  const base = makeTempDir("upload-cli-");
  const root = join(base, "game");
  const listing = join(root, "fastlane/metadata/android/en-US");
  put(join(listing, "title.txt"), "My Game");
  put(join(listing, "short_description.txt"), "A short text");
  put(join(listing, "full_description.txt"), "A longer text");
  put(join(listing, "images/icon.png"), png(512, 512, true));
  put(join(listing, "images/featureGraphic.png"), png(1024, 500, false));
  for (const n of [1, 2])
    put(join(listing, `images/phoneScreenshots/${n}.png`), png(1080, 1920, false));

  const file = put(join(root, "game.aab"), "the app");
  const facts = { artifactHash: sha256File(file), artifactPath: file, ok: true };
  const shot = put(join(root, "shot.png"), "picture");
  const seen = { screenshotPath: shot, screenshotHash: sha256File(shot) };
  const id = { platform: "android", artifactKind: "aab" };
  recordManifestGate({ ...facts, ...GATE, ...id }, { root });
  recordLaunchSmoke({ ...facts, ...seen, ...WALK }, { root });
  recordPackageAudit({ ...facts, projectChecked: 2, checked: 9, missing: [] }, { root });
  recordHumanAck({ ...facts, ...seen, who: "tester", ts: "2026-12-01T00:00:00.000Z" }, { root });

  // recordManifestGate keeps no engine; the export writes it on the record itself.
  appendMerged(facts.artifactHash, { engine }, { root });

  const log = join(base, "calls.jsonl");
  for (const name of ["ruby", "bundle", "fastlane"]) fakeTool(join(base, "bin"), name, log);
  const env = spawnEnvForTests({
    PATH: `${join(base, "bin")}${delimiter}${process.env.PATH}`,
    GOOGLE_PLAY_PACKAGE_NAME: PACKAGE,
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: put(join(base, "account.json"), "{}"),
  });
  const upload = (...more) => {
    const args = [SCRIPT, "upload", "--store", "play", "--release", "update", "--project", root];
    const keepEnv = ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"];
    const opts = { cwd: root, env, keepEnv, encoding: "utf8" };
    const r = spawnSync(process.execPath, [...args, ...more], opts);
    // The answer is the last JSON object; the fake fastlane prints a line of its own before it.
    return { code: r.status, ...JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) };
  };
  const calls = () =>
    (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])
      .map((l) => JSON.parse(l))
      .filter(([name, first]) => name === "fastlane" && first !== "--version");
  const approve = (id) => {
    const phrase = { hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(id) };
    recordPrompt(root, phrase);
    assert.equal(mintApproval(root, phrase).ok, true);
  };
  const tmp = join(root, ".playdreams/var/tmp");
  const copies = () =>
    (existsSync(tmp) ? readdirSync(tmp) : []).filter((n) => n.startsWith("pd-release-"));
  return { root, file, log, env, upload, calls, approve, copies };
}

const after = (call, flag) => call[call.indexOf(flag) + 1];

for (const [name, args, told, check] of [
  [
    "a new build",
    (p) => ["--track", "internal", "--artifact", p.file],
    (answer) => assert.equal(answer.notice, undefined),
    (call, p) => {
      assert.notEqual(after(call, "--aab"), p.file, "fastlane gets the private copy");
      assert.equal(after(call, "SENT"), "the app");
    },
  ],
  [
    "a promotion",
    () => ["--track", "alpha", "--version-code", "7"],
    (answer, p) => {
      assert.match(answer.notice, /no upload of version code 7 is recorded/i);
      assert.ok(answer.notice.includes(p.file), "names the file that was checked");
    },
    (call) => {
      assert.equal(after(call, "--track_promote_to"), "alpha");
      assert.equal(after(call, "--version_code"), "7");
      assert.ok(!call.includes("--aab"));
    },
  ],
])
  for (const engine of ["godot", "unity"])
    test(`${engine}, ${name}: refused without the typed approval, sent once with it`, () => {
      const p = project({ engine });
      assert.equal(readRecords(p.root).at(-1).engine, engine);
      const asked = p.upload(...args(p));
      assert.equal(asked.status, "approval_required", JSON.stringify(asked));
      assert.equal(asked.code, 1);
      assert.deepEqual(p.calls(), [], "nothing was sent");
      told(asked, p);
      told(p.upload(...args(p), "--dry-run"), p);

      p.approve(asked.manifestId);
      const sent = p.upload(...args(p));
      assert.equal(sent.status, "uploaded", JSON.stringify(sent));
      assert.equal(sent.code, 0);
      assert.equal(p.calls().length, 1);
      check(p.calls()[0], p);
      told(sent, p);
      assert.deepEqual(p.copies(), [], "the copy is gone");

      assert.notEqual(p.upload(...args(p)).status, "uploaded", "the approval is spent");
      assert.equal(p.calls().length, 1);
    });

const NEW = (p) => ["--track", "internal", "--artifact", p.file];

test("a file that is swapped while fastlane runs: the approved one is sent and recorded", () => {
  const p = project();
  p.approve(p.upload(...NEW(p)).manifestId);
  writeFileSync(`${p.log}.swap`, p.file);
  const approved = sha256File(p.file);
  assert.equal(p.upload(...NEW(p)).status, "uploaded");
  assert.equal(readFileSync(p.file, "utf8"), "a build nobody checked", "it was swapped");
  assert.equal(after(p.calls()[0], "SENT"), "the app");
  const row = readLedger(p.root).findLast((r) => r.kind === "publish");
  assert.equal(row.artifact.sha256, approved);
  assert.equal(row.artifact.path, p.file, "the ledger names the project's file, not the copy");
  assert.ok(!row.command.includes("pd-release-"));
  assert.deepEqual(p.copies(), []);
});

test("the copy is deleted after a failed upload too", () => {
  const p = project();
  p.approve(p.upload(...NEW(p)).manifestId);
  writeFileSync(`${p.log}.fail`, "");
  assert.equal(p.upload(...NEW(p)).status, "fastlane_error");
  assert.equal(p.calls().length, 1);
  assert.deepEqual(p.copies(), []);
});

test("an upload says why a build is refused, not only that the checklist is not ready", () => {
  const p = project();
  const other = put(join(p.root, "other.aab"), "no check saw this");
  const r = p.upload("--track", "internal", "--artifact", other);
  assert.equal(r.status, "unverified");
  assert.match(r.reason, /Tier 0 manifest gate not satisfied/);
  appendMerged(sha256File(p.file), { engine: "capacitor" }, { root: p.root });
  for (const args of [NEW(p), ["--track", "alpha", "--version-code", "7"]]) {
    const js = p.upload(...args);
    assert.equal(js.status, "js_game");
    assert.match(js.reason, /does not upload JS games/);
  }
  assert.deepEqual(p.calls(), []);
});

test("a folder at the recorded path is named, by a promotion and by an upload", () => {
  const p = project();
  rmSync(p.file);
  mkdirSync(p.file);
  const r = p.upload("--track", "alpha", "--version-code", "7");
  assert.equal(r.status, "artifact_replaced");
  assert.match(r.reason, /is a folder now/);
  const u = p.upload(...NEW(p));
  assert.equal(u.status, "artifact_missing", JSON.stringify(u));
  assert.match(u.reason, /folder/);
});

/** The same command for the App Store, with settings of the test's own. */
function appStore(p, more = {}) {
  const env = { ...p.env, APPLE_ASC_KEY_ID: "k", APPLE_ASC_ISSUER_ID: "i", ...more };
  env.APPLE_ASC_KEY_P8 = put(join(dirname(p.root), "none.p8"), "");
  env.APPLE_APP_BUNDLE_ID = PACKAGE;
  return (store, ...args) => {
    const keepEnv = Object.keys(env).filter((k) => /^(APPLE_|GOOGLE_)/.test(k));
    const all = [SCRIPT, "upload", "--store", store, "--project", p.root, ...args];
    const r = spawnSync(process.execPath, all, { cwd: p.root, env, keepEnv, encoding: "utf8" });
    return JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  };
}

test("options that would send something else than the approval names stop before any check", () => {
  const p = project();
  const run = appStore(p);
  const ipa = put(join(p.root, "game.ipa"), "an iPhone app");
  const beta = ["--testflight", "--artifact", ipa];
  assert.equal(run("apple", ...beta, "--submit").status, "testflight_conflict");
  assert.equal(run("apple", ...beta, "--publish-metadata").status, "testflight_conflict");
  assert.equal(run("apple", "--testflight").status, "testflight_file_required");
  assert.equal(run("apple", "--submit").status, "build_number_required");
  assert.equal(run("play", ...NEW(p), "--rollout", "ten").status, "bad_rollout");
  assert.equal(run("play", ...NEW(p), "--lane", "x").status, "bad_option");
  assert.deepEqual(p.calls(), []);
});

// What fastlane receives, complete, against what the person approved.
const SKIPS = ["metadata", "images", "screenshots", "changelogs"];
const skips = (v) => SKIPS.flatMap((s) => [`--skip_upload_${s}`, v]);
const DELIVER = ["deliver", "--app_identifier", PACKAGE, "--force", "true"];
DELIVER.push("--precheck_include_in_app_purchases", "false");
const NO_TEXTS = ["--skip_metadata", "true", "--skip_screenshots", "true"];
NO_TEXTS.push("--overwrite_screenshots", "false");
const NO_APP = ["--skip_binary_upload", "true"];

for (const [route, store, args, fields, expected] of [
  [
    "Play upload",
    "play",
    (p) => ["--track", "internal", "--artifact", p.file, "--rollout", "0.5"],
    { operation: "binary", track: "internal", versionCode: "7", rollout: "0.5" },
    (p, call) => [
      ...["supply", "--package_name", PACKAGE, "--track", "internal"],
      ...["--aab", after(call, "--aab"), "--skip_upload_apk", "true"],
      ...["--release_status", "completed", "--rollout", "0.5"],
      ...[...skips("true"), "--json_key", p.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON],
    ],
  ],
  [
    "Play promotion",
    "play",
    () => ["--track", "alpha", "--version-code", "7", "--from-track", "beta"],
    { operation: "promote", track: "alpha", fromTrack: "beta", versionCode: "7", rollout: null },
    (p) => [
      ...["supply", "--package_name", PACKAGE, "--track", "beta", "--track_promote_to", "alpha"],
      ...["--track_promote_release_status", "completed", "--version_code", "7"],
      ...["--skip_upload_apk", "true", "--skip_upload_aab", "true", "--rollout", "1"],
      ...skips("true"),
      ...["--json_key", p.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON],
    ],
  ],
  [
    "listing texts, Play",
    "play",
    () => ["--track", "internal", "--version-code", "7", "--release-notes-only"],
    { operation: "notes", track: "internal", versionCode: "7", rollout: null },
    (p, call) => [
      ...["supply", "--package_name", PACKAGE, "--track", "internal", "--version_code", "7"],
      ...["--skip_upload_apk", "true", "--skip_upload_aab", "true"],
      ...skips("true").with(-1, "false"),
      ...["--json_key", p.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON],
      ...["--metadata_path", after(call, "--metadata_path")],
    ],
  ],
  [
    "listing texts, App Store",
    "apple",
    () => ["--publish-metadata", "--app-version", "2.0", "--skip-screenshots"],
    { operation: "listing", track: "app-store", appVersion: "2.0", screenshots: "skip" },
    (_p, call) => [
      ...[...DELIVER, "--skip_metadata", "false", "--skip_screenshots", "true"],
      ...["--overwrite_screenshots", "false", "--metadata_path", after(call, "--metadata_path")],
      ...["--screenshots_path", after(call, "--screenshots_path"), ...NO_APP],
      ...["--app_version", "2.0", "--submit_for_review", "false"],
    ],
  ],
  [
    "TestFlight",
    "apple",
    (p) => ["--testflight", "--artifact", p.ipa],
    { operation: "testflight", track: "testflight" },
    (_p, call) => [
      ...[...DELIVER, ...NO_TEXTS, "--skip_app_version_update", "true"],
      ...["--ipa", after(call, "--ipa"), "--submit_for_review", "false"],
    ],
  ],
  [
    "App Store",
    "apple",
    () => ["--submit", "--version-code", "9007199254740993"],
    { operation: "listing+submit", track: "app-store", versionCode: "9007199254740993" },
    () => [
      ...[...DELIVER, ...NO_TEXTS, ...NO_APP, "--submit_for_review", "true"],
      ...["--build_number", "9007199254740993"],
    ],
  ],
])
  test(`${route}: fastlane gets exactly what was approved, and nothing beside it`, () => {
    const p = project();
    p.ipa = put(join(p.root, "game.ipa"), "an iPhone app");
    const seen = { artifactHash: sha256File(p.ipa), artifactPath: p.ipa, ok: true };
    const shot = { screenshotPath: p.file, screenshotHash: sha256File(p.file) };
    recordManifestGate({ ...seen, ...GATE, artifactKind: "ipa", platform: "ios" }, p);
    recordLaunchSmoke({ ...seen, ...shot, ...WALK }, p);
    recordPackageAudit({ ...seen, projectChecked: 2, checked: 9, missing: [] }, p);
    // The listing lies in another folder than the one fastlane runs in.
    const texts = join(dirname(p.root), "texts");
    cpSync(join(p.root, "fastlane"), join(texts, "fastlane"), { recursive: true });
    put(join(texts, "fastlane/metadata/android/en-US/changelogs/7.txt"), "New levels");
    put(join(texts, "fastlane/metadata/en-US/description.txt"), "A longer text");
    // Settings of the project and of the environment, all of which would change the release.
    for (const f of ["Supplyfile", "Deliverfile", "Appfile", ".env"])
      put(join(p.root, "fastlane", f), "changed");
    const poison = { SUPPLY_TRACK: "production", deliver_phased_release: "true" };
    Object.assign(poison, { FASTLANE_USER: "other@example.com", SPACESHIP_PROXY: "http://x" });
    const run = appStore(p, { ...poison, PILOT_CHANGELOG: "x", RBENV_VERSION: "3" });
    const all = [...args(p), "--metadata-root", texts];
    const asked = run(store, ...all);
    assert.equal(asked.status, "approval_required", JSON.stringify(asked));
    const approved = JSON.parse(
      readFileSync(join(p.root, `.playdreams/var/release/manifests/${asked.manifestId}.json`)),
    ).fields;
    for (const [k, v] of Object.entries({ app: PACKAGE, store, ...fields }))
      assert.equal(approved[k], v, k);
    p.approve(asked.manifestId);
    assert.equal(run(store, ...all).status, "uploaded");
    const [name, ...call] = p.calls()[0];
    assert.equal(name, "fastlane");
    const [content, around] = call.slice(-2);
    assert.deepEqual(call, [...expected(p, call), "SENT", content, around], "the whole command");
    const sha = (data) => createHash("sha256").update(data).digest("hex");
    const hash = content === null ? null : sha(content);
    if (approved.operation !== "promote") assert.equal(approved.binarySha256, hash);
    const spec = store === "play" ? "fastlane/metadata/android" : "fastlane/metadata";
    const files = readdirSync(join(texts, spec), { recursive: true, withFileTypes: true });
    const approvedTexts = files.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    const read = (f) => readFileSync(f, "utf8");
    const sendsTexts = approved.bundleSha256 !== null;
    assert.deepEqual(around.texts, sendsTexts ? approvedTexts.map(read).sort() : []);
    if (sendsTexts) assert.ok(!after(call, "--metadata_path").startsWith(texts), "a copy");
    assert.deepEqual(around.folder, [], "it runs in a folder without any settings");

    const { APP_STORE_CONNECT_API_KEY: key, ...env } = around.env;
    const names = Object.keys(env).filter((k) =>
      /^(supply|deliver|pilot|fastlane|spaceship|apple|google|playdreams)/i.test(k),
    );
    assert.deepEqual(names, [], "no variable that fastlane would read as a setting");
    assert.equal(env.RBENV_VERSION, "3", "what Ruby needs is there");
    const { key_id, issuer_id } = JSON.parse(key ?? "{}");
    const account =
      store === "apple"
        ? `asc:${issuer_id}/${key_id}`
        : `play-sa:${sha(read(after(call, "--json_key"))).slice(0, 16)}`;
    assert.equal(approved.account, account);
    assert.match(asked.notice, /Not used by this command: .*SUPPLY_TRACK.*Supplyfile.*Deliverfile/);
    assert.deepEqual(p.copies(), []);
  });

test("a mistyped option or an odd track sends nothing", () => {
  const p = project();
  for (const [status, ...more] of [
    ["bad_option", "--rolout", "0.1"],
    ["bad_track", "--track", " production"],
  ]) {
    const r = p.upload("--artifact", p.file, ...more);
    assert.deepEqual([r.code, r.status], [1, status]);
  }
  assert.deepEqual(p.calls(), []);
});

test("after a hard kill, the copy stays while fastlane runs, then the next command deletes it", async () => {
  const p = project();
  const args = ["--track", "internal", "--artifact", p.file];
  const { manifestId } = p.upload(...args);
  p.approve(manifestId);
  const js = join(dirname(p.root), "bin/fastlane.js");
  const stop = join(dirname(p.root), "stop");
  const quick = readFileSync(js, "utf8");
  const wait = `if (a[0] !== "--version") setInterval(() => fs.existsSync(${JSON.stringify(stop)}) && process.exit(), 50);`;
  const ended = `process.on("exit", () => a[0] !== "--version" && fs.writeFileSync(${JSON.stringify(`${stop}ped`)}, ""));`;
  writeFileSync(js, `${quick}\n${wait}\n${ended}`);
  const until = async (what) => {
    for (let i = 0; !what(); i++) {
      assert.ok(i < 600, "it took too long");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const all = [SCRIPT, "upload", "--store", "play", "--project", p.root, ...args];
  const keepEnv = ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"];
  const run = spawn(process.execPath, all, { cwd: p.root, env: p.env, keepEnv, stdio: "ignore" });
  const reconcile = () => {
    const more = ["--manifest", manifestId, "--observed", "absent", "--project", p.root];
    const opts = { cwd: p.root, env: p.env, encoding: "utf8" };
    return JSON.parse(spawnSync(process.execPath, [SCRIPT, "reconcile", ...more], opts).stdout);
  };
  try {
    await until(() => p.calls().length);
    const gone = new Promise((r) => run.on("exit", r));
    run.kill("SIGKILL");
    await gone;
    const { status, copies } = reconcile();
    assert.equal(status, "reconciled");
    assert.match(copies[0], /^kept .*still in use/);
    assert.equal(p.copies().length, 1, "fastlane may still read it");
  } finally {
    writeFileSync(stop, "");
  }
  await until(() => existsSync(`${stop}ped`));
  // The shell around the fake fastlane ends a moment later.
  await until(() => reconcile().copies?.[0].startsWith("deleted ") || !p.copies().length);
  assert.deepEqual(p.copies(), []);
});

const WINDOWS = process.platform === "win32";
for (const failed of [false, true])
  test(`an iPhone app from here: the person's keys stay, ours goes${failed ? ", after a failure too" : ""}`, () => {
    const p = project();
    const ipa = put(join(p.root, "game.ipa"), "an iPhone app");
    const seen = { artifactHash: sha256File(ipa), artifactPath: ipa, ok: true };
    const shot = { screenshotPath: p.file, screenshotHash: sha256File(p.file) };
    recordManifestGate({ ...seen, ...GATE, artifactKind: "ipa", platform: "ios" }, p);
    recordLaunchSmoke({ ...seen, ...shot, ...WALK }, p);
    recordPackageAudit({ ...seen, projectChecked: 2, checked: 9, missing: [] }, p);
    const home = join(dirname(p.root), "home");
    const mine = put(join(home, ".appstoreconnect/private_keys/AuthKey_MINE.p8"), "mine");
    const itms = join(dirname(p.root), "itms");
    const more = { HOME: home, USERPROFILE: home, FASTLANE_ITUNES_TRANSPORTER_PATH: itms };
    more.JAVA_TOOL_OPTIONS = "-Dproxy=p";
    const run = appStore(p, more);
    const args = ["--testflight", "--artifact", ipa];
    const without = run("apple", ...args);
    assert.equal(without.status, "approval_required", "nothing is refused");
    if (process.platform !== "darwin") {
      assert.match(without.notice, /likely to fail: AppStoreInfo\.plist is not beside game\.ipa/);
      assert.match(without.notice, /Transporter was not found/);
      assert.doesNotMatch(without.notice, /WARNING/);
    }
    put(join(p.root, "AppStoreInfo.plist"), "about the app");
    const asked = run("apple", ...args);
    if (process.platform !== "darwin") {
      assert.notEqual(asked.manifestId, without.manifestId);
      assert.match(asked.manifest, /with AppStoreInfo\.plist [0-9a-f]{12}/);
    }
    p.approve(asked.manifestId);
    if (failed) writeFileSync(`${p.log}.fail`, "");
    assert.equal(run("apple", ...args).status, failed ? "fastlane_error" : "uploaded");
    const { info, env } = p.calls()[0].at(-1);
    if (process.platform !== "darwin") assert.equal(info, "about the app");
    assert.equal(env.FASTLANE_ITUNES_TRANSPORTER_PATH, itms);
    if (WINDOWS) {
      assert.match(env.HOME, /pd-release-.*\/home$/);
      assert.equal(env.USERPROFILE, env.HOME);
      assert.equal(env.JAVA_TOOL_OPTIONS, `-Dproxy=p "-Duser.home=${env.HOME}"`);
    } else assert.equal(env.HOME, home);
    assert.equal(readFileSync(mine, "utf8"), "mine");
    assert.deepEqual(readdirSync(dirname(mine)), ["AuthKey_MINE.p8"]);
    assert.deepEqual(p.copies(), []);
  });

// The generated Fastfile in real Ruby. `sh` really asks store-deploy.mjs; `supply` writes down the
// content it would send, after the project's file was swapped when the test wants that.
// By its full path: project() puts a stand-in named ruby on the PATH, for the version check of `upload`.
const RUBY = spawnSync("ruby", ["-e", "print RbConfig.ruby"], { encoding: "utf8" }).stdout;
const LANE = `
require "json"
require "open3"
module UI
  def self.important(m); puts m; end
  def self.user_error!(m); STDERR.puts m; exit 3; end
end
LANES = {}
def platform(_); yield; end
def desc(_); end
def lane(name, &b); LANES[name] = b; end
def sh(*a, log: true, error_callback: nil)
  before = Encoding.default_external
  Encoding.default_external = Encoding::UTF_8 # as fastlane's own sh does
  out, status = Open3.capture2(*a)
  Encoding.default_external = before
  error_callback.call(out) if error_callback && !status.success?
  File.write(ENV["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"], "[]") if ENV["SWAP_KEY"] && status.success?
  out
end
def supply(**o)
  File.write(ARGV[1], "a build nobody checked") if ENV["SWAP"]
  File.write(File.join(ROOT, "sent"), File.read(o[:aab]))
  File.write(File.join(ROOT, "options"), JSON.generate(o))
  raise "the store said no" if ENV["FAIL"]
end
eval(File.read(ARGV[0]), TOPLEVEL_BINDING, ARGV[0])
File.write(File.join(ROOT, "promote_to"), ENV["SUPPLY_TRACK_PROMOTE_TO"].to_s)
LANES[:deploy].call({ aab: ARGV[1], track: ARGV[2] })
`;
function lane(p, file, track = "internal", extra = {}) {
  const fastfile = put(
    join(p.root, "fastlane/Fastfile"),
    extra.fastfile ?? fastfileContent("play"),
  );
  put(
    join(p.root, ".playdreams/scripts/store-deploy.mjs"),
    `process.argv[1] = ${JSON.stringify(SCRIPT)};\nawait import(${JSON.stringify(pathToFileURL(SCRIPT).href)});\n`,
  );
  const script = put(join(p.root, "lane.rb"), LANE);
  // Linux without a UTF-8 locale, on every computer: Ruby then reads a file as US-ASCII.
  const env = { ...p.env, RUBYOPT: "-E US-ASCII", ...extra.env };
  const keepEnv = ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"];
  assert.ok(isAbsolute(RUBY), RUBY);
  const r = spawnSync(RUBY, [script, fastfile, file, track], {
    ...{ cwd: p.root, encoding: "utf8", env, keepEnv },
  });
  const sent = join(p.root, "sent");
  return { ...r, sent: existsSync(sent) ? readFileSync(sent, "utf8") : null };
}
test("a lane refuses a file that no check has seen, before it asks for an approval", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const p = project();
  const other = put(join(p.root, "other.aab"), "no check saw this");
  for (const track of ["internal", "production"]) {
    const r = lane(p, other, track);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stderr, /was refused \((unverified|placeholder_blocked)\).*BLOCKED/s);
    assert.equal(r.sent, null);
  }
  const prod = lane(p, p.file, "production");
  assert.match(prod.stderr, /unverified|placeholder_blocked/, "good for internal, not production");
});

for (const env of [{}, { SWAP: "1" }, { SWAP: "1", FAIL: "1" }])
  test(`a lane sends the approved copy and deletes it ${JSON.stringify(env)}`, {
    skip: !RUBY && "ruby is not installed",
  }, () => {
    const p = project();
    // Named before the approval, without their values. The file that init wrote is not worth a word.
    put(join(p.root, "fastlane/Supplyfile"), supplyfileContent());
    put(join(p.root, "fastlane/.env"), "X=secret-value");
    env.supply_mapping = "secret-value";
    env.SUPPLY_TRACK_PROMOTE_TO = "production";
    // Another account beside the approved one: the lane states its own, so this one is never used.
    env.SUPPLY_JSON_KEY = put(
      join(dirname(p.root), "other.json"),
      '{"private_key":"secret-value"}',
    );
    const asked = lane(p, p.file, "internal", { env });
    const named = "These can change what is sent: SUPPLY_JSON_KEY, supply_mapping, fastlane/.env";
    assert.ok(asked.stderr.includes(named), asked.stderr);
    assert.doesNotMatch(asked.stderr, /secret-value|Supplyfile/);
    assert.equal(readFileSync(join(p.root, "promote_to"), "utf8"), "", "a lane never promotes");
    assert.match(asked.stderr, /approval_required/, asked.stdout);
    assert.match(asked.stderr, /your Fastfile and your fastlane settings decide the rest/);
    p.approve(/approve --manifest (rel_\w+)/.exec(asked.stderr)[1]);
    const r = lane(p, p.file, "internal", { env });
    assert.equal(r.status === 0, !env.FAIL, r.stdout + r.stderr);
    assert.equal(r.sent, "the app");
    assert.deepEqual(p.copies(), []);
    const { aab, ...options } = JSON.parse(readFileSync(join(p.root, "options"), "utf8"));
    const sha = createHash("sha256").update(readFileSync(options.json_key)).digest("hex");
    assert.ok(
      asked.stderr.includes(`play-sa:${sha.slice(0, 16)}`),
      "the account that was approved",
    );
    assert.notEqual(aab, p.file);
    assert.deepEqual(options, {
      ...{ track: "internal", package_name: PACKAGE, release_status: "completed", rollout: "1" },
      ...{ track_promote_release_status: "completed", skip_upload_aab: false },
      json_key: p.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
      metadata_path: join(p.root, "fastlane/metadata/android").replaceAll("\\", "/"),
      ...{ skip_upload_apk: true, skip_upload_metadata: true, skip_upload_images: true },
      ...{ skip_upload_screenshots: true, skip_upload_changelogs: true },
    });
  });

test("a lane stops when the account's file is not the approved one any more", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const p = project();
  const asked = lane(p, p.file);
  p.approve(/approve --manifest (rel_\w+)/.exec(asked.stderr)[1]);
  // Replaced after the approval was given out: the lane reads the file again.
  const r = lane(p, p.file, "internal", { env: { SWAP_KEY: "1" } });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /not the account that was approved/);
  assert.equal(r.sent, null);
  assert.deepEqual(p.copies(), []);
});

test("without an account to name, the approval says so and the lane states none", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  for (const key of ["", "missing.json"]) {
    const p = project();
    const env = { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: key };
    const asked = lane(p, p.file, "internal", { env });
    assert.match(asked.stderr, /No Google Play account is named/);
    p.approve(/approve --manifest (rel_\w+)/.exec(asked.stderr)[1]);
    assert.equal(lane(p, p.file, "internal", { env }).sent, "the app");
    assert.equal(JSON.parse(readFileSync(join(p.root, "options"), "utf8")).json_key, null);
  }
});

test("a Fastfile from before the copy is refused, with the way to a new one", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const p = project();
  const fastfile = fastfileContent("play").replace(', "--sends-copy"', "");
  const r = lane(p, p.file, "internal", { fastfile });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /outdated_fastfile.*init --store play/s);
});
