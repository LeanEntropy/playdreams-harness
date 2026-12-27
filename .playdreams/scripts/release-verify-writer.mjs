// release-verify-writer — the append-only, hash-chained WRITE path for
// .playdreams/var/state/release-verify.json, plus the merge-forward helper every tier-recording
// function is built on. Split out of release-verify-record.mjs for the 300-line house limit; that
// module re-exports this whole surface, so callers keep ONE import site.
//
// It reuses the SHAPE of feature-verify-record.mjs (paths.mjs location, unique-temp + rename atomic
// write, mkdir advisory lock) but INVERTS its failure posture on purpose: the WRITER fails CLOSED on
// a lock it cannot acquire. feature-verify writes-after-timeout (fail OPEN) because a verify record
// must never trap a runner; a RELEASE record must never be appended without mutual exclusion, so a
// failed lock THROWS instead of writing.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  acquireLock,
  HARNESS_ROOT,
  hashEntry,
  latestRecordFor,
  readRecords,
  releaseLock,
  releasePathFor,
} from "./release-verify-core.mjs";

// Strict read used at append time — a malformed / non-array existing ledger THROWS so the writer
// never clobbers a tamper-evident chain it could not parse.
function readLedgerStrict(target) {
  if (!existsSync(target)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    throw new Error(`[release-verify] existing ledger ${target} is malformed — refusing to append`);
  }
  if (!Array.isArray(parsed))
    throw new Error(
      `[release-verify] existing ledger ${target} is not an array — refusing to append`,
    );
  return parsed;
}

// ── writer (append-only, hash-chained, atomic, fail-CLOSED lock) ─────────────

export function recordRelease(
  entry,
  { root = HARNESS_ROOT, now = () => new Date(), acquireLockFn = acquireLock, lockOpts = {} } = {},
) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    throw new TypeError("recordRelease: entry must be an object");
  if (!entry.artifactHash)
    throw new TypeError("recordRelease: entry.artifactHash is required (identity key)");

  const target = releasePathFor(root);
  const lockDir = `${target}.lock`;
  mkdirSync(dirname(target), { recursive: true });

  const locked = acquireLockFn(lockDir, lockOpts);
  if (!locked)
    throw new Error(`[release-verify] could not acquire lock ${lockDir} — refusing to write`);
  try {
    const list = readLedgerStrict(target);
    const prevEntryHash = list.length ? hashEntry(list[list.length - 1]) : null;
    const finalized = { ...entry, prevEntryHash, ts: now().toISOString() };
    const next = [...list, finalized];
    const tmp = `${target}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
    try {
      writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
      renameSync(tmp, target);
    } catch (e) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* nothing to clean */
      }
      throw e;
    }
    return { ok: true, path: target, entry: finalized, index: next.length - 1 };
  } finally {
    if (locked) releaseLock(lockDir);
  }
}

// Drop undefined keys so a partial patch never writes explicit `undefined`s into the record.
export function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}

// "Update" the current artifact's record the append-only way: carry the latest matching entry
// forward, overlay the new tier result, and append it as a fresh chain link.
export function appendMerged(artifactHash, patch, opts = {}) {
  if (!artifactHash) throw new TypeError("appendMerged: artifactHash is required");
  const root = opts.root ?? HARNESS_ROOT;
  const base = latestRecordFor(readRecords(root), artifactHash) ?? { artifactHash };
  const { prevEntryHash: _p, ts: _t, ...carried } = base;
  return recordRelease({ ...carried, ...patch, artifactHash }, opts);
}
