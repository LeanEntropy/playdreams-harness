// Shared primitives for the release-verify ledger (.playdreams/var/state/release-verify.json): the
// path/constants, the hash-chain hashing helpers, the corroboration primitive, the advisory lock, and
// the lenient reads. The WRITER (release-verify-record.mjs) and the fail-closed VERIFIER
// (release-verify-gate.mjs) both build on these; the writer re-exports this whole surface so its
// public API stays a single import site.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, STATE_DIR } from "./paths.mjs";

// The ledger lives at the repo root (NOT under config.gameDir) — two hops up from this module.
export const RELEASE_VERIFY = `${STATE_DIR}/release-verify.json`;
export const HARNESS_ROOT = repoRoot(import.meta.url);
export const TRACKS = ["internal", "closed", "open", "production"];
export const PLATFORMS = ["android", "ios"];

// THE MARKER THAT MAKES THE LEGACY GRANDFATHER DECIDABLE, stamped INTO a gate's tier block rather
// than onto the record. release-policy admits a `manifestGate`/`packageAudit` block that carries no
// `projectChecked` by falling back to `checked` — deliberately, because failing closed on every
// record ever written would invalidate genuine historical evidence, which is a different harm. But
// nothing distinguished "written before the field existed" from "written by a current path that
// dropped it", and the second is exactly the bug found in export-release-gates.mjs (2026-08-17
// external review, findings #1 and #6). A block stamped `schema: 2` says a writer that KNOWS about
// `projectChecked` produced it, so the policy may DEMAND the field there and grandfather only
// unstamped blocks. The fallback's reach is therefore historical records and nothing else — and a
// future writer that silently drops the field fails the gate instead of being laundered by it.
//
// It lives on the BLOCK, not on the record, because `appendMerged` carries prior tier blocks
// forward verbatim: a record-level stamp would re-label a legacy `manifestGate` as current the
// first time an unrelated tier (a human ack, a launch smoke) was appended for the same artifact,
// retroactively refusing evidence that is genuine.
export const GATE_RECORD_SCHEMA = 2;

export function releasePathFor(root = HARNESS_ROOT) {
  return join(root, RELEASE_VERIFY);
}

// ── hashing ────────────────────────────────────────────────────────────────

// sha256 of a file on disk, prefixed to match the "sha256:…" record convention.
export function sha256File(p) {
  return `sha256:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
}

// Deterministic serialization (recursively key-sorted, undefined dropped) so a hash-chain link is
// reproducible regardless of key insertion order.
export function canonicalStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}

// The chain link: hash of a whole stored entry (which itself carries its own prevEntryHash), so
// mutating any earlier entry breaks every link after it.
export function hashEntry(entry) {
  return `sha256:${createHash("sha256").update(canonicalStringify(entry)).digest("hex")}`;
}

// True only when `filePath` exists AND its content hashes to `expected` — the corroboration primitive.
export function fileHashMatches(
  filePath,
  expected,
  { existsFn = existsSync, hashFn = sha256File } = {},
) {
  if (!filePath || !expected) return false;
  if (!existsFn(filePath)) return false;
  try {
    return hashFn(filePath) === expected;
  } catch {
    return false;
  }
}

// ── advisory lock (fail-CLOSED caller) ───────────────────────────────────────

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* SharedArrayBuffer unavailable — just proceed */
  }
}

// Atomic mkdir lock. Returns true if WE hold it, false on timeout. A lock older than staleMs is
// reclaimed (a killed writer must not wedge releases forever). The DIFFERENCE from feature-verify is
// entirely in the caller: recordRelease THROWS on false rather than writing anyway.
export function acquireLock(lockDir, { retries = 50, delayMs = 20, staleMs = 15000 } = {}) {
  for (let i = 0; i < retries; i++) {
    try {
      mkdirSync(lockDir);
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") return false;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      sleepSync(delayMs);
    }
  }
  return false;
}

export function releaseLock(lockDir) {
  try {
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

// ── read ─────────────────────────────────────────────────────────────────────

// Lenient read for callers that just want the current list (helpers finding a base entry). The
// verifier does its OWN strict parse so it can distinguish malformed (→ block) from empty.
export function readRecords(root = HARNESS_ROOT) {
  const target = releasePathFor(root);
  if (!existsSync(target)) return [];
  try {
    const parsed = JSON.parse(readFileSync(target, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// The most recent entry for an artifactHash — the merged-append helpers accumulate onto it, so the
// last matching entry is the authoritative record for that artifact.
export function latestRecordFor(list, artifactHash) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.artifactHash === artifactHash) return list[i];
  }
  return null;
}
