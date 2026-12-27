// build-verify against references, the release-policy `featureVerify` row, and the slack-deliver
// DIAGNOSTIC label. Synthetic fixtures only (lib/feature-checks-fixture.mjs).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { postExport, preExport } from "./build-verify.mjs";
import { run as reference } from "./feature-reference.mjs";
import {
  buildLabel,
  featureBuildFor,
  featureVerifyVerdict,
  LABELS,
} from "./lib/build-verify-store.mjs";
import { FID, fakeCapture, makeProject, ownerFeedback } from "./lib/feature-checks-fixture.mjs";
import { appendEvents } from "./lib/feature-events-store.mjs";
import { approvedRel } from "./lib/feature-reference-core.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { evaluateReleasePolicy, REQUIREMENTS, STAGES, TRACK_CLASSES } from "./release-policy.mjs";
import { deliver } from "./slack-deliver.mjs";

const inject = (root) => ({
  godotBin: "godot",
  projectDir: path.join(root, "Game"),
  runCaptureFn: fakeCapture(),
  userDirFn: () => null,
});

/** A project whose scenario check has an approved integrated reference. */
async function approvedProject() {
  const root = makeProject();
  const p = await reference(["propose", "--feature", FID, "--scenario", "bloom", "--root", root], {
    inject: inject(root),
  });
  assert.equal(p.code, 0, p.err);
  const src = ownerFeedback(root);
  const a = await reference([
    "approve",
    "--feature",
    FID,
    "--candidate",
    "1",
    "--source",
    String(src),
    "--root",
    root,
  ]);
  assert.equal(a.code, 0, a.err);
  return root;
}

const deps = () => ({
  runCaptureFn: fakeCapture(),
  userDirFn: () => null,
  engine: "godot",
  dispatchRows: [],
});
const pre = (root, o = {}) =>
  preExport({ root, projectDir: path.join(root, "Game"), deps: deps(), ...o });
const contractPath = (root) => path.join(root, `docs/features/${FID}.contract.json`);

test("an approved reference verifies and its scenario check passes (sanity)", async () => {
  const root = await approvedProject();
  const p = await pre(root, { distribution: true });
  assert.equal(p.state.body.ok, true, p.lines.join("\n"));
  assert.match(Object.values(p.state.body.references)[0], /^F-BLOOM-ref1-/);
  assert.equal(p.state.body.checks[0].verdict, "pass");
});

test("a tampered reference frame fails the verification", async () => {
  const root = await approvedProject();
  writeFileSync(path.join(root, approvedRel(FID), "bloom", "f000.png"), "not the approved frame");
  const p = await pre(root, { distribution: true });
  assert.equal(p.state.body.ok, false);
  assert.match(p.state.body.failures.join("\n"), /reference F-BLOOM: .*f000\.png changed/);
});

test("a reference without an eligible approval fails the verification", async () => {
  const root = await approvedProject();
  const c = JSON.parse(readFileSync(contractPath(root), "utf8"));
  const [forged] = appendEvents(root, [
    {
      kind: "reference-approved",
      feature: FID,
      reference: c.reference.integrated.id,
      sourceSeq: 1,
    },
  ]);
  c.reference.integrated.approvalEvent = forged.seq;
  writeFileSync(contractPath(root), JSON.stringify(c, null, 2));
  const p = await pre(root, { distribution: true });
  assert.equal(p.state.body.ok, false);
  assert.match(p.state.body.failures.join("\n"), /names no reference-proposed event/);
});

test("checks that write into the game dir leave the distribution build not verified", async () => {
  const root = makeProject({
    checks: [
      {
        id: "lily.scale",
        kind: "gut",
        required: true,
        target: "tests/unit/test_streak.gd::test_the_lily_never_scales",
        clauses: ["R1.1"],
      },
    ],
  });
  const d = {
    ...deps(),
    runSmokeFn: async ({ projectDir }) => {
      writeFileSync(path.join(projectDir, "gut_results.xml"), "<x/>");
      return { ok: true, status: "ran" };
    },
  };
  const p = await preExport({
    root,
    projectDir: path.join(root, "Game"),
    deps: d,
    distribution: true,
  });
  assert.equal(p.state.body.ok, false);
  assert.match(p.state.body.failures.join(), /changed while the checks ran.*gut_results\.xml/);
});

// ── release-policy: the featureVerify row ────────────────────────────────────

const rec = (over = {}) => ({
  label: LABELS.distribution,
  checks: [{ id: `${FID}/x`, verdict: "pass", required: true }],
  acceptances: [{ seq: 4, status: "pass" }],
  failures: [],
  ...over,
});
const EMPTY = makeTempDir("pd-bvp-empty-"); // never the project the test runs in
const policy = (featureBuild, o = {}) =>
  evaluateReleasePolicy({
    record: { artifactHash: `sha256:${"a".repeat(64)}`, ...(o.record ?? {}) },
    trackClass: o.trackClass ?? "internal",
    stage: o.stage ?? "export",
    contract: null,
    baseDevice: null,
    root: EMPTY,
    featureBuild: () => featureBuild,
  });
const blockedBy = (v) => v.missing.find((m) => m.id === "featureVerify")?.reason ?? null;

test("release-policy table: featureVerify applies at export and every ship stage, every track", () => {
  const row = REQUIREMENTS.find((r) => r.id === "featureVerify");
  assert.deepEqual(row.stages, STAGES);
  assert.deepEqual(row.tracks, TRACK_CLASSES);
  for (const stage of STAGES)
    for (const trackClass of TRACK_CLASSES)
      assert.ok(
        policy({ record: null, hasContracts: true }, { stage, trackClass }).required.includes(
          "featureVerify",
        ),
        `${stage}/${trackClass}`,
      );
});

test("release-policy featureVerify: absent or non-distribution records block; a clean one passes", () => {
  assert.match(blockedBy(policy({ record: null, hasContracts: true })), /no build-verify record/);
  assert.equal(blockedBy(policy({ record: rec(), hasContracts: true })), null);
  for (const label of [LABELS.diagnostic, LABELS.unverified, "REFUSED"])
    assert.match(
      blockedBy(
        policy({ record: rec({ label, failures: ["check F/x fail"] }), hasContracts: true }),
      ),
      new RegExp(`labels this artifact ${label}.*check F/x fail`),
    );
  assert.match(
    blockedBy(
      policy({
        record: rec({ acceptances: [{ seq: 9, status: "unresolved" }] }),
        hasContracts: true,
      }),
    ),
    /seq 9 unresolved/,
  );
  assert.match(
    blockedBy(
      policy({
        record: rec({ checks: [{ id: "F/x", verdict: "unverifiable" }] }),
        hasContracts: true,
      }),
    ),
    /F\/x unverifiable/,
  );
});

test("ENOTDIR in docs/features is unverifiable even with a clean build", () => {
  const root = makeTempDir("pd-unreadable-");
  mkdirSync(path.join(root, "docs"));
  const evaluate = () => evaluateReleasePolicy({ root, stage: "export", track: "internal" });
  assert.equal(evaluate().ok, true, "ENOENT still means no contracts");
  writeFileSync(path.join(root, "docs/features"), "file");
  const v = evaluate();
  assert.equal(v.ok, false);
  assert.match(blockedBy(v), /unverifiable.*docs\/features.*override/i);
  assert.equal(featureBuildFor(root).hasContracts, "unreadable");
  const check = featureVerifyVerdict(rec(), { hasContracts: "unreadable" });
  assert.equal(check.ok, false);
  assert.equal(check.status, "unverifiable");
});

test("release-policy featureVerify: no feature contracts -> satisfied; Unity -> unverifiable warning", () => {
  assert.equal(blockedBy(policy({ record: null, hasContracts: false })), null);
  const u = policy({ record: null, hasContracts: true }, { record: { engine: "unity" } });
  assert.equal(blockedBy(u), null);
  assert.match(u.warnings.join(), /Unity has no feature-check runner/);
  const unity = featureVerifyVerdict(null, { engine: "unity" });
  assert.equal(unity.ok, true);
  assert.equal(unity.status, "unverifiable");
  assert.equal(unity.unsupported, true);
  assert.match(u.warnings.join(), /unverifiable \(unsupported\)/);
  assert.equal(u.ok, true);
  assert.equal(featureVerifyVerdict(null, { hasContracts: false }).ok, true);
});

test("release-policy reads the build record for the artifact's sha256 from the ledger", async () => {
  const root = await approvedProject();
  const p = await pre(root, { distribution: true });
  const art = path.join(makeTempDir("pd-bvp-"), "release.aab");
  writeFileSync(art, "signed-bytes");
  const { record } = postExport(p.state, { artifactPath: art });
  assert.equal(record.label, "distribution");
  const v = evaluateReleasePolicy({
    record: { artifactHash: `sha256:${record.artifact.sha256}` },
    trackClass: "internal",
    stage: "export",
    root,
    contract: null,
    baseDevice: null,
  });
  assert.equal(blockedBy(v), null, v.reason);
  const other = evaluateReleasePolicy({
    record: { artifactHash: `sha256:${"b".repeat(64)}` },
    trackClass: "internal",
    stage: "export",
    root,
    contract: null,
    baseDevice: null,
  });
  assert.match(blockedBy(other), /no build-verify record/);
});

// ── slack-deliver: the DIAGNOSTIC prefix ─────────────────────────────────────

test("slack-deliver prefixes a failing build with DIAGNOSTIC BUILD — not verified: <list>", async () => {
  const root = await approvedProject();
  writeFileSync(path.join(root, approvedRel(FID), "bloom", "f000.png"), "tampered");
  const p = await pre(root);
  const art = path.join(makeTempDir("pd-bvs-"), "dbg.apk");
  writeFileSync(art, "debug-bytes");
  postExport(p.state, { artifactPath: art });
  assert.match(buildLabel(root, Buffer.from("debug-bytes")), /^DIAGNOSTIC BUILD — not verified: /);
  assert.equal(buildLabel(root, Buffer.from("unknown bytes")), null);
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body });
    const ok = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => "OK" });
    if (String(url).includes("getUploadURLExternal"))
      return ok({ ok: true, upload_url: "https://up.example/x", file_id: "F1" });
    if (String(url).includes("completeUploadExternal"))
      return ok({ ok: true, files: [{ id: "F1", permalink: "https://p" }] });
    return ok({ ok: true });
  };
  await deliver(
    {
      file: art,
      channel: "C123",
      token: "xoxb-test",
      keep: true,
      statePath: path.join(root, "slack.json"),
      labelFor: (b) => buildLabel(root, b),
    },
    { fetch },
  );
  const done = sent.find((s) => s.url.includes("completeUploadExternal"));
  assert.match(String(done.body), /DIAGNOSTIC BUILD — not verified: .*reference F-BLOOM/);
});

test("/game-status says build-verify never runs for Unity or web", async () => {
  const { statusReport } = await import("./scope-state-report.mjs");
  const base = { stage: "implementation", updatedAt: "2026-11-02", gates: {} };
  for (const engine of ["unity", "web"])
    assert.match(
      statusReport({ ...base, engine: { engineGate: "resolved", engine } }),
      new RegExp(`build verify: not run — ${engine} has no harness export path`),
    );
  assert.doesNotMatch(
    statusReport({ ...base, engine: { engineGate: "resolved", engine: "godot" } }),
    /build verify/,
  );
});
