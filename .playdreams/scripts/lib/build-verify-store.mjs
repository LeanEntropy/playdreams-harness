// build-verify-store — the build-verify ledger and check cache, plus the two readers other modules
// share: the release-policy `featureVerify` row (featureVerifyVerdict) and the DIAGNOSTIC note
// slack-deliver prefixes to a delivery (diagnosticNote).
//
//   <main checkout>/.playdreams/var/state/build-verify.jsonl        one record per build, append-only
//   <main checkout>/.playdreams/var/state/build-verify-cache.json   check results by cache key
//
// Labels: `distribution` (a --release build that verified), `NOT VERIFIED` (a --release build that did
// not: it exists, but no store upload takes it; older records say `REFUSED`), `DIAGNOSTIC` (every
// other build).
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { acquireLock, releaseLock } from "../sprite-studio-lock.mjs";
import { listContractIds } from "./feature-contract-store.mjs";
import { harnessRoot } from "./repo-root.mjs";

export const BUILD_VERIFY_REL = `${STATE_DIR}/build-verify.jsonl`;
export const EXPORT_SMOKE = `${STATE_DIR}/export-smoke.json`;
export const BUILD_CACHE_REL = `${STATE_DIR}/build-verify-cache.json`;
export const BUILD_LOCK = `${STATE_DIR}/build-verify.wlock`;
export const LABELS = {
  distribution: "distribution",
  unverified: "NOT VERIFIED",
  diagnostic: "DIAGNOSTIC",
};
const HEX64 = /^[0-9a-f]{64}$/;

/** "sha256:<hex>" | "<hex>" -> "<hex>" (lower case), else null. */
export const bareSha = (s) => {
  const h = String(s ?? "")
    .replace(/^sha256:/i, "")
    .toLowerCase();
  return HEX64.test(h) ? h : null;
};

export function withBuildLock(root, fn, lockOpts = {}) {
  const held = acquireLock(join(root, BUILD_LOCK), { waitMs: 5000, log: () => {}, ...lockOpts });
  try {
    return fn();
  } finally {
    releaseLock(held, { log: () => {} });
  }
}

/** Every parseable record, in file order (a torn line is skipped). */
export function readBuildRecords(root) {
  let raw = "";
  try {
    raw = readFileSync(join(root, BUILD_VERIFY_REL), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const l of raw.split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

/** Append one record under the lock; `build(existing)` may read the ledger inside the lock. */
export function appendBuildRecord(root, build, lockOpts) {
  return withBuildLock(
    root,
    () => {
      const rec = typeof build === "function" ? build(readBuildRecords(root)) : build;
      const p = join(root, BUILD_VERIFY_REL);
      mkdirSync(dirname(p), { recursive: true });
      appendFileSync(p, `${JSON.stringify(rec)}\n`);
      return rec;
    },
    lockOpts,
  );
}

/** The latest record whose artifact hashes to `sha` (either spelling). */
export function buildRecordForArtifact(records, sha) {
  const want = bareSha(sha);
  if (!want) return null;
  return records.findLast((r) => bareSha(r?.artifact?.sha256) === want) ?? null;
}

export const cacheKey = (k) =>
  createHash("sha256")
    .update(
      JSON.stringify([k.checkId, k.snapshotDigest, k.contractRevision, k.referenceId, k.target]),
    )
    .digest("hex");

export function readCache(root) {
  try {
    const j = JSON.parse(readFileSync(join(root, BUILD_CACHE_REL), "utf8"));
    return j && typeof j === "object" && j.entries ? j : { entries: {} };
  } catch {
    return { entries: {} };
  }
}

/** Merge `entries` into the cache under the lock; keeps the newest 500 keys. */
export function writeCache(root, entries, lockOpts) {
  withBuildLock(
    root,
    () => {
      const c = readCache(root);
      Object.assign(c.entries, entries);
      const keys = Object.keys(c.entries);
      for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete c.entries[k];
      const p = join(root, BUILD_CACHE_REL);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(`${p}.tmp`, JSON.stringify(c));
      renameSync(`${p}.tmp`, p);
    },
    lockOpts,
  );
}

/**
 * The release-policy `featureVerify` row. `buildRecord` is the build-verify record for the artifact
 * (null = none); `hasContracts` whether the project has any feature contract at all. A project with
 * no contracts is satisfied vacuously (nothing was promised, so nothing can regress) — but only when
 * no build record contradicts it. An unreadable directory cannot establish absence.
 */
export function featureVerifyVerdict(buildRecord, { hasContracts, engine = null } = {}) {
  if (engine === "unity")
    return {
      ok: true,
      status: "unverifiable",
      unsupported: true,
      note: "feature checks unverifiable (unsupported) — Unity has no feature-check runner or harness export path (Godot only)",
    };
  // Never let an unreadable directory turn a known failure into an overridable outcome.
  const unreadable = { ok: false, status: "unverifiable", reason: "cannot read docs/features" };
  if (!buildRecord) {
    if (hasContracts === "unreadable") return unreadable;
    if (!hasContracts)
      return { ok: true, note: "no feature contracts: nothing to verify (vacuously satisfied)" };
    return {
      ok: false,
      reason:
        "no build-verify record for this artifact — it was not exported through export-android/export-ios --release with feature checks",
    };
  }
  if (buildRecord.label !== LABELS.distribution)
    return {
      ok: false,
      reason: `the build record labels this artifact ${buildRecord.label}${buildRecord.failures?.length ? ` — not verified: ${buildRecord.failures.slice(0, 5).join("; ")}` : ""}`,
    };
  const bad = (buildRecord.checks ?? []).filter(
    (c) => c.required !== false && c.verdict !== "pass",
  );
  if (bad.length)
    return {
      ok: false,
      reason: `required feature check(s) not pass: ${bad.map((c) => `${c.id} ${c.verdict}`).join(", ")}`,
    };
  const open = (buildRecord.acceptances ?? []).filter((a) => a.status !== "pass");
  if (open.length)
    return {
      ok: false,
      reason: `accepted work not verified: ${open.map((a) => `seq ${a.seq} ${a.status}`).join(", ")}`,
    };
  if (hasContracts === "unreadable") return unreadable;
  return {
    ok: true,
    note: buildRecord.noContracts ? "no feature contracts (recorded at build)" : null,
  };
}

/** Policy-side reader: { record, hasContracts } for an artifact under `root` (main checkout). */
export function featureBuildFor(root, artifactSha) {
  let hasContracts;
  try {
    hasContracts = listContractIds(root).length > 0;
  } catch {
    hasContracts = "unreadable";
  }
  return { record: buildRecordForArtifact(readBuildRecords(root), artifactSha), hasContracts };
}

/** The DIAGNOSTIC prefix for a delivery of the artifact hashing to `sha`, or null when verified. */
export function diagnosticNote(records, sha) {
  const r = buildRecordForArtifact(records, sha);
  if (!r?.failures?.length) return null;
  return `DIAGNOSTIC BUILD — not verified: ${r.failures.slice(0, 8).join("; ")}${r.failures.length > 8 ? ` (+${r.failures.length - 8} more)` : ""}`;
}

/**
 * slack-deliver's label for the bytes it is about to post: the DIAGNOSTIC note of their build record
 * in the main checkout, or null (no record — a log, a screenshot — or a verified build).
 */
export function buildLabel(root, bytes) {
  try {
    return diagnosticNote(
      readBuildRecords(harnessRoot(root)),
      createHash("sha256").update(bytes).digest("hex"),
    );
  } catch {
    return null;
  }
}
