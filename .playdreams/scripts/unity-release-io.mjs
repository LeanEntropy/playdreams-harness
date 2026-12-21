// The Unity branch of the Android release gates (Tier 0 manifest, Tier 0.5 package audit) — shared
// I/O. WHY A BRANCH: both gates derive their required set from `project.godot`, so a Unity AAB was
// REFUSED as unverifiable at the CLI and could never earn a Tier 0 record. A Unity build carries the
// evidence the gates need inside the artifact itself — the base dex (Play Billing classes), the
// packaged native libs (libunity/libmain/libil2cpp), and the base manifest — so the Unity branch
// grades the AAB from its own contents, with the Unity project consulted only for the expected
// package name. Decoding the manifest still goes through bundletool (verify-manifest.mjs's rule);
// here the base manifest is only searched for the BILLING permission string, which the AAPT2 proto
// XML stores as plain UTF-8 — no protobuf decoder is written.
//
// Fail-closed: every reader here reports unreadable evidence as `null`/`error`, never as an empty
// list a caller could read as "nothing to require".
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { readAabEntriesBytes } from "./audit-package-io.mjs";
import { GATE_RECORD_SCHEMA } from "./release-verify-core.mjs";
import { appendMerged, clean } from "./release-verify-writer.mjs";

export const UNITY_MARKER = path.join("ProjectSettings", "ProjectVersion.txt");
export const BILLING_PERMISSION = "com.android.vending.BILLING";

// A Unity project is identified by the file every Unity editor writes into it. Absent ⇒ not Unity,
// and the caller falls through to the Godot path (and its own unverifiable refusal).
export function isUnityProject(dir, existsFn = existsSync) {
  return Boolean(dir) && existsFn(path.join(dir, UNITY_MARKER));
}

// PURE: `applicationIdentifier: { Android: com.x.y }` out of ProjectSettings.asset (YAML). Unity
// writes the per-platform map indented under the key; null when absent or ambiguous.
export function parseUnityApplicationId(assetText) {
  const lines = String(assetText || "").split(/\r?\n/);
  const i = lines.findIndex((l) => /^\s*applicationIdentifier:\s*$/.test(l));
  if (i < 0) return null;
  const indent = lines[i].search(/\S/);
  for (const l of lines.slice(i + 1)) {
    if (l.search(/\S/) <= indent) break;
    const m = /^\s*Android:\s*([\w.]+)\s*$/.exec(l);
    if (m) return m[1];
  }
  return null;
}

export function unityExpectedPackage(projectDir, readFileFn = readFileSync) {
  try {
    const p = path.join(projectDir, "ProjectSettings", "ProjectSettings.asset");
    return parseUnityApplicationId(readFileFn(p, "utf8"));
  } catch {
    return null;
  }
}

// The base module's dex files → { dexFiles, error }. A read failure or zero dex is an ERROR — an AAB
// with no readable base dex cannot be asked whether it carries the billing client.
export function readBaseDex(aabPath, { readFileFn = readFileSync } = {}) {
  try {
    const match = (n) => /^base\/dex\/[^/]+\.dex$/.test(n);
    const dexFiles = readAabEntriesBytes(aabPath, { match, readFileFn });
    if (!dexFiles.length) return { dexFiles: null, error: "no base/dex/*.dex in the bundle" };
    return { dexFiles, error: null };
  } catch (e) {
    return { dexFiles: null, error: `base dex unreadable: ${String(e?.message ?? e)}` };
  }
}

// The base manifest's raw (proto XML) bytes → does it declare the BILLING permission? Returns
// { declares: true|false|null, error } — null when the manifest could not be read.
export function manifestDeclaresBilling(aabPath, { readFileFn = readFileSync } = {}) {
  try {
    const match = (n) => n === "base/manifest/AndroidManifest.xml";
    const [m] = readAabEntriesBytes(aabPath, { match, readFileFn });
    if (!m) return { declares: null, error: "no base/manifest/AndroidManifest.xml in the bundle" };
    return { declares: m.bytes.includes(BILLING_PERMISSION), error: null };
  } catch (e) {
    return { declares: null, error: `base manifest unreadable: ${String(e?.message ?? e)}` };
  }
}

// Ledger writers. Same append-only merged-forward shape as release-verify-record.mjs's helpers, plus
// `engine: "unity"` — the stamp release-verify-gate.mjs reads to confine a Unity override to the
// internal track (the interim rule). Kept here so the frozen record module does not grow.
const common = (f) => ({
  engine: "unity",
  platform: "android",
  artifactKind: "aab",
  artifactPath: f.artifactPath,
  fileSize: f.fileSize,
  mtime: f.mtime,
  toolVersions: f.toolVersions,
});

export function recordUnityManifestGate(f, opts = {}) {
  const patch = clean({
    ...common(f),
    packageName: f.packageName,
    versionCode: f.versionCode,
    manifestDigest: f.manifestDigest,
    manifestGate: clean({
      ok: f.ok,
      checked: f.checked,
      projectChecked: f.projectChecked,
      engine: "unity",
      schema: GATE_RECORD_SCHEMA,
    }),
  });
  return appendMerged(f.artifactHash, patch, opts);
}

export function recordUnityPackageAudit(f, opts = {}) {
  const patch = clean({
    ...common(f),
    packageAudit: clean({
      ok: f.ok,
      missing: f.missing,
      checked: f.checked,
      projectChecked: f.projectChecked,
      engine: "unity",
      schema: GATE_RECORD_SCHEMA,
    }),
  });
  return appendMerged(f.artifactHash, patch, opts);
}
