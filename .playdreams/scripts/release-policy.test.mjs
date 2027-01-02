// Tests for THE ONE release-policy evaluator and the frozen contract it grades against
// (2026-08-03 adversarial review, findings #1 and #7).
//
// The point of every test here is ENFORCEMENT, not existence. The review's sharpest observation was
// that the pre-rework suite "remains green while the safety property is absent" — recording a field
// was tested, requiring it was not. So each case below removes or breaks exactly one thing and
// asserts a REFUSAL.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveBudgets } from "./device-perf-verdict.mjs";
import { exportSmokeVerdict } from "./export-smoke.mjs";
import { confirmSecret } from "./lib/build-secrets.mjs";
import { EXPORT_SMOKE } from "./lib/build-verify-store.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE, STATE_DIR } from "./paths.mjs";
import {
  budgetDigest,
  contractMismatches,
  freezeContract,
  readContract,
  traceContractDigests,
  writeContract,
} from "./release-contract.mjs";
import {
  BASE_DEVICE_POLICY,
  evaluateReleasePolicy as evaluate,
  matrixCoversBaseDevice,
  normalizeTrackClass,
  projectDerived,
  REQUIREMENTS,
  SHIP_STAGES,
  TIER3_ACCEPTED_SOURCES,
  TIER3_SLOTS,
  TIER3_SOURCES,
  tier3SourceFor,
} from "./release-policy.mjs";

// The evaluator reads the project it is given, or this one. A test always gives one: an empty project, or
// its own fixture. Otherwise the answer would depend on the targets and builds of the project it runs in.
const EMPTY = makeTempDir("pd-release-policy-");
const evaluateReleasePolicy = (o) => evaluate({ root: EMPTY, ...o });

const CONTRACT = {
  referenceTraceSha: "sha256:t",
  scenarioSetSha: "sha256:s",
  tolerancePolicySha: "sha256:p",
  loadBearingMapSha: "sha256:l",
  minCoverage: 0.6,
  perf: { deviceClasses: ["midrange-android-3yr"], budgetDigest: "sha256:b" },
};

// A record that satisfies every production requirement, so a test can break exactly one thing.
const fullRecord = (over = {}) => ({
  artifactHash: "sha256:art",
  manifestDigest: "sha256:m",
  manifestGate: { ok: true },
  packageAudit: { ok: true, checked: 4, missing: [] },
  placeholderGate: { ok: true, binding: "artifact", evaluatedTrack: "production" },
  launchSmoke: { ok: true, blankFrameCheck: "pass" },
  deviceEvidence: { screenshotPath: "s.png", screenshotHash: "sha256:s" },
  humanVerifiedOnDevice: {
    ok: true,
    who: "civi",
    ts: "2026-08-01T00:00:00.000Z",
    screenshotPath: "h.png",
    screenshotHash: "sha256:h",
  },
  conformanceGate: {
    ok: true,
    status: "pass",
    binding: "artifact",
    coverage: 0.9,
    mandatoryClaims: 6,
    referenceTraceSha: CONTRACT.referenceTraceSha,
    scenarioSetSha: CONTRACT.scenarioSetSha,
    tolerancePolicySha: CONTRACT.tolerancePolicySha,
    loadBearingMapSha: CONTRACT.loadBearingMapSha,
  },
  devicePerf: {
    ok: true,
    status: "pass",
    deviceClass: "midrange-android-3yr",
    budgetDigest: CONTRACT.perf.budgetDigest,
  },
  layerDVerdict: {
    ok: true,
    verdict: "approved",
    who: "civi",
    ts: "2026-08-02T00:00:00.000Z",
    referenceTraceSha: CONTRACT.referenceTraceSha,
  },
  ...over,
});

// `baseDevice: null` is pinned for the same reason `contract` is passed explicitly: the evaluator
// reads both from the project when they are `undefined`, and a suite that reads the ambient ledger
// grades a different input on every machine. Cases that exercise the declaration pass their own.
const evalProd = (record, extra = {}) =>
  evaluateReleasePolicy({
    record,
    track: "production",
    stage: "upload",
    contract: CONTRACT,
    corroborate: () => true,
    baseDevice: null,
    ...extra,
  });

// ── the table itself ─────────────────────────────────────────────────────────

test("every requirement is a row in ONE table — there is no second place a release is decided", () => {
  assert.deepEqual(
    REQUIREMENTS.map((r) => r.id).sort(),
    [
      "conformanceGate",
      "devicePerf",
      "deviceSignal",
      "exportSmoke",
      "featureVerify",
      "humanAck",
      "jsOwnerUpload",
      "jsPackageAudit",
      "launchSmoke",
      "layerDVerdict",
      "manifestGate",
      "packageAudit",
      "placeholderGate",
      "secretsInApp",
    ].sort(),
  );
  // Export and feature rows accept overrides only for unverifiable evidence.
  assert.deepEqual(
    REQUIREMENTS.filter((r) => r.overridable).map((r) => r.id),
    ["launchSmoke", "exportSmoke", "featureVerify"],
  );
});

test("an approved override covers unverifiable rows and preserves Unity's warning", () => {
  const exportSmoke = exportSmokeVerdict({
    declared: ["web", "android"],
    results: [
      { target: "web", ok: true },
      { target: "android", build: false },
    ],
  });
  const featureBuild = () => ({ record: null, hasContracts: "unreadable" });
  const requirements = ["exportSmoke", "featureVerify"];
  const record = fullRecord({
    exportSmoke,
    override: { reason: "approved offline build", requirements },
  });
  const v = evalProd(record, { featureBuild });
  assert.equal(v.ok, false);
  assert.deepEqual(
    v.missing.map((m) => m.id),
    ["exportSmoke", "featureVerify"],
  );
  for (const row of v.missing) {
    assert.equal(row.status, "unverifiable");
    assert.match(row.reason, /override.*reason/i);
  }
  assert.match(v.reason, /android/);
  const approved = evalProd(record, { featureBuild, overrideOk: true });
  assert.equal(approved.ok, true, approved.reason);
  for (const id of ["exportSmoke", "featureVerify"])
    assert.ok(approved.satisfied.some((m) => m.id === id && m.via === "override"));
  const unity = evalProd(fullRecord({ engine: "unity" }), { featureBuild, overrideOk: true });
  assert.equal(unity.ok, true);
  assert.match(unity.reason, /unverifiable \(unsupported\)/);
});

test("an exception covers the checks it names, and a failed one only by its own id", () => {
  const evalWith = (requirements, over) =>
    evalProd(fullRecord({ override: { reason: "why", requirements }, ...over }), {
      overrideOk: true,
    });
  const failed = { launchSmoke: { ok: false, blankFrameCheck: "fail" } };
  const never = { launchSmoke: undefined };
  const ids = (v) => v.missing.map((m) => m.exceptionId ?? m.id);
  assert.deepEqual(ids(evalWith(["exportSmoke"], failed)), ["launchSmoke:failed"]);
  assert.deepEqual(ids(evalWith(["launchSmoke"], failed)), ["launchSmoke:failed"]);
  assert.deepEqual(ids(evalWith(["launchSmoke:failed"], failed)), []);
  assert.deepEqual(ids(evalWith(["exportSmoke"], never)), ["launchSmoke"]);
  assert.deepEqual(ids(evalWith(["launchSmoke"], never)), []);
});

test("an exception without ids covers nothing, and says how to renew it", () => {
  const v = evalProd(fullRecord({ launchSmoke: undefined, override: { reason: "old" } }), {
    overrideOk: true,
  });
  assert.equal(v.ok, false);
  assert.match(v.reason, /older version.*To renew it.*requirements: \["launchSmoke"\]/);
});

test("a test build this computer cannot make is a warning, for this platform and any other", () => {
  const declared = ["android", "ios"];
  const results = [
    { target: "android", ok: true },
    { target: "ios", build: false, reason: "not-buildable-here" },
  ];
  const exportSmoke = { declared, verdict: exportSmokeVerdict({ declared, results }) };
  for (const platform of ["android", "ios", undefined]) {
    const v = evalProd(fullRecord({ exportSmoke, platform }));
    assert.equal(v.ok, true, v.reason);
    const said = v.warnings.some((w) => /This computer cannot make it/.test(w));
    assert.equal(said, platform !== "android");
  }
});

test("a password or key inside the app refuses its own platform's upload until the user says yes", () => {
  const root = makeTempDir("pd-release-secret-");
  const found = { file: "assets/keys.json", name: "a private key" };
  const at = (stage, platform = "android") =>
    evalProd(fullRecord({ secretsInApp: [found], platform }), { root, stage });
  assert.equal(at("export").ok, true, "it never stops a build here");
  assert.match(at("upload").reason, /secretsInApp[\s\S]*keys\.json[\s\S]*--step upload/);
  confirmSecret(root, { ...found, platform: "android", step: "build", reason: "test" });
  assert.equal(at("upload").ok, false, "a yes to the build is not one to the upload");
  confirmSecret(root, { ...found, platform: "android", step: "upload", reason: "test" });
  assert.equal(at("upload").ok, true);
  assert.equal(at("upload", "ios").ok, false);
});

test("override cannot hide actual failed exports or failed feature checks", () => {
  const requirements = ["exportSmoke", "featureVerify", "exportSmoke:failed", "launchSmoke"];
  const record = fullRecord({
    exportSmoke: { status: "fail", detail: "failed: ios" },
    override: { reason: "offline", requirements },
  });
  const v = evalProd(record, {
    overrideOk: true,
    featureBuild: () => ({
      hasContracts: true,
      record: { label: "distribution", checks: [{ id: "F/x", verdict: "fail" }] },
    }),
  });
  assert.deepEqual(
    v.missing.map((m) => m.id),
    ["exportSmoke", "featureVerify"],
  );
  assert.match(v.reason, /failed: ios/);
  assert.match(v.reason, /F\/x fail/);
  const refused = evalProd(fullRecord(), {
    overrideOk: true,
    featureBuild: () => ({ record: { label: "REFUSED" }, hasContracts: "unreadable" }),
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /REFUSED/);
});

test("release reads export smoke for the declared targets and detects missing evidence", () => {
  const root = makeTempDir("pd-release-smoke-");
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  const declared = ["web", "android"];
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ targets: declared }));
  const answer = () => evaluateReleasePolicy({ root, stage: "export", track: "internal" });
  assert.equal(answer().ok, false);
  const save = (results) =>
    writeFileSync(
      join(root, EXPORT_SMOKE),
      JSON.stringify({
        declared,
        verdict: exportSmokeVerdict({ declared, results }),
      }),
    );
  save([{ target: "web", ok: true }]);
  assert.match(answer().reason, /unverifiable.*android/i);
  save(declared.map((target) => ({ target, ok: true })));
  assert.equal(answer().ok, true);
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ targets: ["web", "ios"] }));
  assert.equal(answer().ok, false, "stale target set");
});

test("partial exports with failures expose both outcomes and keep the failure blocking", () => {
  const exportSmoke = exportSmokeVerdict({
    declared: ["android", "ios"],
    results: [
      { target: "android", ok: false },
      { target: "ios", build: false },
    ],
  });
  assert.equal(exportSmoke.status, "unverifiable");
  assert.match(exportSmoke.reason, /ios/);
  assert.match(exportSmoke.detail, /failed: android/);
  const v = evalProd(fullRecord({ exportSmoke }), { overrideOk: true });
  assert.equal(v.ok, false);
  assert.match(v.reason, /failed: android/);
});

test("a fully-evidenced production record satisfies every requirement", () => {
  const v = evalProd(fullRecord());
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.missing.length, 0);
  assert.equal(v.contractFrozen, true);
});

test("the four archival fields the review found unread are now REQUIRED for production", () => {
  // conformanceGate, devicePerf, placeholderGate, packageAudit — the exact list from finding #1.
  for (const id of ["conformanceGate", "devicePerf", "placeholderGate", "packageAudit"]) {
    const r = fullRecord();
    delete r[id];
    const v = evalProd(r);
    assert.equal(v.ok, false, `${id} is still not required`);
    assert.ok(v.missing.some((m) => m.id === id));
  }
});

test("NEGATIVE: a manifest gate that derived NOTHING from the project is not a pass", () => {
  // THE SAME VACUITY `packageAudit.projectChecked` already answers, one tier up. A manifest gate run
  // with no project derives neither `requireBilling` nor `expectedPackage`, so the BILLING check is
  // never added to the checks array at all and the package-name check degrades to advisory — while
  // the launcher/permissions/hygiene assertions still pass off the manifest alone and the record
  // reads `ok:true`. The verdict compared the manifest against itself.
  const v = evalProd(fullRecord({ manifestGate: { ok: true, checked: 4, projectChecked: 0 } }));
  assert.equal(
    v.ok,
    false,
    "a manifest gate that derived nothing from the project satisfied production",
  );
  const m = v.missing.find((x) => x.id === "manifestGate");
  assert.ok(m, "the refusal must name the manifest gate");
  assert.match(m.reason, /derived NOTHING from the project/);
  assert.match(m.reason, /could not have been detected/);
  // ...and a real one, which derived at least one input, still passes.
  assert.equal(
    evalProd(fullRecord({ manifestGate: { ok: true, checked: 4, projectChecked: 2 } })).ok,
    true,
  );
});

test("a LEGACY manifest-gate record carrying neither count still passes — the limit, stated", () => {
  // Deliberate and identical to the `packageAudit` clause's own trade-off: no new vacuous record can
  // be written (verify-manifest.mjs's CLI refuses to derive OR record without a `project.godot`), so
  // failing closed here would only invalidate evidence that is genuine. The clause covers records
  // that carry the field; it cannot retroactively grade ones that do not.
  assert.equal(evalProd(fullRecord({ manifestGate: { ok: true } })).ok, true);
});

test("NEGATIVE: an absent frozen contract blocks production — absence is a block, not a skip", () => {
  const v = evaluateReleasePolicy({
    record: fullRecord(),
    track: "production",
    stage: "upload",
    contract: null,
    corroborate: () => true,
  });
  assert.equal(v.ok, false);
  assert.ok(v.missing.some((m) => m.id === "frozenContract"));
});

test("NEGATIVE: evidence produced under a WARN track cannot satisfy a production release", () => {
  for (const evaluatedTrack of ["internal", "closed", "open"]) {
    const v = evalProd(
      fullRecord({ placeholderGate: { ok: true, binding: "artifact", evaluatedTrack } }),
    );
    assert.equal(v.ok, false, `${evaluatedTrack} placeholder verdict satisfied production`);
  }
});

test("stage scoping: export requires what can be true at export time, and nothing circular", () => {
  const v = evaluateReleasePolicy({
    record: {
      // `projectChecked` is part of a REAL record — a PASS that checked nothing project-derived is
      // the vacuous audit, and the policy rejects it. This test is about stage scoping, so its
      // record has to be one the evidence rules would accept.
      packageAudit: { ok: true, checked: 4, projectChecked: 4 },
      placeholderGate: { ok: true, binding: "artifact", evaluatedTrack: "production" },
    },
    track: "production",
    stage: "export",
    contract: CONTRACT,
  });
  assert.equal(v.ok, true, v.reason);
  // Conformance and device perf are measured ON the packaged artifact, so they are ship-stage only.
  assert.ok(!v.required.includes("conformanceGate"));
  assert.ok(!v.required.includes("devicePerf"));
});

test("every SHIP stage enforces the identical production requirement set", () => {
  const sets = SHIP_STAGES.map((stage) =>
    evaluateReleasePolicy({
      record: fullRecord(),
      track: "production",
      stage,
      contract: CONTRACT,
      corroborate: () => true,
    })
      .required.sort()
      .join(","),
  );
  assert.equal(new Set(sets).size, 1, "a stage with a weaker requirement set is a bypass");
});

test("track scoping: internal stays shippable on Tier 0 + Tier 1 (the gate scopes, it does not trap)", () => {
  const v = evaluateReleasePolicy({
    record: {
      manifestGate: { ok: true },
      manifestDigest: "sha256:m",
      launchSmoke: { ok: true, blankFrameCheck: "pass" },
      deviceEvidence: { screenshotPath: "s.png", screenshotHash: "sha256:s" },
    },
    track: "internal",
    stage: "upload",
    contract: null,
    corroborate: () => true,
  });
  assert.equal(v.ok, true, v.reason);
});

test("an unknown or custom track name never downgrades to internal", () => {
  assert.equal(normalizeTrackClass("my-secret-track"), "closed");
  assert.equal(normalizeTrackClass(undefined), "closed");
  assert.equal(normalizeTrackClass("prod"), "production");
});

test("a requirement that THROWS blocks — an errored check is never a pass", () => {
  const v = evaluateReleasePolicy({
    record: fullRecord(),
    track: "production",
    stage: "upload",
    contract: CONTRACT,
    corroborate: () => {
      throw new Error("evidence store on fire");
    },
  });
  assert.equal(v.ok, false);
  assert.ok(v.missing.some((m) => /on fire/.test(m.reason)));
});

test("an unknown stage or track class throws rather than answering", () => {
  assert.throws(() => evaluateReleasePolicy({ record: {}, track: "production", stage: "nope" }));
  assert.throws(() => evaluateReleasePolicy({ record: {}, trackClass: "nope", stage: "upload" }));
});

// ── the frozen contract ──────────────────────────────────────────────────────

test("trace digests separate WHAT changed: trace, scenario set, tolerance policy, load-bearing map", () => {
  const trace = { claims: [{ id: "A", loadBearing: true }, { id: "B" }], tolerances: {} };
  const a = traceContractDigests(trace);
  assert.equal(a.mandatoryClaims, 1);
  // Demoting a load-bearing claim moves the load-bearing map digest AND the trace digest...
  const demoted = traceContractDigests({
    claims: [{ id: "A" }, { id: "B" }],
    tolerances: {},
  });
  assert.notEqual(demoted.loadBearingMapSha, a.loadBearingMapSha);
  // ...but key ORDER changes nothing, so a reformat is not a contract change.
  const reordered = traceContractDigests({
    tolerances: {},
    claims: [{ loadBearing: true, id: "A" }, { id: "B" }],
  });
  assert.equal(reordered.referenceTraceSha, a.referenceTraceSha);
});

test("contractMismatches names the absent field — an unstamped verdict is a mismatch, not a pass", () => {
  assert.deepEqual(contractMismatches({}, null), ["no-frozen-contract"]);
  const mm = contractMismatches({ referenceTraceSha: "sha256:t" }, CONTRACT);
  assert.ok(mm.includes("scenarioSetSha:absent-in-record"));
  assert.deepEqual(
    contractMismatches(
      {
        referenceTraceSha: "sha256:t",
        scenarioSetSha: "sha256:s",
        tolerancePolicySha: "sha256:p",
        loadBearingMapSha: "sha256:l",
      },
      CONTRACT,
    ),
    [],
  );
});

test("a loosened budget no longer matches the frozen digest, so the old pass stops satisfying", () => {
  const base = resolveBudgets("midrange-android-3yr");
  const d1 = budgetDigest(base.budgets);
  const loosened = resolveBudgets("midrange-android-3yr", { minFps: 20 });
  assert.notEqual(budgetDigest(loosened.budgets), d1);
});

test("freezeContract is attributable and round-trips through disk", () => {
  const root = makeTempDir("ph-contract-");
  try {
    assert.throws(() => freezeContract({ trace: { claims: [] } }), /--by/);
    const c = freezeContract({ trace: { claims: [{ id: "A", loadBearing: true }] }, by: "civi" });
    assert.equal(c.frozenBy, "civi");
    assert.equal(c.mandatoryClaims, 1);
    writeContract(root, c);
    assert.deepEqual(readContract(root), c);
    assert.equal(readContract(join(root, "nowhere")), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── Tier 3: two evidence SOURCES, two SEPARATE ledger slots (I095) ───────────
// The safety property under test is NOT "test-lab is accepted" — it is that provenance cannot be
// laundered: a farm verdict can only ever satisfy Tier 3 from the farm slot, it must be traceable to
// its run, and the verdict says which witness it was.

// A COMPLETE farm claim: traceable to its run, naming the physical hardware it ran on, with the log
// retained and a corroborable screenshot. Every piece is load-bearing — the cases below break exactly
// one of them and assert a refusal.
const TEST_LAB = {
  ok: true,
  source: "test-lab",
  who: "ci",
  runRef: "matrix/abc123",
  devices: ["redfin-30", "a51-31"],
  deviceType: "physical",
  logcatRef: "gs://lab-results/matrix-abc123/logcat.txt",
  ts: "2026-08-01T00:00:00.000Z",
  screenshotPath: "lab.png",
  screenshotHash: "sha256:lab",
};

test("Tier 3 policy is DATA — the accepted sources per track class are declared, not inferred", () => {
  assert.deepEqual(TIER3_SOURCES, ["human-device", "test-lab"]);
  assert.deepEqual(TIER3_ACCEPTED_SOURCES.internal, []);
  for (const cls of ["closed", "open", "production"])
    assert.deepEqual(TIER3_ACCEPTED_SOURCES[cls], ["human-device", "test-lab"]);
  // The two sources map to two DIFFERENT ledger slots — that is what makes laundering impossible.
  assert.notEqual(TIER3_SLOTS["human-device"], TIER3_SLOTS["test-lab"]);
});

test("a legacy humanVerifiedOnDevice with NO source field still reads as human-device", () => {
  // Old ledgers were written before `source` existed; they must keep validating unchanged.
  const rec = fullRecord();
  assert.equal(rec.humanVerifiedOnDevice.source, undefined);
  const v = evalProd(rec);
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "human-device");
});

test("a test-lab verdict satisfies Tier 3 from its OWN slot, and the verdict names the source", () => {
  const v = evalProd(
    fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: TEST_LAB }),
  );
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "test-lab");
  assert.match(v.reason, /Tier 3 satisfied \(test-lab\)/);
});

test("human-device WINS when both slots are present and valid", () => {
  const v = evalProd(fullRecord({ testLabVerifiedOnDevice: TEST_LAB }));
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "human-device");
});

test("a test-lab verdict with NO runRef is REFUSED — an untraceable farm claim is not evidence", () => {
  const v = evalProd(
    fullRecord({
      humanVerifiedOnDevice: undefined,
      testLabVerifiedOnDevice: { ...TEST_LAB, runRef: undefined },
    }),
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /runRef/);
  assert.equal(v.tier3Source, null);
});

test("a test-lab verdict with an absent/hash-wrong screenshot is REFUSED", () => {
  const v = evalProd(
    fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: TEST_LAB }),
    { corroborate: () => false },
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /screenshot evidence is absent or hash-wrong/);
});

test("PROVENANCE LAUNDERING: a farm verdict filed into the HUMAN slot is rejected outright", () => {
  // This is the exact workaround the two-slot design exists to make impossible. It must not merely
  // fail to count as human — it must fail the whole tier, even when a VALID test-lab slot is present,
  // so mislabelling is never a route to a pass.
  const v = evalProd(
    fullRecord({
      humanVerifiedOnDevice: { ...TEST_LAB },
      testLabVerifiedOnDevice: TEST_LAB,
    }),
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /wrong-slot evidence is rejected/);
  assert.equal(v.tier3Source, null);
});

test("a record in the test-lab slot that claims to be human-device is likewise rejected", () => {
  const v = evalProd(
    fullRecord({
      humanVerifiedOnDevice: undefined,
      testLabVerifiedOnDevice: { ...TEST_LAB, source: "human-device" },
    }),
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /wrong-slot evidence is rejected/);
});

test("neither slot present still BLOCKS every non-internal track (the gate did not get looser)", () => {
  for (const track of ["closed", "open", "production"]) {
    const v = evaluateReleasePolicy({
      record: fullRecord({ humanVerifiedOnDevice: undefined }),
      track,
      stage: "upload",
      contract: CONTRACT,
      corroborate: () => true,
    });
    assert.equal(v.ok, false, `${track} must block with no Tier 3 evidence`);
    assert.match(v.reason, /Tier 3 on-device verification required/);
  }
});

test("tier3SourceFor resolves the source directly, and reports 'not required' for internal", () => {
  const corroborate = () => true;
  assert.equal(
    tier3SourceFor(fullRecord(), { trackClass: "production", corroborate }).source,
    "human-device",
  );
  const internal = tier3SourceFor(fullRecord({ humanVerifiedOnDevice: undefined }), {
    trackClass: "internal",
    corroborate,
  });
  assert.equal(internal.ok, true);
  assert.equal(internal.source, null);
});

test("a test-lab run counts as the production real-device signal", () => {
  // It ran on real physical hardware, so `deviceSignal` must see it — `farmRun` already counted.
  const v = evalProd(
    fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: TEST_LAB }),
  );
  assert.ok(!v.missing.some((m) => m.id === "deviceSignal"), v.reason);
});

// ── REGRESSION (2026-08-13 adversarial review, finding #1) ───────────────────
// Tier 3 passed on a farm claim consisting of a `runRef` string nobody can resolve plus any local PNG
// — no device list, no logcat, no declaration that the matrix was physical at all. That is exactly the
// unfalsifiable claim the two-slot design exists to prevent, and it satisfied closed, open AND
// production uploads. The claim's unverifiable parts are now MANDATORY AND EXPLICIT: the gate cannot
// reach into a device farm, so it refuses a claim that is not complete, specific and attributable.

// A farm claim carrying ONLY what the pre-fix gate demanded: ok + who + ts + an arbitrary runRef + a
// hash-matching screenshot. Every test below breaks exactly one piece off the complete TEST_LAB.
const LAB_UNFALSIFIABLE = {
  ok: true,
  source: "test-lab",
  who: "agent",
  ts: "2026-08-01T00:00:00.000Z",
  runRef: "matrix-1",
  screenshotPath: "any.png",
  screenshotHash: "sha256:any",
};

test("REGRESSION: a farm claim with no devices, no deviceType and no logcat is REFUSED", () => {
  const v = evalProd(
    fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: LAB_UNFALSIFIABLE }),
  );
  assert.equal(v.ok, false, "an unfalsifiable farm claim must not satisfy Tier 3");
  assert.match(v.reason, /devices/);
  assert.match(v.reason, /logcatRef/);
  assert.equal(v.tier3Source, null);
});

test("REGRESSION: the same claim is refused on closed and open, not just production", () => {
  // The reported failure path: `closed`/`open` carry no Layer-D human, so a farm-only claim there is
  // the WHOLE of Tier 3 — the weakest track is where the hole actually shipped builds.
  for (const track of ["closed", "open"]) {
    const v = evaluateReleasePolicy({
      record: fullRecord({
        humanVerifiedOnDevice: undefined,
        testLabVerifiedOnDevice: LAB_UNFALSIFIABLE,
      }),
      track,
      stage: "upload",
      contract: CONTRACT,
      corroborate: () => true,
    });
    assert.equal(v.ok, false, `${track} accepted an unfalsifiable farm claim`);
    assert.match(v.reason, /Tier 3 on-device verification required/);
  }
});

test("each missing piece of a farm claim is refused BY NAME (one hole at a time)", () => {
  const cases = [
    ["devices", { devices: undefined }],
    ["devices", { devices: [] }],
    ["devices", { devices: ["", " "] }],
    ["deviceType", { deviceType: undefined }],
    ["logcatRef", { logcatRef: undefined }],
    ["runRef", { runRef: "   " }],
  ];
  for (const [name, over] of cases) {
    const v = evalProd(
      fullRecord({
        humanVerifiedOnDevice: undefined,
        testLabVerifiedOnDevice: { ...TEST_LAB, ...over },
      }),
    );
    assert.equal(v.ok, false, `a farm claim missing ${name} must be refused`);
    assert.match(v.reason, new RegExp(name));
  }
});

test("a VIRTUAL (emulator) matrix never satisfies Tier 3, however complete the claim", () => {
  // Test Lab's own docs recommend virtual devices to minimise cost, and an emulator run is the exact
  // false-pass class Tier 1 exists to reject. It is recordable — and refused here.
  const v = evalProd(
    fullRecord({
      humanVerifiedOnDevice: undefined,
      testLabVerifiedOnDevice: { ...TEST_LAB, deviceType: "virtual" },
    }),
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /virtual/);
});

test("a satisfied farm verdict says OPERATOR-ATTESTED — the run is not locally verified", () => {
  // The one honest thing the gate can say: it corroborated a screenshot on disk and took the operator's
  // word for the rest. Saying so in the verdict is what keeps `test-lab` from reading like a local proof.
  const v = evalProd(
    fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: TEST_LAB }),
  );
  assert.equal(v.ok, true, v.reason);
  assert.match(v.reason, /Tier 3 satisfied \(test-lab\)/);
  assert.match(v.reason, /OPERATOR-ATTESTED/);
  assert.match(v.reason, /not locally verifiable/);
});

// ── the declared base target device vs the farm matrix ───────────────────────
// The gate already demanded that a farm claim NAME the physical models it ran on — and then compared
// that list against nothing, because the harness never asked which device the game targets. These
// cases pin the comparison: it detects a matrix that skipped the base device, it never admits a claim
// on LESS evidence than before, and it cannot start failing a project that predates the field.

const PIXEL_5 = { model: "redfin", label: "Pixel 5", declaredAt: "2026-08-13T00:00:00.000Z" };
const OTHER_PHONE = { model: "oriole", label: "Pixel 6", declaredAt: "2026-08-13T00:00:00.000Z" };
const labRecord = (over = {}) =>
  fullRecord({ humanVerifiedOnDevice: undefined, testLabVerifiedOnDevice: TEST_LAB, ...over });

test("strictness is DATA: block at the store boundary, warn on the playtest tracks", () => {
  assert.deepEqual(BASE_DEVICE_POLICY, {
    internal: "off",
    closed: "warn",
    open: "warn",
    production: "block",
  });
});

test("matching tolerates the farm's <model>-<api> ids and the marketing name, but not a prefix", () => {
  assert.equal(matrixCoversBaseDevice(["redfin-30", "a51-31"], PIXEL_5), true, "model-apiLevel");
  assert.equal(matrixCoversBaseDevice(["Pixel 5"], PIXEL_5), true, "marketing name via label");
  assert.equal(matrixCoversBaseDevice(["REDFIN"], PIXEL_5), true, "case-insensitive");
  assert.equal(matrixCoversBaseDevice(["oriole-33"], PIXEL_5), false);
  // "a51" is not "a515" — a substring match here would silently approve a different phone.
  assert.equal(matrixCoversBaseDevice(["a515-31"], { model: "a51", label: "Galaxy A51" }), false);
  assert.equal(
    matrixCoversBaseDevice(["redfin-30"], null),
    false,
    "nothing declared matches nothing",
  );
  assert.equal(matrixCoversBaseDevice(undefined, PIXEL_5), false);
});

test("a matrix that COVERS the declared base device passes, and says nothing extra", () => {
  const v = evalProd(labRecord(), { baseDevice: PIXEL_5 });
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "test-lab");
  assert.deepEqual(v.warnings, []);
  assert.deepEqual(v.baseDevice, PIXEL_5, "the verdict records what it compared against");
});

test("PRODUCTION BLOCKS when the matrix skipped the declared base target device", () => {
  // The whole reason the question is asked: a complete, physical, traceable matrix is still evidence
  // about OTHER hardware if it never ran the device this game is built for.
  const v = evalProd(labRecord(), { baseDevice: OTHER_PHONE });
  assert.equal(v.ok, false);
  assert.equal(v.tier3Source, null);
  assert.match(v.reason, /does not include the declared base target device/);
  assert.match(v.reason, /Pixel 6/, "the block names the device the user chose, not just its id");
  assert.ok(
    v.missing.some((m) => m.id === "humanAck"),
    "the mismatch fails Tier 3 itself, not some new parallel gate",
  );
});

test("closed/open WARN on the same mismatch — and still pass", () => {
  for (const track of ["closed", "open"]) {
    const v = evaluateReleasePolicy({
      record: labRecord(),
      track,
      stage: "upload",
      contract: CONTRACT,
      corroborate: () => true,
      baseDevice: OTHER_PHONE,
    });
    assert.equal(v.ok, true, `${track}: ${v.reason}`);
    assert.equal(v.warnings.length, 1, `${track} must report the mismatch`);
    assert.match(v.reason, /WARNING/);
    assert.match(v.warnings[0], /does not include the declared base target device/);
  }
});

test("BACKWARD COMPAT: no declared base device never fails — it reports, on every track", () => {
  // A ledger written before this field existed cannot carry it, so the strictness rides on something
  // legacy records structurally cannot have. Verdicts for those projects are unchanged.
  for (const track of ["closed", "open", "production"]) {
    const v = evaluateReleasePolicy({
      record: labRecord(),
      track,
      stage: "upload",
      contract: CONTRACT,
      corroborate: () => true,
      baseDevice: null,
    });
    assert.equal(v.ok, true, `${track}: ${v.reason}`);
    assert.equal(v.tier3Source, "test-lab");
    assert.match(v.warnings[0], /no base target device is declared/);
  }
});

test("the comparison is ADDITIVE — an incomplete claim is still refused, base device or not", () => {
  // The tightening must not open a path that satisfies Tier 3 on less evidence than before: a
  // matching base device does not excuse a missing logcat, an emulator matrix, or a bad screenshot.
  const cases = [
    ["logcatRef", { ...TEST_LAB, logcatRef: undefined }],
    ["virtual", { ...TEST_LAB, deviceType: "virtual" }],
    ["runRef", { ...TEST_LAB, runRef: "  " }],
  ];
  for (const [name, lab] of cases) {
    const v = evalProd(labRecord({ testLabVerifiedOnDevice: lab }), { baseDevice: PIXEL_5 });
    assert.equal(v.ok, false, `a covered base device must not rescue a claim missing ${name}`);
    assert.match(v.reason, new RegExp(name));
  }
  const noShot = evalProd(labRecord(), { baseDevice: PIXEL_5, corroborate: () => false });
  assert.equal(noShot.ok, false);
  const noSlot = evalProd(fullRecord({ humanVerifiedOnDevice: undefined }), {
    baseDevice: PIXEL_5,
  });
  assert.equal(noSlot.ok, false, "a declared base device is not itself Tier 3 evidence");
});

test("a HUMAN-device verdict is never graded against the matrix (it declares no hardware)", () => {
  // The human slot has no `devices` field to compare, and a witnessed launch is the stronger evidence
  // anyway. A mismatched farm claim alongside it must not turn a human-verified build into a block.
  const v = evalProd(fullRecord({ testLabVerifiedOnDevice: TEST_LAB }), {
    baseDevice: OTHER_PHONE,
  });
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.tier3Source, "human-device");
  assert.deepEqual(v.warnings, []);
});

test("internal is untouched — Tier 3 does not apply, so neither does the comparison", () => {
  const v = evaluateReleasePolicy({
    record: labRecord(),
    track: "internal",
    stage: "upload",
    contract: CONTRACT,
    corroborate: () => true,
    baseDevice: OTHER_PHONE,
  });
  assert.equal(v.ok, true, v.reason);
  assert.deepEqual(v.warnings, []);
});

test("the evaluator READS the project's declaration — the field is wired, not merely storable", () => {
  // `baseDevice: undefined` means "read what the project declared", exactly like `contract`. This is
  // what makes every existing consumer pick the comparison up without changing a line.
  const root = makeTempDir("ph-basedev-");
  try {
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    const write = (state) => {
      writeFileSync(join(root, ".playdreams/var/state/scope-state.json"), JSON.stringify(state));
      // Keep export coverage complete as this fixture changes the declared platform.
      const declared = state.targets;
      const results = declared.map((target) => ({ target, ok: true }));
      writeFileSync(
        join(root, EXPORT_SMOKE),
        JSON.stringify({
          declared,
          verdict: exportSmokeVerdict({ declared, results }),
        }),
      );
    };
    const evalAt = () =>
      evaluateReleasePolicy({
        record: labRecord(),
        track: "production",
        stage: "upload",
        contract: CONTRACT,
        corroborate: () => true,
        root,
      });
    write({ targets: ["android"], baseDevice: { android: OTHER_PHONE } });
    assert.equal(evalAt().ok, false, "a declared-but-unmatched device blocks a production upload");
    write({ targets: ["android"], baseDevice: { android: PIXEL_5 } });
    assert.equal(evalAt().ok, true, "the same matrix passes once it covers the declared device");
    write({ targets: ["web"] });
    const webOnly = evalAt();
    assert.equal(webOnly.ok, true, "a project that was never asked is never blocked");
    assert.match(webOnly.warnings[0], /no base target device is declared/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tier3SourceFor carries the comparison too, so a direct caller gets the same answer", () => {
  const corroborate = () => true;
  const blocked = tier3SourceFor(labRecord(), {
    trackClass: "production",
    corroborate,
    baseDevice: OTHER_PHONE,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.source, null);
  const covered = tier3SourceFor(labRecord(), {
    trackClass: "production",
    corroborate,
    baseDevice: PIXEL_5,
  });
  assert.equal(covered.ok, true, covered.reason);
  assert.deepEqual(covered.warnings, []);
});

// ── the legacy grandfather reaches history and nothing else ─────────────────
// THE DECISION (2026-08-17 external review, finding #6). The `checked` fallback is KEPT — failing
// closed on every record ever written would invalidate genuine historical evidence — but it is
// confined to blocks no current writer produced. `GATE_RECORD_SCHEMA` is stamped into every block
// the tier recorders write, so "written before the field existed" is now decidable rather than
// assumed, and a future call site that drops `projectChecked` (finding #1's bug) FAILS the gate
// instead of being laundered into a pass by the artifact-side count.

test("FIRES: a STAMPED gate block gets no `checked` fallback", () => {
  // Manifest gate: an unstamped legacy block with checked>0 and no projectChecked is admitted...
  assert.equal(projectDerived({ ok: true, checked: 4 }, 1), 4);
  // ...and the same block stamped as current is worth ZERO, because a current writer that omitted
  // the field omitted the number the verdict is about.
  assert.equal(projectDerived({ ok: true, checked: 4, schema: 2 }, 1), 0);
  // A stamped block that carries the field is judged on it.
  assert.equal(projectDerived({ ok: true, checked: 4, projectChecked: 2, schema: 2 }, 1), 2);
  // A pre-field legacy block carrying NEITHER number keeps each row's own default.
  assert.equal(projectDerived({ ok: true }, 1), 1, "manifest gate: admit");
  assert.equal(projectDerived({ ok: true }, 0), 0, "package audit: refuse");
});

test("FIRES: a newest STAMPED manifest PASS with no projectChecked no longer wins on `checked`", () => {
  const base = {
    manifestDigest: "sha256:m",
    packageAudit: { ok: true, projectChecked: 3, schema: 2 },
    placeholderGate: { ok: true, binding: "artifact", evaluatedTrack: "production" },
  };
  const at = (manifestGate) =>
    evaluateReleasePolicy({
      record: { ...base, manifestGate },
      trackClass: "closed",
      stage: "upload",
    });

  const legacy = at({ ok: true, checked: 4 });
  const stamped = at({ ok: true, checked: 4, schema: 2 });
  const honest = at({ ok: true, checked: 4, projectChecked: 2, schema: 2 });

  assert.ok(
    !/manifest gate derived NOTHING/.test(legacy.reason ?? ""),
    "historical evidence stays admitted",
  );
  assert.match(stamped.reason ?? "", /manifest gate derived NOTHING from the project/);
  assert.match(stamped.reason ?? "", /the legacy `checked` fallback does not apply/);
  assert.ok(!/manifest gate derived NOTHING/.test(honest.reason ?? ""));
});
