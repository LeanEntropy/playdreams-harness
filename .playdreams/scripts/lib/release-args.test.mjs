import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs, resolveUploadPlan, supplyfileContent, uploadArgs } from "../store-deploy.mjs";
import { fastlaneSettings, flagRefusal, optionRefusal } from "./release-args.mjs";
import { buildManifest, manifestSummary, uploadOperation } from "./release-manifest.mjs";
import { uploadManifestFields } from "./release-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const status = (args) => flagRefusal(args)?.status ?? null;
const apple = (more) => ({ store: "apple", ...more });
const play = (more) => ({ store: "play", track: "internal", ...more });

test("--testflight goes with a file, and never with --submit or --publish-metadata", () => {
  const beta = { testflight: true, artifact: "g.ipa" };
  assert.equal(status(apple(beta)), null);
  assert.equal(status(apple({ ...beta, submit: true })), "testflight_conflict");
  assert.equal(status(apple({ ...beta, publishMetadata: true })), "testflight_conflict");
  assert.equal(status(apple({ testflight: true, submit: true })), "testflight_conflict");
  assert.equal(status(apple({ testflight: true })), "testflight_file_required");
});

test("--submit without a file names the build that is submitted", () => {
  assert.equal(status(apple({ submit: true })), "build_number_required");
  for (const versionCode of ["x", "012", "1.", "1e3", "-1"])
    assert.equal(
      status(apple({ submit: true, versionCode })),
      "build_number_required",
      versionCode,
    );
  assert.equal(status(apple({ submit: true, versionCode: "1.20.3" })), null);
  assert.equal(status(apple({ submit: true, versionCode: "12" })), null);
  assert.equal(status(apple({ submit: true, artifact: "g.ipa" })), null);
});

test("a rollout that would not be sent as typed is refused", () => {
  for (const rollout of [Number.NaN, 0, -1, 1.5, 10])
    assert.equal(status(play({ rollout })), "bad_rollout", String(rollout));
  for (const rollout of [null, undefined, 0.1, 1]) assert.equal(status(play({ rollout })), null);
  assert.equal(status(apple({ rollout: 0.1 })), "bad_rollout");
  assert.equal(status(play({ rollout: 0.1, releaseNotesOnly: true })), "bad_rollout");
});

test("submit is judged as production, also when testflight is set", () => {
  const seen = [];
  const plan = (more) =>
    resolveUploadPlan({
      ...{ store: "apple", artifact: "g.ipa", root: makeTempDir("plan-") },
      ...{ readRecordsFn: () => [], recordPlaceholderFn: () => {} },
      placeholderFn: (o) => {
        seen.push(o.trackClass);
        return { ok: true };
      },
      verifyFn: (o) => {
        seen.push(o.track);
        return { ok: true };
      },
      ...more,
    });
  plan({ testflight: true });
  assert.deepEqual(seen.splice(0), ["internal", "internal"]);
  plan({ testflight: true, submit: true });
  assert.deepEqual(seen, ["production", "production"]);
});

test("the approval can't call a submission or a listing push TestFlight", () => {
  const o = { store: "apple", hasBinary: true, testflight: true };
  assert.equal(uploadOperation(o), "testflight");
  assert.throws(() => uploadOperation({ ...o, submit: true }), /testflight/i);
  assert.throws(() => uploadOperation({ ...o, publishMetadata: true }), /testflight/i);
});

test("deliver is always told whether to submit, and which build", () => {
  const after = (a, flag) => a[a.indexOf(flag) + 1];
  assert.equal(after(uploadArgs("apple", { ipa: "g.ipa" }), "--submit_for_review"), "false");
  const beta = uploadArgs("apple", { ipa: "g.ipa", testflight: true });
  assert.equal(after(beta, "--submit_for_review"), "false");
  assert.equal(after(beta, "--skip_app_version_update"), "true");
  const submit = uploadArgs("apple", { submit: true, buildNumber: "12" });
  assert.equal(after(submit, "--submit_for_review"), "true");
  assert.equal(after(submit, "--build_number"), "12");
  assert.equal(after(submit, "--skip_binary_upload"), "true");
});

test("the approval text names the rollout and the submitted build", () => {
  const spec = { metadataDir: "m", screenshotsDir: "s" };
  const text = (args, plan = {}) =>
    manifestSummary(
      buildManifest(
        uploadManifestFields({
          args: { metadataRoot: makeTempDir("sum-"), ...args },
          ...{ plan, spec, env: {}, hashFn: () => "a".repeat(64) },
        }),
      ),
    );
  const promote = { mode: "promote", versionCode: 7, opts: {} };
  promote.verify = { record: { artifactHash: "a".repeat(64) } };
  assert.match(text(play({ track: "production" }), promote), /rollout to everyone/);
  assert.match(text(play({ track: "production", rollout: 0.1 }), promote), /rollout 0\.1/);
  const s = text(apple({ submit: true, versionCode: "12" }), { mode: "apple", opts: {} });
  assert.match(s, /submits build 12 .*not checked/);
  const listing = apple({ publishMetadata: true, versionCode: "12" });
  assert.doesNotMatch(text(listing, { mode: "apple", opts: {} }), /12/, "deliver never gets it");
  assert.throws(() => text(play({ rollout: Number.NaN }), promote), /rollout/);
});

test("--lane can't switch the upload to the rules of a lane", () => {
  assert.equal(status(play({ lane: "x" })), "bad_option");
});

test("the user's own fastlane settings are named, but not those that init wrote", () => {
  const cwd = makeTempDir("settings-");
  mkdirSync(join(cwd, "fastlane"));
  const standard = supplyfileContent();
  writeFileSync(join(cwd, "fastlane/Supplyfile"), standard.replaceAll("\n", "\r\n"));
  assert.equal(fastlaneSettings({ cwd, env: {}, standard }), "");
  writeFileSync(join(cwd, "fastlane/Deliverfile"), "phased_release(true)");
  const env = { Pilot_Groups: "secret", SUPPLY_TRACK: "secret", SUPPLYING: "x" };
  const named = "Pilot_Groups, SUPPLY_TRACK, fastlane/Deliverfile";
  assert.equal(fastlaneSettings({ cwd, env, standard }), named);
});

test("a build number is approved exactly as it is sent, however long it is", () => {
  const fields = { store: "apple", operation: "listing+submit" };
  const kept = (versionCode) => buildManifest({ ...fields, versionCode }).fields.versionCode;
  for (const v of ["9007199254740993", "20261225000000000001", "1.20", "1.2.3"])
    assert.equal(kept(v), v);
  assert.equal(kept("7"), "7");
  assert.equal(kept(7), "7");
  const id = (v) => buildManifest({ ...fields, versionCode: v }).id;
  assert.notEqual(id("9007199254740993"), id("9007199254740992"));
  assert.notEqual(id("1.20"), id("1.2"));
  const sent = uploadArgs("apple", { submit: true, buildNumber: "9007199254740993" });
  assert.ok(sent.includes("9007199254740993"));
});

const refused = (...argv) => optionRefusal(parseArgs(argv, "C:/x"));
test("an unknown option, or one without its value, is refused and named in every command", () => {
  for (const cmd of ["preflight", "init", "validate", "bundle", "upload", "plan"])
    assert.match(refused(cmd, "--store", "play", "--rolout", "0.1").reason, /--rolout/, cmd);
  for (const cmd of ["reconcile", "lane-approval", "lane-outcome"])
    assert.equal(refused(cmd, "--manifets", "x").status, "bad_option", cmd);
  for (const argv of [
    ["--track=production"],
    ["-rollout", "1"],
    ["--rollout"],
    ["--artifact"],
    ["--artifact", "--submit"],
    ["--track", ""],
    ["--from-track", ""],
    ["--track", "production", "0.1"],
    ["--release", "nwe"],
  ])
    assert.equal(refused("upload", ...argv)?.status, "bad_option", argv.join(" "));
  assert.equal(refused("upload", "--rollout", "0.1", "--track", "beta", "--dry-run"), null);
  assert.equal(refused("validate", "--flow", "new"), null);
});

test("a track that fastlane and the checks could read differently is refused", () => {
  const odd = [" production", "production ", "x:beta:production", "x: production"];
  for (const t of [...odd, ":production", "x:", "x:production", "pro\u200bduction", 'x" --y'])
    for (const flag of ["--track", "--from-track"])
      assert.equal(refused("upload", flag, t)?.status, "bad_track", JSON.stringify(t));
  for (const t of ["internal", "production", "My testers"])
    assert.equal(refused("upload", "--track", t), null, t);
});

test("upload refuses the options of a lane, which it would not act on", () => {
  for (const [flag, value] of [["--screenshots", "skip"], ["--groups", "QA"], ["--external"]]) {
    const args = parseArgs(["upload", flag, value].filter(Boolean), "C:/x");
    assert.match(flagRefusal(args).reason, new RegExp(flag));
  }
});
