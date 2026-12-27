// Tier 0 for a UNITY Android App Bundle — the engine branch of verify-manifest.mjs (which dispatches
// here when `--project` is a Unity project). Same decode (bundletool dump manifest, never aapt
// badging), same core assertions (`manifestChecks`), but every project-derived input comes from the
// AAB itself rather than from `project.godot`:
//   - BILLING: the base dex is searched for the Play Billing client classes. Present ⇒ the manifest
//     must declare com.android.vending.BILLING. An unreadable dex is UNVERIFIABLE, never "no billing".
//   - targetSdk: a HARD Unity check against the Play target-API floor (Godot keeps it advisory).
//     Gradle always merges <uses-sdk> into the bundle manifest, so its absence is unverifiable.
//   - INTERNET: advisory unless billing is present — Unity declares it only when Player Settings ›
//     Internet Access requires it, so its absence is not a defect on its own.
//   - package name: from ProjectSettings.asset's `applicationIdentifier › Android`, when present.
// Three outcomes (verdict.mjs EXIT): pass, fail, unverifiable. Unverifiable records NOTHING, for the
// reason verify-manifest.mjs gives: a verdict derived from nothing must not supersede a real one.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { auditBillingDex, BILLING_DEX_PREFIX } from "./android-billing-detect.mjs";
import { BUNDLETOOL_VERSION, dumpManifest } from "./bundletool.mjs";
import { findAll, manifestNode } from "./manifest-xml.mjs";
import { readBaseDex, recordUnityManifestGate, unityExpectedPackage } from "./unity-release-io.mjs";
import { EXIT } from "./verdict.mjs";
import { manifestChecks, manifestIdentity, readAabAbis } from "./verify-manifest.mjs";

export { isUnityProject } from "./unity-release-io.mjs";

// Play's target-API requirement for new apps and updates (API 36 since 2026-08-31). Injectable.
export const UNITY_TARGET_SDK_FLOOR = 36;

function targetSdkCheck(xml, floor) {
  const usesSdk = findAll(manifestNode(xml), "uses-sdk")[0];
  const raw = usesSdk?.attrs["android:targetSdkVersion"];
  const t = Number(raw);
  if (raw === undefined || !Number.isFinite(t))
    return {
      name: "targetSdk",
      ok: false,
      unverifiable: true,
      evidence: `no <uses-sdk android:targetSdkVersion> in the decoded manifest — the Play floor (${floor}) cannot be checked`,
    };
  const min = Number(usesSdk.attrs["android:minSdkVersion"]);
  return {
    name: "targetSdk",
    ok: t >= floor && (!Number.isFinite(min) || t >= min),
    evidence: `targetSdk=${t} minSdk=${Number.isFinite(min) ? min : "?"} (Play floor ${floor})`,
  };
}

// PURE: the Unity assertion set over a decoded manifest + the base dex. `dexFiles` null ⇒ the billing
// requirement is unknowable ⇒ the verdict is at best `unverifiable`.
export function unityManifestChecks(
  xml,
  {
    dexFiles = null,
    dexError = null,
    expectedPackage = null,
    release = true,
    abis = null,
    targetSdkFloor = UNITY_TARGET_SDK_FLOOR,
  } = {},
) {
  const dexKnown = Array.isArray(dexFiles) && dexFiles.length > 0;
  const requireBilling = dexKnown && auditBillingDex(dexFiles).ok;
  const base = manifestChecks(xml, {
    engine: "unity",
    requireBilling,
    release,
    expectedPackage,
    abis,
  });
  const checks = base.checks.map((c) => {
    if (c.name === "sdk-versions") return targetSdkCheck(xml, targetSdkFloor);
    if (c.name === "permission:INTERNET" && !c.ok && !requireBilling)
      return {
        ...c,
        ok: true,
        skipped: true,
        evidence: `${c.evidence} — Unity adds INTERNET only when Internet Access requires it (advisory)`,
      };
    return c;
  });
  checks.push(
    dexKnown
      ? {
          name: "billing-evidence:base-dex",
          ok: true,
          evidence: requireBilling
            ? `${BILLING_DEX_PREFIX} classes in the base dex — BILLING permission required`
            : `no ${BILLING_DEX_PREFIX} classes in ${dexFiles.length} base dex file(s) — BILLING not required`,
        }
      : {
          name: "billing-evidence:base-dex",
          ok: false,
          unverifiable: true,
          evidence: dexError || "base dex unreadable — the billing requirement cannot be derived",
        },
  );
  const hard = checks.filter((c) => !c.skipped);
  const status = hard.some((c) => !c.ok && !c.unverifiable)
    ? "fail"
    : hard.some((c) => c.unverifiable)
      ? "unverifiable"
      : "pass";
  return { ok: status === "pass", status, checks, requireBilling };
}

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

// Decode + grade. Returns the verify-manifest result shape plus `status` and `engine: "unity"`.
export async function verifyUnityManifest(
  aabPath,
  {
    project = null,
    release = true,
    targetSdkFloor = UNITY_TARGET_SDK_FLOOR,
    log = console.log,
    env = process.env,
    dumpManifestFn = dumpManifest,
    readAbisFn = readAabAbis,
    readDexFn = readBaseDex,
    readFileFn = readFileSync,
  } = {},
) {
  const dumped = await dumpManifestFn(aabPath, { env });
  if (!dumped.ok) {
    const reason =
      dumped.reason || (dumped.stderr || "").trim() || "bundletool dump manifest failed";
    log(`[verify-manifest] UNVERIFIABLE (unity) — could not decode manifest: ${reason}`);
    return { ok: false, status: "unverifiable", blocked: true, reason, checks: [] };
  }
  const xml = dumped.xml;
  const { dexFiles, error: dexError } = readDexFn(aabPath, { readFileFn });
  const expectedPackage = project ? unityExpectedPackage(project, readFileFn) : null;
  const abis = readAbisFn(aabPath, { readFileFn });
  const res = unityManifestChecks(xml, {
    dexFiles,
    dexError,
    expectedPackage,
    release,
    abis,
    targetSdkFloor,
  });
  const projectDerived = [
    dexFiles ? "requireBilling" : null,
    expectedPackage ? "expectedPackage" : null,
  ].filter(Boolean);
  log(`[verify-manifest] unity manifest gate (${path.basename(aabPath)}):`);
  for (const c of res.checks)
    log(
      `[verify-manifest]   ${c.skipped ? "SKIP" : c.unverifiable ? "UNVERIFIABLE" : c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.evidence}`,
    );
  const checked = res.checks.filter((c) => !c.skipped).length;
  log(
    `[verify-manifest] unity manifest gate: ${res.status.toUpperCase()} — ${checked} hard assertion(s), ${projectDerived.length} derived from the bundle/project (${projectDerived.join(", ") || "none"})`,
  );
  return {
    ...res,
    engine: "unity",
    xml,
    ...manifestIdentity(xml),
    manifestDigest: `sha256:${sha256Hex(xml)}`,
    abis,
    checked,
    projectChecked: projectDerived.length,
    projectDerived,
  };
}

// CLI branch (verify-manifest.mjs main → here). Returns the exit code; records pass/fail only.
export async function runUnityManifestCli(
  { aab, project, release = true, record = true },
  { verifyFn = verifyUnityManifest, recordFn = recordUnityManifestGate } = {},
) {
  const res = await verifyFn(aab, { project, release });
  if (res.status === "unverifiable") {
    console.error(
      "[verify-manifest] UNVERIFIABLE (unity) — not a pass and not a failure; nothing recorded.",
    );
    return EXIT.unverifiable;
  }
  if (record) {
    try {
      const bytes = readFileSync(aab);
      const st = statSync(aab);
      recordFn({
        artifactHash: `sha256:${sha256Hex(bytes)}`,
        ok: res.ok,
        checked: res.checked,
        projectChecked: res.projectChecked,
        manifestDigest: res.manifestDigest,
        packageName: res.packageName,
        versionCode: res.versionCode,
        artifactPath: aab,
        fileSize: st.size,
        mtime: st.mtime.toISOString(),
        toolVersions: { bundletool: BUNDLETOOL_VERSION },
      });
    } catch (e) {
      console.error(
        `[verify-manifest] WARNING: could not record verdict: ${String(e?.message ?? e)}`,
      );
    }
  }
  return res.ok ? EXIT.pass : EXIT.fail;
}
