// Tier-0.5 packaged-contents audit — the BLOCKING FLOOR that catches the dead-but-non-crashing class
// (D2/D3): an autoload script, a GDExtension descriptor, `extension_list.cfg`, or a plugin `.so` that
// got stripped from the shipped bundle. Tier-1's non-blank render check can NOT see this — a build
// renders fine while IAP/analytics is silently dead. `auditPackage(aab, projectDir) → { ok, missing[],
// forbidden[], warnings[], skipped[], modules[] }`; callers FAIL the export on any `missing` item.
//
// TWO HALVES, both read off the built artifact's entries. REQUIRED-PRESENT: did everything that must
// ship, ship? FORBIDDEN-ABSENT: did anything that must NOT ship, ship? The second half exists because a
// desktop level editor rode into the player package for several releases while a check that inspected
// the `exclude_filter` STRING passed — Godot anchors filter tokens at the first path segment, so
// `tools/*` matches nothing when the tree lives at `dev/tools/`. Forbidden roots are DECLARED as places
// (`release.forbiddenPackagePaths` in .playdreams/config.json), never inferred from patterns.
//
// An AAB is a ZIP; bundletool has no offline file-listing command, so the reliable offline zero-dep way
// to enumerate packaged files is to read the ZIP central directory directly (audit-package-io.mjs's
// `listAabEntries`). Under-reading can only make a present file look MISSING (a fail-CLOSED false
// block), never a missing file look present — so the audit stays safe if the reader is ever wrong.
//
// Godot 4.x gradle-AAB layout matched against (verified on a real export): native libs →
// `base/lib/<abi>/lib*.so`; game data → `assetPackInstallTime/assets/<res-path>` (or `base/assets/…`);
// scripts → `<res-path>.gdc` + `.remap`; descriptors → `assets/addons/<x>/<x>.gdextension` +
// `assets/.godot/extension_list.cfg`. Matching is SUFFIX-based (asset-root + .gd→.gdc/.remap tolerant).
//
// Deeper coverage: (1) uid:// autoloads are RESOLVED against the AAB's packaged `.godot/uid_cache.bin`
// and checked for real (upgraded from a skip); (2) declared asset packs / dynamic-feature modules are
// cross-checked for presence; (3) OBB expansion and R8/resource-shrink-with-Java-plugins surface as
// NON-BLOCKING warnings. PURE logic → audit-package-detect.mjs; fs/zip readers → audit-package-io.mjs.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { auditBillingDex, detectBillingInProject } from "./android-billing-detect.mjs";
import {
  auditEnvironment,
  detectMinify,
  detectObb,
  entriesHaveSuffix,
  parseDeclaredModules,
  parseUidCache,
  resolveUidTargets,
  scriptCandidates,
} from "./audit-package-detect.mjs";
import { auditForbidden } from "./audit-package-forbidden.mjs";
import {
  listAabEntries,
  readAabEntriesBytes,
  readAabEntryBytes,
  readExportPresets,
  readGdextensions,
  readGradleFiles,
  readJavaPlugins,
} from "./audit-package-io.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { parseExcludeFilters } from "./lint-export-presets.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { recordPackageAudit } from "./release-verify-record.mjs";
import { runUnityAuditCli } from "./unity-audit-package.mjs";
import { isUnityProject } from "./unity-release-io.mjs";

// The forbidden-absent half lives in audit-package-forbidden.mjs; re-exported for existing callers.
export {
  auditForbidden,
  normalizeForbiddenRoot,
  resRelativeEntry,
  SUSPECT_ROOTS,
  underRoot,
} from "./audit-package-forbidden.mjs";
// Re-export the ZIP entry lister so `verify-manifest.mjs` (and the tests) keep importing it from here.
export { listAabEntries } from "./audit-package-io.mjs";

// Billing (plugin-agnostic, android-billing-detect.mjs): when any enabled plugin declares the billing
// client, the base dex must carry `com/android/billingclient` classes. Injected `requireBilling` /
// `dexFiles` win; dex read failures yield an empty list, which the audit reports as missing. A
// flag-on build (billing plugin disabled, IAP still switched on) is a MISSING item on its own.
function auditBilling(aabPath, projectDir, projectGodotText, exportPresetsText, readFileFn, opts) {
  const injected = ["requireBilling", "billingFlagOn", "billingUnverifiable"];
  const det = injected.some((k) => opts[k] === undefined)
    ? detectBillingInProject(projectDir, { ...opts, projectGodotText, exportPresetsText })
    : null;
  const requireBilling = opts.requireBilling ?? det.requireBilling;
  // Flag-on builds and enabled plugins whose AAR could not be inspected are blocking items of their
  // own (fail-closed: an uninspectable plugin is unverifiable, never assumed non-billing).
  const flagOn = [
    ...(opts.billingFlagOn ?? det.flagOn).map((f) => ({ type: "billing-plugin-state", ...f })),
    ...(opts.billingUnverifiable ?? det.unverifiable ?? []).map((f) => ({
      type: "billing-unverifiable",
      ...f,
    })),
  ].map((f) => ({ type: f.type, item: f.plugin, detail: f.detail }));
  if (!requireBilling) return { requireBilling, missing: flagOn, checked: flagOn.length ? 1 : 0 };
  let dexFiles = opts.dexFiles;
  if (!dexFiles) {
    try {
      const match = (n) => /^base\/dex\/[^/]+\.dex$/.test(n);
      dexFiles = readAabEntriesBytes(aabPath, { match, readFileFn });
    } catch {
      dexFiles = [];
    }
  }
  return { requireBilling, missing: [...flagOn, ...auditBillingDex(dexFiles).missing], checked: 1 };
}

const fwd = (p) => String(p || "").replaceAll("\\", "/");

// ── project parsing (PURE) ─────────────────────────────────────────────────────────────────────────

// Parse project.godot's [autoload] block → [{ name, value, resPath, uid, enabled }]. A leading `*` on
// the value marks an enabled singleton; the target is a `res://…` path OR a `uid://…` reference.
export function parseAutoloads(projectGodotText) {
  const t = String(projectGodotText || "");
  const sec = /\[autoload\]([\s\S]*?)(\n\[|$)/.exec(t);
  if (!sec) return [];
  const out = [];
  const re = /^\s*([\w.]+)\s*=\s*"([^"]*)"\s*$/gm;
  for (const m of sec[1].matchAll(re)) {
    const name = m[1];
    const raw = m[2];
    // A leading `*` marks the autoload as an enabled singleton; strip it to get the target ref.
    const enabled = raw.startsWith("*");
    const value = enabled ? raw.slice(1) : raw;
    const resPath = value.startsWith("res://") ? value.slice("res://".length) : null;
    const uid = value.startsWith("uid://") ? value : null;
    out.push({ name, value, resPath, uid, enabled });
  }
  return out;
}

// Parse a .gdextension's [libraries] block → the Android `.so` basenames it declares (all android.*
// entries, any abi/config). Godot copies these into `base/lib/<abi>/` KEEPING the basename.
export function parseGdextensionAndroidLibs(gdextText) {
  const t = String(gdextText || "");
  const sec = /\[libraries\]([\s\S]*?)(\n\[|$)/.exec(t);
  const scope = sec ? sec[1] : "";
  const out = new Set();
  const re = /^\s*android\.[^=\n]*=\s*"([^"]+)"/gim;
  for (const m of scope.matchAll(re)) {
    const base = fwd(m[1]).split("/").pop();
    if (base) out.add(base);
  }
  return [...out];
}

// Assemble the required-present set from the project + its .gdextension descriptors. A `uidMap`
// (parsed .godot/uid_cache.bin) upgrades uid:// autoloads: resolved ones become checkable `scripts`
// (tagged `viaUid`); only the still-unresolvable ones remain `uidTargets` (skipped, never blocking).
//   gdextensions: [{ relPath, text }] — relPath is res-relative (e.g. addons/GameAnalytics/x.gdextension)
export function deriveExpected({ projectGodotText, gdextensions = [], uidMap = null } = {}) {
  const autoloads = parseAutoloads(projectGodotText);
  const scripts = [];
  let uidTargets = [];
  for (const a of autoloads) {
    if (a.resPath) scripts.push({ name: a.name, relPath: fwd(a.resPath) });
    else if (a.uid) uidTargets.push({ name: a.name, uid: a.uid });
  }
  if (uidMap && uidTargets.length) {
    const { resolved, unresolved } = resolveUidTargets(uidTargets, uidMap);
    for (const r of resolved) scripts.push({ name: r.name, relPath: r.relPath, viaUid: r.uid });
    uidTargets = unresolved;
  }
  const gdextensionDescriptors = gdextensions.map((g) => fwd(g.relPath));
  const pluginSo = new Set();
  for (const g of gdextensions)
    for (const so of parseGdextensionAndroidLibs(g.text)) pluginSo.add(so);
  return {
    scripts,
    uidTargets,
    gdextensionDescriptors,
    extensionListRequired: gdextensions.length > 0,
    pluginSo: [...pluginSo],
  };
}

// PURE audit: given the required set + the flat list of packaged entries, return which items are
// MISSING. uid:// autoloads RESOLVED via uid_cache.bin arrive here as `scripts` (checked for real);
// only still-unresolvable uids remain in `uidTargets` and are reported under `skipped` (never blocking).
export function auditContents(expected, entries) {
  const missing = [];
  let checked = 0;

  for (const s of expected.scripts || []) {
    checked++;
    if (!entriesHaveSuffix(scriptCandidates(s.relPath), entries))
      missing.push({
        type: "autoload",
        item: s.relPath,
        detail: s.viaUid
          ? `autoload '${s.name}' (uid ${s.viaUid} → ${s.relPath}) not packaged`
          : `autoload '${s.name}' not packaged`,
      });
  }
  for (const d of expected.gdextensionDescriptors || []) {
    checked++;
    if (!entriesHaveSuffix([d, `${d}.remap`], entries))
      missing.push({ type: "gdextension", item: d, detail: "GDExtension descriptor not packaged" });
  }
  if (expected.extensionListRequired) {
    checked++;
    if (!entriesHaveSuffix([".godot/extension_list.cfg", "extension_list.cfg"], entries))
      missing.push({
        type: "extension_list",
        item: ".godot/extension_list.cfg",
        detail: "extension_list.cfg not packaged — GDExtensions won't load",
      });
  }
  for (const so of expected.pluginSo || []) {
    checked++;
    if (!entries.some((e) => fwd(e).endsWith(`/${so}`)))
      missing.push({ type: "plugin-so", item: so, detail: "native plugin .so not packaged" });
  }

  const skipped = (expected.uidTargets || []).map((u) => ({
    type: "uid-autoload",
    item: u.uid,
    reason:
      u.reason || "uid:// resolution needs the AAB's uid_cache.bin — best-effort (not blocking)",
  }));

  return { ok: missing.length === 0, missing, checked, skipped };
}

// THREE OUTCOMES, NOT TWO. Same shape and same numbers as conformance-run.mjs's `EXIT`, reused
// rather than reinvented: a run that could not derive what to check has not passed and has not
// failed, and collapsing it into either one is how "0 of 0" came to read as a clean bill of health.
export const EXIT = { pass: 0, fail: 1, unverifiable: 2 };

// ── orchestration (fs/zip readers live in audit-package-io.mjs) ────────────────────────────────────
// Best-effort uid_cache.bin → parsed map. Injected `uidMap`/`uidCacheBuf` win; otherwise (a real run
// with uid autoloads and no injected entry list) extract `.godot/uid_cache.bin` from the AAB itself.
// Any failure returns null → uid autoloads degrade to a skip, NEVER a false block.
function resolveUidMap(aabPath, projectGodotText, readFileFn, opts) {
  if (opts.uidMap) return opts.uidMap;
  if (opts.uidCacheBuf) return parseUidCache(opts.uidCacheBuf);
  const hasUid = parseAutoloads(projectGodotText).some((a) => a.uid && !a.resPath);
  if (!hasUid || opts.entries) return null;
  try {
    const bytes = readAabEntryBytes(aabPath, { suffix: ".godot/uid_cache.bin", readFileFn });
    return bytes ? parseUidCache(bytes) : null;
  } catch {
    return null;
  }
}

// The declared forbidden roots: `release.forbiddenPackagePaths` in the harness `.playdreams/config.json`.
// Absent ⇒ [] ⇒ the forbidden half is inert (warnings only) — a project that has not declared its dev
// boundary is not retroactively blocked, but it IS told what looks dev-only in the package it built.
export function readForbiddenRoots(root, readFileFn = readFileSync) {
  try {
    const cfg = JSON.parse(readFileFn(path.join(root, ".playdreams", "config.json"), "utf8"));
    const list = cfg?.release?.forbiddenPackagePaths;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// The public audit. Fully injectable for tests. Returns { ok, missing[], forbidden[], warnings[],
// skipped[], modules[], checked, expected }. `ok` is driven by `missing` AND `forbidden` — the two
// halves of "did the right bytes ship". Warnings (OBB/DFM/R8 risk, suspect dev roots) and skips
// (unresolvable uids) never flip the gate.
export function auditPackage(aabPath, projectDir, opts = {}) {
  const readFileFn = opts.readFileFn || readFileSync;
  const entries = opts.entries ?? (opts.listEntriesFn || listAabEntries)(aabPath, { readFileFn });
  let projectGodotText = opts.projectGodotText;
  if (projectGodotText === undefined) {
    const pg = path.join(projectDir, "project.godot");
    projectGodotText = existsSync(pg) ? readFileFn(pg, "utf8") : "";
  }
  const gdextensions = opts.gdextensions ?? readGdextensions(projectDir, opts);
  const uidMap = resolveUidMap(aabPath, projectGodotText, readFileFn, opts);
  const expected = deriveExpected({ projectGodotText, gdextensions, uidMap });
  const core = auditContents(expected, entries);

  const gradleFiles = opts.gradleFiles ?? readGradleFiles(projectDir, opts);
  const declaredModules = opts.declaredModules ?? parseDeclaredModules(gradleFiles);
  const javaPlugins = opts.javaPlugins ?? readJavaPlugins(projectDir, opts);
  const exportPresetsText = opts.exportPresetsText ?? readExportPresets(projectDir, opts);
  const obb = opts.obb ?? detectObb(exportPresetsText);
  const minify = opts.minify ?? detectMinify(gradleFiles);
  const env = auditEnvironment({ entries, declaredModules, obb, minify, javaPlugins });

  // The forbidden-absent half, read off the same entry list as the required-present half.
  const forbiddenRoots =
    opts.forbiddenRoots ??
    readForbiddenRoots(opts.harnessRoot ?? repoRootFrom(import.meta.url), readFileFn);
  const excludePatterns = parseExcludeFilters(exportPresetsText || "").flatMap((p) => p.patterns);
  const forb = auditForbidden(forbiddenRoots, entries, { excludePatterns });
  const bill = auditBilling(
    aabPath,
    projectDir,
    projectGodotText,
    exportPresetsText,
    readFileFn,
    opts,
  );

  // Forbidden items join `missing` rather than living only in their own array: every existing consumer
  // (export-release-gates, the ledger, the CLI) reads `missing`, and a violation that blocks the gate
  // while printing nothing is how a silent block gets debugged for an hour. `forbidden` stays as a
  // typed view for anything that wants just that half.
  const missing = [...core.missing, ...env.missing, ...bill.missing, ...forb.forbidden];
  return {
    ok: missing.length === 0,
    missing,
    forbidden: forb.forbidden,
    warnings: [...env.warnings, ...forb.warnings],
    skipped: core.skipped,
    modules: env.modules,
    checked: core.checked + declaredModules.length + bill.checked + forb.checked,
    // THE NUMBER THE VERDICT IS ACTUALLY ABOUT. `checked` above folds in `forb.checked`, which is
    // just the count of DECLARED forbidden roots and is nonzero even when the project side derived
    // nothing at all — so a vacuous run could print "checked 3 item(s) — PASS" while having checked
    // no required item whatsoever. This counts only the project-derived half, so "checked nothing
    // project-derived" is distinguishable from "checked and found nothing wrong".
    projectChecked: core.checked + declaredModules.length + bill.checked,
    expected,
    forbiddenRoots: forb.roots,
    requireBilling: bill.requireBilling,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────
// node audit-package.mjs <aab> --project <Godot or Unity project dir> [--json] [--no-record]
function parseCliArgs(argv) {
  let aab = null,
    project = null,
    json = false,
    record = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--project") project = path.resolve(argv[++i]);
    else if (argv[i] === "--json") json = true;
    else if (argv[i] === "--no-record") record = false;
    else if (!argv[i].startsWith("--")) aab = path.resolve(argv[i]);
  }
  return { aab, project, json, record };
}

async function main(argv) {
  const REPO_ROOT = repoRootFrom(import.meta.url);
  loadEnvOrExit(REPO_ROOT);
  const { aab, project, json, record } = parseCliArgs(argv);
  if (!aab) {
    console.error(
      "usage: node audit-package.mjs <aab> --project <dir containing project.godot> [--json] [--no-record]",
    );
    process.exit(2);
  }
  if (!existsSync(aab)) {
    console.error(`[audit-package] artifact not found: ${aab}`);
    process.exit(1);
  }
  // A UNITY PROJECT IS AUDITED FROM THE AAB'S OWN LAYOUT (unity-audit-package.mjs), never refused.
  if (isUnityProject(project)) {
    const forbiddenRoots = readForbiddenRoots(REPO_ROOT);
    process.exit(runUnityAuditCli({ aab, json, record, forbiddenRoots }));
  }
  // So is a JS game's Android project (capacitor-release-io.mjs).
  const capacitor = await import("./capacitor-release-io.mjs");
  if (capacitor.isCapacitorProject(project))
    process.exit(await capacitor.runCapacitorCli("audit", { aab, project, json, record }));
  // A MISSING PROJECT IS UNVERIFIABLE, NEVER THE REPO ROOT. Deriving the required set from a tree
  // with no `project.godot` made `missing.length === 0` trivially true and recorded `ok:true` on the
  // REAL artifact hash — which (newest-match-wins) SUPERSEDED a genuine FAIL. `0 of 0` is not a
  // verdict, and a `--project` at a tree with no `project.godot` is unverifiable on the same grounds.
  // CLI path only: export-release-gates.mjs calls `auditPackage(out, project)` with an explicit
  // project and never comes through here.
  const unverifiable = !project
    ? "no --project was given, so the required set would be derived from a tree that is not the game"
    : !existsSync(path.join(project, "project.godot"))
      ? `--project ${project} has no project.godot (nor a Unity ProjectSettings/ProjectVersion.txt), so the required set would be derived from a tree that is not the game`
      : null;
  if (unverifiable) {
    console.error(`[audit-package] UNVERIFIABLE — ${unverifiable}.`);
    console.error(
      "[audit-package]   checked 0 project-derived item(s). This is NOT a pass and NOT a failure.",
    );
    // RECORDING NOTHING IS THE POINT. Any record written here — even `ok:false` — becomes the
    // newest record for this artifact hash and displaces whatever genuine verdict came before it.
    // Writing nothing leaves the prior real record standing, which is the honest outcome.
    console.error(
      "[audit-package]   nothing recorded: a verdict derived from nothing must not supersede one derived from the project.",
    );
    console.error(
      "[audit-package]   re-run as: node audit-package.mjs <aab> --project <dir containing project.godot>",
    );
    process.exit(EXIT.unverifiable);
  }
  const proj = project;
  let res;
  try {
    res = auditPackage(aab, proj);
  } catch (e) {
    console.error(`[audit-package] BLOCKED — could not decode bundle: ${String(e?.message ?? e)}`);
    process.exit(1);
  }
  if (json) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(
      // BOTH NUMBERS, because `checked` alone is not the number the verdict is about — it folds in
      // the declared forbidden-root count, which is nonzero even when nothing project-derived ran.
      `[audit-package] package audit (${path.basename(aab)}): checked ${res.checked} item(s), ${res.projectChecked} of them project-derived`,
    );
    if (res.missing.length === 0)
      console.log("[audit-package]   PASS — every required item present");
    if ((res.forbidden || []).length === 0 && (res.forbiddenRoots || []).length)
      console.log(
        `[audit-package]   PASS — no forbidden root packaged (${res.forbiddenRoots.join(", ")})`,
      );
    for (const m of res.missing) {
      console.log(`[audit-package]   FAIL  ${m.type}: ${m.item} — ${m.detail}`);
      if (m.samples?.length) console.log(`[audit-package]         e.g. ${m.samples.join(", ")}`);
    }
    for (const w of res.warnings || [])
      console.log(`[audit-package]   WARN  ${w.type}: ${w.item} — ${w.detail}`);
    for (const s of res.skipped)
      console.log(`[audit-package]   SKIP  ${s.type}: ${s.item} — ${s.reason}`);
    if ((res.modules || []).length)
      console.log(
        `[audit-package]   modules: ${res.modules.map((m) => `${m.name}(${m.kind})`).join(", ")}`,
      );
    console.log(`[audit-package] package audit: ${res.ok ? "PASS" : "FAIL"}`);
  }
  if (record) {
    try {
      const st = statSync(aab);
      recordPackageAudit({
        artifactHash: `sha256:${createHash("sha256").update(readFileSync(aab)).digest("hex")}`,
        ok: res.ok,
        missing: res.missing.map((m) => `${m.type}:${m.item}`),
        checked: res.checked,
        projectChecked: res.projectChecked,
        platform: "android",
        artifactKind: "aab",
        artifactPath: aab,
        fileSize: st.size,
        mtime: st.mtime.toISOString(),
      });
    } catch (e) {
      console.error(
        `[audit-package] WARNING: could not record verdict: ${String(e?.message ?? e)}`,
      );
    }
  }
  process.exit(res.ok ? EXIT.pass : EXIT.fail);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[audit-package] ${e?.stack ? e.stack : e}`);
    process.exit(1);
  });
