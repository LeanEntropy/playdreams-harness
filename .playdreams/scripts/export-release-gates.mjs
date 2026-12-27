// The RELEASE checks export-android.mjs --release runs on the finished app:
// Tier 0 manifest gate (verify-manifest.mjs) + Tier 0.5 package audit (audit-package.mjs) + the
// artifact-bound placeholder/provenance gate (placeholder-verify.mjs). Split out of
// export-android.mjs for the 300-line house limit; export-android re-exports runReleaseGates so its
// public surface is unchanged.
//
// THEY NEVER STOP A BUILD. A manifest violation, a manifest that can't be read, a missing packaged item
// or art without an approval becomes a finding, and the verdict is recorded as failed under the app's
// sha256. The store upload reads those records and refuses there. `verifyManifest:false` records a skip
// (manifestGate.ok:false, so an upload is still refused); the package audit and the placeholder check
// still run. `track` scopes the placeholder check (plan v2 §7.1.7): on internal/alpha/beta provisional
// art passes, and the store boundary derives it again for its own track.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { auditPackage } from "./audit-package.mjs";
import { BUNDLETOOL_VERSION } from "./bundletool.mjs";
import {
  capacitorGates,
  capacitorHome,
  gradeCapacitorAab,
  isCapacitorProject,
} from "./capacitor-release-io.mjs";
import { artFinding, policyFindings, RANK, rowFindings } from "./lib/build-findings.mjs";
import { cleanCommit } from "./lib/build-snapshot.mjs";
import { manifestFindingsOf, SKIPPED, unityGates } from "./lib/unity-gates.mjs";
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
import { appendMerged } from "./release-verify-writer.mjs";
import { auditUnityPackage } from "./unity-audit-package.mjs";
import { isUnityProject } from "./unity-release-io.mjs";
import { verifyUnityManifest } from "./unity-verify-manifest.mjs";
import {
  billingRequirement,
  expectedPackageFromPresets,
  verifyReleaseManifest,
} from "./verify-manifest.mjs";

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
  let manifestFindings = [SKIPPED];
  if (verifyManifest) {
    const res = await manifestFn(out, { requireBilling, billingFlagOn, expectedPackage, log });
    manifestBlock = !res.ok || res.blocked === true;
    manifestFindings = manifestFindingsOf(res);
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
    // Recorded as a skip: ok:false keeps the store boundary fail-closed.
    log(
      "[export-android] WARNING: --no-verify-manifest — Tier-0 manifest gate SKIPPED (a store upload still needs it).",
    );
    recordManifestGate({ ...common, artifactHash, ok: false }, recordOpts);
  }

  // Tier 0.5 package audit always runs (the P0 blocking floor for dead-but-non-crashing plugins).
  let auditBlock = false;
  let auditFindings = [];
  try {
    const audit = auditFn(out, project, { requireBilling, billingFlagOn, billingUnverifiable });
    auditBlock = !audit.ok;
    const gaps = audit.missing.map((m) => `${m.type} ${m.item}: ${m.detail}`);
    auditFindings = rowFindings(RANK.broken, gaps);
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
    const text = `the app's content was not checked: ${String(e?.message ?? e)}`;
    auditFindings = [{ rank: RANK.unchecked, text }];
    recordPackageAudit(
      { ...common, artifactHash, ok: false, missing: ["decode-error"] },
      recordOpts,
    );
  }
  return { manifestBlock, auditBlock, findings: [...manifestFindings, ...auditFindings] };
}

// Returns { pass, reason, findings: [{ rank, text }] } (lib/build-findings.mjs). Everything impure is injectable for tests (auditFn / placeholderFn /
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
    capacitorGradeFn = gradeCapacitorAab,
    // Where the file will be kept, when it is still in a work folder: the records name that place.
    artifactPath = out,
    recordOpts = {},
  } = {},
) {
  const st = statSync(out);
  const artifactHash = `sha256:${createHash("sha256").update(readFileSync(out)).digest("hex")}`;
  const common = {
    platform: "android",
    artifactKind: "aab",
    artifactPath,
    fileSize: st.size,
    mtime: st.mtime.toISOString(),
  };

  const gateOpts = { log, verifyManifest, common, artifactHash, recordOpts };
  // A JS game's art ledger is in the workspace, not in the Android project inside it.
  const capacitor = isCapacitorProject(project);
  const artRoot = capacitor ? capacitorHome(project).root : project;
  // This runs right after the build, so here the commit is known. `plan` compares it (newerApk).
  const known = latestRecordFor(readRecords(recordOpts.root ?? HARNESS_ROOT), artifactHash);
  const commit = known ? null : cleanCommit(artRoot);
  if (commit) appendMerged(artifactHash, { commit }, recordOpts);
  const { manifestBlock, auditBlock, findings } = isUnityProject(project)
    ? await unityGates(out, project, { ...gateOpts, unityManifestFn, unityAuditFn })
    : capacitor
      ? await capacitorGates(out, project, { ...gateOpts, capacitorGradeFn })
      : await godotGates(out, project, { ...gateOpts, manifestFn, auditFn });

  // Artifact-bound placeholder/provenance gate (never-ship): reads the AAB's own file table and
  // demands approved-original provenance for every packaged art digest. An error in the check itself is
  // recorded as failed. The verdict is always recorded.
  let placeholderBlock = false;
  let notChecked = null;
  const trackClass = normalizeTrackClass(track);
  try {
    const v = placeholderFn({
      artifactPath: out,
      projectRoot: artRoot,
      trackClass,
      recordRef: { file: out, root: recordOpts.root ?? HARNESS_ROOT, hash: artifactHash },
    });
    placeholderBlock = !v.ok;
    if (v.notChecked) notChecked = v.reason;
    if (v.ok) log(`[export-android] ${v.reason}`);
    else findings.push(artFinding(v));
    for (const it of (v.items ?? []).slice(0, 10))
      log(
        `[export-android]   ${it.reason}: ${it.path ?? "?"}${it.sourcePath ? ` <- ${it.sourcePath}` : ""}`,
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
    findings.push({ rank: RANK.unchecked, text: `the art was not checked: ${e?.message ?? e}` });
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
  // The checks above are said already, and the exporter says which feature checks failed.
  const said = ["manifestGate", "packageAudit", "placeholderGate"];
  const feature = policy.missing.find((m) => m.id === "featureVerify");
  const exporterSays = !capacitor && !isUnityProject(project);
  if (feature && exporterSays && !feature.status) said.push("featureVerify");
  findings.push(...policyFindings(policy, said));

  const pass = !manifestBlock && !auditBlock && !placeholderBlock && policy.ok;
  return {
    pass,
    policy,
    findings,
    reason: manifestBlock
      ? "Tier-0 manifest gate FAILED"
      : auditBlock
        ? "Tier-0.5 package audit FAILED"
        : placeholderBlock
          ? (notChecked ??
            "placeholder provenance gate FAILED (art without approved-original provenance)")
          : policy.ok
            ? "release gates passed"
            : policy.reason,
  };
}
