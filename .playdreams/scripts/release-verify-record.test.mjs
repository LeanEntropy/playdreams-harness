import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { writeContract } from "./release-contract.mjs";
import {
  appendMerged,
  GATE_RECORD_SCHEMA,
  hashEntry,
  latestRecordFor,
  overrideValid,
  readRecords,
  recordConformanceGate,
  recordDevicePerf,
  recordHumanAck,
  recordLaunchSmoke,
  recordLayerDVerdict,
  recordManifestGate,
  recordOverride,
  recordPackageAudit,
  recordPlaceholderGate,
  recordRelease,
  recordTestLabAck,
  releasePathFor,
  sha256File,
  verifyForUpload,
} from "./release-verify-record.mjs";
import { recordUnityManifestGate } from "./unity-release-io.mjs";

// ── helpers ───────────────────────────────────────────────────────────────

function tmp() {
  return makeTempDir("ph-release-");
}
// Write a file and return { path, hash } so tests can bind a record to real on-disk evidence.
function evidence(root, name, body) {
  const path = join(root, name);
  writeFileSync(path, body);
  return { path, hash: sha256File(path) };
}
const FIXED = () => new Date("2026-07-23T00:00:00.000Z");

// Build a fully-corroborated production-ready artifact + ledger under `root`.
// Returns the artifact path + its live hash + the evidence handles.
function seedFullRecord(root, { track = "internal", versionCode = 42, production = false } = {}) {
  const art = evidence(root, "app.aab", `AAB-BYTES-${versionCode}`);
  const shot = evidence(root, "smoke.png", "SMOKE-PNG");
  const human = evidence(root, "human.png", "HUMAN-PNG");
  const opts = { root, now: FIXED };
  recordManifestGate(
    {
      artifactHash: art.hash,
      ok: true,
      projectChecked: 2,
      manifestDigest: "sha256:manifest-abc",
      packageName: "com.x.y",
      versionCode,
      platform: "android",
      artifactKind: "aab",
      artifactPath: art.path,
    },
    opts,
  );
  recordLaunchSmoke(
    {
      artifactHash: art.hash,
      ok: true,
      blankFrameCheck: "pass",
      framesWalked: ["boot", "router", "menu", "hud"],
      screenshotHash: shot.hash,
      screenshotPath: shot.path,
      deviceType: "physical",
      storeTrack: track,
    },
    opts,
  );
  recordHumanAck(
    {
      artifactHash: art.hash,
      ok: true,
      who: "civi",
      ts: "2026-07-23T00:00:00.000Z",
      screenshotHash: human.hash,
      screenshotPath: human.path,
    },
    opts,
  );
  if (production) seedProductionGates(root, art.hash, opts);
  return { art, shot, human, versionCode };
}

// ── the I4 gates + the frozen contract (2026-08-03 review, finding #1) ───────
// Everything a PRODUCTION release must now carry. Each of these was already written into the ledger
// before the rework and read by nobody; the negative tests below remove or fail them one at a time
// and assert the upload is refused, which is the only thing that makes them gates.
const CONTRACT = {
  contractVersion: 1,
  frozenBy: "test",
  referenceTraceSha: "sha256:trace-abc",
  scenarioSetSha: "sha256:scen-abc",
  tolerancePolicySha: "sha256:tol-abc",
  loadBearingMapSha: "sha256:lb-abc",
  minCoverage: 0.6,
  perf: { deviceClasses: ["midrange-android-3yr"], budgetDigest: "sha256:budget-abc" },
};

function freezeTestContract(root) {
  writeContract(root, CONTRACT);
}

function seedProductionGates(root, artifactHash, opts, over = {}) {
  freezeTestContract(root);
  recordPackageAudit(
    { artifactHash, ok: true, projectChecked: 2, checked: 12, missing: [], ...over.audit },
    opts,
  );
  recordPlaceholderGate(
    {
      artifactHash,
      ok: true,
      binding: "artifact",
      evaluatedTrack: "production",
      counts: { art: 9, approved: 9, unknown: 0, provisional: 0, restamp: 0 },
      ...over.placeholder,
    },
    opts,
  );
  recordConformanceGate(
    {
      artifactHash,
      ok: true,
      status: "pass",
      binding: "artifact",
      coverage: 0.92,
      counts: { pass: 11, fail: 0, untestable: 1 },
      referenceTraceSha: CONTRACT.referenceTraceSha,
      scenarioSetSha: CONTRACT.scenarioSetSha,
      tolerancePolicySha: CONTRACT.tolerancePolicySha,
      loadBearingMapSha: CONTRACT.loadBearingMapSha,
      mandatoryClaims: 7,
      ...over.conformance,
    },
    opts,
  );
  recordDevicePerf(
    {
      artifactHash,
      status: "pass",
      deviceClass: "midrange-android-3yr",
      budgetDigest: CONTRACT.perf.budgetDigest,
      metrics: { fps: 58 },
      breaches: [],
      ...over.perf,
    },
    opts,
  );
  recordLayerDVerdict(
    {
      artifactHash,
      verdict: "approved",
      who: "civi",
      ts: "2026-08-02T00:00:00.000Z",
      referenceTraceSha: CONTRACT.referenceTraceSha,
      ...over.layerD,
    },
    opts,
  );
}

// ── append-only + hash-chain ────────────────────────────────────────────────

test("recordRelease appends (never overwrites) and links a hash-chain", () => {
  const root = tmp();
  try {
    const r1 = recordRelease(
      { artifactHash: "sha256:a", platform: "android" },
      { root, now: FIXED },
    );
    const r2 = recordRelease(
      { artifactHash: "sha256:b", platform: "android" },
      { root, now: FIXED },
    );
    const list = readRecords(root);
    assert.equal(list.length, 2, "second write appended, did not replace");
    assert.equal(list[0].prevEntryHash, null, "genesis entry has no predecessor");
    assert.equal(list[1].prevEntryHash, hashEntry(list[0]), "entry N links hash of entry N-1");
    assert.equal(r1.index, 0);
    assert.equal(r2.index, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("merged helpers append new chain links that carry prior tiers forward", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root);
    const list = readRecords(root);
    assert.equal(list.length, 3, "three appends, one per tier");
    // Chain intact across the merged appends.
    for (let i = 1; i < list.length; i++)
      assert.equal(list[i].prevEntryHash, hashEntry(list[i - 1]), `link ${i} intact`);
    // The latest record accumulated all three tiers.
    const latest = latestRecordFor(list, art.hash);
    assert.equal(latest.manifestGate.ok, true);
    assert.equal(latest.launchSmoke.ok, true);
    assert.equal(latest.humanVerifiedOnDevice.ok, true);
    assert.equal(latest.packageName, "com.x.y", "earlier fields carried forward");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordRelease throws without an artifactHash identity key", () => {
  const root = tmp();
  try {
    assert.throws(
      () => recordRelease({ platform: "android" }, { root }),
      /artifactHash is required/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── lock-fail → writer FAILS (no write-after-timeout) ────────────────────────

test("a lock it cannot acquire makes the writer THROW and write nothing", () => {
  const root = tmp();
  try {
    assert.throws(
      () => recordRelease({ artifactHash: "sha256:a" }, { root, acquireLockFn: () => false }),
      /could not acquire lock/,
    );
    assert.ok(!existsSync(releasePathFor(root)), "no ledger file created on lock failure");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a held lock is NOT written after timeout (contrast feature-verify fail-open)", () => {
  const root = tmp();
  try {
    // One good write, then hold the lock dir so the real acquireLock times out.
    recordRelease({ artifactHash: "sha256:a" }, { root, now: FIXED });
    const before = readFileSync(releasePathFor(root), "utf8");
    const lockDir = `${releasePathFor(root)}.lock`;
    mkdirSync(lockDir, { recursive: true });
    assert.throws(
      () =>
        recordRelease(
          { artifactHash: "sha256:b" },
          { root, lockOpts: { retries: 3, delayMs: 1, staleMs: 1e9 } },
        ),
      /could not acquire lock/,
    );
    assert.equal(
      readFileSync(releasePathFor(root), "utf8"),
      before,
      "ledger unchanged after lock timeout",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── verifier fails CLOSED ────────────────────────────────────────────────────

test("verify fails closed when the ledger does not exist", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "x");
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /no release-verify ledger/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify fails closed on a malformed ledger", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "x");
    const target = releasePathFor(root);
    recordRelease({ artifactHash: "sha256:seed" }, { root }); // creates the dir + a valid ledger
    writeFileSync(target, "{ not json"); // then corrupt it
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /malformed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify fails closed when the artifact file is gone", () => {
  const root = tmp();
  try {
    seedFullRecord(root);
    const v = verifyForUpload({
      artifactPath: join(root, "does-not-exist.aab"),
      store: "play",
      track: "internal",
      root,
    });
    assert.equal(v.ok, false);
    assert.match(v.reason, /artifact file missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify fails closed when the on-disk artifact hash matches no record (hash-mismatch)", () => {
  const root = tmp();
  try {
    seedFullRecord(root);
    // A DIFFERENT artifact file — its live hash is not in the ledger.
    const other = evidence(root, "other.aab", "COMPLETELY-DIFFERENT-BYTES");
    const v = verifyForUpload({ artifactPath: other.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /no ledger record matches artifact hash/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify fails closed when the record is stale (maxAgeMs)", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root); // ts stamped at FIXED (2026-07-23)
    const v = verifyForUpload({
      artifactPath: art.path,
      store: "play",
      track: "internal",
      root,
      now: () => new Date("2026-07-25T00:00:00.000Z"), // 2 days later
      maxAgeMs: 60 * 60 * 1000, // 1h budget
    });
    assert.equal(v.ok, false);
    assert.match(v.reason, /stale/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify fails closed on a re-derived manifest-digest mismatch", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root); // recorded manifestDigest = sha256:manifest-abc
    const v = verifyForUpload({
      artifactPath: art.path,
      store: "play",
      track: "internal",
      root,
      manifestDigestFn: () => "sha256:manifest-DIFFERENT",
    });
    assert.equal(v.ok, false);
    assert.match(v.reason, /manifest digest mismatch/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── corroboration rejection (anti-forgery) ───────────────────────────────────

test("a launchSmoke.ok:true whose screenshot file is MISSING is not trusted (blocked)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 1,
      },
      { root, now: FIXED },
    );
    // Claim a smoke pass but reference a screenshot that does not exist.
    recordLaunchSmoke(
      {
        artifactHash: art.hash,
        ok: true,
        blankFrameCheck: "pass",
        screenshotHash: "sha256:whatever",
        screenshotPath: join(root, "ghost.png"),
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 1 launch smoke not satisfied/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a launchSmoke.ok:true whose screenshot hash MISMATCHES is not trusted (blocked)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    const shot = evidence(root, "smoke.png", "REAL-PNG");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 1,
      },
      { root, now: FIXED },
    );
    recordLaunchSmoke(
      {
        artifactHash: art.hash,
        ok: true,
        blankFrameCheck: "pass",
        screenshotHash: "sha256:not-the-real-one", // wrong hash for the real file
        screenshotPath: shot.path,
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 1 launch smoke not satisfied/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── track rules ──────────────────────────────────────────────────────────────

test("internal PASSES with corroborated Tier 0 + Tier 1", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root);
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, true, v.reason);
    assert.match(v.reason, /internal/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("internal is BLOCKED without Tier 1 (Tier 0 alone is not enough)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 1,
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("production PASSES only with the FULL gate set (Tier 0/0.5/1/3 + placeholder + I4 + Layer D)", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "production", production: true });
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, true, v.reason);
    assert.match(v.reason, /production/);
    // The requirement set is explicit, so a gate silently dropping out of it is visible.
    assert.deepEqual(v.policy.required.sort(), [
      "conformanceGate",
      "devicePerf",
      "deviceSignal",
      "featureVerify",
      "humanAck",
      "launchSmoke",
      "layerDVerdict",
      "manifestGate",
      "packageAudit",
      "placeholderGate",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: Tier 0+1+3 alone — the pre-rework 'full' record — no longer reaches production", () => {
  // This is the exact hole the 2026-08-03 review found: an artifact with no I4 execution at all
  // could acquire a release-eligible record while every unit test stayed green.
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "production" }); // production: false
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    const blocked = v.policy.missing.map((m) => m.id).sort();
    assert.deepEqual(
      blocked,
      [
        "frozenContract",
        "conformanceGate",
        "devicePerf",
        "layerDVerdict",
        "packageAudit",
        "placeholderGate",
      ].sort(),
    );
    // ...and the same record is still fine for internal, so the gate scopes rather than trapping.
    assert.equal(
      verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root }).ok,
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// One negative test per required field: remove it, or fail it, and prove the upload is REFUSED.
// A helper that seeds everything then breaks exactly one thing.
function productionWithout(root, over) {
  const art = evidence(root, "app.aab", "AAB-BYTES-99");
  const shot = evidence(root, "smoke.png", "SMOKE-PNG");
  const human = evidence(root, "human.png", "HUMAN-PNG");
  const opts = { root, now: FIXED };
  recordManifestGate(
    {
      artifactHash: art.hash,
      ok: true,
      projectChecked: 2,
      manifestDigest: "sha256:m",
      versionCode: 99,
    },
    opts,
  );
  recordLaunchSmoke(
    {
      artifactHash: art.hash,
      ok: true,
      screenshotHash: shot.hash,
      screenshotPath: shot.path,
    },
    opts,
  );
  recordHumanAck(
    {
      artifactHash: art.hash,
      ok: true,
      who: "civi",
      ts: "2026-07-23T00:00:00.000Z",
      screenshotHash: human.hash,
      screenshotPath: human.path,
    },
    opts,
  );
  seedProductionGates(root, art.hash, opts, over);
  return art;
}

const REFUSALS = [
  ["packageAudit FAILS", { audit: { ok: false, missing: ["autoload:PdBoot"] } }, "packageAudit"],
  ["placeholder gate is SOURCE-bound", { placeholder: { binding: "source" } }, "placeholderGate"],
  [
    "placeholder gate was evaluated for a WARN track",
    { placeholder: { evaluatedTrack: "internal" } },
    "placeholderGate",
  ],
  [
    "conformance is UNVERIFIABLE (no device / no probe)",
    { conformance: { ok: false, status: "unverifiable", reason: "no payload in logcat" } },
    "conformanceGate",
  ],
  [
    "conformance FAILED a load-bearing claim",
    { conformance: { ok: false, status: "fail", blocking: ["RULE-001 (fail, load-bearing)"] } },
    "conformanceGate",
  ],
  [
    "conformance graded a DIFFERENT trace than the frozen contract",
    { conformance: { referenceTraceSha: "sha256:some-other-trace" } },
    "conformanceGate",
  ],
  [
    "conformance names no trace at all",
    { conformance: { referenceTraceSha: undefined } },
    "conformanceGate",
  ],
  [
    "conformance graded a trace with NO load-bearing claims",
    { conformance: { mandatoryClaims: 0 } },
    "conformanceGate",
  ],
  [
    "conformance coverage is below the contract floor",
    { conformance: { coverage: 0.1 } },
    "conformanceGate",
  ],
  [
    "conformance is a SOURCE-bound replay",
    { conformance: { binding: "source" } },
    "conformanceGate",
  ],
  [
    "device perf is UNVERIFIABLE (software-GL / no device)",
    { perf: { status: "unverifiable", reason: "software-GL renderer" } },
    "devicePerf",
  ],
  [
    "device perf BREACHED a budget",
    { perf: { status: "fail", breaches: [{ metric: "fps" }] } },
    "devicePerf",
  ],
  [
    "device perf was measured on an unapproved device class",
    { perf: { deviceClass: "flagship-2026" } },
    "devicePerf",
  ],
  [
    "device perf was measured against loosened budgets",
    { perf: { budgetDigest: "sha256:loosened" } },
    "devicePerf",
  ],
  ["the Layer-D verdict is a rejection", { layerD: { verdict: "rejected" } }, "layerDVerdict"],
  [
    "the Layer-D verdict names a different trace",
    { layerD: { referenceTraceSha: "sha256:other" } },
    "layerDVerdict",
  ],
];

for (const [label, over, expectedId] of REFUSALS)
  test(`NEGATIVE: production upload is REFUSED when ${label}`, () => {
    const root = tmp();
    try {
      const art = productionWithout(root, over);
      const v = verifyForUpload({
        artifactPath: art.path,
        store: "play",
        track: "production",
        root,
      });
      assert.equal(v.ok, false, `expected a refusal, got: ${v.reason}`);
      assert.ok(
        v.policy.missing.some((m) => m.id === expectedId),
        `expected ${expectedId} in the refusal, got ${v.policy.missing.map((m) => m.id).join(",")}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

test("NEGATIVE: production is REFUSED when no release contract has been frozen", () => {
  const root = tmp();
  try {
    const art = productionWithout(root, {});
    rmSync(join(root, ".playdreams", "var", "state", "release-contract.json"), { force: true });
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    assert.ok(v.policy.missing.some((m) => m.id === "frozenContract"));
    assert.match(v.reason, /absence is a block, not a skip/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("NEGATIVE: an override cannot substitute for conformance, perf or the Layer-D verdict", () => {
  const root = tmp();
  try {
    const art = productionWithout(root, {
      conformance: { ok: false, status: "unverifiable" },
      perf: { status: "unverifiable" },
    });
    recordOverride(
      {
        artifactHash: art.hash,
        override: {
          artifactHash: art.hash,
          versionCode: 99,
          store: "play",
          track: "production",
          approvedBy: "civi",
          requirements: ["launchSmoke"],
          acknowledgedRisk: true,
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    const ids = v.policy.missing.map((m) => m.id);
    assert.ok(ids.includes("conformanceGate") && ids.includes("devicePerf"));
    // The override IS honoured where it is scoped to — the Tier-1 launch smoke.
    assert.ok(v.policy.satisfied.some((s) => s.id === "launchSmoke"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("production is BLOCKED without Tier 3 human verification (internal evidence is insufficient)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    const shot = evidence(root, "smoke.png", "SMOKE");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 1,
      },
      { root, now: FIXED },
    );
    recordLaunchSmoke(
      { artifactHash: art.hash, ok: true, screenshotHash: shot.hash, screenshotPath: shot.path },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 3 on-device verification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── override scoping ──────────────────────────────────────────────────────────

test("a valid internal override substitutes for the local Tier-1 launch smoke", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 7,
      },
      { root, now: FIXED },
    );
    // No launch smoke — but a scoped, approved, unexpired override for THIS artifact+version+store+track.
    recordOverride(
      {
        artifactHash: art.hash,
        override: {
          artifactHash: art.hash,
          versionCode: 7,
          store: "play",
          track: "internal",
          approvedBy: "civi",
          requirements: ["launchSmoke"],
          expiresAt: "2999-01-01T00:00:00.000Z",
        },
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, true, v.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an override for the WRONG hash / version is rejected", () => {
  const root = tmp();
  try {
    const { art, versionCode } = seedFullRecord(root);
    const record = latestRecordFor(readRecords(root), art.hash);
    const base = {
      artifactHash: art.hash,
      versionCode,
      store: "play",
      track: "internal",
      approvedBy: "civi",
      expiresAt: "2999-01-01T00:00:00.000Z",
    };
    assert.equal(
      overrideValid(
        { ...base, artifactHash: "sha256:other" },
        { record, store: "play", track: "internal" },
      ),
      false,
    );
    assert.equal(
      overrideValid({ ...base, versionCode: 999 }, { record, store: "play", track: "internal" }),
      false,
    );
    assert.equal(overrideValid(base, { record, store: "play", track: "internal" }), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an expired override is rejected", () => {
  const root = tmp();
  try {
    const { art, versionCode } = seedFullRecord(root);
    const record = latestRecordFor(readRecords(root), art.hash);
    const ovr = {
      artifactHash: art.hash,
      versionCode,
      store: "play",
      track: "internal",
      approvedBy: "civi",
      expiresAt: "2020-01-01T00:00:00.000Z",
    };
    assert.equal(
      overrideValid(ovr, { record, store: "play", track: "internal", now: FIXED }),
      false,
      "past expiry → invalid",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an internal-scoped override does NOT satisfy a production upload (no promoted/future track)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    const shot = evidence(root, "smoke.png", "SMOKE"); // so launch-smoke fails, forcing override reliance
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 7,
      },
      { root, now: FIXED },
    );
    // launch smoke NOT ok → Tier 1 must come from an override.
    recordLaunchSmoke(
      { artifactHash: art.hash, ok: false, screenshotHash: shot.hash, screenshotPath: shot.path },
      { root, now: FIXED },
    );
    recordOverride(
      {
        artifactHash: art.hash,
        override: {
          artifactHash: art.hash,
          versionCode: 7,
          store: "play",
          track: "internal", // scoped to internal, not production
          approvedBy: "civi",
          requirements: ["launchSmoke"],
          acknowledgedRisk: true,
          expiresAt: "2999-01-01T00:00:00.000Z",
        },
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    // Rejected: the internal override cannot substitute Tier 1 for production (track mismatch) AND
    // production still demands Tier 3 human evidence.
    assert.match(v.reason, /Tier 1 launch smoke not satisfied|Tier 3 on-device verification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a production override still needs a real-device signal — override + human PASSES", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    const shot = evidence(root, "smoke.png", "SMOKE");
    const human = evidence(root, "human.png", "HUMAN");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 7,
      },
      { root, now: FIXED },
    );
    // launch smoke NOT ok — the override substitutes ONLY for this local Tier-1 smoke.
    recordLaunchSmoke(
      { artifactHash: art.hash, ok: false, screenshotHash: shot.hash, screenshotPath: shot.path },
      { root, now: FIXED },
    );
    recordHumanAck(
      {
        artifactHash: art.hash,
        ok: true,
        who: "civi",
        ts: "2026-07-23T00:00:00.000Z",
        screenshotHash: human.hash,
        screenshotPath: human.path,
      },
      { root, now: FIXED },
    );
    recordOverride(
      {
        artifactHash: art.hash,
        override: {
          artifactHash: art.hash,
          versionCode: 7,
          store: "play",
          track: "production",
          approvedBy: "civi",
          requirements: ["launchSmoke:failed"],
          acknowledgedRisk: true,
          expiresAt: "2999-01-01T00:00:00.000Z",
        },
      },
      { root, now: FIXED },
    );
    // The override substitutes for the Tier-1 smoke and nothing else, so the I4 gates still apply.
    seedProductionGates(root, art.hash, { root, now: FIXED });
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, true, v.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a production override with NO device evidence at all is BLOCKED (override != zero device evidence)", () => {
  const root = tmp();
  try {
    const art = evidence(root, "app.aab", "AAB");
    recordManifestGate(
      {
        artifactHash: art.hash,
        ok: true,
        projectChecked: 2,
        manifestDigest: "sha256:m",
        versionCode: 7,
      },
      { root, now: FIXED },
    );
    // No launch smoke, no human — only a production override.
    recordOverride(
      {
        artifactHash: art.hash,
        override: {
          artifactHash: art.hash,
          versionCode: 7,
          store: "play",
          track: "production",
          approvedBy: "civi",
          requirements: ["launchSmoke"],
          acknowledgedRisk: true,
          expiresAt: "2999-01-01T00:00:00.000Z",
        },
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 3 on-device verification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a production override missing acknowledgedRisk is rejected", () => {
  const root = tmp();
  try {
    const { art, versionCode } = seedFullRecord(root, { track: "production" });
    const record = latestRecordFor(readRecords(root), art.hash);
    const ovr = {
      artifactHash: art.hash,
      versionCode,
      store: "play",
      track: "production",
      approvedBy: "civi",
      expiresAt: "2999-01-01T00:00:00.000Z",
      // acknowledgedRisk omitted
    };
    assert.equal(
      overrideValid(ovr, { record, store: "play", track: "production", now: FIXED }),
      false,
    );
    assert.equal(
      overrideValid(
        { ...ovr, acknowledgedRisk: true },
        { record, store: "play", track: "production", now: FIXED },
      ),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordPlaceholderGate appends the placeholder verdict, merged forward, blocking capped at 20", () => {
  const root = makeTempDir("rv-placeholder-");
  try {
    const artifactHash = "sha256:ph";
    recordManifestGate(
      { artifactHash, ok: true, projectChecked: 2, manifestDigest: "sha256:m", versionCode: 7 },
      { root },
    );
    const blocking = Array.from({ length: 25 }, (_, i) => ({
      digest: String(i).padStart(32, "0"),
      path: `a${i}.ctex`,
      reason: "unknown-provenance",
    }));
    recordPlaceholderGate(
      {
        artifactHash,
        ok: false,
        binding: "artifact",
        evaluatedTrack: "production",
        counts: { art: 25, unknown: 25 },
        blocking,
      },
      { root },
    );
    const rec = latestRecordFor(readRecords(root), artifactHash);
    assert.equal(rec.placeholderGate.ok, false);
    assert.equal(rec.placeholderGate.binding, "artifact");
    assert.equal(rec.placeholderGate.evaluatedTrack, "production");
    assert.equal(rec.placeholderGate.blocking.length, 20, "capped so the ledger stays readable");
    assert.equal(rec.manifestGate.ok, true, "prior tiers carried forward append-only");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── I4: the two gates on the packaged build (plan v2 §11 I4) ─────────────────

test("recordConformanceGate: a source-bound run is recorded as NOT ok, with its binding kept", () => {
  const root = tmp();
  try {
    recordConformanceGate(
      {
        artifactHash: "sha256:aab",
        ok: true, // even an "ok" comparison cannot pass while binding is source
        status: "unverifiable",
        binding: "source",
        coverage: 1,
        counts: { pass: 4, fail: 0, untestable: 0 },
        reason: "a source-project replay grades the SOURCE",
      },
      { root, now: FIXED },
    );
    const rec = latestRecordFor(readRecords(root), "sha256:aab");
    assert.equal(rec.conformanceGate.ok, false, "binding source must never read as a passed gate");
    assert.equal(rec.conformanceGate.binding, "source");
    assert.equal(rec.conformanceGate.status, "unverifiable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordConformanceGate: an artifact-bound pass is ok, and blocking lines are capped at 20", () => {
  const root = tmp();
  try {
    recordConformanceGate(
      { artifactHash: "sha256:aab", ok: true, status: "pass", binding: "artifact", coverage: 0.75 },
      { root, now: FIXED },
    );
    recordConformanceGate(
      {
        artifactHash: "sha256:aab",
        status: "fail",
        binding: "artifact",
        blocking: Array.from({ length: 40 }, (_, i) => `CLAIM-${i} (fail)`),
      },
      { root, now: FIXED },
    );
    const recs = readRecords(root);
    assert.equal(recs[0].conformanceGate.ok, true);
    const last = latestRecordFor(recs, "sha256:aab");
    assert.equal(last.conformanceGate.ok, false);
    assert.equal(last.conformanceGate.blocking.length, 20);
    assert.equal(
      last.conformanceGate.coverage,
      undefined,
      "a fresh verdict REPLACES the gate object — it must not inherit the previous run's coverage",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordDevicePerf: UNVERIFIABLE is never promoted to ok, whatever else the record holds", () => {
  const root = tmp();
  try {
    recordDevicePerf(
      {
        artifactHash: "sha256:aab",
        status: "unverifiable",
        deviceClass: "midrange-android-3yr",
        reason: "no device/emulator attached (adb sees none)",
      },
      { root, now: FIXED },
    );
    const rec = latestRecordFor(readRecords(root), "sha256:aab");
    assert.equal(rec.devicePerf.ok, false);
    assert.equal(rec.devicePerf.status, "unverifiable");
    assert.match(rec.devicePerf.reason, /no device/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordDevicePerf: a measured pass records the metrics, class and corroboration", () => {
  const root = tmp();
  try {
    recordDevicePerf(
      {
        artifactHash: "sha256:aab",
        status: "pass",
        deviceClass: "midrange-android-3yr",
        metrics: { fps: 58, drawCalls: 74 },
        confidence: "corroborated",
        corroboration: { state: "agree", deltaPct: 1.2 },
        renderer: "android/gl_compatibility/adreno (tm) 642l",
        deviceSerial: "S1",
        deviceType: "physical",
      },
      { root, now: FIXED },
    );
    const rec = latestRecordFor(readRecords(root), "sha256:aab");
    assert.equal(rec.devicePerf.ok, true);
    assert.equal(rec.devicePerf.metrics.drawCalls, 74);
    assert.equal(rec.devicePerf.confidence, "corroborated");
    assert.equal(rec.deviceType, "physical");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("both I4 gates bind to the SAME artifact digest as the placeholder gate", () => {
  const root = tmp();
  try {
    recordPlaceholderGate(
      { artifactHash: "sha256:same", ok: true, binding: "artifact", evaluatedTrack: "production" },
      { root, now: FIXED },
    );
    recordConformanceGate(
      { artifactHash: "sha256:same", ok: true, status: "pass", binding: "artifact" },
      { root, now: FIXED },
    );
    recordDevicePerf({ artifactHash: "sha256:same", status: "pass" }, { root, now: FIXED });
    const rec = latestRecordFor(readRecords(root), "sha256:same");
    assert.equal(rec.placeholderGate.ok, true);
    assert.equal(rec.conformanceGate.ok, true);
    assert.equal(rec.devicePerf.ok, true);
    assert.equal(readRecords(root).length, 3, "each gate is its own append-only chain link");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── the test-lab Tier-3 writer (I095) ────────────────────────────────────────
// The writer enforces what makes a farm claim checkable, in CODE — an untraceable or unattributable
// verdict cannot be written at all, rather than being written and hopefully caught later.

test("recordTestLabAck REFUSES to write a passing verdict without a runRef", () => {
  const root = tmp();
  try {
    assert.throws(
      () =>
        recordTestLabAck(
          { artifactHash: "sha256:x", ok: true, who: "ci", screenshotPath: "a.png" },
          { root },
        ),
      /runRef is required/,
    );
    // Nothing was written — a refused claim leaves no trace to be mistaken for evidence.
    assert.equal(existsSync(join(root, ".playdreams/var/state/release-verify.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recordTestLabAck REFUSES an unattributable verdict (no who)", () => {
  const root = tmp();
  try {
    assert.throws(
      () => recordTestLabAck({ artifactHash: "sha256:x", ok: true, runRef: "m/1" }, { root }),
      /who is required/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// REGRESSION (2026-08-13 adversarial review, finding #1): the writer's own header promised a farm run
// "on real physical hardware with screenshots + logcat retained", and `devices` as "the list of
// physical models the matrix actually ran on" — then accepted a passing record with none of it. A
// guarantee stated in a comment and unchecked in code is not a guarantee.
test("REGRESSION: recordTestLabAck REFUSES a passing verdict missing devices/deviceType/logcat", () => {
  const root = tmp();
  const complete = {
    artifactHash: "sha256:x",
    ok: true,
    who: "ci",
    runRef: "firebase/matrix-abc",
    devices: ["redfin-30"],
    deviceType: "physical",
    logcatRef: "gs://lab/logcat.txt",
    screenshotPath: "lab.png",
    screenshotHash: "sha256:lab",
  };
  try {
    // The exact record the review filed: runRef + who + a screenshot, nothing else.
    assert.throws(
      () =>
        recordTestLabAck(
          { ...complete, devices: undefined, deviceType: undefined, logcatRef: undefined },
          { root },
        ),
      /devices is required/,
    );
    assert.throws(
      () => recordTestLabAck({ ...complete, devices: [] }, { root }),
      /devices is required/,
    );
    assert.throws(
      () => recordTestLabAck({ ...complete, deviceType: undefined }, { root }),
      /deviceType is required/,
    );
    assert.throws(
      () => recordTestLabAck({ ...complete, logcatRef: undefined }, { root }),
      /logcatRef is required/,
    );
    assert.throws(
      () => recordTestLabAck({ ...complete, screenshotHash: undefined }, { root }),
      /screenshot/,
    );
    // Nothing was written by any refused call — a rejected claim leaves no trace to be mistaken for evidence.
    assert.equal(existsSync(join(root, ".playdreams/var/state/release-verify.json")), false);
    // The complete claim still writes, and records what it declared.
    const slot = recordTestLabAck(complete, { root, now: FIXED }).entry.testLabVerifiedOnDevice;
    assert.deepEqual(slot.devices, ["redfin-30"]);
    assert.equal(slot.deviceType, "physical");
    assert.equal(slot.logcatRef, "gs://lab/logcat.txt");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a HONESTLY-declared virtual matrix is recordable, and never reaches a store track", () => {
  // The writer records what happened; release-policy decides whether it may ship. A virtual run is
  // real data — it just is not Tier 3 evidence, and the split is what keeps the record honest.
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "closed", production: true });
    const lab = evidence(root, "lab.png", "LAB-PNG");
    appendMerged(art.hash, { humanVerifiedOnDevice: null }, { root, now: FIXED });
    recordTestLabAck(
      {
        artifactHash: art.hash,
        who: "ci",
        runRef: "firebase/matrix-virtual",
        devices: ["Pixel2.arm-30"],
        deviceType: "virtual",
        logcatRef: join(root, "logcat.txt"),
        screenshotHash: lab.hash,
        screenshotPath: lab.path,
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "closed", root });
    assert.equal(v.ok, false, "an emulator matrix must not satisfy Tier 3");
    assert.match(v.reason, /virtual/);
    assert.equal(v.tier3Source, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a farm-verified artifact reaches a closed track through the test-lab slot alone", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "closed", production: true });
    const lab = evidence(root, "lab.png", "LAB-PNG");
    // Drop the human slot entirely, so the ONLY Tier 3 evidence is the farm run.
    appendMerged(art.hash, { humanVerifiedOnDevice: null }, { root, now: FIXED });
    recordTestLabAck(
      {
        artifactHash: art.hash,
        who: "ci",
        runRef: "firebase/matrix-abc",
        devices: ["redfin-30"],
        deviceType: "physical",
        logcatRef: "gs://lab-results/matrix-abc/logcat.txt",
        screenshotHash: lab.hash,
        screenshotPath: lab.path,
        ts: "2026-07-23T00:00:00.000Z",
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "closed", root });
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.tier3Source, "test-lab");
    assert.match(v.reason, /Tier 3 satisfied \(test-lab\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the human slot writes its source explicitly, and verifyForUpload names it", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "closed", production: true });
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "closed", root });
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.tier3Source, "human-device");
    assert.equal(v.record.humanVerifiedOnDevice.source, "human-device");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a farm screenshot filed into the human slot BLOCKS the upload (no laundering path)", () => {
  const root = tmp();
  try {
    const { art } = seedFullRecord(root, { track: "closed", production: true });
    const lab = evidence(root, "lab.png", "LAB-PNG");
    appendMerged(
      art.hash,
      {
        humanVerifiedOnDevice: {
          ok: true,
          source: "test-lab",
          who: "ci",
          ts: "2026-07-23T00:00:00.000Z",
          screenshotPath: lab.path,
          screenshotHash: lab.hash,
        },
      },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "closed", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /wrong-slot evidence is rejected/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The rule in release-policy is only decidable if the recorders actually stamp the block. Asserted
// here, because "the policy demands a marker nobody writes" would grandfather every record forever
// — the same silent-fallback shape, one file over (2026-08-17 external review, finding #6).
test("every gate block a recorder writes is STAMPED with the gate record schema", () => {
  const root = makeTempDir("gate-schema-");
  const artifactHash = `sha256:${"a".repeat(64)}`;
  recordManifestGate({ artifactHash, ok: true, checked: 4, projectChecked: 2 }, { root });
  recordPackageAudit(
    { artifactHash, ok: true, checked: 5, projectChecked: 3, missing: [] },
    { root },
  );
  const rec = latestRecordFor(readRecords(root), artifactHash);
  assert.equal(rec.manifestGate.schema, GATE_RECORD_SCHEMA);
  assert.equal(rec.packageAudit.schema, GATE_RECORD_SCHEMA);
});

// ── UNITY interim override (B17) ──────────────────────────────────────────────
// A Unity AAB earns Tier 0 from Unity-native checks; its approvedBy override (substituting for the
// Tier-1 launch smoke only) is honoured on the INTERNAL track and rejected on every other one.
function seedUnity(root) {
  const art = evidence(root, "revive.aab", "UNITY-AAB");
  recordUnityManifestGate(
    {
      artifactHash: art.hash,
      ok: true,
      checked: 9,
      projectChecked: 2,
      manifestDigest: "sha256:unity-m",
      packageName: "com.studio.revive",
      versionCode: 12,
      artifactPath: art.path,
    },
    { root, now: FIXED },
  );
  return art;
}
const unityOverride = (art, track, extra = {}) => ({
  artifactHash: art.hash,
  versionCode: 12,
  store: "play",
  track,
  approvedBy: "civi",
  requirements: ["launchSmoke"],
  expiresAt: "2999-01-01T00:00:00.000Z",
  ...extra,
});

test("UNITY: the Unity Tier 0 writer stamps engine + schema on the record", () => {
  const root = tmp();
  try {
    const art = seedUnity(root);
    const rec = latestRecordFor(readRecords(root), art.hash);
    assert.equal(rec.engine, "unity");
    assert.equal(rec.manifestGate.engine, "unity");
    assert.equal(rec.manifestGate.schema, GATE_RECORD_SCHEMA);
    assert.equal(rec.manifestGate.projectChecked, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("UNITY: an internal-track override PASSES on internal (Tier 0 graded, no launch smoke)", () => {
  const root = tmp();
  try {
    const art = seedUnity(root);
    recordOverride(
      { artifactHash: art.hash, override: unityOverride(art, "internal") },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, true, v.reason);
    assert.ok(v.policy.satisfied.some((s) => s.id === "launchSmoke" && s.via === "override"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("UNITY: the override is REJECTED on production — even scoped to production with acknowledgedRisk", () => {
  const root = tmp();
  try {
    const art = seedUnity(root);
    const human = evidence(root, "human.png", "HUMAN");
    recordHumanAck(
      {
        artifactHash: art.hash,
        ok: true,
        who: "civi",
        ts: "2026-07-23T00:00:00.000Z",
        screenshotHash: human.hash,
        screenshotPath: human.path,
      },
      { root, now: FIXED },
    );
    seedProductionGates(root, art.hash, { root, now: FIXED });
    recordOverride(
      {
        artifactHash: art.hash,
        override: unityOverride(art, "production", { acknowledgedRisk: true }),
      },
      { root, now: FIXED },
    );
    const record = latestRecordFor(readRecords(root), art.hash);
    assert.equal(
      overrideValid(record.override, { record, store: "play", track: "production", now: FIXED }),
      false,
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "production", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /Tier 1 launch smoke not satisfied/);
    assert.match(
      v.reason,
      /Unity interim rule: an approvedBy override is honoured on the internal track only/,
    );
    // The SAME evidence on a Godot record passes — the rejection is the Unity interim rule, nothing else.
    const godot = { ...record, engine: undefined };
    assert.equal(
      overrideValid(godot.override, {
        record: godot,
        store: "play",
        track: "production",
        now: FIXED,
      }),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("UNITY: an internal override is rejected on closed/open too, and never substitutes for Tier 0", () => {
  const root = tmp();
  try {
    const art = seedUnity(root);
    const record = latestRecordFor(readRecords(root), art.hash);
    for (const track of ["closed", "open"])
      assert.equal(
        overrideValid(unityOverride(art, track), { record, store: "play", track, now: FIXED }),
        false,
        track,
      );
    // A Unity Tier 0 FAIL is not rescued by a valid internal override.
    recordUnityManifestGate(
      {
        artifactHash: art.hash,
        ok: false,
        checked: 9,
        projectChecked: 2,
        manifestDigest: "sha256:unity-m",
        versionCode: 12,
      },
      { root, now: FIXED },
    );
    recordOverride(
      { artifactHash: art.hash, override: unityOverride(art, "internal") },
      { root, now: FIXED },
    );
    const v = verifyForUpload({ artifactPath: art.path, store: "play", track: "internal", root });
    assert.equal(v.ok, false);
    assert.match(v.reason, /manifestGate/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a launch record says which blank-screen limits it was judged with", () => {
  const root = tmp();
  const limits = { minColors: 48, minEdgeDensity: 0.009 };
  recordLaunchSmoke({ artifactHash: "sha256:limits", limits }, { root });
  assert.deepEqual(latestRecordFor(readRecords(root), "sha256:limits").launchSmoke.limits, limits);
  recordLaunchSmoke({ artifactHash: "sha256:none" }, { root });
  assert.equal("limits" in latestRecordFor(readRecords(root), "sha256:none").launchSmoke, false);
});
