// A real app file through the upload routes, with the hashes the harness really writes, and a promotion
// that acts only on the build that is in the store. No store, no fastlane and no signing key.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordPrompt } from "./lib/owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./lib/release-approval.mjs";
import { authorizeUpload, laneApproval, laneOutcome } from "./lib/release-commands.mjs";
import { readManifest, writeManifest } from "./lib/release-manifest.mjs";
import { resolveRelease } from "./lib/release-plan.mjs";
import { recordsOfVersion } from "./lib/release-records.mjs";
import { uploadManifest } from "./lib/release-upload.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { readLedger, recordPublish, recordPublishResult } from "./publish-ledger.mjs";
import { latestRecordFor } from "./release-verify-core.mjs";
import {
  readRecords,
  recordManifestGate,
  recordOverride,
  sha256File,
} from "./release-verify-record.mjs";
import { appendMerged } from "./release-verify-writer.mjs";
import { resolveUploadPlan, uploadArgs } from "./store-deploy.mjs";

const PACKAGE = "com.studio.mygame";
const ENV = { GOOGLE_PLAY_PACKAGE_NAME: PACKAGE };
const bare = (hash) => hash.replace(/^sha256:/, "");

function build(root, name, body, { versionCode = 7, engine, packageName = PACKAGE, ...more } = {}) {
  const file = join(root, name);
  writeFileSync(file, body);
  const facts = { artifactHash: sha256File(file), artifactPath: file };
  const gate = { ok: true, checked: 3, projectChecked: 3, manifestDigest: "sha256:m" };
  recordManifestGate({ ...facts, ...gate, packageName, versionCode, ...more }, { root });
  // recordManifestGate keeps no engine; the export writes it on the record itself.
  if (engine) appendMerged(facts.artifactHash, { engine }, { root });
  return { file, hash: facts.artifactHash };
}
const YES = { placeholderFn: () => ({ ok: true }), recordPlaceholderFn: () => {} };
/** Says yes to a build that has a record, whatever that record holds. */
const verified =
  (root) =>
  ({ artifactPath }) => {
    const record = latestRecordFor(readRecords(root), sha256File(artifactPath));
    return { ok: Boolean(record), reason: "no record", record };
  };
const typed = (root, id) => {
  const payload = { hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(id) };
  recordPrompt(root, payload);
  assert.equal(mintApproval(root, payload).ok, true);
};

for (const engine of ["godot", "unity"]) {
  test(`${engine}: an upload of a real file asks for approval, and the approval counts for that file only`, () => {
    const root = makeTempDir("upload-");
    const { file, hash } = build(root, "game.aab", "the app", { engine });
    assert.equal(readRecords(root).at(-1).engine, engine);
    const args = { store: "play", track: "internal", metadataRoot: root };
    const plan = { mode: "upload", ok: true, opts: { aab: file }, verify: {} };
    const manifest = () => uploadManifest({ args, plan, spec: {}, env: ENV });
    const m = manifest();
    assert.equal(m.fields.binarySha256, bare(hash));
    const ask = () => authorizeUpload({ releaseRoot: root, manifest: manifest(), env: {} });
    assert.equal(ask().result.status, "approval_required");
    writeManifest(root, m);
    typed(root, m.id);
    writeFileSync(file, "another app");
    assert.equal(ask().result.status, "approval_required", "the approval is for the other bytes");
    writeFileSync(file, "the app");
    assert.equal(ask().ok, true);
  });

  test(`${engine}: a Fastfile lane with a real file asks for approval instead of ending in an error`, () => {
    const root = makeTempDir("lane-");
    const { file, hash } = build(root, "game.aab", "the app", { engine });
    const lane = { store: "play", lane: "deploy", sendsCopy: true };
    const args = { ...lane, artifact: file, project: root };
    const planFn = (o) => resolveUploadPlan({ ...o, ...YES, verifyFn: verified(root) });
    const ask = () =>
      laneApproval({ args, spec: {}, env: ENV, releaseRoot: root, hashFn: sha256File, planFn });
    const { result } = ask();
    assert.equal(result.status, "approval_required", result.detail);
    const kept = readManifest(root, result.manifestId);
    assert.equal(kept.manifest.fields.binarySha256, bare(hash));
    typed(root, result.manifestId);
    const ok = ask().result;
    assert.equal(ok.status, "approved", ok.detail);
    assert.equal(readFileSync(ok.artifact, "utf8"), "the app");
    assert.notEqual(ok.artifact, file);
    laneOutcome({ args: { manifest: ok.manifestId, key: ok.key, exit: "0" }, releaseRoot: root });
    assert.equal(existsSync(ok.artifact), false, "the copy goes with the outcome");
  });
}

// Every later check says yes, so only the choice of the build can refuse.
const promote = (root, versionCode = 7, more = {}) =>
  resolveUploadPlan({
    store: "play",
    track: "closed",
    versionCode,
    root,
    env: ENV,
    verifyFn: ({ artifactPath }) => ({ ok: true, reason: "yes", record: { artifactPath } }),
    placeholderFn: () => ({ ok: true }),
    recordPlaceholderFn: () => {},
    ...more,
  });
function sent(root, { hash, file }, { versionCode = 7, status = "uploaded", packageName, ...row }) {
  const command = packageName ? `fastlane supply --package_name ${packageName}` : null;
  const push = { root, store: "play", track: "internal", mode: "upload", versionCode, command };
  const { id } = recordPublish({ ...push, artifactPath: file, artifactHash: hash, ...row });
  recordPublishResult({ root, id, status, exit: status === "uploaded" ? 0 : 1 });
}

test("a promotion is refused when another checked build lies where its own was", () => {
  const root = makeTempDir("promote-");
  const old = build(root, "game.aab", "version 7");
  assert.equal(promote(root).ok, true);
  const next = build(root, "next.aab", "version 8", { versionCode: 8 });
  copyFileSync(next.file, old.file);
  const stamped = [];
  const r = promote(root, 7, { recordPlaceholderFn: (row) => stamped.push(row) });
  assert.equal(r.ok, false);
  assert.equal(r.status, "artifact_replaced");
  assert.match(r.reason, /version code 7/);
  assert.deepEqual(stamped, [], "no verdict on the other build is written to this one's record");
  assert.equal(promote(root, 8).ok, true, "the newer build itself");
});

test("a rebuild with the same version code does not stand in for the build in the store", () => {
  const root = makeTempDir("rebuild-");
  const first = build(root, "game.aab", "in the store");
  sent(root, first, {});
  build(root, "game.aab", "built again");
  const r = promote(root);
  assert.equal(r.status, "artifact_replaced", "the build in the store is no longer there to check");

  writeFileSync(join(root, "kept.aab"), "in the store");
  build(root, "kept.aab", "in the store");
  const again = promote(root);
  assert.equal(again.ok, true, again.reason);
  assert.equal(again.verify.record.artifactPath, join(root, "kept.aab"));
});

const NOTES = {
  "an override": (root, artifactHash) =>
    recordOverride(
      { artifactHash, override: { reason: "no phone here", who: "tester", scope: "internal" } },
      { root },
    ),
  "an unread pack": (root, artifactHash) => {
    const at = "2026-12-25T00:00:00.000Z";
    const unreadPack = { status: "unread", artifactHash, reason: "encrypted", at };
    appendMerged(artifactHash, { unreadPack }, { root });
  },
};
for (const [name, note] of Object.entries(NOTES))
  test(`${name} written later for the older build does not change which build is promoted`, () => {
    const root = makeTempDir("note-");
    const older = build(root, "older.aab", "first try");
    const newer = build(root, "newer.aab", "second try");
    note(root, older.hash);
    assert.equal(readRecords(root).at(-1).artifactHash, older.hash, "the note is the last line");
    const unsure = promote(root);
    assert.equal(unsure.status, "ambiguous_build", "no upload is recorded: no guess");
    assert.match(unsure.reason, /2 different builds/);

    sent(root, newer, {});
    const r = promote(root);
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.verify.record.artifactPath, newer.file);
    assert.equal(r.notice, undefined, "the upload is recorded");

    sent(root, older, {});
    assert.equal(promote(root).status, "ambiguous_build", "two different uploads: no guess");
  });

test("notes on the only build of a version leave nothing to guess", () => {
  const root = makeTempDir("one-build-");
  const { hash } = build(root, "game.aab", "the app");
  for (const note of Object.values(NOTES)) note(root, hash);
  const r = promote(root);
  assert.equal(r.ok, true, "uploaded by hand or by a lane, so not in the ledger");
  assert.match(r.notice, /no upload of version code 7 is recorded/i);
  assert.ok(r.notice.includes(join(root, "game.aab")), "names the file that was checked");
});

test("a build that was sent but never recorded cannot be promoted on another one's checks", () => {
  const root = makeTempDir("unrecorded-");
  const { file } = build(root, "game.aab", "checked");
  sent(root, { file, hash: `sha256:${"b".repeat(64)}` }, {});
  assert.equal(promote(root).status, "no_verified_record");
});

test("a dry run, a failed upload and another app's upload do not decide which build is in the store", () => {
  for (const row of [
    { dryRun: true, status: "dry_run" },
    { status: "fastlane_error" },
    { packageName: "com.studio.other" },
    { versionCode: 6 },
    { store: "apple" },
  ]) {
    const root = makeTempDir("notsent-");
    const { file } = build(root, "game.aab", "checked");
    sent(root, { file, hash: `sha256:${"b".repeat(64)}` }, row);
    const r = promote(root);
    assert.equal(r.ok, true, JSON.stringify(row));
    assert.match(r.notice ?? "", /no upload/i, JSON.stringify(row));
  }
});

test("a missing file is still refused by the release check, not promoted", () => {
  const root = makeTempDir("missing-");
  rmSync(build(root, "game.aab", "gone").file);
  assert.equal(promote(root, 7, { verifyFn: undefined }).ok, false);
});

test("an iPhone build with the same version is not a build for Google Play, and the reverse", () => {
  const root = makeTempDir("platform-");
  const ipa = build(root, "game.ipa", "for the iPhone", { platform: "ios" });
  assert.equal(promote(root).status, "no_verified_record", "only an iPhone build is known");
  const aab = build(root, "game.aab", "for Android", { platform: "android" });
  appendMerged(ipa.hash, { note: "later" }, { root });
  const r = promote(root);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.verify.record.artifactPath, aab.file);
  const of = (store) =>
    recordsOfVersion(readRecords(root), { versionCode: 7, packageName: PACKAGE, store });
  assert.deepEqual([...new Set(of("apple").map((x) => x.artifactHash))], [ipa.hash]);
});

test("plan names the same build as the promotion, or refuses with it", () => {
  const root = makeTempDir("plan-");
  const plan = (track) =>
    resolveRelease({
      ...{ build: 7, track, git: {}, hashFn: sha256File, packageName: PACKAGE },
      ...{ records: readRecords(root), ledger: readLedger(root) },
    });
  const older = build(root, "older.aab", "first try");
  const newer = build(root, "newer.aab", "second try");
  appendMerged(older.hash, { note: "later" }, { root });
  assert.equal(plan("internal").status, "ambiguous_build", "two builds that could be uploaded");
  writeFileSync(older.file, "gone");
  assert.equal(plan("internal").artifact, newer.file, "only this file is still the checked build");
  sent(root, newer, {});
  assert.equal(plan("closed").action, "promote");
  sent(root, older, {});
  assert.equal(plan("closed").status, promote(root).status);
  assert.equal(plan("closed").status, "ambiguous_build");
});

test("an APK and an AAB of one version are not a riddle: Google Play gets the AAB", () => {
  const root = makeTempDir("both-");
  const plan = (track) =>
    resolveRelease({
      ...{ build: 7, track, git: {}, hashFn: sha256File, packageName: PACKAGE },
      ...{ records: readRecords(root), ledger: readLedger(root) },
    });
  const aab = build(root, "game.aab", "the bundle");
  // verify-manifest.mjs records every file as an "aab", so the name has to decide.
  const apk = build(root, "game.apk", "for a phone", { artifactKind: "aab" });
  assert.equal(plan("internal").artifact, aab.file, "whichever was recorded last");
  const r = promote(root);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.verify.record.artifactPath, aab.file);
  assert.ok(r.notice.includes(aab.file), "the person is told which file was checked");

  sent(root, apk, {});
  assert.equal(
    promote(root).verify.record.artifactPath,
    apk.file,
    "a recorded upload still decides",
  );
  sent(root, aab, {});
  assert.equal(promote(root).status, "ambiguous_build", "both have a recorded upload");
});

test("an old AAB beside a newer APK: refused when the APK is from another commit", () => {
  const old = { mtime: "2026-12-01T00:00:00.000Z" };
  const later = { mtime: "2026-12-02T00:00:00.000Z" };
  const plan = (aab, apk) => {
    const root = makeTempDir("stale-");
    const files = [build(root, "game.aab", "bundle", aab), build(root, "game.apk", "phone", apk)];
    for (const [i, { commit }] of [aab, apk].entries())
      if (commit) appendMerged(files[i].hash, { commit }, { root });
    return resolveRelease({
      ...{ build: 7, track: "internal", git: {}, hashFn: sha256File, packageName: PACKAGE },
      ...{ records: readRecords(root), ledger: [] },
    });
  };
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const stale = plan({ ...old, commit: A }, { ...later, commit: B });
  assert.equal(stale.status, "ambiguous_build");
  assert.match(stale.detail, /game\.apk.*newer.*another commit/);
  assert.match(stale.next, /build the AAB again/i);

  const same = plan({ ...old, commit: A }, { ...later, commit: A });
  assert.match(same.artifact, /game\.aab$/);
  assert.equal(same.notice, undefined, "one commit: nothing to say");
  const apkFirst = plan({ ...later, commit: B }, { ...old, commit: A });
  assert.match(apkFirst.artifact, /game\.aab$/, "the AAB is the newer one");
  assert.equal(apkFirst.notice, undefined);

  for (const [aab, apk] of [
    [{}, { commit: B }],
    [{ commit: A }, {}],
    [{}, {}],
  ]) {
    const r = plan({ ...old, ...aab }, { ...later, ...apk });
    assert.match(r.artifact, /game\.aab$/);
    assert.match(r.notice, /newer APK.*game\.apk/);
  }
});

test("two AABs stay unclear beside an APK, and an APK does not stand in for a lost AAB", () => {
  const root = makeTempDir("two-aab-");
  const plan = () =>
    resolveRelease({
      ...{ build: 7, track: "internal", git: {}, hashFn: sha256File, packageName: PACKAGE },
      ...{ records: readRecords(root), ledger: readLedger(root) },
    });
  const one = build(root, "one.aab", "first try");
  build(root, "game.apk", "for a phone");
  rmSync(one.file);
  assert.equal(plan().status, "artifact_changed");
  assert.match(plan().detail, /one\.aab is gone/);
  writeFileSync(one.file, "first try");
  build(root, "two.aab", "second try");
  assert.equal(plan().status, "ambiguous_build");
  assert.match(plan().detail, /^2 different builds/);
  assert.equal(promote(root).status, "ambiguous_build");
});

test("an APK alone is still the build", () => {
  const root = makeTempDir("only-apk-");
  const apk = build(root, "game.apk", "for a phone");
  assert.equal(promote(root).verify.record.artifactPath, apk.file);
});

test("an upload of a file always carries its hash", () => {
  const root = makeTempDir("nohash-");
  const args = { store: "play", track: "internal", metadataRoot: root };
  const plan = { mode: "upload", ok: true, opts: { aab: join(root, "gone.aab") }, verify: {} };
  assert.throws(() => uploadManifest({ args, plan, spec: {}, env: ENV }), /could not be read/);
});

test("deliver sends the named app, and none that merely lies in the folder", () => {
  const named = uploadArgs("apple", { ipa: "/b/game.ipa" });
  assert.equal(named[named.indexOf("--ipa") + 1], "/b/game.ipa");
  assert.ok(!named.includes("--skip_binary_upload"));
  const none = uploadArgs("apple", { publishMetadata: true });
  assert.equal(none[none.indexOf("--skip_binary_upload") + 1], "true");
});

const IPA_ID = "dev.studio.game";
/** An .ipa that verify-ipa.mjs accepts: the right files, a text Info.plist and a store profile. */
function ipaFile() {
  const info = Object.entries({
    CFBundleIdentifier: IPA_ID,
    CFBundleShortVersionString: "1.2.0",
    CFBundleVersion: "7",
    CFBundleExecutable: "Game",
    MinimumOSVersion: "15.0",
  }).map(([k, v]) => `<key>${k}</key><string>${v}</string>`);
  const head = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>';
  const profile = `<key>Name</key><string>Store</string><key>TeamIdentifier</key><array><string>ABCDE12345</string></array><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date><key>Entitlements</key><dict><key>application-identifier</key><string>ABCDE12345.${IPA_ID}</string><key>get-task-allow</key><false/></dict>`;
  const files = {
    "Info.plist": `${head}${info.join("")}</dict></plist>`,
    "embedded.mobileprovision": `${head}${profile}</dict></plist>`,
    "_CodeSignature/CodeResources": "x",
    "Game.pck": "x",
    Game: "x",
  };
  return zip(
    Object.entries(files).map(([n, body]) => ({ name: `Payload/Game.app/${n}`, body })),
    "game.ipa",
  );
}

test("the iPhone lanes run their checks before they ask", () => {
  const root = makeTempDir("ios-");
  const file = join(root, "game.ipa");
  copyFileSync(ipaFile(), file);
  const env = { APPLE_APP_BUNDLE_ID: IPA_ID };
  const ask = (lane, artifact = file, more = {}) => {
    const args = { store: "apple", lane, artifact, project: root, sendsCopy: true };
    const planFn = (o) => resolveUploadPlan({ ...o, ...YES, ...more });
    return laneApproval({ args, env, releaseRoot: root, hashFn: sha256File, planFn }).result;
  };
  for (const lane of ["deploy", "deploy_submit"]) {
    const r = ask(lane);
    assert.equal(r.status, "unverified", "the App Store lane needs what `upload` needs");
    assert.equal(r.manifestId, undefined);
  }
  assert.equal(ask("beta").status, "approval_required", ask("beta").detail);
  const bad = join(root, "bad.ipa");
  writeFileSync(bad, "not an app");
  assert.match(ask("beta", bad).detail, /verify-ipa/);
  const art = { placeholderFn: () => ({ ok: false, reason: "a placeholder icon" }) };
  assert.equal(
    ask("beta", file, art).status,
    "placeholder_blocked",
    "verify-ipa never looks at art",
  );
});
