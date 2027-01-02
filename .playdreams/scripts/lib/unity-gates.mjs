// The Unity half of the release checks (export-release-gates.mjs), and how a manifest check's result reads
// as findings, for Godot and Unity alike.
import { readForbiddenRoots } from "../audit-package.mjs";
import { BUNDLETOOL_VERSION } from "../bundletool.mjs";
import { HARNESS_ROOT } from "../release-verify-record.mjs";
import { recordUnityManifestGate, recordUnityPackageAudit } from "../unity-release-io.mjs";
import { RANK, rowFindings } from "./build-findings.mjs";

// A Unity project (B17) grades the AAB from its own contents: the Godot billing derivation, manifest
// gate and package audit all read project.godot, so they never run there. Same ledger, Unity writers.
export async function unityGates(out, project, o) {
  const { log, verifyManifest, common, artifactHash, recordOpts } = o;
  let manifestBlock = false;
  let manifestFindings = [SKIPPED];
  if (verifyManifest) {
    const res = await o.unityManifestFn(out, { project, log });
    manifestBlock = !res.ok || res.blocked === true;
    manifestFindings = manifestFindingsOf(res);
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
  const gaps = audit.missing.map((m) => `${m.type} ${m.item}: ${m.detail}`);
  const findings = [...manifestFindings, ...rowFindings(RANK.broken, gaps)];
  return { manifestBlock, auditBlock: !audit.ok, findings };
}

export const SKIPPED = {
  rank: RANK.unchecked,
  text: "the app's settings were not checked, as asked",
};

/** What the manifest check found, from its result. */
export function manifestFindingsOf(res) {
  const failed = (res.checks ?? []).filter((c) => !c.ok && !c.skipped);
  const lines = rowFindings(
    RANK.ship,
    failed.map((c) => `${c.name}: ${c.evidence}`),
  );
  if (lines.length || (res.ok && !res.blocked)) return lines;
  const why = res.reason ?? "no reason given";
  return [{ rank: RANK.unchecked, text: `the app's settings could not be read: ${why}` }];
}
