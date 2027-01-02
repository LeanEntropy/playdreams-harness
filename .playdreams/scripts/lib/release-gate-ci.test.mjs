// NEGATIVE tests for the CI approval (review P0-2) and the lane binding (P1-1, P1-2): a forged CI
// env never approves, a lane never hashes one binary and uploads another, and an approval for one
// screenshot policy never carries another.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fastfileContent } from "../store-deploy.mjs";
import { resolveEnv } from "./env-layers.mjs";
import { recordPrompt } from "./owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./release-approval.mjs";
import { authorizeUpload, laneApproval, laneFields } from "./release-commands.mjs";
import {
  ciDispatch,
  PROTECTED_RELEASE_ENVIRONMENTS,
  RELEASE_ENVIRONMENT_VAR,
} from "./release-gate.mjs";
import { releaseApprovalRuby } from "./release-lane-ruby.mjs";
import { uploadManifest } from "./release-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SPEC = { metadataDir: "fastlane/metadata/apple" };
const FORGED = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" };
const GENUINE = {
  ...FORGED,
  GITHUB_RUN_ID: "4242",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_ACTOR: "dev",
  [RELEASE_ENVIRONMENT_VAR]: PROTECTED_RELEASE_ENVIRONMENTS[0],
};
const manifestFor = (root) =>
  uploadManifest({
    args: { store: "play", track: "production", metadataRoot: root, rollout: 1 },
    plan: { mode: "upload", ok: true, opts: { aab: join(root, "app.aab") }, verify: {} },
    spec: SPEC,
    env: { GOOGLE_PLAY_PACKAGE_NAME: "com.example.game" },
    hashFn: () => "a".repeat(64),
  });

test("NEGATIVE: the review's forged env (event + actions only) approves nothing; no gh-?-1 key", () => {
  assert.equal(ciDispatch(FORGED), null);
  const root = makeTempDir("pd-ci-forge-");
  const r = authorizeUpload({ releaseRoot: root, manifest: manifestFor(root), env: FORGED });
  assert.equal(r.ok, false);
  assert.equal(r.result.status, "ci_unprotected");
  assert.doesNotMatch(JSON.stringify(r), /gh-\?/);
});

test("NEGATIVE: each missing or wrong piece of the CI identity fails closed", () => {
  for (const drop of ["GITHUB_RUN_ID", "GITHUB_ACTOR", RELEASE_ENVIRONMENT_VAR]) {
    const env = { ...GENUINE };
    delete env[drop];
    assert.equal(ciDispatch(env), null, `without ${drop}`);
  }
  assert.equal(ciDispatch({ ...GENUINE, [RELEASE_ENVIRONMENT_VAR]: "staging" }), null);
  assert.equal(ciDispatch({ ...GENUINE, GITHUB_RUN_ID: "?" }), null);
  assert.equal(ciDispatch({ ...GENUINE, GITHUB_ACTOR: "  " }), null);
  const ok = ciDispatch(GENUINE);
  assert.equal(ok.key, "gh-4242-1");
  assert.equal(ok.actor, "github:dev");
});

test("NEGATIVE: a .env file cannot supply the CI identity (only the runner's own env can)", () => {
  const root = makeTempDir("pd-ci-dotenv-");
  writeFileSync(
    join(root, ".env"),
    `${Object.entries(GENUINE)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n")}\nAPPLE_TEAM_ID=T1\n`,
  );
  const { env } = resolveEnv({ root, osEnv: {}, warn: () => {} });
  assert.equal(env.APPLE_TEAM_ID, "T1");
  assert.equal(ciDispatch(env), null);
  for (const k of Object.keys(GENUINE)) assert.equal(env[k], undefined, k);
});

test("the Ruby lane exemption carries the same checks", () => {
  const rb = releaseApprovalRuby("apple");
  assert.match(rb, /def pd_ci_dispatch\?/);
  assert.match(rb, /ENV\["GITHUB_RUN_ID"\]\.to_s\.match\?\(\/\\A\\d\+\\z\/\)/);
  assert.match(rb, /!ENV\["GITHUB_ACTOR"\]\.to_s\.strip\.empty\?/);
  assert.ok(rb.includes(`["store-release"].include?(ENV["${RELEASE_ENVIRONMENT_VAR}"].to_s)`));
  assert.match(rb, /if pd_ci_dispatch\?\n/);
  assert.doesNotMatch(
    rb,
    /if ENV\["GITHUB_ACTIONS"\] == "true" && ENV\["GITHUB_EVENT_NAME"\] == "workflow_dispatch"\n/,
  );
});

test("NEGATIVE P1-1: a binary lane without an explicit artifact is refused, never discovered", () => {
  const env = {
    APPLE_APP_BUNDLE_ID: "com.example.game",
    GOOGLE_PLAY_PACKAGE_NAME: "com.example.game",
  };
  for (const args of [
    { store: "apple", lane: "deploy" },
    { store: "apple", lane: "deploy_submit" },
    { store: "apple", lane: "beta" },
    { store: "play", lane: "deploy", track: "internal" },
  ]) {
    assert.throws(() => laneFields({ args, spec: SPEC, env, hashFn: () => "" }), /--artifact/);
    const r = laneApproval({ args, spec: SPEC, env, releaseRoot: makeTempDir("pd-lane-") });
    assert.equal(r.result.status, "bad_request", JSON.stringify(args));
  }
  const play = fastfileContent("play");
  assert.match(play, /aab = File\.expand_path\(o\[:aab\]\.to_s, ROOT\)/);
  assert.match(play, /"--artifact", aab\]/);
  assert.match(
    play,
    /aab: approved,/,
    "supply gets the copy of exactly the file the approval hashed",
  );
  assert.doesNotMatch(play, /aab: o\[:aab\]/);
});

test("NEGATIVE P1-2: an approved upload-screenshots push does not authorize a replace retry", () => {
  const root = makeTempDir("pd-lane-shots-");
  mkdirSync(join(root, SPEC.metadataDir, "en-US"), { recursive: true });
  writeFileSync(join(root, SPEC.metadataDir, "en-US", "name.txt"), "My Game");
  const env = { APPLE_APP_BUNDLE_ID: "com.example.game" };
  const at = (screenshots) => ({
    store: "apple",
    lane: "publish_listing",
    appVersion: "1.0",
    metadataRoot: root,
    screenshots,
  });
  const first = laneApproval({ args: at("upload"), spec: SPEC, env, releaseRoot: root });
  assert.equal(first.result.status, "approval_required");
  const payload = {
    hook_event_name: "UserPromptSubmit",
    prompt: approvalPhrase(first.result.manifestId),
  };
  recordPrompt(root, payload);
  assert.equal(mintApproval(root, payload).ok, true);
  const destructive = laneApproval({ args: at("replace"), spec: SPEC, env, releaseRoot: root });
  assert.equal(destructive.result.status, "approval_required");
  assert.notEqual(destructive.result.manifestId, first.result.manifestId);
  assert.match(destructive.result.manifest, /REPLACE/);
  const noPolicy = laneApproval({ args: at(undefined), spec: SPEC, env, releaseRoot: root });
  assert.equal(noPolicy.result.status, "bad_request");
  assert.equal(laneApproval({ args: at("upload"), spec: SPEC, env, releaseRoot: root }).code, 0);
});
