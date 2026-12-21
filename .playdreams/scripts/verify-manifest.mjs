// Tier-0 post-export manifest verification gate for the Android AAB. WHY: three signed AABs shipped
// to Google Play were unlaunchable — undetected because the pipeline verified only the AAB SIGNATURE,
// never the manifest. This gate decodes the bundle's base manifest and HARD-ASSERTS that the artifact
// is actually launchable + correctly permissioned + release-clean, failing the build if not.
//
// CRITICAL: the manifest MUST be decoded with `bundletool dump manifest` (protobuf→XML), NOT
// `aapt/aapt2 dump badging`. badging's `launchable-activity` line silently omits <activity-alias>
// launchers — and Godot ships its launcher as an activity-alias. That omission is exactly how the
// unlaunchable builds passed unnoticed. bundletool sees the full manifest, alias included. Decoding +
// jar provisioning are DELEGATED to the shared bundletool.mjs foundation (detect-and-prefer,
// pinned+sha, fail-closed offline) — this module never reimplements them.
//
// Split: the ASSERTION logic (manifestChecks / manifest-xml.mjs / android-billing-detect.mjs /
// manifestIdentity) is PURE and unit-tested against synthetic fixtures; the I/O (verifyReleaseManifest,
// readAabAbis) is thin wiring over the foundation.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { detectBillingInProject } from "./android-billing-detect.mjs";
import { appCategoryGameCheck } from "./android-large-screen.mjs";
import { EXIT, listAabEntries } from "./audit-package.mjs";
import { BUNDLETOOL_VERSION, dumpManifest } from "./bundletool.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { exportedState, findAll, isLauncher, manifestNode } from "./manifest-xml.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { recordManifestGate } from "./release-verify-record.mjs";

// Re-exported so existing importers (export-release-gates, the tests) keep one entry point.
export { iapEnabledInProject } from "./android-billing-detect.mjs";
export { parseManifestXml } from "./manifest-xml.mjs";

// PURE-ish: the project's billing requirement under the plugin-agnostic rule (android-billing-detect):
// { requireBilling, billingFlagOn, sources }. Any ENABLED plugin declaring com.android.billingclient
// requires BILLING; a disabled billing plugin that something still switches on is `billingFlagOn`.
export function billingRequirement(projectDir, opts = {}) {
  const d = detectBillingInProject(projectDir, opts);
  return {
    requireBilling: d.requireBilling,
    billingFlagOn: d.flagOn,
    billingUnverifiable: d.unverifiable,
    sources: d.sources,
  };
}

// PURE: identity fields (packageName, versionCode) read straight off the decoded manifest — used to
// stamp the release-verify record. Returns numbers/strings or undefined when absent.
export function manifestIdentity(xml) {
  const manifest = manifestNode(xml);
  const vc = Number(manifest.attrs["android:versionCode"]);
  return {
    packageName: manifest.attrs.package,
    versionCode: Number.isFinite(vc) ? vc : undefined,
  };
}

// PURE assertion core. Given the manifest XML, return { ok, checks:[{name, ok, evidence, skipped?}] }.
// A check flagged `skipped:true` is ADVISORY — its evidence is not present in the manifest (or needs
// the Play API), so it never drags `ok` false; the hard gate is the un-skipped checks only.
//  1. launchable: ≥1 exported+enabled <activity>/<activity-alias> with a MAIN+LAUNCHER intent-filter.
//  2. permissions: INTERNET always; BILLING when requireBilling (any enabled billing plugin); a
//     flag-on build (billing plugin disabled, IAP still switched on) fails billing-plugin-state.
//  3. release hygiene (release only): <application android:debuggable> must NOT be "true".
//  4. versionCode present and > 0.
//  5. package name matches expected (when expectedPackage supplied; else skipped).
//  6. sane minSdk/targetSdk (when present in the manifest; else skipped — an AAB may carry SDK
//     targeting in the bundle protobuf, not the manifest).
//  7. arm64-v8a ABI present (when the bundle's ABI list is injected; else skipped).
//  8. extractNativeLibs sane; 9. no unguarded cleartext.
//  9b. android:appCategory="game" (Android 16 large-screen exemption; android-large-screen.mjs).
//  10/11. CONNECTED (Play Developer API) checks — always skipped offline, never a silent pass:
//     versionCode monotonic vs the live track + upload-key cert digest. (WS-A4 TODO.)
export function manifestChecks(
  xml,
  {
    requireBilling = false,
    billingFlagOn = [],
    release = true,
    expectedPackage = null,
    abis = null,
    minSdkFloor = 16,
    sdkCeil = 40,
  } = {},
) {
  const manifest = manifestNode(xml);
  const checks = [];

  // 1. Launchable entry point
  const acts = [...findAll(manifest, "activity"), ...findAll(manifest, "activity-alias")];
  const launchers = acts.filter((a) => {
    const { exported, enabled } = exportedState(a);
    return exported && enabled && isLauncher(a);
  });
  const launcher = launchers[0];
  checks.push({
    name: "launchable-entry",
    ok: launchers.length > 0,
    evidence: launcher
      ? `<${launcher.tag}> '${launcher.attrs["android:name"] || "?"}' exported+enabled with MAIN+LAUNCHER`
      : `NO exported+enabled <activity>/<activity-alias> with a MAIN+LAUNCHER intent-filter (scanned ${acts.length} activity/alias node(s))`,
  });

  // 2. Required permissions
  const perms = findAll(manifest, "uses-permission")
    .map((p) => p.attrs["android:name"])
    .filter(Boolean);
  const hasInternet = perms.includes("android.permission.INTERNET");
  checks.push({
    name: "permission:INTERNET",
    ok: hasInternet,
    evidence: hasInternet ? "present" : `ABSENT (declared: ${perms.join(", ") || "none"})`,
  });
  if (requireBilling) {
    const hasBilling = perms.includes("com.android.vending.BILLING");
    checks.push({
      name: "permission:BILLING",
      ok: hasBilling,
      evidence: hasBilling
        ? "present"
        : `ABSENT — an IAP plugin is enabled but com.android.vending.BILLING is missing (declared: ${perms.join(", ") || "none"})`,
    });
  }
  // A flag-on build (billing plugin disabled, IAP still switched on) is reported, never passed.
  if (billingFlagOn?.length)
    checks.push({
      name: "billing-plugin-state",
      ok: false,
      evidence: billingFlagOn.map((f) => f.detail).join("; "),
    });

  // 3. Release hygiene
  const app = manifest.children.find((c) => c.tag === "application") || { attrs: {} };
  if (release) {
    const dbg = app.attrs["android:debuggable"];
    checks.push({
      name: "release-hygiene:not-debuggable",
      ok: dbg !== "true",
      evidence: dbg === undefined ? "android:debuggable absent (ok)" : `android:debuggable=${dbg}`,
    });
  }

  // 4. versionCode present and > 0
  const vc = manifest.attrs["android:versionCode"];
  const vcNum = Number(vc);
  const vcOk = vc !== undefined && Number.isFinite(vcNum) && vcNum > 0;
  checks.push({
    name: "versionCode",
    ok: vcOk,
    evidence: vc === undefined ? "ABSENT" : `versionCode=${vc}`,
  });

  // 5. Package name matches expected
  const pkg = manifest.attrs.package;
  if (expectedPackage) {
    checks.push({
      name: "package-name",
      ok: pkg === expectedPackage,
      evidence:
        pkg === expectedPackage
          ? `package=${pkg}`
          : `MISMATCH: manifest package=${pkg || "?"} expected=${expectedPackage}`,
    });
  } else {
    checks.push({
      name: "package-name",
      ok: true,
      skipped: true,
      evidence: `no expected package supplied — manifest package=${pkg || "?"} (advisory)`,
    });
  }

  // 6. Sane minSdk / targetSdk (when the manifest carries a <uses-sdk>).
  const usesSdk = findAll(manifest, "uses-sdk")[0];
  const minSdk = Number(usesSdk?.attrs["android:minSdkVersion"]);
  const targetSdk = Number(usesSdk?.attrs["android:targetSdkVersion"]);
  if (usesSdk && (Number.isFinite(minSdk) || Number.isFinite(targetSdk))) {
    const minOk = !Number.isFinite(minSdk) || (minSdk >= minSdkFloor && minSdk <= sdkCeil);
    const tgtOk =
      !Number.isFinite(targetSdk) ||
      (targetSdk <= sdkCeil && (!Number.isFinite(minSdk) || targetSdk >= minSdk));
    checks.push({
      name: "sdk-versions",
      ok: minOk && tgtOk,
      evidence: `minSdk=${usesSdk.attrs["android:minSdkVersion"] ?? "?"} targetSdk=${usesSdk.attrs["android:targetSdkVersion"] ?? "?"} (sane range ${minSdkFloor}..${sdkCeil})`,
    });
  } else {
    checks.push({
      name: "sdk-versions",
      ok: true,
      skipped: true,
      evidence:
        "no <uses-sdk> in the manifest — SDK targeting is in the bundle protobuf (advisory)",
    });
  }

  // 7. arm64-v8a ABI present (needs the bundle's native-lib ABI list, injected by the runner).
  if (Array.isArray(abis)) {
    const has64 = abis.includes("arm64-v8a");
    checks.push({
      name: "abi:arm64-v8a",
      ok: has64,
      evidence: has64
        ? `present (abis: ${abis.join(", ")})`
        : `arm64-v8a MISSING — 64-bit is mandatory on Play (abis: ${abis.join(", ") || "none"})`,
    });
  } else {
    checks.push({
      name: "abi:arm64-v8a",
      ok: true,
      skipped: true,
      evidence: "bundle ABI list not resolved (advisory)",
    });
  }

  // 8. extractNativeLibs sane (only garbage — a non-boolean — fails).
  const enl = app.attrs["android:extractNativeLibs"];
  checks.push({
    name: "extractNativeLibs",
    ok: enl === undefined || enl === "true" || enl === "false",
    evidence: enl === undefined ? "absent (ok)" : `extractNativeLibs=${enl}`,
  });

  // 9. Cleartext: only an app-wide usesCleartextTraffic="true" WITHOUT a network-security-config fails.
  const cleartext = app.attrs["android:usesCleartextTraffic"];
  const nsc = app.attrs["android:networkSecurityConfig"];
  checks.push({
    name: "cleartext-traffic",
    ok: cleartext !== "true" || Boolean(nsc),
    evidence:
      cleartext === "true" && !nsc
        ? "usesCleartextTraffic=true with NO networkSecurityConfig"
        : `usesCleartextTraffic=${cleartext ?? "absent"} nsc=${nsc ? "present" : "absent"}`,
  });

  // 9b. Game category — keeps orientation/aspect locks on sw600dp+ screens at targetSdk >= 36.
  checks.push(appCategoryGameCheck(manifest));

  // 10/11. CONNECTED checks — require the Play Developer API; skipped (never a silent pass) offline.
  checks.push({
    name: "versionCode-monotonic-vs-play",
    ok: true,
    skipped: true,
    evidence: "CONNECTED CHECK (Play Developer API) — not run offline. TODO WS-A4.",
  });
  checks.push({
    name: "upload-key-cert",
    ok: true,
    skipped: true,
    evidence: "CONNECTED CHECK (Play Developer API / signer cert) — not run offline. TODO WS-A4.",
  });

  const ok = checks.filter((c) => !c.skipped).every((c) => c.ok);
  return { ok, checks };
}

// PURE: pull `package/unique_name` out of export_presets.cfg. When exactly one distinct id is declared
// across presets, that is the expected package to assert against; ambiguous/absent → null (skip).
export function expectedPackageFromPresets(presetsText) {
  const ids = new Set();
  for (const m of String(presetsText || "").matchAll(/package\/unique_name\s*=\s*"([^"]+)"/g))
    ids.add(m[1]);
  return ids.size === 1 ? [...ids][0] : null;
}

// I/O: distinct native-lib ABIs packaged in the AAB (`base/lib/<abi>/…`). Best-effort — a read/parse
// failure returns null so the ABI check degrades to advisory rather than false-failing.
export function readAabAbis(aabPath, { readFileFn, listEntriesFn = listAabEntries } = {}) {
  try {
    const entries = listEntriesFn(aabPath, { readFileFn });
    const abis = new Set();
    for (const e of entries) {
      const m = /(?:^|\/)lib\/([^/]+)\/[^/]+\.so$/.exec(e);
      if (m) abis.add(m[1]);
    }
    return [...abis];
  } catch {
    return null;
  }
}

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

// Full gate: obtain bundletool via the foundation → dump the AAB manifest → read the bundle ABIs →
// run the pure checks → print a per-assertion PASS/FAIL/SKIP diagnostic. Returns
// { ok, checks, xml, packageName, versionCode, manifestDigest, blocked?, reason? }. A resolution
// failure (offline, no verifiable jar) returns { ok:false, blocked:true } — NEVER a pass.
export async function verifyReleaseManifest(
  aabPath,
  {
    requireBilling = false,
    billingFlagOn = [],
    release = true,
    expectedPackage = null,
    // WHICH PROJECT-DERIVED INPUTS THE CALLER ACTUALLY DERIVED, declared rather than guessed. A
    // `requireBilling:false` is ambiguous on its own — it is the same value whether the caller read
    // `project.godot` and found no IAP plugin, or never had a project to read. Only the caller knows
    // which, so it says. Undeclared, the inference below is the CONSERVATIVE reading: a truthy value
    // must have come from somewhere, a falsy one is not credited.
    projectDerived = null,
    log = console.log,
    env = process.env,
    dumpManifestFn = dumpManifest,
    readAbisFn = readAabAbis,
    readFileFn = readFileSync,
  } = {},
) {
  const dumped = await dumpManifestFn(aabPath, { env });
  if (!dumped.ok) {
    const reason =
      dumped.reason || (dumped.stderr || "").trim() || "bundletool dump manifest failed";
    log(`[verify-manifest] BLOCKED — could not decode manifest: ${reason}`);
    return { ok: false, blocked: true, reason, checks: [] };
  }
  const xml = dumped.xml;
  const abis = readAbisFn(aabPath, { readFileFn });
  const result = manifestChecks(xml, {
    requireBilling,
    billingFlagOn,
    release,
    expectedPackage,
    abis,
  });
  const { packageName, versionCode } = manifestIdentity(xml);
  const manifestDigest = `sha256:${sha256Hex(xml)}`;
  log(
    `[verify-manifest] manifest gate (${path.basename(aabPath)}, bundletool ${BUNDLETOOL_VERSION}):`,
  );
  for (const c of result.checks)
    log(
      `[verify-manifest]   ${c.skipped ? "SKIP" : c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.evidence}`,
    );
  // THE DENOMINATOR THE VERDICT IS ACTUALLY ABOUT. `checked` counts every hard assertion that ran,
  // and it is nonzero on a run with no project at all, because the launcher/permissions/hygiene
  // checks read only the manifest. `projectChecked` counts the inputs derived FROM THE GAME — and a
  // manifest gate that derived none of them cannot detect a missing BILLING permission or a
  // package-name mismatch, which are two of the three failures it exists to catch. Recorded so a
  // release-policy consumer can tell a full verdict from a manifest-only one.
  const derived = Array.isArray(projectDerived)
    ? projectDerived
    : [requireBilling ? "requireBilling" : null, expectedPackage ? "expectedPackage" : null].filter(
        Boolean,
      );
  const checked = result.checks.filter((c) => !c.skipped).length;
  log(
    `[verify-manifest] manifest gate: ${result.ok ? "PASS" : "FAIL"} — ${checked} hard assertion(s), ${derived.length} project-derived (${derived.join(", ") || "none"})`,
  );
  return {
    ...result,
    xml,
    packageName,
    versionCode,
    manifestDigest,
    abis,
    checked,
    projectChecked: derived.length,
    projectDerived: derived,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────
// node verify-manifest.mjs <aab> --project <Godot or Unity project dir> [--debug] [--no-record]
// Resolves requireBilling + expectedPackage (Unity: from the AAB's dex + ProjectSettings), runs the
// gate, records the Tier-0 verdict (unless --no-record), and exits non-zero on any violation/block.
function parseCliArgs(argv) {
  let aab = null,
    project = null,
    release = true,
    record = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--project") project = path.resolve(argv[++i]);
    else if (argv[i] === "--debug") release = false;
    else if (argv[i] === "--no-record") record = false;
    else if (!argv[i].startsWith("--")) aab = path.resolve(argv[i]);
  }
  return { aab, project, release, record };
}

async function main(argv) {
  const REPO_ROOT = repoRootFrom(import.meta.url);
  loadEnvOrExit(REPO_ROOT);
  const { aab, project, release, record } = parseCliArgs(argv);
  if (!aab) {
    console.error(
      "usage: node verify-manifest.mjs <aab> --project <dir containing project.godot> [--debug] [--no-record]",
    );
    process.exit(2);
  }
  if (!existsSync(aab)) {
    console.error(`[verify-manifest] artifact not found: ${aab}`);
    process.exit(1);
  }
  // A UNITY PROJECT IS GRADED FROM THE AAB ITSELF (unity-verify-manifest.mjs), never refused.
  const unity = await import("./unity-verify-manifest.mjs");
  if (unity.isUnityProject(project))
    process.exit(await unity.runUnityManifestCli({ aab, project, release, record }));
  // A MISSING PROJECT IS UNVERIFIABLE, NEVER THE REPO ROOT. The artifact-side checks still run, but
  // `requireBilling` comes from `project.godot`; without it the BILLING check is silently never
  // added, the run records `ok:true` on the real artifact hash, and (newest-match-wins) supersedes a
  // stricter earlier record. A `--project` at a tree with no `project.godot` derives just as little.
  //
  // NOTE: CLI path only. export-release-gates.mjs calls `verifyReleaseManifest` directly with an
  // explicitly-derived `requireBilling`, so the sanctioned export path is unaffected.
  const unverifiable = !project
    ? "no --project was given, so the BILLING requirement would be derived from a tree that is not the game"
    : !existsSync(path.join(project, "project.godot"))
      ? `--project ${project} has no project.godot (nor a Unity ProjectSettings/ProjectVersion.txt), so the BILLING requirement would be derived from a tree that is not the game`
      : null;
  if (unverifiable) {
    console.error(`[verify-manifest] UNVERIFIABLE — ${unverifiable}.`);
    console.error(
      "[verify-manifest]   0 project-derived check(s) ran. This is NOT a pass and NOT a failure.",
    );
    // Recording nothing is the fix: any record here becomes the newest for this artifact hash and
    // displaces the genuine verdict that came before it.
    console.error(
      "[verify-manifest]   nothing recorded: a verdict derived from nothing must not supersede one derived from the project.",
    );
    console.error(
      "[verify-manifest]   re-run as: node verify-manifest.mjs <aab> --project <dir containing project.godot>",
    );
    process.exit(EXIT.unverifiable);
  }
  const proj = project;
  let requireBilling = false;
  let billingFlagOn = [];
  let expectedPackage = null;
  // The DERIVATIONS PERFORMED, not the values they produced. `requireBilling:false` read out of a
  // real `project.godot` is a derivation and counts; the same `false` from a project that was never
  // read is not, and must not.
  const projectDerived = [];
  const pg = path.join(proj, "project.godot");
  if (existsSync(pg)) {
    ({ requireBilling, billingFlagOn } = billingRequirement(proj));
    projectDerived.push("requireBilling");
  }
  const presets = path.join(proj, "export_presets.cfg");
  if (existsSync(presets)) {
    expectedPackage = expectedPackageFromPresets(readFileSync(presets, "utf8"));
    if (expectedPackage) projectDerived.push("expectedPackage");
  }

  const res = await verifyReleaseManifest(aab, {
    requireBilling,
    billingFlagOn,
    release,
    expectedPackage,
    projectDerived,
  });
  if (record) {
    try {
      const st = statSync(aab);
      recordManifestGate({
        artifactHash: `sha256:${sha256Hex(readFileSync(aab))}`,
        ok: res.ok && !res.blocked,
        checked: res.checked,
        projectChecked: res.projectChecked,
        manifestDigest: res.manifestDigest,
        packageName: res.packageName,
        versionCode: res.versionCode,
        platform: "android",
        artifactKind: "aab",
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
  process.exit(res.ok && !res.blocked ? EXIT.pass : EXIT.fail);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[verify-manifest] ${e?.stack ? e.stack : e}`);
    process.exit(1);
  });
}
