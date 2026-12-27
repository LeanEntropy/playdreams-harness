import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readLedger, recordPublishResult } from "./publish-ledger.mjs";
import { writeContract } from "./release-contract.mjs";
import {
  recordConformanceGate,
  recordDevicePerf,
  recordHumanAck,
  recordLaunchSmoke,
  recordLayerDVerdict,
  recordManifestGate,
  recordOverride,
  recordPackageAudit,
  recordPlaceholderGate,
  sha256File,
} from "./release-verify-record.mjs";
import {
  appfileContent,
  artifactKind,
  computeBundleVerification,
  credentialBlockers,
  detectTool,
  fastfileContent,
  fastlaneInvocation,
  gatherPresent,
  gemfileContent,
  iosUploadNote,
  isToolchainFile,
  parseArgs,
  preparePush,
  resolveUploadPlan,
  SUPPLY_METADATA_SKIPS,
  scaffoldPlan,
  supplyfileContent,
  TOOL_PROBE_TIMEOUT_MS,
  toolStatus,
  uploadArgs,
  uploadToolStatus,
  verifyTrackClass,
} from "./store-deploy.mjs";
import { notesOnlyPlan } from "./store-notes-only.mjs";
import { evaluateChecklist, loadSpec } from "./store-spec.mjs";
import { recordUnityManifestGate } from "./unity-release-io.mjs";

const NOWHERE =
  process.platform === "win32"
    ? "C:\\projects\\pd-nowhere-studio-7f3a\\.env.publisher"
    : "/srv/pd-nowhere-studio-7f3a/.env.publisher";

const FIXED = () => new Date("2026-07-23T00:00:00.000Z");

// Seed a real temp release-verify.json ledger (via the record module's writer) bound to a real on-disk
// artifact, so the fail-closed gate re-hashes and matches. tiers selects which evidence tiers are present.
function seedLedger(root, { versionCode = 42, tiers = ["t0", "t1", "t3"] } = {}) {
  const artifactPath = join(root, "app.aab");
  writeFileSync(artifactPath, `AAB-BYTES-${versionCode}`);
  const artifactHash = sha256File(artifactPath);
  const opts = { root, now: FIXED };
  if (tiers.includes("t0"))
    recordManifestGate(
      {
        artifactHash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        packageName: "com.x.y",
        versionCode,
        platform: "android",
        artifactKind: "aab",
        artifactPath,
      },
      opts,
    );
  if (tiers.includes("t1")) {
    const shot = join(root, "smoke.png");
    writeFileSync(shot, "SMOKE");
    recordLaunchSmoke(
      {
        artifactHash,
        ok: true,
        blankFrameCheck: "pass",
        framesWalked: ["boot", "router", "menu", "hud"],
        screenshotHash: sha256File(shot),
        screenshotPath: shot,
        deviceType: "physical",
      },
      opts,
    );
  }
  if (tiers.includes("t3")) {
    const human = join(root, "human.png");
    writeFileSync(human, "HUMAN");
    recordHumanAck(
      {
        artifactHash,
        ok: true,
        who: "civi",
        ts: "2026-07-23T00:00:00.000Z",
        screenshotHash: sha256File(human),
        screenshotPath: human,
      },
      opts,
    );
  }
  // "i4" seeds everything a PRODUCTION release must now carry beyond Tier 0/1/3 — the package
  // audit, the artifact-bound placeholder verdict, the two I4 gates, the Layer-D human verdict, and
  // the frozen contract they are graded against (2026-08-03 review, finding #1).
  if (tiers.includes("i4")) {
    writeContract(root, PROD_CONTRACT);
    recordPackageAudit(
      { artifactHash, ok: true, projectChecked: 2, checked: 9, missing: [] },
      opts,
    );
    recordPlaceholderGate(
      { artifactHash, ok: true, binding: "artifact", evaluatedTrack: "production" },
      opts,
    );
    recordConformanceGate(
      {
        artifactHash,
        ok: true,
        status: "pass",
        binding: "artifact",
        coverage: 0.9,
        mandatoryClaims: 5,
        referenceTraceSha: PROD_CONTRACT.referenceTraceSha,
        scenarioSetSha: PROD_CONTRACT.scenarioSetSha,
        tolerancePolicySha: PROD_CONTRACT.tolerancePolicySha,
        loadBearingMapSha: PROD_CONTRACT.loadBearingMapSha,
      },
      opts,
    );
    recordDevicePerf(
      {
        artifactHash,
        status: "pass",
        deviceClass: "midrange-android-3yr",
        budgetDigest: PROD_CONTRACT.perf.budgetDigest,
      },
      opts,
    );
    recordLayerDVerdict(
      {
        artifactHash,
        verdict: "approved",
        who: "civi",
        ts: "2026-07-23T00:00:00.000Z",
        referenceTraceSha: PROD_CONTRACT.referenceTraceSha,
      },
      opts,
    );
  }
  return { artifactPath, artifactHash, versionCode };
}

const PROD_CONTRACT = {
  contractVersion: 1,
  frozenBy: "test",
  referenceTraceSha: "sha256:trace-abc",
  scenarioSetSha: "sha256:scen-abc",
  tolerancePolicySha: "sha256:tol-abc",
  loadBearingMapSha: "sha256:lb-abc",
  minCoverage: 0.6,
  perf: { deviceClasses: ["midrange-android-3yr"], budgetDigest: "sha256:budget-abc" },
};

// Approving placeholder stub for tests that target the RELEASE-VERIFY tiers (the placeholder gate
// has its own tests below and in placeholder-verify.test.mjs).
const PH_OK = () => ({ ok: true, binding: "artifact", reason: "stubbed", counts: {}, items: [] });
// ...and a no-op stamp, so a stubbed verdict never writes into the test's ledger.
const NO_STAMP = () => {};

test("parseArgs reads command, store, flow, rollout, flags", () => {
  const a = parseArgs([
    "upload",
    "--store",
    "play",
    "--release",
    "new",
    "--track",
    "beta",
    "--rollout",
    "0.1",
    "--dry-run",
  ]);
  assert.equal(a.cmd, "upload");
  assert.equal(a.store, "play");
  assert.equal(a.flow, "new");
  assert.equal(a.track, "beta");
  assert.equal(a.rollout, 0.1);
  assert.equal(a.dryRun, true);
});

test("parseArgs defaults flow to update and rejects an unknown flow", () => {
  assert.equal(parseArgs(["validate", "--store", "apple"]).flow, "update");
  assert.equal(parseArgs(["validate", "--release", "bogus"]).flow, "update");
});

test("toolStatus degrades in the documented order (ruby then fastlane)", () => {
  assert.deepEqual(toolStatus({ ruby: false, fastlane: false }), {
    ok: false,
    reason: "ruby_missing",
  });
  assert.deepEqual(toolStatus({ ruby: true, fastlane: false }), {
    ok: false,
    reason: "fastlane_missing",
  });
  assert.deepEqual(toolStatus({ ruby: true, fastlane: true }), { ok: true, reason: null });
});

test("detectTool tolerates a runner that always fails (no crash, all false)", () => {
  const t = detectTool(() => ({ ok: false, out: "" }));
  assert.equal(t.ruby, false);
  assert.equal(t.bundler, false);
  assert.equal(t.fastlane, false);
});

test("detectTool probes ruby, bundler, and fastlane and reports each version", () => {
  const t = detectTool((cmd) => ({ ok: true, out: `${cmd} 1.2.3` }));
  assert.equal(t.ruby, true);
  assert.equal(t.bundler, true);
  assert.equal(t.fastlane, true);
  assert.equal(t.bundlerVersion, "bundle 1.2.3");
});

test("fastlaneInvocation prefers bundle exec with a Gemfile, falls back to bare, flags missing bundler", () => {
  assert.deepEqual(fastlaneInvocation({ bundler: true, gemfileExists: true }), {
    mode: "bundle-exec",
    cmd: "bundle",
    args: ["exec", "fastlane"],
  });
  assert.deepEqual(fastlaneInvocation({ bundler: false, gemfileExists: true }), {
    mode: "bundler_missing",
    cmd: null,
    args: [],
  });
  // no Gemfile ⇒ bare fastlane (backward-compatible with pre-guardrail projects)
  assert.deepEqual(fastlaneInvocation({ bundler: true, gemfileExists: false }), {
    mode: "bare",
    cmd: "fastlane",
    args: [],
  });
});

test("uploadToolStatus gates per-invocation (ruby always first; bundle-exec needs bundler not PATH fastlane)", () => {
  const bundleExec = fastlaneInvocation({ bundler: true, gemfileExists: true });
  const bare = fastlaneInvocation({ bundler: true, gemfileExists: false });
  const noBundler = fastlaneInvocation({ bundler: false, gemfileExists: true });
  // ruby missing → ruby_missing regardless of mode
  assert.equal(uploadToolStatus({ ruby: false }, bundleExec).reason, "ruby_missing");
  // bundle-exec: fastlane need NOT be on PATH (it resolves from the bundle) → ready with ruby+bundler
  assert.deepEqual(uploadToolStatus({ ruby: true, bundler: true, fastlane: false }, bundleExec), {
    ok: true,
    reason: null,
  });
  // Gemfile present but bundler absent → bundler_missing
  assert.equal(
    uploadToolStatus({ ruby: true, bundler: false }, noBundler).reason,
    "bundler_missing",
  );
  // bare mode: fastlane must be on PATH
  assert.equal(uploadToolStatus({ ruby: true, fastlane: false }, bare).reason, "fastlane_missing");
  assert.deepEqual(uploadToolStatus({ ruby: true, fastlane: true }, bare), {
    ok: true,
    reason: null,
  });
});

test("gemfileContent pins fastlane and reminds to commit the lock", () => {
  const g = gemfileContent();
  assert.match(g, /gem "fastlane", "2\.227\.0"/);
  assert.match(g, /rubygems\.org/);
  assert.match(g, /Gemfile\.lock/);
});

test("credentialBlockers reports missing env + a service-account path that does not exist", () => {
  const play = loadSpec("play");
  assert.deepEqual(credentialBlockers(play, {}), [
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    "GOOGLE_PLAY_PACKAGE_NAME",
  ]);
  const partial = credentialBlockers(
    play,
    { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "/nope/sa.json", GOOGLE_PLAY_PACKAGE_NAME: "dev.x" },
    () => false,
  );
  assert.equal(partial.length, 1);
  assert.match(partial[0], /file not found/);
  const ok = credentialBlockers(
    play,
    { GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "/x/sa.json", GOOGLE_PLAY_PACKAGE_NAME: "dev.x" },
    () => true,
  );
  assert.deepEqual(ok, []);
});

test("credentialBlockers for apple checks the .p8 path", () => {
  const apple = loadSpec("apple");
  const m = credentialBlockers(
    apple,
    {
      APPLE_ASC_KEY_ID: "k",
      APPLE_ASC_ISSUER_ID: "i",
      APPLE_ASC_KEY_P8: "/nope.p8",
      APPLE_APP_BUNDLE_ID: "dev.x",
    },
    () => false,
  );
  assert.equal(m.length, 1);
  assert.match(m[0], /APPLE_ASC_KEY_P8/);
});

test("uploadArgs builds a supply command with track/rollout/validate", () => {
  const a = uploadArgs("play", {
    packageName: "dev.x",
    track: "production",
    rollout: 0.1,
    serviceAccountJson: "/x/sa.json",
    aab: "/b.aab",
    dryRun: true,
  });
  assert.ok(a.includes("supply"));
  assert.deepEqual(
    [a[a.indexOf("--track") + 1], a[a.indexOf("--rollout") + 1]],
    ["production", "0.1"],
  );
  assert.ok(a.includes("--validate_only"));
});

test("uploadArgs builds a deliver command with verify_only / submit", () => {
  const dry = uploadArgs("apple", { bundleId: "dev.x", dryRun: true });
  assert.ok(dry.includes("deliver") && dry.includes("--verify_only"));
  const submit = uploadArgs("apple", { bundleId: "dev.x", submit: true });
  assert.ok(submit.includes("--submit_for_review"));
});

test("appfile/fastfile content is store-specific and references env", () => {
  assert.match(appfileContent("play"), /GOOGLE_PLAY_SERVICE_ACCOUNT_JSON/);
  assert.match(appfileContent("apple"), /APPLE_APP_BUNDLE_ID/);
  assert.match(fastfileContent("play"), /supply/);
  assert.match(fastfileContent("apple"), /deliver/);
});

test("scaffoldPlan lists metadata dirs + a pinned Gemfile + Appfile/Fastfile", () => {
  const plan = scaffoldPlan(loadSpec("apple"));
  assert.ok(plan.dirs.includes("fastlane/metadata"));
  assert.ok(plan.dirs.some((d) => d.startsWith("fastlane/screenshots")));
  const gemfile = plan.files.find((f) => f.path === "Gemfile");
  assert.ok(gemfile, "Gemfile scaffolded at the project root (where `bundle exec` finds it)");
  assert.match(gemfile.content, /gem "fastlane"/);
  assert.ok(plan.files.some((f) => f.path === "fastlane/Appfile"));
  assert.ok(plan.files.some((f) => f.path === "fastlane/Fastfile"));
});

test("gatherPresent + evaluate: a scaffolded project with real files validates green (play/update)", () => {
  const play = loadSpec("play");
  const tmp = makeTempDir("store-deploy-");
  try {
    const loc = join(tmp, "fastlane", "metadata", "android", "en-US");
    const img = join(loc, "images");
    mkdirSync(join(img, "phoneScreenshots"), { recursive: true });
    writeFileSync(join(loc, "title.txt"), "My Game");
    writeFileSync(join(loc, "short_description.txt"), "A short one");
    writeFileSync(join(loc, "full_description.txt"), "A full description of the game.");
    // real PNGs at the right sizes
    writeFileSync(join(img, "icon.png"), fakePng(512, 512, 6));
    writeFileSync(join(img, "featureGraphic.png"), fakePng(1024, 500, 2));
    writeFileSync(join(img, "phoneScreenshots", "1.png"), fakePng(1080, 1920, 2));
    writeFileSync(join(img, "phoneScreenshots", "2.png"), fakePng(1080, 1920, 2));

    const present = gatherPresent(play, tmp);
    assert.ok(present.fields.title, "title gathered");
    assert.equal(present.assets.icon.length, 1);
    assert.equal(present.assets.phoneScreenshots.length, 2);
    // Play now carries a required runtime-launch gate; a green listing needs launch evidence too.
    const r = evaluateChecklist({
      spec: play,
      flow: "update",
      present,
      runtimeLaunch: { status: "ok" },
    });
    assert.equal(r.summary.ready, true, JSON.stringify(r.summary.blocked));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("gatherPresent on an empty project does not crash and yields a blocked verdict", () => {
  const play = loadSpec("play");
  const tmp = makeTempDir("store-deploy-empty-");
  try {
    const present = gatherPresent(play, tmp);
    const r = evaluateChecklist({ spec: play, flow: "update", present });
    assert.equal(r.summary.ready, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("gatherPresent detects an over-limit title and an alpha feature graphic", () => {
  const play = loadSpec("play");
  const tmp = makeTempDir("store-deploy-bad-");
  try {
    const loc = join(tmp, "fastlane", "metadata", "android", "en-US");
    const img = join(loc, "images");
    mkdirSync(img, { recursive: true });
    writeFileSync(join(loc, "title.txt"), "x".repeat(45));
    writeFileSync(join(img, "featureGraphic.png"), fakePng(1024, 500, 6)); // colorType 6 = has alpha
    const present = gatherPresent(play, tmp);
    assert.equal(present.fields.title.locales["en-US"].chars, 45);
    const r = evaluateChecklist({ spec: play, flow: "update", present });
    assert.equal(r.items.find((i) => i.key === "title").status, "fail");
    assert.equal(r.items.find((i) => i.key === "featureGraphic").status, "fail");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── release-verify gate (fail-closed store boundary) ─────────────────────────

test("verifyTrackClass maps Play track names onto verifier classes", () => {
  assert.equal(verifyTrackClass("internal"), "internal");
  assert.equal(verifyTrackClass("alpha"), "closed");
  assert.equal(verifyTrackClass("beta"), "open");
  assert.equal(verifyTrackClass("production"), "production");
  // an unknown/custom named track never silently downgrades to internal
  assert.equal(verifyTrackClass("my-custom-track"), "closed");
});

test("resolveUploadPlan passes non-Play stores through (iOS deferred — no Android gate)", () => {
  const plan = resolveUploadPlan({
    store: "apple",
    track: "internal",
    root: tmpdir(),
    env: { APPLE_APP_BUNDLE_ID: "dev.x" },
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.mode, "apple");
});

test("upload BLOCKS a Play binary upload with no passing release-verify record", () => {
  const root = makeTempDir("store-upload-norec-");
  try {
    const artifactPath = join(root, "app.aab");
    writeFileSync(artifactPath, "AAB-BYTES"); // artifact exists, but there is NO ledger record
    const plan = resolveUploadPlan({
      store: "play",
      track: "internal",
      artifact: artifactPath,
      root,
      env: {},
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.mode, "upload");
    assert.match(plan.reason, /ledger|record|Tier/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upload PASSES internal with a full record and sets opts.aab (fixes the missing-aab bug)", () => {
  const root = makeTempDir("store-upload-ok-");
  try {
    const { artifactPath } = seedLedger(root, { tiers: ["t0", "t1"] });
    const plan = resolveUploadPlan({
      store: "play",
      track: "internal",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
    });
    assert.equal(plan.ok, true, plan.reason);
    assert.equal(plan.mode, "upload");
    assert.equal(plan.opts.aab, artifactPath);
    // and the built supply command now actually carries --aab (the bug was opts omitting it)
    const cmd = uploadArgs("play", plan.opts);
    assert.equal(cmd[cmd.indexOf("--aab") + 1], artifactPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("upload requires --artifact (or a versionCode) and rejects a non-binary path", () => {
  const root = makeTempDir("store-upload-args-");
  try {
    assert.equal(
      resolveUploadPlan({ store: "play", track: "internal", root, env: {} }).status,
      "artifact_required",
    );
    const txt = join(root, "notes.txt");
    writeFileSync(txt, "x");
    assert.equal(
      resolveUploadPlan({ store: "play", track: "internal", artifact: txt, root, env: {} }).status,
      "artifact_bad_ext",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a direct production binary upload is BLOCKED without Tier 3 (internal evidence is insufficient)", () => {
  const root = makeTempDir("store-upload-prod-");
  try {
    const { artifactPath } = seedLedger(root, { tiers: ["t0", "t1", "i4"] }); // no human ack
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      artifact: artifactPath,
      root,
      env: {},
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /Tier 3 on-device verification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promote-by-versionCode takes no --artifact and requires a matching verified record", () => {
  const root = makeTempDir("store-promote-");
  try {
    // Full production-grade evidence (Tier 0+1+3 + the I4 set) for versionCode 42.
    const { versionCode } = seedLedger(root, { versionCode: 42, tiers: ["t0", "t1", "t3", "i4"] });
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      versionCode,
      artifact: null,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, true, plan.reason);
    assert.equal(plan.mode, "promote");
    assert.equal(plan.opts.versionCode, 42);
    assert.equal(plan.opts.promoteToTrack, "production");
    assert.equal(plan.opts.aab, undefined, "promotion carries no binary");
    const cmd = uploadArgs("play", plan.opts);
    assert.ok(cmd.includes("--track_promote_to") && cmd.includes("--version_code"));
    assert.ok(!cmd.includes("--aab"), "no binary re-upload on a promotion");
    // A versionCode with no ledger record is blocked.
    assert.equal(
      resolveUploadPlan({ store: "play", track: "production", versionCode: 999, root, env: {} })
        .status,
      "no_verified_record",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promote to production is BLOCKED when the referenced versionCode lacks Tier 3", () => {
  const root = makeTempDir("store-promote-weak-");
  try {
    const { versionCode } = seedLedger(root, { versionCode: 7, tiers: ["t0", "t1", "i4"] }); // no human ack
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      versionCode,
      root,
      env: {},
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /Tier 3 on-device verification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promotion cannot target the internal track (promotion is closed|open|production only)", () => {
  const root = makeTempDir("store-promote-int-");
  try {
    seedLedger(root, { versionCode: 3, tiers: ["t0", "t1"] });
    const plan = resolveUploadPlan({
      store: "play",
      track: "internal",
      versionCode: 3,
      root,
      env: {},
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "promote_bad_track");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("computeBundleVerification: null only with NO binary; fail-closed for an unverified play binary", () => {
  const root = makeTempDir("store-bundle-verify-");
  try {
    assert.equal(
      computeBundleVerification({
        store: "play",
        track: "internal",
        artifact: null,
        project: root,
      }),
      null,
      "no binary ⇒ no gate",
    );
    const artifactPath = join(root, "app.aab");
    writeFileSync(artifactPath, "AAB");
    const v = computeBundleVerification({
      store: "play",
      track: "internal",
      artifact: artifactPath,
      project: root,
      placeholderFn: PH_OK,
    });
    assert.equal(v.ok, false, "no ledger ⇒ not verified");
    assert.ok(v.artifactHash.startsWith("sha256:"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── placeholder never-ship gate at the store boundary ────────────────────────

test("apple WITH an artifact is no longer a pass-through: the placeholder gate runs and can block", () => {
  const root = makeTempDir("store-apple-ph-");
  try {
    const artifact = join(root, "app.ipa");
    writeFileSync(artifact, "IPA");
    const calls = [];
    const blocked = resolveUploadPlan({
      store: "apple",
      track: "internal",
      artifact,
      root,
      env: { APPLE_APP_BUNDLE_ID: "dev.x" },
      placeholderFn: (a) => {
        calls.push(a);
        return { ok: false, binding: "source", reason: "placeholder gate BLOCKED (stub)" };
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, "placeholder_blocked");
    // an App Store submission evaluates as production; --testflight evaluates as internal
    assert.equal(calls[0].trackClass, "production");
    const tf = resolveUploadPlan({
      store: "apple",
      track: "internal",
      artifact,
      testflight: true,
      root,
      env: {},
      placeholderFn: (a) => {
        calls.push(a);
        return { ok: true, binding: "artifact", reason: "ok" };
      },
      // The iOS lane writes no release-verify record yet, so the policy would block; stub it to
      // isolate what this test is about. The separate NEGATIVE test below proves that a real
      // non-Play production submission with no record IS refused.
      verifyFn: () => ({ ok: true, reason: "stubbed" }),
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(tf.ok, true);
    assert.equal(calls[1].trackClass, "internal");
    // metadata-only (no artifact) still passes through — nothing shipped, nothing to gate
    const meta = resolveUploadPlan({ store: "apple", track: "internal", root, env: {} });
    assert.equal(meta.ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── an iOS binary blocks LEGIBLY, not with an Android-shaped error ───────────
// The release-policy requirement table is Android-shaped (manifestGate, packageAudit, launchSmoke,
// Tier 3) and no harness tool records any of those tiers for an .ipa, so an iOS binary upload through
// this orchestrator blocks by construction. That is the right answer; the wrong part was the operator
// reading "Tier 0 manifest gate not satisfied" about an iOS file and hunting for a record no tool can
// write. These tests pin the note that says so — and pin that it does NOT loosen anything.

test("artifactKind names the three artifact extensions and nothing else", () => {
  assert.equal(artifactKind("out/release.aab"), "aab");
  assert.equal(artifactKind("out/dbg.APK"), "apk");
  assert.equal(artifactKind("/tmp/ipa/Game.ipa"), "ipa");
  assert.equal(artifactKind("Game.ipa.txt"), null);
  assert.equal(artifactKind(null), null);
});

test("the iOS note attaches to an .ipa only, and names the route that does work", () => {
  assert.equal(iosUploadNote("release.aab"), "");
  const note = iosUploadNote("Game.ipa");
  assert.match(note, /blocks by construction/);
  assert.match(note, /ios-ci-init\.mjs/);
  assert.match(note, /verify-ipa\.mjs/);
  assert.match(note, /LISTING\/metadata, which needs no --artifact/);
});

test("a blocked iOS binary upload carries the note; a blocked Android one does not", () => {
  const root = makeTempDir("store-ios-note-");
  try {
    const ipa = join(root, "Game.ipa");
    writeFileSync(ipa, "IPA");
    const unverified = resolveUploadPlan({
      store: "apple",
      track: "internal",
      artifact: ipa,
      testflight: true,
      root,
      env: {},
      placeholderFn: () => ({ ok: true, binding: "artifact", reason: "ok" }),
      verifyFn: () => ({ ok: false, reason: "Tier 0 manifest gate not satisfied" }),
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(unverified.ok, false, "the note must not turn a block into a pass");
    assert.equal(unverified.status, "unverified");
    assert.match(unverified.reason, /Tier 0 manifest gate not satisfied \| iOS:/);
    // The placeholder branch gets it too — pck-parse cannot read an .ipa, so that refusal is the one
    // an operator hits first and the least self-explanatory.
    const blocked = resolveUploadPlan({
      store: "apple",
      track: "internal",
      artifact: ipa,
      root,
      env: {},
      placeholderFn: () => ({ ok: false, binding: "none", reason: "placeholder gate BLOCKED" }),
    });
    assert.equal(blocked.status, "placeholder_blocked");
    assert.match(blocked.reason, /iOS: no harness tool records/);
    // A PASSING iOS plan is unchanged — the note is attached to refusals only.
    const passing = resolveUploadPlan({
      store: "apple",
      track: "internal",
      artifact: ipa,
      testflight: true,
      root,
      env: { APPLE_APP_BUNDLE_ID: "dev.x" },
      placeholderFn: () => ({ ok: true, binding: "artifact", reason: "ok" }),
      verifyFn: () => ({ ok: true, reason: "stubbed" }),
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(passing.ok, true);
    assert.equal(/iOS: no harness tool/.test(passing.reason ?? ""), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── FINDING #1 — the shipping gate must consult the I4 verdicts ──────────────
// End-to-end at the store boundary, not at the verifier: resolveUploadPlan is what cmdUpload calls.

test("NEGATIVE: a production upload is REFUSED when conformance was never run", () => {
  const root = makeTempDir("store-e2e-noconf-");
  try {
    // Everything else present: Tier 0/1/3, package audit, placeholder, perf, Layer D, contract.
    const { artifactPath, artifactHash } = seedLedger(root, {
      versionCode: 11,
      tiers: ["t0", "t1", "t3", "i4"],
    });
    // ...then wipe the conformance verdict the way an artifact that never ran I4 would look.
    recordConformanceGate(
      { artifactHash, ok: false, status: "unverifiable", binding: "none", reason: "no device" },
      { root, now: FIXED },
    );
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "unverified");
    assert.match(plan.reason, /conformanceGate/);
    assert.match(plan.reason, /unverifiable/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: a production upload is REFUSED when device performance is unmeasured", () => {
  const root = makeTempDir("store-e2e-noperf-");
  try {
    const { artifactPath, artifactHash } = seedLedger(root, {
      versionCode: 12,
      tiers: ["t0", "t1", "t3", "i4"],
    });
    recordDevicePerf(
      { artifactHash, status: "unverifiable", reason: "no device attached" },
      { root, now: FIXED },
    );
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /devicePerf/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: a PROMOTION to production is refused on the same missing I4 evidence", () => {
  const root = makeTempDir("store-e2e-promo-");
  try {
    const { versionCode, artifactHash } = seedLedger(root, {
      versionCode: 13,
      tiers: ["t0", "t1", "t3", "i4"],
    });
    recordConformanceGate(
      { artifactHash, ok: false, status: "fail", binding: "artifact" },
      { root, now: FIXED },
    );
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      versionCode,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "verification_failed");
    assert.match(plan.reason, /conformanceGate/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: the BUNDLE path is refused on the same evidence (a folder in front is not a bypass)", () => {
  const root = makeTempDir("store-e2e-bundle-");
  try {
    const { artifactPath, artifactHash } = seedLedger(root, {
      versionCode: 14,
      tiers: ["t0", "t1", "t3", "i4"],
    });
    recordDevicePerf({ artifactHash, status: "fail" }, { root, now: FIXED });
    const v = computeBundleVerification({
      store: "play",
      track: "production",
      artifact: artifactPath,
      project: root,
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(v.ok, false);
    assert.match(v.reason, /devicePerf/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: a non-Play PRODUCTION submission with no release record is refused, not passed through", () => {
  const root = makeTempDir("store-e2e-apple-");
  try {
    const artifact = join(root, "app.ipa");
    writeFileSync(artifact, "IPA");
    const plan = resolveUploadPlan({
      store: "apple",
      track: "production",
      artifact,
      root,
      env: { APPLE_APP_BUNDLE_ID: "dev.x" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "unverified");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fully-evidenced production upload PASSES — the gate scopes, it does not trap", () => {
  const root = makeTempDir("store-e2e-ok-");
  try {
    const { artifactPath } = seedLedger(root, {
      versionCode: 15,
      tiers: ["t0", "t1", "t3", "i4"],
    });
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: PH_OK,
      recordPlaceholderFn: NO_STAMP,
    });
    assert.equal(plan.ok, true, plan.reason);
    assert.equal(plan.opts.aab, artifactPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Play binary upload with full release-verify evidence is still BLOCKED by the placeholder gate", () => {
  const root = makeTempDir("store-ph-block-");
  try {
    const { artifactPath } = seedLedger(root, { tiers: ["t0", "t1"] });
    const plan = resolveUploadPlan({
      store: "play",
      track: "internal",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: () => ({ ok: false, binding: "artifact", reason: "1 unknown art digest" }),
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "placeholder_blocked");
    assert.match(plan.reason, /unknown art digest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Play promotion (no --artifact) resolves the placeholder gate THROUGH the recorded artifact", () => {
  const root = makeTempDir("store-ph-promote-");
  try {
    const { artifactPath, versionCode } = seedLedger(root, {
      versionCode: 42,
      tiers: ["t0", "t1", "t3"],
    });
    const seen = [];
    const plan = resolveUploadPlan({
      store: "play",
      track: "production",
      versionCode,
      artifact: null,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
      placeholderFn: (a) => {
        seen.push(a);
        return { ok: false, binding: "artifact", reason: "provisional art in recorded artifact" };
      },
    });
    assert.equal(plan.ok, false);
    assert.equal(plan.status, "placeholder_blocked");
    assert.equal(seen[0].artifactPath, artifactPath, "gate re-reads the RECORDED artifact");
    assert.equal(seen[0].trackClass, "production");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("computeBundleVerification gates the manual-bundle/browser tiers for BOTH stores", () => {
  const root = makeTempDir("store-ph-bundle-");
  try {
    const artifact = join(root, "app.aab");
    writeFileSync(artifact, "AAB");
    // non-Play with a binary: placeholder verdict alone decides (the old pass-through hole)
    const apple = computeBundleVerification({
      store: "apple",
      track: "production",
      artifact: join(root, "app.ipa"),
      project: root,
      hashFn: () => "sha256:x",
      placeholderFn: () => ({ ok: false, binding: "source", reason: "source binding refused" }),
    });
    assert.equal(apple.ok, false);
    assert.match(apple.reason, /source binding refused/);
    // Play: release-verify PASSES but the placeholder gate blocks ⇒ combined verdict blocks
    const play = computeBundleVerification({
      store: "play",
      track: "internal",
      artifact,
      project: root,
      verifyFn: () => ({ ok: true, reason: "verified", record: null }),
      placeholderFn: () => ({ ok: false, binding: "artifact", reason: "greybox digest present" }),
    });
    assert.equal(play.ok, false);
    assert.match(play.reason, /greybox digest present/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// same PNG builder as store-spec.test (IHDR width/height/colorType at fixed offsets)
function fakePng(width, height, colorType) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4);
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8;
  ihdr[17] = colorType;
  return Buffer.concat([sig, ihdr, Buffer.from([0, 0, 0])]);
}

// ── the metadata root and the toolchain root are two roots (I071) ────────────
// `--project` set BOTH, which cannot run end-to-end in a gameDir layout: the fastlane tree lives under
// Game/ while the Gemfile that pins the fastlane version is elsewhere. `--project .` resolved metadata
// and died in `bundle exec`; `--project Game` fixed bundler and blocked on every listing item.

test("both roots DEFAULT to --project, so every existing invocation is unchanged", () => {
  const a = parseArgs(["validate", "--store", "play", "--project", "C:/repo/Game"], "C:/cwd");
  assert.equal(a.metadataRoot, a.project);
  assert.equal(a.toolchainRoot, a.project);
  // With no --project at all, both fall back to the cwd exactly as before.
  const b = parseArgs(["preflight"], "C:/cwd");
  assert.equal(b.metadataRoot, b.project);
  assert.equal(b.toolchainRoot, b.project);
});

test("the roots can be split independently, and each overrides --project", () => {
  // Real absolute paths of this system ("C:/repo" is a relative path on Linux and a Mac), then
  // relative ones, which count from the folder the command runs in.
  const cwd = path.resolve("/somewhere/else");
  for (const [repo, game, base] of [
    [path.resolve("/repo"), path.resolve("/repo/Game"), "/"],
    ["repo", "repo/Game", cwd],
  ]) {
    const full = (p) => path.resolve(base, p);
    const both = ["--metadata-root", game, "--toolchain-root", game];
    const a = parseArgs(["upload", "--store", "play", "--project", repo, ...both], cwd);
    assert.equal(a.metadataRoot, full(game));
    assert.equal(a.toolchainRoot, full(game));
    assert.equal(a.project, full(repo), "--project is left intact as the ledger root");
    // One at a time: the unspecified root still follows --project.
    const b = parseArgs(["upload", "--project", repo, "--metadata-root", game], cwd);
    assert.equal(b.metadataRoot, full(game));
    assert.equal(b.toolchainRoot, full(repo));
  }
});

test("only the Gemfile pair is scaffolded at the TOOLCHAIN root", () => {
  assert.equal(isToolchainFile("Gemfile"), true);
  assert.equal(isToolchainFile("Gemfile.lock"), true);
  assert.equal(isToolchainFile("fastlane/Fastfile"), false);
  assert.equal(isToolchainFile("fastlane/metadata/android/en-US/title.txt"), false);
  // Every non-Gemfile entry the scaffolder plans is metadata, i.e. nothing else moves roots.
  for (const f of scaffoldPlan(loadSpec("play")).files)
    if (!/^Gemfile/.test(f.path)) assert.equal(isToolchainFile(f.path), false, f.path);
});

// ── safe-by-default publishing (the listing is never carried by a binary upload) ──────────────
// Play listing text and images are APP-LEVEL, not per-track: with the four skips unset, an
// internal-track AAB upload republishes the local fastlane tree onto the PRODUCTION listing.

// The value fastlane sees for a `--flag value` pair.
function flagValue(argv, flag) {
  const i = argv.indexOf(`--${flag}`);
  return i < 0 ? undefined : argv[i + 1];
}

test("uploadArgs: a Play binary upload skips ALL listing content by default", () => {
  const a = uploadArgs("play", {
    packageName: "dev.x",
    track: "internal",
    aab: "/b.aab",
    serviceAccountJson: "/x/sa.json",
  });
  for (const f of SUPPLY_METADATA_SKIPS)
    assert.equal(flagValue(a, f), "true", `${f} must default to true — the incident flag`);
  assert.ok(a.includes("--aab"), "the binary is still uploaded");
});

test("uploadArgs: a Play PROMOTION also carries the skips (it re-runs supply)", () => {
  const a = uploadArgs("play", {
    packageName: "dev.x",
    promoteToTrack: "production",
    versionCode: 42,
  });
  for (const f of SUPPLY_METADATA_SKIPS) assert.equal(flagValue(a, f), "true");
  assert.ok(!a.includes("--aab"));
});

test("uploadArgs: --publish-metadata emits an EXPLICIT false, never an omission", () => {
  const a = uploadArgs("play", { packageName: "dev.x", track: "internal", publishMetadata: true });
  for (const f of SUPPLY_METADATA_SKIPS)
    assert.equal(
      flagValue(a, f),
      "false",
      // Omitting the flag would leave the generated Supplyfile's `true` in force and silently
      // no-op the publish the caller explicitly asked for. Explicit in BOTH directions.
      `${f} must be explicitly false on an opt-in publish, so it overrides the Supplyfile`,
    );
});

test("uploadArgs: Apple deliver skips metadata + screenshots by default, opts in explicitly", () => {
  const def = uploadArgs("apple", { bundleId: "dev.x" });
  assert.equal(flagValue(def, "skip_metadata"), "true");
  assert.equal(flagValue(def, "skip_screenshots"), "true");
  const optIn = uploadArgs("apple", { bundleId: "dev.x", publishMetadata: true });
  assert.equal(flagValue(optIn, "skip_metadata"), "false");
  assert.equal(flagValue(optIn, "skip_screenshots"), "false");
});

test("apple uploadArgs carries app_version and both screenshot switches", () => {
  const textOnly = uploadArgs("apple", {
    bundleId: "dev.x",
    publishMetadata: true,
    appVersion: "1.2.0",
    skipScreenshots: true,
  });
  assert.equal(flagValue(textOnly, "app_version"), "1.2.0");
  assert.equal(flagValue(textOnly, "skip_metadata"), "false");
  assert.equal(flagValue(textOnly, "skip_screenshots"), "true");
  assert.equal(flagValue(textOnly, "overwrite_screenshots"), "false");
  const replace = uploadArgs("apple", {
    bundleId: "dev.x",
    publishMetadata: true,
    overwriteScreenshots: true,
  });
  assert.equal(flagValue(replace, "skip_screenshots"), "false");
  assert.equal(flagValue(replace, "overwrite_screenshots"), "true");
  assert.equal(replace.includes("--app_version"), false, "no version named, none passed");
  // A binary-only push never overwrites screenshots, whatever was asked.
  const binary = uploadArgs("apple", { bundleId: "dev.x", overwriteScreenshots: true });
  assert.equal(flagValue(binary, "skip_screenshots"), "true");
  assert.equal(flagValue(binary, "overwrite_screenshots"), "false");
});

test("parseArgs reads the Apple listing flags", () => {
  const a = parseArgs([
    "upload",
    "--store",
    "apple",
    "--app-version",
    "1.2.0",
    "--skip-screenshots",
    "--overwrite-screenshots",
  ]);
  assert.equal(a.appVersion, "1.2.0");
  assert.equal(a.skipScreenshots, true);
  assert.equal(a.overwriteScreenshots, true);
  assert.notEqual(parseArgs(["upload"]).overwriteScreenshots, true);
});

test("gatherPresent lists the Apple app-level files it finds", () => {
  const tmp = makeTempDir("pd-store-applevel-");
  try {
    mkdirSync(join(tmp, "fastlane/metadata/review_information"), { recursive: true });
    writeFileSync(join(tmp, "fastlane/metadata/copyright.txt"), "2026 Studio\n");
    writeFileSync(join(tmp, "fastlane/metadata/review_information/notes.txt"), "n\n");
    const present = gatherPresent(loadSpec("apple"), tmp);
    assert.deepEqual(present.appLevel, ["copyright.txt", "review_information/notes.txt"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseArgs: --publish-metadata is off unless asked for in so many words", () => {
  assert.equal(parseArgs(["upload", "--store", "play"]).publishMetadata, false);
  assert.equal(
    parseArgs(["upload", "--store", "play", "--publish-metadata"]).publishMetadata,
    true,
  );
  assert.equal(parseArgs(["upload", "--publish_metadata"]).publishMetadata, true);
});

test("the generated Supplyfile defaults every listing switch to skip", () => {
  const s = supplyfileContent();
  for (const f of SUPPLY_METADATA_SKIPS) assert.match(s, new RegExp(`^${f}\\(true\\)$`, "m"));
  assert.match(
    s,
    /APP-LEVEL/,
    "it says WHY, so nobody flips them back without knowing the blast radius",
  );
  assert.match(s, /--publish-metadata/, "and names the sanctioned opt-in path");
});

test("the generated Play Fastfile is two lanes: binary-only deploy + a guarded listing lane", () => {
  const f = fastfileContent("play");
  // Self-documenting about which mode each lane is in.
  assert.match(f, /MODE: binary only/);
  assert.match(f, /MODE: listing publish/);
  const [deploy, publish] = f.split("lane :publish_listing");
  for (const flag of SUPPLY_METADATA_SKIPS) {
    assert.match(deploy, new RegExp(`${flag}: true`), `deploy lane must set ${flag}: true`);
    assert.match(publish, new RegExp(`${flag}: false`), `publish lane must set ${flag}: false`);
  }
  // The action does not read Supplyfile, so the lane cannot rely on it.
  assert.match(f, /does not read Supplyfile/);
  assert.match(
    publish,
    /pd_with_release\(:publish_listing/,
    "the listing lane runs only on a typed approval",
  );
  assert.doesNotMatch(f, /o\[:confirm\]/, "no agent-passable confirm flag");
  assert.match(publish, /skip_upload_aab: true/);
});

test("the generated Apple Fastfile splits the same two modes", () => {
  const f = fastfileContent("apple");
  const [deploy, publish] = f.split("lane :publish_listing");
  assert.match(deploy, /skip_metadata: true/);
  assert.match(deploy, /skip_screenshots: true/);
  assert.match(publish, /UI\.user_error!/);
  assert.match(publish, /skip_binary_upload: true/);
  assert.match(publish, /skip_metadata: false/);
});

test("scaffoldPlan ships the Supplyfile for Play (the config file the supply CLI reads)", () => {
  const play = scaffoldPlan(loadSpec("play"));
  const sf = play.files.find((f) => f.path === "fastlane/Supplyfile");
  assert.ok(sf, "a fresh Play project must be safe before anyone types a command");
  assert.match(sf.content, /skip_upload_metadata\(true\)/);
  // `deliver` has no Supplyfile analogue — its skips are set inline on every invocation instead.
  assert.equal(
    scaffoldPlan(loadSpec("apple")).files.some((f) => f.path === "fastlane/Supplyfile"),
    false,
  );
});

// ── the WIRED path (the one the incident took) ────────────────────────────────
// Fixing only the generated Fastfile would leave the real upload path unprotected: store-deploy never
// calls the deploy lane, it spawns `supply` itself. preparePush is everything cmdUpload does between
// the release-verify verdict and that spawn; it is exercised here against a real tmp project (no CLI
// spawn — cmdUpload's detectTool probe costs ~41s on a box with Ruby+fastlane actually installed).
function seedListingTree(root) {
  const loc = join(root, "fastlane", "metadata", "android", "en-US");
  mkdirSync(join(loc, "images", "phoneScreenshots"), { recursive: true });
  mkdirSync(join(loc, "changelogs"), { recursive: true });
  writeFileSync(join(loc, "title.txt"), "My Game");
  writeFileSync(join(loc, "short_description.txt"), "A short one");
  writeFileSync(join(loc, "full_description.txt"), "A full description of the game.");
  writeFileSync(join(loc, "changelogs", "42.txt"), "Fixes.");
  writeFileSync(join(loc, "images", "icon.png"), fakePng(512, 512, 6));
  writeFileSync(join(loc, "images", "featureGraphic.png"), fakePng(1024, 500, 2));
  for (const n of ["1.png", "2.png"])
    writeFileSync(join(loc, "images", "phoneScreenshots", n), fakePng(1080, 1920, 2));
  return loc;
}

test("preparePush: a real push snapshots the listing tree and lands two ledger rows", () => {
  const root = makeTempDir("store-prepare-");
  try {
    const { artifactPath } = seedLedger(root, { tiers: ["t0", "t1"] });
    seedListingTree(root);
    const plan = resolveUploadPlan({
      store: "play",
      track: "internal",
      artifact: artifactPath,
      root,
      env: { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" },
    });
    assert.equal(plan.ok, true, plan.reason);
    const args = {
      project: root,
      metadataRoot: root,
      store: "play",
      track: "internal",
      flow: "update",
      rollout: 0.1,
      dryRun: false,
      publishMetadata: false,
    };
    const command = `fastlane ${uploadArgs("play", { ...plan.opts, publishMetadata: false }).join(" ")}`;
    // The command actually spawned carries the skips — the fix has to hold HERE, not only in the lane.
    for (const f of SUPPLY_METADATA_SKIPS) assert.match(command, new RegExp(`--${f} true`));

    const prepared = preparePush({ args, spec: loadSpec("play"), plan, command });
    assert.equal(prepared.ok, true, prepared.reason);
    assert.equal(prepared.snapshot.ok, true);
    assert.equal(prepared.snapshot.fileCount, 8);
    assert.equal(prepared.snapshot.textCopied, 4, "the four .txt files are copied verbatim");
    assert.equal(existsSync(join(prepared.snapshot.dir, "manifest.json")), true);

    recordPublishResult({ root, id: prepared.row.id, status: "uploaded", exit: 0 });
    const rows = readLedger(root);
    assert.deepEqual(
      rows.map((r) => r.kind),
      ["publish", "result"],
    );
    assert.equal(rows[0].publishMetadata, false);
    assert.equal(rows[0].artifact.path, artifactPath);
    assert.equal(
      rows[0].artifact.versionCode,
      42,
      "the versionCode comes off the release-verify record for this exact artifact",
    );
    assert.match(rows[0].artifact.sha256, /^sha256:[0-9a-f]{64}$/);
    assert.equal(rows[0].metadata.snapshotId, prepared.snapshot.id);
    assert.equal(rows[0].metadata.files.length, 8, "every file in scope is hashed in the record");
    assert.equal(rows[0].command, command);
    assert.equal(rows[1].id, rows[0].id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("preparePush: a metadata publish is BLOCKED when the listing tree cannot be snapshotted", () => {
  const root = makeTempDir("store-prepare-block-");
  try {
    // No fastlane tree at all ⇒ nothing to snapshot ⇒ nothing may be published.
    const args = {
      project: root,
      metadataRoot: root,
      store: "play",
      track: "production",
      flow: "update",
      dryRun: false,
      publishMetadata: true,
    };
    const plan = { mode: "upload", opts: {} };
    const blocked = preparePush({ args, spec: loadSpec("play"), plan, command: "fastlane supply" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, "snapshot_required");
    assert.match(blocked.reason, /before-push snapshot/);
    assert.deepEqual(
      readLedger(root),
      [],
      "a blocked publish writes no push row — nothing was sent",
    );

    // The same missing snapshot does NOT block a binary-only push: it ships no listing bytes.
    const binaryOnly = preparePush({
      args: { ...args, publishMetadata: false },
      spec: loadSpec("play"),
      plan,
      command: "fastlane supply",
    });
    assert.equal(binaryOnly.ok, true);
    // …and the failed snapshot is RECORDED rather than papered over.
    assert.match(readLedger(root)[0].metadata.error, /no listing files found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("preparePush: a dry run resolves the tree hash but writes no snapshot to disk", () => {
  const root = makeTempDir("store-prepare-dry-");
  try {
    seedListingTree(root);
    const prepared = preparePush({
      args: {
        project: root,
        metadataRoot: root,
        store: "play",
        track: "internal",
        flow: "update",
        dryRun: true,
        publishMetadata: true,
      },
      spec: loadSpec("play"),
      plan: { mode: "upload", opts: {} },
      command: "fastlane supply --validate_only true",
    });
    assert.equal(prepared.ok, true);
    assert.equal(prepared.snapshot.written, false);
    assert.ok(prepared.snapshot.treeHash);
    assert.equal(
      existsSync(join(root, ".playdreams", "var", "release", "publish-snapshots")),
      false,
    );
    assert.equal(readLedger(root)[0].dryRun, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the tool probe timeout is generous enough for a cold Windows fastlane, and configurable", () => {
  // `fastlane --version` measured ~21.6s cold; the old 15s cap reported fastlane_missing for a
  // fastlane that was installed and working.
  assert.ok(TOOL_PROBE_TIMEOUT_MS >= 30000, `probe timeout too tight: ${TOOL_PROBE_TIMEOUT_MS}ms`);
});

test("resolveDeployEnv: target project beats the harness root; a missing publisher file is an env_config error", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const { resolveDeployEnv } = await import("./store-deploy.mjs");
  const own = makeTempDir("sd-own-");
  const target = makeTempDir("sd-target-");
  writeFileSync(join(own, ".env"), "GOOGLE_PLAY_PACKAGE_NAME=harness.pkg\nAPPLE_TEAM_ID=T1\n");
  writeFileSync(join(target, ".env"), "GOOGLE_PLAY_PACKAGE_NAME=game.pkg\n");
  const ok = resolveDeployEnv({ project: target, ownProj: own, osEnv: {} });
  assert.equal(ok.env.GOOGLE_PLAY_PACKAGE_NAME, "game.pkg");
  assert.equal(ok.env.APPLE_TEAM_ID, "T1");
  writeFileSync(join(target, ".env"), `PUBLISHER_ENV_FILE=${NOWHERE}\n`);
  const bad = resolveDeployEnv({ project: target, ownProj: own, osEnv: {} });
  assert.deepEqual(Object.keys(bad.error).sort(), ["code", "detail", "error"]);
  assert.equal(bad.error.error, "env_config");
  assert.equal(bad.error.code, "PUBLISHER_MISSING");
});

test("an UNREGISTERED publisher key never reaches the fastlane child (entry wiring + real spawn)", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir, spawnEnvForTests } = await import("./lib/test-tmp.mjs");
  const { spawnSync } = await import("./lib/env-child.mjs");
  const { applyDeployEnv, fastlaneSpawnOptions } = await import("./store-deploy.mjs");
  const base = makeTempDir("sd-pub-");
  const [home, studio, own, target] = ["home", "studio", "own", "target"].map((d) => {
    mkdirSync(join(base, d));
    return join(base, d);
  });
  const pub = join(studio, ".env.publisher");
  writeFileSync(pub, "NEW_VENDOR_TOKEN=fake-canary-newvendor-77\nGOOGLE_PLAY_PACKAGE_NAME=p.kg\n", {
    mode: 0o600,
  });
  writeFileSync(join(target, ".env"), `PUBLISHER_ENV_FILE=${pub}\n`);
  const pathCtx = { platform: process.platform, home, osEnv: {} };
  const env = spawnEnvForTests({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
  const r = applyDeployEnv({ project: target, ownProj: own, osEnv: env, target: env, pathCtx });
  assert.equal(r.error, undefined);
  assert.equal(env.NEW_VENDOR_TOKEN, "fake-canary-newvendor-77"); // the entry copies it in…
  const probe =
    "process.stdout.write(JSON.stringify({v: process.env.NEW_VENDOR_TOKEN ?? null, p: process.env.GOOGLE_PLAY_PACKAGE_NAME ?? null}))";
  const run = (opts) =>
    spawnSync(process.execPath, ["-e", probe], {
      ...opts,
      env,
      shell: false,
      stdio: "pipe",
      encoding: "utf8",
    });
  // …but fastlane never sees it: explicit scrub set, and fail-closed without one.
  const withScrub = JSON.parse(run(fastlaneSpawnOptions({ cwd: target, scrub: r.scrub })).stdout);
  assert.deepEqual(withScrub, { v: null, p: "p.kg" });
  const noScrub = JSON.parse(run(fastlaneSpawnOptions({ cwd: target })).stdout);
  assert.deepEqual(noScrub, { v: null, p: "p.kg" });
});

// A FAKE fastlane (and a fake probe target): a shim that records argv + selected env, like the real
// Ruby .bat / npm-style .cmd shims that forward %* (POSIX: "$@").
async function fakeTool(dir, name, marker) {
  const { chmodSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const js = join(dir, `${name}.js`);
  writeFileSync(
    js,
    `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");process.stdout.write(JSON.stringify({argv: process.argv.slice(2), o: process.env.OPENAI_API_KEY ?? null, n: process.env.NEW_VENDOR_TOKEN ?? null, g: process.env.GOOGLE_PLAY_PACKAGE_NAME ?? null}))`,
  );
  if (process.platform === "win32")
    writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${js}" %*\r\n`);
  else {
    writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    chmodSync(join(dir, name), 0o755);
  }
}

test("fastlane spawn: injection strings and %VAR% in user flags reach fastlane VERBATIM; keep-list intact", async () => {
  const { existsSync, mkdirSync } = await import("node:fs");
  const { delimiter, join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const { runFastlane } = await import("./store-deploy.mjs");
  const base = makeTempDir("sd-fake-fl-");
  const bin = join(base, "bin");
  const work = join(base, "work");
  mkdirSync(bin);
  mkdirSync(work);
  await fakeTool(bin, "fastlane", join(base, "ran.txt"));
  const pwned = join(base, "pwned.txt");
  const hostile = [`x" & echo pwned> "${pwned}" & rem "`, "%OPENAI_API_KEY%", "a|b", 'q\\"z'];
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    SystemRoot: process.env.SystemRoot,
    OPENAI_API_KEY: "fake-canary-sd-openai-1",
    NEW_VENDOR_TOKEN: "fake-canary-sd-vendor-2",
    GOOGLE_PLAY_PACKAGE_NAME: "p.kg",
  };
  const r = runFastlane({
    inv: { cmd: "fastlane", args: [] },
    argsList: ["supply", "--track", ...hostile],
    cwd: work, // outside bin: a PATH hit inside the cwd is refused by design
    scrub: new Set(["NEW_VENDOR_TOKEN"]),
    env,
    stdio: "pipe",
  });
  assert.equal(existsSync(pwned), false, "an injected command ran");
  const got = JSON.parse(String(r.stdout));
  assert.deepEqual(got.argv, ["supply", "--track", ...hostile]);
  assert.deepEqual([got.o, got.n, got.g], [null, null, "p.kg"]); // keep-list: GOOGLE_PLAY_* only
});

test("tool probe: a bare name is never resolved from the current directory; PATH still works", async () => {
  const { existsSync, mkdirSync } = await import("node:fs");
  const { delimiter, join } = await import("node:path");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const { toolProbe } = await import("./store-deploy.mjs");
  const base = makeTempDir("sd-probe-");
  const hostile = join(base, "hostile");
  const bin = join(base, "bin");
  for (const d of [hostile, bin]) mkdirSync(d);
  const marker = join(base, "hijacked.txt");
  await fakeTool(hostile, "pdprobe-hijack", marker);
  const sys = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  const r = toolProbe("pdprobe-hijack", ["--version"], { cwd: hostile, env: sys });
  assert.equal(r.ok, false);
  assert.equal(existsSync(marker), false, "the probe ran a binary from the current directory");
  await fakeTool(bin, "pdprobe-onpath", join(base, "onpath.txt"));
  const env = { ...sys, PATH: `${bin}${delimiter}${process.env.PATH}` };
  assert.equal(toolProbe("pdprobe-onpath", ["--version"], { cwd: hostile, env }).ok, true);
});

test("fastlane receives its credentials and nothing else; deprecated names are back-filled", async () => {
  const { readFileSync } = await import("node:fs");
  const { FASTLANE_KEEP } = await import("./store-deploy.mjs");
  const { childEnv } = await import("./lib/env-child.mjs");
  const base = {
    PATH: "/bin",
    APPLE_ASC_KEY_ID: "k",
    APPLE_ASC_KEY_P8: "/keys/a.p8",
    GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "/keys/sa.json",
    OPENAI_API_KEY: "fake-o",
    SLACK_BOT_TOKEN: "fake-s",
  };
  const out = childEnv({ base, keep: FASTLANE_KEEP, legacyNames: true });
  assert.equal(out.APPLE_ASC_KEY_ID, "k");
  assert.equal(out.ASC_KEY_ID, "k");
  assert.equal(out.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, "/keys/sa.json");
  assert.equal(out.OPENAI_API_KEY, undefined);
  assert.equal(out.SLACK_BOT_TOKEN, undefined);
  const src = readFileSync(new URL("./store-deploy.mjs", import.meta.url), "utf8");
  assert.match(src, /keepEnv:\s*FASTLANE_KEEP,\s*legacyNames:\s*true/);
});

// ── UNITY (B17): the store gate grades a Unity AAB and confines its override to internal ──────────
test("upload: a Unity AAB with Unity-native Tier 0 + an internal override PASSES internal, BLOCKS production", () => {
  const root = makeTempDir("store-upload-unity-");
  try {
    const artifactPath = join(root, "revive.aab");
    writeFileSync(artifactPath, "UNITY-AAB-BYTES");
    const artifactHash = sha256File(artifactPath);
    const opts = { root, now: FIXED };
    recordUnityManifestGate(
      {
        artifactHash,
        ok: true,
        checked: 9,
        projectChecked: 2,
        manifestDigest: "sha256:unity-m",
        packageName: "com.studio.revive",
        versionCode: 12,
        artifactPath,
      },
      opts,
    );
    const override = (track, extra = {}) => ({
      artifactHash,
      versionCode: 12,
      store: "play",
      track,
      approvedBy: "civi",
      requirements: ["launchSmoke"],
      expiresAt: "2999-01-01T00:00:00.000Z",
      ...extra,
    });
    recordOverride({ artifactHash, override: override("internal") }, opts);
    const plan = (track) =>
      resolveUploadPlan({
        store: "play",
        track,
        artifact: artifactPath,
        root,
        env: { GOOGLE_PLAY_PACKAGE_NAME: "com.studio.revive" },
        placeholderFn: PH_OK,
        recordPlaceholderFn: NO_STAMP,
      });
    const internal = plan("internal");
    assert.equal(internal.ok, true, internal.reason);
    assert.equal(internal.opts.aab, artifactPath);

    recordOverride(
      { artifactHash, override: override("production", { acknowledgedRisk: true }) },
      opts,
    );
    const prod = plan("production");
    assert.equal(prod.ok, false);
    assert.match(prod.reason, /Unity interim rule/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── B22 / I044: `--project Game` writes the ledger + snapshots at the REPO root ────────────────────
test("preparePush: --project Game resolves the publish ledger and snapshot to the repo root", () => {
  const repo = makeTempDir("store-ledger-root-");
  mkdirSync(join(repo, ".playdreams"), { recursive: true });
  writeFileSync(join(repo, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  const game = join(repo, "Game");
  seedListingTree(game);
  const args = parseArgs(
    ["upload", "--store", "play", "--project", game, "--publish-metadata"],
    repo,
  );
  const prepared = preparePush({
    args,
    spec: loadSpec("play"),
    plan: { mode: "upload", opts: {} },
    command: "fastlane supply",
  });
  assert.equal(prepared.ok, true, prepared.reason);
  assert.equal(prepared.root, path.resolve(repo));
  assert.equal(readLedger(repo).length, 1, "the row lands in the repo-root ledger");
  assert.deepEqual(readLedger(game), [], "nothing is written under the game dir");
  assert.ok(prepared.snapshot.dir.startsWith(path.resolve(repo, ".playdreams")));
  assert.equal(prepared.snapshot.fileCount, 8, "the listing tree is still read from the game dir");
});

// ── B22 / I175: --release-notes-only pushes changelogs and nothing else ────────────────────────────
test("parseArgs: --release-notes-only is off unless asked for", () => {
  assert.equal(parseArgs(["upload", "--store", "play"]).releaseNotesOnly, false);
  assert.equal(parseArgs(["upload", "--release-notes-only"]).releaseNotesOnly, true);
});

test("uploadArgs: --release-notes-only selects ONLY changelogs, for a named versionCode, no binary", () => {
  const args = uploadArgs("play", {
    releaseNotesOnly: true,
    packageName: "com.x.y",
    track: "internal",
    versionCode: 42,
  });
  const flag = (f) => args[args.indexOf(`--${f}`) + 1];
  assert.equal(flag("skip_upload_changelogs"), "false");
  for (const f of ["skip_upload_metadata", "skip_upload_images", "skip_upload_screenshots"])
    assert.equal(flag(f), "true", f);
  assert.equal(flag("skip_upload_aab"), "true");
  assert.equal(flag("skip_upload_apk"), "true");
  assert.equal(flag("version_code"), "42", "a named version avoids supply's empty-version failure");
  assert.equal(args.includes("--aab"), false);
  assert.equal(args.includes("--track_promote_to"), false);
});

test("notesOnlyPlan: Play only, no binary, needs --version-code, exclusive with --publish-metadata", () => {
  const base = { store: "play", track: "internal", versionCode: "42", env: {} };
  const ok = notesOnlyPlan(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, "notes");
  assert.deepEqual([ok.opts.releaseNotesOnly, ok.opts.versionCode], [true, 42]);
  assert.equal(notesOnlyPlan({ ...base, store: "apple" }).status, "notes_only_play_only");
  assert.equal(notesOnlyPlan({ ...base, artifact: "/x.aab" }).status, "notes_only_no_binary");
  assert.equal(
    notesOnlyPlan({ ...base, versionCode: null }).status,
    "notes_only_version_code_required",
  );
  assert.equal(notesOnlyPlan({ ...base, publishMetadata: true }).status, "notes_only_conflict");
});

test("preparePush: a notes-only push is a listing push (fail-closed on the snapshot)", () => {
  const root = makeTempDir("store-notes-");
  const args = { ...parseArgs(["upload", "--store", "play", "--release-notes-only"], root) };
  const plan = notesOnlyPlan({ store: "play", track: "internal", versionCode: 42, env: {} });
  const blocked = preparePush({ args, spec: loadSpec("play"), plan, command: "fastlane supply" });
  assert.equal(blocked.status, "snapshot_required");
  seedListingTree(root);
  const ok = preparePush({ args, spec: loadSpec("play"), plan, command: "fastlane supply" });
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.row.mode, ok.row.publishMetadata], ["notes", true]);
});
