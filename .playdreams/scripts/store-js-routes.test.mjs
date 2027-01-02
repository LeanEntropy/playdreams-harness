// Every way the harness can send an app to a store refuses a JS game: `upload`, a promotion, a
// Fastfile lane with a genuine typed approval, and the GitHub Actions shortcut in the generated Ruby.
// The Ruby runs for real, with a fake `supply`. No store is ever called.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordCapacitorManifest } from "./capacitor-release-io.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { isJsGameFile } from "./lib/js-upload-rule.mjs";
import { put } from "./lib/mobile-build-testkit.mjs";
import { recordPrompt } from "./lib/owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./lib/release-approval.mjs";
import { laneApproval, laneFields, laneOutcome } from "./lib/release-commands.mjs";
import { buildManifest, writeManifest } from "./lib/release-manifest.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { zip } from "./lib/zip-testkit.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { latestRecordFor } from "./release-verify-core.mjs";
import { readRecords, recordManifestGate, sha256File } from "./release-verify-record.mjs";
import { fastfileContent, resolveUploadPlan, uploadArgs } from "./store-deploy.mjs";

const SCRIPT = join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs");
const PACKAGE = "com.studio.mygame";
const REFUSED = /does not upload JS games/;
const JS = { "base/assets/capacitor.config.json": "{}", "base/dex/classes.dex": "x" };
// It talks about the file, but holds none: a byte search alone would call this a JS game.
const GODOT = { "base/assets/notes.txt": "assets/capacitor.config.json", "base/lib/a.so": "x" };
const RUBY = spawnSync("ruby", ["-v"], { encoding: "utf8" }).status === 0;

const app = (root, name, entries) => {
  const made = zip(
    Object.entries(entries).map(([n, body]) => ({ name: n, body })),
    "a.aab",
  );
  put(join(root, name), "");
  copyFileSync(made, join(root, name));
  return join(root, name);
};
function record(root, file, engine, versionCode = 7, packageName = PACKAGE) {
  const facts = { artifactHash: sha256File(file), artifactPath: file };
  const gate = { ok: true, checked: 3, projectChecked: 3, manifestDigest: "sha256:m" };
  const verdict = { ...gate, packageName, versionCode };
  if (engine === "capacitor") recordCapacitorManifest(facts, verdict, { root });
  else recordManifestGate({ ...facts, ...verdict }, { root });
}

/** The files a JS game can arrive as: recorded, never recorded, copied, renamed, or edited after. */
function jsFiles(root) {
  const recorded = app(root, "recorded.aab", JS);
  record(root, recorded, "capacitor");
  const copy = join(root, "godot-game.aab");
  copyFileSync(recorded, copy);
  const plain = app(root, "stub.aab", { "base/dex/classes.dex": "only the record knows" });
  record(root, plain, "capacitor", 8);
  return {
    recorded,
    copy,
    "known only by its record": plain,
    unrecorded: app(root, "new.aab", { ...JS, "base/more": "1" }),
    "with another module name": app(root, "m.aab", { "game/assets/capacitor.config.json": "{}" }),
    "an apk called aab": app(root, "apk.aab", { "assets/capacitor.config.json": "{}" }),
  };
}

const ENV = { GOOGLE_PLAY_PACKAGE_NAME: PACKAGE };
const laneArgs = (root, artifact) => ({
  args: {
    ...{ store: "play", lane: "deploy", track: "internal", artifact, project: root },
    sendsCopy: true,
  },
  env: ENV,
  // The checks of `upload`, with a verifier that says yes to every build that has a record.
  planFn: (o) =>
    resolveUploadPlan({
      ...o,
      verifyFn: ({ artifactPath }) => {
        const record = latestRecordFor(readRecords(root), sha256File(artifactPath));
        return { ok: Boolean(record), reason: "no record", record };
      },
      placeholderFn: () => ({ ok: true }),
      recordPlaceholderFn: () => {},
    }),
  hashFn: (f) => sha256File(f).replace("sha256:", ""), // what a manifest accepts
});
const deploy = (root, file) => laneApproval({ ...laneArgs(root, file), releaseRoot: root }).result;
/** What the person does in the chat. */
function approve(root, id) {
  const payload = { hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(id) };
  recordPrompt(root, payload);
  assert.equal(mintApproval(root, payload).ok, true);
}

test("a JS game is known by a file inside it, not by its name or by words in another file", () => {
  const root = makeTempDir("jsroute-");
  assert.equal(isJsGameFile(app(root, "x.aab", JS)), true);
  assert.equal(isJsGameFile(app(root, "g.aab", GODOT)), false);
  assert.equal(
    isJsGameFile(app(root, "i.ipa", { "Payload/A.app/capacitor.config.json": "" })),
    true,
  );
  put(join(root, "no.aab"), "not a zip, capacitor.config.json");
  assert.equal(isJsGameFile(join(root, "no.aab")), false);
});

test("lane-approval refuses a JS game even when the person approved exactly that file", () => {
  const root = makeTempDir("jsroute-");
  for (const [name, file] of Object.entries(jsFiles(root))) {
    const manifest = buildManifest(laneFields(laneArgs(root, file)));
    writeManifest(root, manifest);
    approve(root, manifest.id);
    const cli = ["lane-approval", "--store", "play", "--lane", "deploy", "--artifact", file];
    const command = spawnSync(process.execPath, [SCRIPT, ...cli, "--project", root], {
      encoding: "utf8",
      env: { ...spawnEnvForTests(), ...ENV },
    });
    for (const r of [deploy(root, file), JSON.parse(command.stdout)]) {
      assert.equal(r.status, "js_game", `${name}: ${JSON.stringify(r)}`);
      assert.match(r.detail, REFUSED);
    }
  }
});

test("lane-approval asks for a recorded Godot or Unity app, and refuses an unrecorded one", () => {
  const root = makeTempDir("jsroute-");
  const godot = app(root, "g.aab", GODOT);
  const unity = app(root, "u.aab", { "base/lib/arm64-v8a/libunity.so": "x" });
  record(root, godot, "godot");
  record(root, unity, "unity", 8);
  assert.equal(deploy(root, app(root, "n.aab", { "base/new": "x" })).status, "unverified");
  for (const file of [godot, unity]) {
    const asked = deploy(root, file);
    assert.equal(asked.status, "approval_required");
    approve(root, asked.manifestId);
    const done = deploy(root, file);
    assert.equal(done.status, "approved", done.detail);
    laneOutcome({
      args: { manifest: done.manifestId, key: done.key, exit: "0" },
      releaseRoot: root,
    });
  }
});

test("upload and promotion refuse it before any other check, whatever its record claims", () => {
  const root = makeTempDir("jsroute-");
  const ask = (o) =>
    resolveUploadPlan({
      store: "play",
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: PACKAGE },
      verifyFn: () => ({ ok: true, reason: "a verifier that says yes" }),
      placeholderFn: () => ({ ok: true }),
      recordPlaceholderFn: () => {},
      ...o,
    });
  for (const [name, artifact] of Object.entries(jsFiles(root)))
    assert.match(ask({ track: "internal", artifact }).reason ?? "", REFUSED, name);
  assert.match(ask({ track: "closed", versionCode: 7 }).reason ?? "", REFUSED);
  const posing = app(root, "posing.aab", { ...JS, "base/z": "2" });
  record(root, posing, "godot", 9);
  assert.match(ask({ track: "closed", versionCode: 9 }).reason ?? "", REFUSED);
  const godot = app(root, "g.aab", GODOT);
  record(root, godot, "godot", 10);
  assert.equal(ask({ track: "internal", artifact: godot }).ok, true);
  assert.equal(ask({ track: "closed", versionCode: 10 }).ok, true);
});

test("a promotion is decided by the records of its version code, not by the file that is there now", () => {
  const root = makeTempDir("jsroute-");
  const promote = (versionCode, env = ENV) =>
    resolveUploadPlan({
      store: "play",
      track: "closed",
      versionCode,
      root,
      env,
      // The worst case: every later check says yes.
      verifyFn: () => ({ ok: true, reason: "yes" }),
      placeholderFn: () => ({ ok: true }),
      recordPlaceholderFn: () => {},
    });
  const file = app(root, "game.aab", JS);
  record(root, file, "capacitor", 20);
  const godot = app(root, "godot.aab", GODOT);
  record(root, godot, "godot", 21);

  copyFileSync(godot, file); // another app, itself recorded and allowed, took its place
  assert.match(promote(20).reason ?? "", REFUSED, "replaced");
  rmSync(file);
  assert.match(promote(20).reason ?? "", REFUSED, "missing");
  assert.match(promote("20", {}).reason ?? "", REFUSED, "as text, and no package name set");
  assert.equal(promote(21).ok, true, "the Godot version beside it");
  assert.equal(promote(22).status, "no_verified_record", "a version that nobody recorded");

  // A later record of another app cannot stand in front of the JS game's own.
  record(root, app(root, "later.aab", { "base/later": "x" }), "godot", 20);
  assert.match(promote(20).reason ?? "", REFUSED, "two records for one version code");
  const other = { GOOGLE_PLAY_PACKAGE_NAME: "com.studio.other" };
  assert.doesNotMatch(promote(20, other).reason ?? "", REFUSED, "that JS game is another app");
});

test("two apps with one version code: the record that is checked is the one that is promoted", () => {
  const [js, godot] = ["com.studio.web", "com.studio.engine"];
  for (const order of [
    ["capacitor", "godot"],
    ["godot", "capacitor"],
  ]) {
    const root = makeTempDir("jsroute-");
    const files = {
      capacitor: app(root, "js.aab", JS),
      godot: app(root, "godot.aab", GODOT),
    };
    for (const engine of order)
      record(root, files[engine], engine, 30, engine === "capacitor" ? js : godot);
    const promote = (env) => {
      const seen = [];
      const saw = ({ artifactPath }) => {
        seen.push(artifactPath);
        return { ok: true, reason: "yes" };
      };
      const plan = resolveUploadPlan({
        store: "play",
        track: "closed",
        versionCode: 30,
        root,
        env,
        verifyFn: saw,
        placeholderFn: saw,
        recordPlaceholderFn: (r) => seen.push(r.artifactHash),
      });
      return { plan, seen };
    };
    const name = order.join(" then ");
    const engine = promote({ GOOGLE_PLAY_PACKAGE_NAME: godot });
    assert.equal(engine.plan.ok, true, name);
    assert.equal(engine.plan.opts.packageName, godot);
    assert.deepEqual(
      engine.seen,
      [files.godot, sha256File(files.godot), files.godot],
      `${name}: every check looked at the app that is promoted`,
    );
    for (const env of [{ GOOGLE_PLAY_PACKAGE_NAME: js }, {}]) {
      const r = promote(env);
      assert.match(r.plan.reason ?? "", REFUSED, name);
      assert.deepEqual(r.seen, []);
    }
    const third = promote({ GOOGLE_PLAY_PACKAGE_NAME: "com.studio.third" });
    assert.equal(third.plan.status, "no_verified_record", "neither record is about that app");
  }
});

test("an iPhone build of a JS game is refused on the Apple routes too", () => {
  const root = makeTempDir("jsroute-");
  const artifact = app(root, "a.ipa", { "Payload/App.app/capacitor.config.json": "{}" });
  const yes = { verifyFn: () => ({ ok: true }), placeholderFn: () => ({ ok: true }) };
  for (const testflight of [true, false])
    assert.match(
      resolveUploadPlan({ store: "apple", artifact, testflight, root, ...yes }).reason ?? "",
      REFUSED,
    );
  for (const lane of ["beta", "deploy", "deploy_submit"]) {
    const args = { store: "apple", lane, artifact, project: root };
    const env = { APPLE_APP_BUNDLE_ID: PACKAGE };
    assert.equal(laneApproval({ args, env, releaseRoot: root }).result.status, "js_game", lane);
  }
});

test("no push sends an app that merely lies in the folder", () => {
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const promote = uploadArgs("play", { promoteToTrack: "beta", versionCode: 7 });
  assert.equal(flag(promote, "--skip_upload_apk"), "true");
  assert.equal(flag(promote, "--skip_upload_aab"), "true");
  assert.equal(flag(uploadArgs("play", { aab: "g.aab" }), "--skip_upload_apk"), "true");
  assert.equal(fastfileContent("play").match(/skip_upload_apk: true/g).length, 2);
});

// The generated Fastfile with stand-ins for fastlane: `sh` answers like a store-deploy that approved,
// `supply` only writes down what it was given.
const STUBS = `
require "json"
module UI
  def self.important(m); puts m; end
  def self.user_error!(m); STDERR.puts m; exit 3; end
end
LANES = {}
def platform(_); yield; end
def desc(_); end
def lane(name, &b); LANES[name] = b; end
def sh(*a, **_); File.write(File.join(ROOT, "asked"), a.join(" ")); '{"status":"approved", "app": "com.example.game","manifestId":"m","key":"k","artifact":"/the/copy.aab"}'; end
def supply(**o); File.write(File.join(ROOT, "sent"), JSON.generate(o)); end
eval(File.read(ARGV[0]), TOPLEVEL_BINDING, ARGV[0])
LANES[:deploy].call({ aab: ARGV[1], track: "internal" })
`;
const CI = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ID: "4242",
  GITHUB_ACTOR: "dev",
  PLAYDREAMS_RELEASE_ENVIRONMENT: "store-release",
};

test("the generated lane itself refuses a JS game, with an approval and in GitHub Actions", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const root = makeTempDir("jsroute-");
  const files = jsFiles(root);
  record(root, app(root, "caf\u00e9.aab", GODOT), "godot", 9); // a name with an accent in the records
  put(join(root, "fastlane/Fastfile"), fastfileContent("play"));
  writeFileSync(join(root, "stubs.rb"), STUBS);
  const run = (file, env) => {
    put(join(root, "sent"), "");
    const r = spawnSync("ruby", ["stubs.rb", join(root, "fastlane/Fastfile"), file], {
      cwd: root,
      encoding: "utf8",
      env: { ...spawnEnvForTests(), RUBYOPT: "-E US-ASCII", ...env }, // no UTF-8 locale
    });
    return { ...r, sent: readFileSync(join(root, "sent"), "utf8") };
  };
  for (const env of [{}, CI]) {
    for (const [name, file] of Object.entries(files)) {
      const r = run(file, env);
      assert.equal(r.status, 3, `${name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, REFUSED);
      assert.equal(r.sent, "", `${name} was sent`);
    }
    for (const [name, entries] of Object.entries({ godot: GODOT, unrecorded: { "base/n": "x" } })) {
      const file = app(root, `${name}.aab`, entries);
      if (name === "godot") record(root, file, "godot", 11);
      const r = run(file, env);
      assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
      // GitHub Actions never asks the harness, so there is no copy: the job made the file itself.
      const want = env === CI ? file.replaceAll("\\", "/") : "/the/copy.aab";
      assert.equal(JSON.parse(r.sent).aab, want);
    }
  }
  assert.ok(existsSync(join(root, "asked")), "without GitHub Actions it asked for the approval");
});
