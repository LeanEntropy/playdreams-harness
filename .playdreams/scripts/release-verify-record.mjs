// The ONE tier-recording surface for .playdreams/var/state/release-verify.json — the append-only,
// hash-chained ledger the store-upload gate consults before it will push an artifact to a store
// track. Platform-abstract: Android fills the record now; iOS reuses the same shape later
// (artifactKind "ipa", installSource "testflight") with no migration.
//
// Three modules, one import site: the shared primitives live in release-verify-core.mjs, the
// append-only write path in release-verify-writer.mjs, and the fail-closed verifier in
// release-verify-gate.mjs (which delegates its requirement list to release-policy.mjs — THE one
// place a release decision is taken). This module holds the per-tier helpers the runners call and
// RE-EXPORTS all three, so its public surface is unchanged for every importer.
//
// A tier helper only WRITES. Whether a tier is REQUIRED is release-policy.mjs's answer — the
// 2026-08-03 review found four tiers written here and required by nobody, and separating the two
// questions is what stops that recurring: a new tier helper here is inert until a row is added
// there.
import { GATE_RECORD_SCHEMA } from "./release-verify-core.mjs";
import { appendMerged, clean } from "./release-verify-writer.mjs";

// Re-export the shared primitives, the writer, and the fail-closed verifier so this module's public
// API is the same single import site every caller already uses.
export {
  acquireLock,
  canonicalStringify,
  fileHashMatches,
  GATE_RECORD_SCHEMA,
  HARNESS_ROOT,
  hashEntry,
  latestRecordFor,
  PLATFORMS,
  RELEASE_VERIFY,
  readRecords,
  releaseLock,
  releasePathFor,
  sha256File,
  TRACKS,
} from "./release-verify-core.mjs";
export { overrideValid, verifyForUpload } from "./release-verify-gate.mjs";
export { appendMerged, clean, recordRelease } from "./release-verify-writer.mjs";
// ── tier-recording helpers (the runners call these) ──────────────────────────

export function recordManifestGate(
  {
    artifactHash,
    ok = true,
    manifestDigest,
    packageName,
    versionCode,
    signerCertDigest,
    // HOW MUCH OF THIS VERDICT CAME FROM THE PROJECT. The artifact-side assertions (launcher,
    // permissions, hygiene, versionCode) run off the manifest alone and are nonzero on every run —
    // including one that had no project to compare the manifest AGAINST. `projectChecked` is the
    // number the verdict is actually about: how many of the project-derived inputs
    // (`requireBilling` off project.godot, `expectedPackage` off export_presets.cfg) were really
    // derived. A run that derived none produced a manifest gate that could not detect a missing
    // BILLING permission or a package-name mismatch, which are two of the three things it is for.
    checked,
    projectChecked,
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
    toolVersions,
  },
  opts = {},
) {
  const patch = clean({
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
    packageName,
    versionCode,
    signerCertDigest,
    toolVersions,
    manifestDigest,
    manifestGate: clean({ ok, checked, projectChecked, schema: GATE_RECORD_SCHEMA }),
  });
  return appendMerged(artifactHash, patch, opts);
}

// Tier 0.5 — the packaged-contents audit (audit-package.mjs). Records whether every required
// packaged item (autoload scripts, .gdextension descriptors + extension_list.cfg, plugin .so) was
// PRESENT in the release AAB. `missing` is the list of items that were absent (empty ⇒ ok). Additive:
// fills the `packageAudit` slot the platform-abstract schema already reserved, carrying prior tiers
// forward the same append-only way as every other tier helper.
export function recordPackageAudit(
  {
    artifactHash,
    ok = true,
    missing,
    checked,
    // The project-derived half of `checked`. `checked` folds in the declared forbidden-root count,
    // so it is nonzero even on a run that derived no required set at all — this is the number the
    // verdict is actually about, and release-policy prefers it wherever a record carries it.
    projectChecked,
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
    toolVersions,
  },
  opts = {},
) {
  const patch = clean({
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
    toolVersions,
    packageAudit: clean({ ok, missing, checked, projectChecked, schema: GATE_RECORD_SCHEMA }),
  });
  return appendMerged(artifactHash, patch, opts);
}

// The artifact-bound placeholder/provenance gate (placeholder-verify.mjs). Records the verdict for
// this exact artifact: ok, binding ("artifact" | "source" | "none" — a source-bound verdict must
// never be reported as artifact-bound), the track class it was evaluated for, the counts, and up to
// 20 blocking items. Same append-only merged-forward shape as every other tier helper.
export function recordPlaceholderGate(
  {
    artifactHash,
    ok = false,
    binding,
    evaluatedTrack,
    counts,
    blocking,
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
  },
  opts = {},
) {
  const patch = clean({
    platform,
    artifactKind,
    artifactPath,
    fileSize,
    mtime,
    placeholderGate: clean({
      ok,
      binding,
      evaluatedTrack,
      counts,
      blocking: Array.isArray(blocking) ? blocking.slice(0, 20) : undefined,
    }),
  });
  return appendMerged(artifactHash, patch, opts);
}

export function recordLaunchSmoke(
  {
    artifactHash,
    ok = true,
    blankFrameCheck = "pass",
    framesWalked,
    limits,
    screenshotHash,
    screenshotPath,
    logcatRef,
    deviceSerial,
    deviceType,
    installSource,
    storeTrack,
  },
  opts = {},
) {
  const patch = clean({
    launchSmoke: clean({ ok, blankFrameCheck, framesWalked, limits }),
    deviceEvidence: clean({ screenshotHash, screenshotPath, logcatRef }),
    deviceSerial,
    deviceType,
    installSource,
    storeTrack,
  });
  return appendMerged(artifactHash, patch, opts);
}

// Gate 1 — gameplay conformance against the frozen reference trace (conformance-run.mjs). Records
// the verdict for THIS artifact: status (pass | fail | unverifiable), `binding` ("artifact" |
// "source" | "none" — a source-bound replay grades the source project and must never be reported as
// artifact evidence), coverage, the per-verdict counts, and up to 20 blocking claim lines. Same
// append-only merged-forward shape as every other tier helper.
export function recordConformanceGate(
  {
    artifactHash,
    ok = false,
    status = "unverifiable",
    binding = "none",
    coverage,
    counts,
    blocking,
    referenceTraceSha,
    scenarioSetSha,
    tolerancePolicySha,
    loadBearingMapSha,
    mandatoryClaims,
    scenariosObserved,
    deviceSerial,
    runId,
    reason,
  },
  opts = {},
) {
  const patch = clean({
    deviceSerial,
    conformanceGate: clean({
      ok: !!ok && status === "pass",
      status,
      binding,
      coverage,
      counts,
      // The four contract digests release-policy compares against the frozen contract. Without
      // them a verdict names no trace, and finding #7's empty-trace pass is back.
      referenceTraceSha,
      scenarioSetSha,
      tolerancePolicySha,
      loadBearingMapSha,
      mandatoryClaims,
      scenariosObserved,
      runId,
      reason,
      blocking: Array.isArray(blocking) ? blocking.slice(0, 20) : undefined,
    }),
  });
  return appendMerged(artifactHash, patch, opts);
}

// Layer D — the HUMAN build-vs-reference judgement (plan v2 §5.1). Deliberately distinct from
// `humanVerifiedOnDevice`, which only says "a person saw this build render on a device". Layer D
// says "a person compared this build against the approved reference trace and approved it", and it
// names the trace digest so the approval cannot be carried forward onto a different contract.
export function recordLayerDVerdict(
  {
    artifactHash,
    verdict = "rejected",
    who,
    ts,
    referenceTraceSha,
    companionPage,
    notes,
    now = () => new Date(),
  },
  opts = {},
) {
  const patch = {
    layerDVerdict: clean({
      ok: verdict === "approved" && !!who,
      verdict,
      who,
      ts: ts ?? now().toISOString(),
      referenceTraceSha,
      companionPage,
      notes,
    }),
  };
  return appendMerged(artifactHash, patch, opts);
}

// Gate 2 — representative-renderer performance on a real device (device-perf-verdict.mjs). The
// status vocabulary is the same three words, and `unverifiable` is what a missing device, a
// software-GL context or a dummy renderer produces. It is NEVER promoted to a pass here: `ok` is
// true only when the status is literally "pass", so a caller that reads only `ok` cannot mistake an
// unmeasured build for a measured one.
export function recordDevicePerf(
  {
    artifactHash,
    status = "unverifiable",
    deviceClass,
    budgetDigest,
    metrics,
    breaches,
    confidence,
    corroboration,
    renderer,
    deviceSerial,
    deviceType,
    runId,
    reason,
  },
  opts = {},
) {
  const patch = clean({
    deviceSerial,
    deviceType,
    devicePerf: clean({
      ok: status === "pass",
      status,
      deviceClass,
      // The exact budget VALUES the pass was measured against; release-policy compares it with the
      // frozen contract so a budget loosened after the fact cannot resurrect an old pass.
      budgetDigest,
      metrics,
      confidence,
      corroboration,
      renderer,
      runId,
      reason,
      breaches: Array.isArray(breaches) ? breaches.slice(0, 20) : undefined,
    }),
  });
  return appendMerged(artifactHash, patch, opts);
}

// Tier 3, source `human-device`: a PERSON launched the packaged, signed artifact on a real device and
// saw it render. `source` is written explicitly (rather than left implied) so a reader never has to
// infer provenance; release-policy treats a legacy record with no `source` as human-device, so ledgers
// written before the two-source split keep validating unchanged.
export function recordHumanAck(
  { artifactHash, ok = true, who, screenshotHash, screenshotPath, ts, now = () => new Date() },
  opts = {},
) {
  const patch = {
    humanVerifiedOnDevice: clean({
      ok,
      source: "human-device",
      who,
      ts: ts ?? now().toISOString(),
      screenshotHash,
      screenshotPath,
    }),
  };
  return appendMerged(artifactHash, patch, opts);
}

// Tier 3, source `test-lab`: a DEVICE FARM (Firebase Test Lab et al.) ran the packaged, signed artifact
// on real physical hardware with screenshots + logcat retained. A SEPARATE slot from the human one on
// purpose — one slot with a source field would leave a place to lie; two slots leave none, and a farm
// screenshot filed into the human slot is rejected outright by release-policy rather than accepted.
//
// EVERY part of that sentence is enforced HERE, in code, not asked for in prose. The 2026-08-13 review
// found this header promising physical hardware, screenshots and retained logcat while the function
// accepted a passing record carrying none of them — a guarantee stated in a comment and unchecked in
// code is not a guarantee. A passing verdict now requires, and the writer refuses without:
//   runRef      the Test Lab matrix id / results URI — an untraceable claim is as unfalsifiable as the
//               laundered screenshot the two-slot design exists to prevent;
//   who         attributable, like every Tier 3 record;
//   devices     the physical models the matrix actually ran on — a farm claim naming no hardware
//               names nothing;
//   deviceType  "physical" or "virtual", DECLARED never assumed. Both are recordable (a virtual
//               matrix is real data); only "physical" satisfies Tier 3 in release-policy.mjs, so an
//               emulator run is written honestly and simply does not ship;
//   logcatRef   the retained device log — the record that the run happened at all;
//   screenshot  path + hash, the ONE part of the claim any later reader can corroborate locally.
// The gate re-checks all of it (release-policy.mjs), because a ledger is a file and can be hand-shaped
// without ever passing through this function.
const nonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;

export function recordTestLabAck(
  {
    artifactHash,
    ok = true,
    who,
    runRef,
    devices,
    deviceType,
    screenshotHash,
    screenshotPath,
    logcatRef,
    ts,
    now = () => new Date(),
  },
  opts = {},
) {
  if (ok && !nonEmptyStr(runRef))
    throw new Error(
      "recordTestLabAck: runRef is required for a passing test-lab verdict — a farm claim must name " +
        "the run/matrix it came from (e.g. the Test Lab matrix id or results URI)",
    );
  if (ok && !who)
    throw new Error("recordTestLabAck: who is required — a Tier 3 record must be attributable");
  if (ok && (!Array.isArray(devices) || !devices.length || !devices.every(nonEmptyStr)))
    throw new Error(
      "recordTestLabAck: devices is required — list the physical models the matrix actually ran on " +
        '(e.g. ["redfin-30", "a51-31"]); a farm claim that names no hardware is not device evidence',
    );
  if (ok && deviceType !== "physical" && deviceType !== "virtual")
    throw new Error(
      'recordTestLabAck: deviceType is required — declare "physical" or "virtual" explicitly. Both are ' +
        "recordable; only a physical matrix satisfies Tier 3, and an undeclared one must never read as physical",
    );
  if (ok && !nonEmptyStr(logcatRef))
    throw new Error(
      "recordTestLabAck: logcatRef is required — the retained device log is the record that the run " +
        "happened at all (a farm results path/URI is fine)",
    );
  if (ok && !(nonEmptyStr(screenshotPath) && nonEmptyStr(screenshotHash)))
    throw new Error(
      "recordTestLabAck: screenshotPath + screenshotHash are required — the screenshot is the one part " +
        "of a farm claim the release gate can corroborate locally, and it blocks without it anyway",
    );
  const patch = {
    testLabVerifiedOnDevice: clean({
      ok,
      source: "test-lab",
      who,
      runRef,
      devices: Array.isArray(devices) ? devices.slice(0, 20) : undefined,
      deviceType,
      ts: ts ?? now().toISOString(),
      screenshotHash,
      screenshotPath,
      logcatRef,
    }),
  };
  return appendMerged(artifactHash, patch, opts);
}

export function recordOverride({ artifactHash, override }, opts = {}) {
  return appendMerged(artifactHash, { override: override ?? null }, opts);
}
