// The post-export RELEASE gates export-android.mjs --release runs before an export may succeed:
// Tier 0 manifest gate (verify-manifest.mjs) + Tier 0.5 package audit (audit-package.mjs) + the
// artifact-bound placeholder/provenance gate (placeholder-verify.mjs). Split out of
// export-android.mjs for the 300-line house limit; export-android re-exports runReleaseGates so its
// public surface is unchanged.
//
// FAILS CLOSED: a manifest violation, a bundletool-unresolvable decode, any missing packaged item,
// or an art asset without approved-original provenance blocks the export (non-zero) — a blocked
// artifact never comes into existence. `verifyManifest:false` records a SKIP that unblocks ONLY the
// local export (manifestGate.ok:false never satisfies the store boundary); the package audit and the
// placeholder gate still run. `track` scopes the placeholder gate (plan v2 §7.1.7): the default
// "production" BLOCKS on provisional/unknown art; internal/alpha/beta record the same verdict as a
// WARNING so a greybox playtest build still exports — the store boundary re-derives per-track from
// the artifact itself, so a warn-level export can never quietly reach production.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { auditPackage, readForbiddenRoots } from "./audit-package.mjs";
import { BUNDLETOOL_VERSION } from "./bundletool.mjs";
import { normalizeTrackClass, placeholderVerdict } from "./placeholder-verify.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";
import {
  HARNESS_ROOT,
  latestRecordFor,
  overrideValid,
  readRecords,
  recordManifestGate,
  recordPackageAudit,
  recordPlaceholderGate,
} from "./release-verify-record.mjs";
import { auditUnityPackage } from "./unity-audit-package.mjs";
import {
  isUnityProject,
  recordUnityManifestGate,
  recordUnityPackageAudit,
} from "./unity-release-io.mjs";
import { verifyUnityManifest } from "./unity-verify-manifest.mjs";
import {
  billingRequirement,
  expectedPackageFromPresets,
  verifyReleaseManifest,
} from "./verify-manifest.mjs";

// A Unity project (B17) grades the AAB from its own contents: the Godot billing derivation, manifest
// gate and package audit all read project.godot, so they never run there. Same ledger, Unity writers.
async function unityGates(out, project, o) {
  const { log, verifyManifest, common, artifactHash, recordOpts } = o;
  let manifestBlock = false;
  if (verifyManifest) {
    const res = await o.unityManifestFn(out, { project, log });
    manifestBlock = !res.ok || res.blocked === true;
    recordUnityManifestGate(
      {
        ...common,
        artifactHash,
        ok: res.ok && !res.blocked,
        manifestDigest: res.manifestDigest,
        packageName: res.packageName,
        versionCode: res.versionCode,
        checked: res.checked,
        projectChecked: res.projectChecked,
        toolVersions: { bundletool: BUNDLETOOL_VERSION },
      },
      recordOpts,
    );
  } else {
    log("[export-android] WARNING: --no-verify-manifest — Tier-0 manifest gate SKIPPED (unity).");
    recordUnityManifestGate({ ...common, artifactHash, ok: false }, recordOpts);
  }
  // The declared roots come from the harness config, as in the Godot audit and the CLI.
  const audit = o.unityAuditFn(out, { forbiddenRoots: readForbiddenRoots(HARNESS_ROOT) });
  log(`[export-android] unity package audit: ${audit.status.toUpperCase()}`);
  for (const m of audit.missing) log(`[export-android]   ${m.type}: ${m.item} — ${m.detail}`);
  const missing = audit.missing.map((m) => `${m.type}:${m.item}`);
  const { checked, projectChecked } = audit;
  recordUnityPackageAudit(
    { ...common, artifactHash, ok: audit.ok, missing, checked, projectChecked },
    recordOpts,
  );
  return { manifestBlock, auditBlock: !audit.ok };
}

// The Godot half: billing derived from project.godot, then the Tier 0 + Tier 0.5 gates.
async function godotGates(out, project, o) {
  const { log, verifyManifest, common, artifactHash, recordOpts, manifestFn, auditFn } = o;
  // Billing is derived ONCE under the plugin-agnostic rule (android-billing-detect): any enabled
  // plugin declaring the billing client ⇒ BILLING required; a disabled billing plugin still switched
  // on ⇒ billingFlagOn. Both gates receive the same derivation, so neither can drift to a narrower one.
  const { requireBilling, billingFlagOn, billingUnverifiable } = billingRequirement(project);
  let expectedPackage = null;
  const presets = path.join(project, "export_presets.cfg");
  if (existsSync(presets))
    expectedPackage = expectedPackageFromPresets(readFileSync(presets, "utf8"));

  let manifestBlock = false;
  if (verifyManifest) {
    const res = await manifestFn(out, { requireBilling, billingFlagOn, expectedPackage, log });
    manifestBlock = !res.ok || res.blocked === true;
    recordManifestGate(
      {
        ...common,
        artifactHash,
        ok: res.ok && !res.blocked,
        manifestDigest: res.manifestDigest,
        packageName: res.packageName,
        versionCode: res.versionCode,
        // THE DENOMINATOR TRAVELS WITH THE VERDICT. `verifyReleaseManifest` returns both counts and
        // this call used to keep only the artifact-side one, which made a record written by the
        // SANCTIONED automated path indistinguishable from a legacy record to release-policy — it
        // fell back to `checked`, the number that is nonzero on a run that derived nothing. Dropping
        // the field here defeated the defence it was added for AND could block a legitimate minimal
        // project whose `checked` is 0 (2026-08-17 external review, finding #1).
        checked: res.checked,
        projectChecked: res.projectChecked,
        toolVersions: { bundletool: BUNDLETOOL_VERSION },
      },
      recordOpts,
    );
  } else {
    // Recorded skip: unblocks the local export, but ok:false keeps the store boundary fail-closed.
    log(
      "[export-android] WARNING: --no-verify-manifest — Tier-0 manifest gate SKIPPED (local unblock only; the store gate stays blocked).",
    );
    recordManifestGate({ ...common, artifactHash, ok: false }, recordOpts);
  }

  // Tier 0.5 package audit always runs (the P0 blocking floor for dead-but-non-crashing plugins).
  let auditBlock = false;
  try {
    const audit = auditFn(out, project, { requireBilling, billingFlagOn, billingUnverifiable });
    auditBlock = !audit.ok;
    log(
      `[export-android] package audit: checked ${audit.checked} item(s) — ${audit.ok ? "PASS" : "FAIL"}`,
    );
    for (const m of audit.missing)
      log(`[export-android]   MISSING ${m.type}: ${m.item} — ${m.detail}`);
    recordPackageAudit(
      {
        ...common,
        artifactHash,
        ok: audit.ok,
        missing: audit.missing.map((m) => `${m.type}:${m.item}`),
        checked: audit.checked,
        // Same reason as the manifest gate above: `checked` folds in the declared forbidden-root
        // count and is nonzero on a vacuous run, so the project-derived half is the number the
        // policy must see. `auditPackage()` returns it; this call used to discard it.
        projectChecked: audit.projectChecked,
      },
      recordOpts,
    );
  } catch (e) {
    auditBlock = true;
    log(
      `[export-android] package audit BLOCKED — could not decode bundle: ${String(e?.message ?? e)}`,
    );
    recordPackageAudit(
      { ...common, artifactHash, ok: false, missing: ["decode-error"] },
      recordOpts,
    );
  }
  return { manifestBlock, auditBlock };
}

// Returns { pass, reason }. Everything impure is injectable for tests (auditFn / placeholderFn /
// recordOpts.root); defaults are the real gates.
export async function runReleaseGates(
  out,
  project,
  {
    verifyManifest = true,
    log = console.log,
    track = "production",
    auditFn = auditPackage,
    // Injectable on the same terms as `auditFn`: the manifest gate's own DENOMINATORS are part of
    // what this function is responsible for persisting, and a half that cannot be driven from a
    // test is a half whose record shape nothing asserts.
    manifestFn = verifyReleaseManifest,
    placeholderFn = placeholderVerdict,
    unityManifestFn = verifyUnityManifest,
    unityAuditFn = auditUnityPackage,
    recordOpts = {},
  } = {},
) {
  const st = statSync(out);
  const artifactHash = `sha256:${createHash("sha256").update(readFileSync(out)).digest("hex")}`;
  const common = {
    platform: "android",
    artifactKind: "aab",
    artifactPath: out,
    fileSize: st.size,
    mtime: st.mtime.toISOString(),
  };

  const gateOpts = { log, verifyManifest, common, artifactHash, recordOpts };
  const { manifestBlock, auditBlock } = isUnityProject(project)
    ? await unityGates(out, project, { ...gateOpts, unityManifestFn, unityAuditFn })
    : await godotGates(out, project, { ...gateOpts, manifestFn, auditFn });

  // Artifact-bound placeholder/provenance gate (never-ship): reads the AAB's own file table and
  // demands approved-original provenance for every packaged art digest. FAIL-CLOSED: an error in the
  // gate itself blocks. Verdict is recorded whether it blocks or warns.
  let placeholderBlock = false;
  const trackClass = normalizeTrackClass(track);
  try {
    const v = placeholderFn({ artifactPath: out, projectRoot: project, trackClass });
    placeholderBlock = !v.ok;
    log(`[export-android] ${v.reason}`);
    for (const it of (v.items ?? []).slice(0, 10))
      log(
        `[export-android]   ${v.ok ? "WARN" : "BLOCK"} ${it.reason}: ${it.path ?? "?"}${it.sourcePath ? ` <- ${it.sourcePath}` : ""}`,
      );
    if ((v.items ?? []).length > 10) log(`[export-android]   ... and ${v.items.length - 10} more`);
    recordPlaceholderGate(
      {
        ...common,
        artifactHash,
        ok: v.ok,
        binding: v.binding,
        evaluatedTrack: trackClass,
        counts: v.counts,
        blocking: (v.items ?? []).map((i) => ({
          digest: i.digest,
          path: i.path,
          reason: i.reason,
        })),
      },
      recordOpts,
    );
  } catch (e) {
    placeholderBlock = true;
    log(`[export-android] placeholder gate BLOCKED — errored: ${String(e?.message ?? e)}`);
    recordPlaceholderGate(
      { ...common, artifactHash, ok: false, binding: "none", evaluatedTrack: trackClass },
      recordOpts,
    );
  }

  // The SAME evaluator every upload/promotion/bundle/validate path uses, at the `export` stage —
  // which requires exactly what can be true before the artifact has been launched on a device
  // (conformance and device perf are measured ON the packaged artifact, so requiring them here would
  // be circular). Running it means the export path can never drift away from the store boundary's
  // idea of what a gate is: one table, one module (2026-08-03 review, finding #1).
  const record = latestRecordFor(readRecords(recordOpts.root ?? HARNESS_ROOT), artifactHash);
  const policy = evaluateReleasePolicy({
    record,
    trackClass,
    stage: "export",
    overrideOk: overrideValid(record?.override, { record, store: "play", track }),
    root: recordOpts.root ?? HARNESS_ROOT,
  });
  for (const warning of policy.warnings) log(`[export-android] WARNING: ${warning}`);
  if (!policy.ok) log(`[export-android] ${policy.reason}`);

  const pass = !manifestBlock && !auditBlock && !placeholderBlock && policy.ok;
  return {
    pass,
    policy,
    reason: manifestBlock
      ? "Tier-0 manifest gate FAILED"
      : auditBlock
        ? "Tier-0.5 package audit FAILED"
        : placeholderBlock
          ? "placeholder provenance gate FAILED (art without approved-original provenance)"
          : policy.ok
            ? "release gates passed"
            : policy.reason,
  };
}
