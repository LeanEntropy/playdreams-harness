// Tier 0.5 for a UNITY Android App Bundle — the engine branch of audit-package.mjs (which dispatches
// here when `--project` is a Unity project). The Godot audit derives its required set from
// `project.godot` (autoloads, .gdextension descriptors, plugin .so); a Unity player has none of those.
// Its "did the right bytes ship" floor is read off the bundle's own layout instead:
//   - dex: at least one `base/dex/*.dex` (the Java/Kotlin side, UnityPlayerActivity included).
//   - native libs, per packaged ABI: libunity.so + the entry library + a scripting runtime (libil2cpp.so,
//     or Mono's libmonobdwgc-2.0.so). arm64-v8a is mandatory on Play and, since ARM64 requires
//     IL2CPP, must carry libil2cpp.so specifically.
//   - player data: an `assets/bin/Data/` tree (base or an install-time asset pack).
//   - billing: a base manifest declaring com.android.vending.BILLING must ship the billing client
//     classes in the base dex (a stripped/R8-removed client is a dead store, not a warning).
//   - forbidden roots: the same declared `release.forbiddenPackagePaths` half the Godot audit runs.
// Unreadable evidence (entries, dex, manifest) is an `unverifiable` item — it blocks, it never passes.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { auditBillingDex } from "./android-billing-detect.mjs";
import { auditForbidden } from "./audit-package-forbidden.mjs";
import { listAabEntries } from "./audit-package-io.mjs";
import {
  manifestDeclaresBilling,
  readBaseDex,
  recordUnityPackageAudit,
} from "./unity-release-io.mjs";
import { EXIT } from "./verdict.mjs";

// The Activity entry point loads libmain.so. GameActivity, Unity 6's default, loads libgame.so.
const ENTRY_LIBS = ["libmain.so", "libgame.so"];
const RUNTIMES = ["libil2cpp.so", "libmonobdwgc-2.0.so"];

// PURE: grade the packaged entries (+ the billing evidence) → { ok, status, missing, ... }.
export function auditUnityEntries(
  entries,
  { dexFiles = null, dexError = null, billing = { declares: false }, forbiddenRoots = [] } = {},
) {
  const missing = [];
  const unverifiable = [];
  let checked = 0;
  const miss = (type, item, detail) => missing.push({ type, item, detail });

  checked++;
  if (!entries.some((e) => /^base\/dex\/[^/]+\.dex$/.test(e)))
    miss("dex", "base/dex/*.dex", "no base dex packaged — the Android player classes did not ship");
  // Listed but unreadable dex blocks whatever the manifest declares: bytes nobody could read
  // are not evidence that the right classes shipped.
  else if (!dexFiles)
    unverifiable.push({ type: "unverifiable", item: "base/dex", detail: dexError || "unreadable" });

  const libs = new Map();
  for (const e of entries) {
    const m = /^base\/lib\/([^/]+)\/([^/]+\.so)$/.exec(e);
    if (m) libs.set(m[1], (libs.get(m[1]) ?? new Set()).add(m[2]));
  }
  for (const abi of new Set(["arm64-v8a", ...libs.keys()])) {
    const have = libs.get(abi) ?? new Set();
    for (const names of [["libunity.so"], ENTRY_LIBS]) {
      checked++;
      if (!names.some((so) => have.has(so)))
        miss("unity-lib", `${abi}/${names.join("|")}`, `Unity native lib not packaged for ${abi}`);
    }
    checked++;
    const runtimes = abi === "arm64-v8a" ? ["libil2cpp.so"] : RUNTIMES;
    if (!runtimes.some((r) => have.has(r)))
      miss(
        "unity-runtime",
        `${abi}/${runtimes.join("|")}`,
        abi === "arm64-v8a"
          ? "arm64-v8a has no libil2cpp.so — ARM64 requires the IL2CPP backend"
          : `no scripting runtime (${RUNTIMES.join(" or ")}) packaged for ${abi}`,
      );
  }

  checked++;
  if (!entries.some((e) => /(^|\/)assets\/bin\/Data\//.test(e)))
    miss("unity-data", "assets/bin/Data/", "no Unity player data (assets/bin/Data/) packaged");

  checked++;
  if (billing.declares === null)
    unverifiable.push({
      type: "unverifiable",
      item: "base/manifest",
      detail: billing.error || "manifest unreadable",
    });
  else if (billing.declares) {
    // An absent or unreadable dex is already a fail / unverifiable item above.
    if (dexFiles)
      for (const m of auditBillingDex(dexFiles).missing)
        miss(
          m.type,
          m.item,
          "the manifest declares com.android.vending.BILLING but no base dex carries the billing client classes — Play Billing was stripped or never bundled",
        );
  }

  const forb = auditForbidden(forbiddenRoots, entries);
  const all = [...missing, ...forb.forbidden];
  const status = all.length ? "fail" : unverifiable.length ? "unverifiable" : "pass";
  return {
    ok: status === "pass",
    status,
    engine: "unity",
    missing: [...all, ...unverifiable],
    forbidden: forb.forbidden,
    warnings: forb.warnings,
    skipped: [],
    checked: checked + forb.checked,
    projectChecked: checked,
    forbiddenRoots: forb.roots,
    requireBilling: billing.declares === true,
  };
}

// I/O wrapper. A bundle whose central directory cannot be read is unverifiable as a whole.
export function auditUnityPackage(aabPath, opts = {}) {
  const readFileFn = opts.readFileFn || readFileSync;
  let entries;
  try {
    entries = opts.entries ?? (opts.listEntriesFn || listAabEntries)(aabPath, { readFileFn });
  } catch (e) {
    const detail = `bundle unreadable: ${String(e?.message ?? e)}`;
    return {
      ok: false,
      status: "unverifiable",
      engine: "unity",
      missing: [{ type: "unverifiable", item: path.basename(aabPath), detail }],
      checked: 0,
      projectChecked: 0,
    };
  }
  const { dexFiles, error: dexError } = readBaseDex(aabPath, { readFileFn });
  const billing = opts.billing ?? manifestDeclaresBilling(aabPath, { readFileFn });
  return auditUnityEntries(entries, {
    dexFiles: opts.dexFiles ?? dexFiles,
    dexError,
    billing,
    forbiddenRoots: opts.forbiddenRoots ?? [],
  });
}

// CLI branch (audit-package.mjs main → here). Returns the exit code; records pass/fail only.
export function runUnityAuditCli(
  { aab, json = false, record = true, forbiddenRoots = [] },
  { recordFn = recordUnityPackageAudit } = {},
) {
  const res = auditUnityPackage(aab, { forbiddenRoots });
  if (json) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(
      `[audit-package] unity package audit (${path.basename(aab)}): checked ${res.checked} item(s), ${res.projectChecked} of them derived from the bundle`,
    );
    for (const m of res.missing)
      console.log(
        `[audit-package]   ${m.type === "unverifiable" ? "UNVERIFIABLE" : "FAIL"}  ${m.type}: ${m.item} — ${m.detail}`,
      );
    for (const w of res.warnings ?? [])
      console.log(`[audit-package]   WARN  ${w.type}: ${w.item} — ${w.detail}`);
    console.log(`[audit-package] unity package audit: ${res.status.toUpperCase()}`);
  }
  if (res.status === "unverifiable") {
    console.error("[audit-package] UNVERIFIABLE (unity) — nothing recorded.");
    return EXIT.unverifiable;
  }
  if (record) {
    try {
      const st = statSync(aab);
      recordFn({
        artifactHash: `sha256:${createHash("sha256").update(readFileSync(aab)).digest("hex")}`,
        ok: res.ok,
        missing: res.missing.map((m) => `${m.type}:${m.item}`),
        checked: res.checked,
        projectChecked: res.projectChecked,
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
  return res.ok ? EXIT.pass : EXIT.fail;
}
