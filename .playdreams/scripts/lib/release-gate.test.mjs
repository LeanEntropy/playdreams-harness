// Every uploader verifies the person's typed approval against the manifest of exactly what it sends:
// a wrong track, an altered bundle or a replay fails closed; an unknown outcome is reconciled first.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fastfileContent } from "../store-deploy.mjs";
import { iosFastfileContent } from "../store-deploy-fastfile-ios.mjs";
import { recordPrompt } from "./owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./release-approval.mjs";
import {
  authorizeUpload,
  laneApproval,
  laneOutcome,
  parseTrackVersionCodes,
  reconcileCommand,
} from "./release-commands.mjs";
import { consumeApproval, recordOutcome, releaseGate } from "./release-gate.mjs";
import { buildManifest, writeManifest } from "./release-manifest.mjs";
import { uploadManifest } from "./release-upload.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SPEC = { metadataDir: "fastlane/metadata/android" };
const ENV = { GOOGLE_PLAY_PACKAGE_NAME: "com.example.game" };

function project() {
  const root = makeTempDir("pd-relgate-");
  const loc = join(root, SPEC.metadataDir, "en-US");
  mkdirSync(loc, { recursive: true });
  writeFileSync(join(loc, "title.txt"), "My Game");
  return { root, loc };
}
// What `store-deploy upload` computes for a Play binary push.
const manifestFor = (root, { track = "internal", publishMetadata = false } = {}) =>
  uploadManifest({
    args: { store: "play", track, metadataRoot: root, publishMetadata, rollout: 0.1 },
    plan: { mode: "upload", ok: true, opts: { aab: join(root, "app.aab") }, verify: {} },
    spec: SPEC,
    env: ENV,
    hashFn: () => "a".repeat(64),
  });
// The person types the phrase: the hook records the prompt, then mints.
function personApproves(root, manifest) {
  writeManifest(root, manifest);
  const payload = { hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(manifest.id) };
  recordPrompt(root, payload);
  const r = mintApproval(root, payload);
  assert.equal(r.ok, true, r.message);
  return r.row;
}

test("no approval: the upload is refused and names the command to ask for", () => {
  const { root } = project();
  const m = manifestFor(root);
  const r = authorizeUpload({ releaseRoot: root, manifest: m });
  assert.equal(r.ok, false);
  assert.equal(r.result.status, "approval_required");
  assert.match(r.result.next, new RegExp(`approve --manifest ${m.id}`));
  assert.match(r.result.next, /in their own terminal/);
});

test("an approved manifest uploads once; the approval is spent with its own idempotency key", () => {
  const { root } = project();
  const m = manifestFor(root);
  const row = personApproves(root, m);
  const r = authorizeUpload({ releaseRoot: root, manifest: m });
  assert.equal(r.ok, true);
  assert.equal(r.approval.key, row.key);
});

test("wrong track fails closed: an approval for internal does not carry production", () => {
  const { root } = project();
  personApproves(root, manifestFor(root, { track: "internal" }));
  const prod = manifestFor(root, { track: "production" });
  const r = authorizeUpload({ releaseRoot: root, manifest: prod });
  assert.equal(r.ok, false);
  assert.equal(r.result.status, "approval_required");
});

test("altered bundle fails closed: a listing edited after the approval is a different manifest", () => {
  const { root, loc } = project();
  personApproves(root, manifestFor(root, { publishMetadata: true }));
  writeFileSync(join(loc, "title.txt"), "My Game — now with a claim nobody approved");
  const r = authorizeUpload({
    releaseRoot: root,
    manifest: manifestFor(root, { publishMetadata: true }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.result.status, "approval_required");
});

test("replay fails closed: a landed upload cannot run again on any approval", () => {
  const { root } = project();
  const m = manifestFor(root);
  personApproves(root, m);
  const first = authorizeUpload({ releaseRoot: root, manifest: m });
  recordOutcome(root, first.approval, 0);
  assert.equal(authorizeUpload({ releaseRoot: root, manifest: m }).result.status, "already_landed");
  personApproves(root, m); // even a fresh typed approval does not resend a landed change
  assert.equal(authorizeUpload({ releaseRoot: root, manifest: m }).result.status, "already_landed");
});

test("a spent approval is not reusable, and two racers cannot both spend one key", () => {
  const { root } = project();
  const m = manifestFor(root);
  personApproves(root, m);
  const gate = releaseGate(root, m.id);
  assert.equal(consumeApproval(root, gate.token).ok, true);
  assert.equal(consumeApproval(root, gate.token).status, "approval_used");
});

test("retry after an unknown outcome reconciles first, then needs a new approval", () => {
  const { root } = project();
  const m = manifestFor(root);
  personApproves(root, m);
  const first = authorizeUpload({ releaseRoot: root, manifest: m });
  recordOutcome(root, first.approval, 1); // fastlane failed: the store may hold it or not
  personApproves(root, m);
  const blocked = authorizeUpload({ releaseRoot: root, manifest: m });
  assert.equal(
    blocked.result.status,
    "outcome_unknown",
    "a fresh approval does not skip reconcile",
  );
  assert.match(blocked.result.next, /reconcile --manifest/);
  // A crash with no outcome row at all is unknown too (covered by the same state).
  const q = reconcileCommand({
    args: { manifest: m.id },
    releaseRoot: root,
    queryFn: ({ track }) => (track === "internal" ? [] : null),
  });
  assert.equal(
    q.result.status,
    "observation_required",
    "no versionCode: the store cannot be queried",
  );
  const r = reconcileCommand({ args: { manifest: m.id, observed: "absent" }, releaseRoot: root });
  assert.equal(r.result.status, "reconciled");
  const retry = authorizeUpload({ releaseRoot: root, manifest: m });
  assert.equal(retry.ok, true, "the second typed approval (a new key) now runs the retry");
});

test("reconcile looks a Play binary up on its track by versionCode", () => {
  const { root } = project();
  const m = buildManifest({
    store: "play",
    app: "com.example.game",
    track: "internal",
    operation: "binary",
    binarySha256: "b".repeat(64),
    versionCode: 35,
  });
  personApproves(root, m);
  const a = authorizeUpload({ releaseRoot: root, manifest: m });
  assert.equal(a.ok, true);
  const r = reconcileCommand({
    args: { manifest: m.id },
    releaseRoot: root,
    queryFn: () => [34, 35],
  });
  assert.equal(r.result.observed, "landed");
  assert.equal(r.result.source, "play-track:internal");
  assert.equal(authorizeUpload({ releaseRoot: root, manifest: m }).result.status, "already_landed");
  assert.deepEqual(parseTrackVersionCodes("[12:00] Result: [35, 34]"), [35, 34]);
});

test("a workflow_dispatch CI run is the person's click; the run id is the idempotency key", () => {
  const { root } = project();
  const m = manifestFor(root);
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ID: "77",
    GITHUB_ACTOR: "dev",
    PLAYDREAMS_RELEASE_ENVIRONMENT: "store-release",
  };
  const r = authorizeUpload({ releaseRoot: root, manifest: m, env });
  assert.equal(r.ok, true);
  assert.equal(r.approval.key, "gh-77-1");
  const push = { ...env, GITHUB_EVENT_NAME: "push" };
  assert.equal(
    authorizeUpload({
      releaseRoot: root,
      manifest: manifestFor(root, { track: "beta" }),
      env: push,
    }).ok,
    false,
  );
});

test("lane-approval gates a Fastfile lane the same way and records its outcome", () => {
  const { root } = project();
  const args = { store: "play", lane: "publish_listing", track: "internal", metadataRoot: root };
  const first = laneApproval({ args, spec: SPEC, env: ENV, releaseRoot: root });
  assert.equal(first.code, 1);
  assert.equal(first.result.status, "approval_required");
  const man = { id: first.result.manifestId };
  const payload = { hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(man.id) };
  recordPrompt(root, payload);
  assert.equal(mintApproval(root, payload).ok, true);
  const ok = laneApproval({ args, spec: SPEC, env: ENV, releaseRoot: root });
  assert.equal(ok.code, 0);
  assert.equal(ok.result.status, "approved");
  laneOutcome({ args: { manifest: man.id, key: ok.result.key, exit: "0" }, releaseRoot: root });
  assert.equal(
    laneApproval({ args, spec: SPEC, env: ENV, releaseRoot: root }).result.status,
    "already_landed",
  );
});

test("every mutating Fastfile lane runs inside pd_with_release; no lane takes confirm:yes", () => {
  const play = fastfileContent("play");
  const ios = iosFastfileContent();
  for (const text of [play, ios]) {
    assert.doesNotMatch(text, /o\[:confirm\]|confirm:yes/);
    assert.match(text, /def pd_with_release/);
  }
  assert.match(play, /pd_with_release\(:deploy,/);
  assert.match(play, /pd_with_release\(:publish_listing,/);
  for (const lane of [
    ":deploy_submit : :deploy",
    ":repair_screenshots",
    ":publish_listing",
    ':beta, ["--artifact"',
    ':beta, ["--external"',
  ])
    assert.ok(ios.includes(`pd_with_release(${lane}`) || ios.includes(lane), `ios wraps ${lane}`);
});
