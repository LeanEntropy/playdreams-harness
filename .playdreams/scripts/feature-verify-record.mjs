// The ONE writer of .playdreams/var/state/feature-verify.json — the record the turn-end
// Stop gate (verify-feature-gate.mjs) reads to answer "is this feature actually verified?".
//
// Before this module, `writeSmokeRecord` / `writeCaptureRecord` were duplicated inline in the
// two web runners, each doing read-existing -> merge -> temp-write -> renameSync against the
// SAME temp path (`<target>.tmp`). Five callers now share this writer (Godot smoke/capture,
// web smoke/capture, Unity wrap-CLI), so the merge is made concurrency-safe:
//   - a UNIQUE temp name (pid + random) makes a temp-file collision impossible;
//   - an owner-token lock (sprite-studio-lock.mjs) serialises read->merge->rename across processes.
// A lock timeout is a WRITE FAILURE ({ok:false}), never an unlocked merge: the runner warns and goes
// on (it is never trapped), and the gate FAILS CLOSED on the section that was not written.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gameDirRel, readConfig, resolveProjectEngine } from "./game-dir.mjs";
import { gitHeadSha } from "./lib/git-head.mjs";
import { codeRevision } from "./lib/proof-freshness.mjs";
import { FEATURE_VERIFY, readJsonSafe, repoRoot, SCOPE_STATE } from "./paths.mjs";
import { sourceRevision } from "./source-fingerprint.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

// The sections the Stop gate checks. Anything else is a programming error (throws) —
// a silently-ignored section would read as "not verified" with no explanation.
// `playerDriven` and `artWired` are the FOOTAGE-DERIVED sections: written by player-driven.mjs
// and art-wired.mjs, and required only on a build whose scope-state records a validated
// reference intake (see verify-feature.mjs FOOTAGE_REQUIRED). Every other project is unaffected.
// `featureChecks` is written by feature-checks.mjs and required only when the active feature's
// contract lists required checks (verify-feature-checks.mjs featureChecksRequirement).
// The Stop gate records toolchain availability separately to preserve all runner evidence.
// `art` is Jen's recorded verdict on the UI (jen-verdict.mjs is its ONLY writer); the turn-end
// art gate (hooks/art-verdict-gate.mjs) owes it whenever Jen-class files changed.
export const SECTIONS = [
  "smoke",
  "tests",
  "capture",
  "playerDriven",
  "artWired",
  "controlsWitness",
  "art",
  "featureChecks",
  "toolchain",
];

// This module lives at <root>/.playdreams/scripts/ — two hops up is the repo root, which is
// where feature-verify.json lives (NOT the possible `config.gameDir` subdir the Godot runners
// point Godot at).
export const HARNESS_ROOT = repoRoot(import.meta.url);

export function verifyPathFor(root = HARNESS_ROOT) {
  return path.join(root, FEATURE_VERIFY);
}

// The lock is the store lock (sprite-studio-lock.mjs): a `wx`-created file holding an owner TOKEN,
// broken only after its expiry by exactly one breaker, released only by the acquire that created it.
// A lock-timeout is a WRITE FAILURE (never an unlocked merge): the caller warns, and the gate then
// reads the section as missing — which is correct. `.wlock` (not the old `.lock` directory) so a
// leftover directory lock from an earlier version can never wedge the writer.
export const LOCK_WAIT_MS = 5000;
export const lockPathFor = (root = HARNESS_ROOT) => `${verifyPathFor(root)}.wlock`;

// A source edit DURING a run makes the artifact describe a tree that no longer exists — a mismatch
// the caller must convert to "write no record", never a silent pass.
export class ProvenanceError extends Error {}

const fullSha256 = (p) => {
  try {
    return statSync(p).isFile() ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;
  } catch {
    return null;
  }
};

// Bind a runner's record to the EXACT engine-aware source revision the artifact was produced against
// (plan Task 1.7 / terra R1). Freshness is then REACHABLE on real runs: reference-stage-order's
// freshness predicate reads `provenance.revision` and compares it to the current tree, so a source
// edit after (or during) the run rolls the record stale. `engine`/`gameDir` default to the project's
// own (config), so a runner passes only `{ root }`. A supplied `before` guards a mid-run edit — a
// mismatch THROWS `ProvenanceError` and the caller writes nothing. A capture's `pngPath` is hashed so
// the frame is bound to its bytes. FAIL-OPEN on an unresolvable engine (no provenance added; a record
// writer must never trap a runner) — the reference gate then reads the absent revision as stale.
export function stampProvenance(
  record,
  {
    root = ".",
    engine,
    gameDir,
    pngPath = null,
    before = null,
    now = () => new Date(),
    env = process.env,
  } = {},
) {
  const eng = engine ?? resolveProjectEngine(root);
  const gd = gameDir ?? gameDirRel(readConfig(root));
  let after;
  let code;
  try {
    after = sourceRevision({ root, engine: eng, gameDir: gd });
    code = codeRevision({ root, engine: eng, gameDir: gd, trustCache: false });
  } catch {
    return record; // engine unresolvable -> no provenance (fail-open)
  }
  if (before && before.revision !== after.revision)
    throw new ProvenanceError(
      `the source changed during the run (${before.revision} -> ${after.revision}) — the artifact does not depict the recorded tree; write no record and re-run`,
    );
  const provenance = {
    revision: after.revision,
    // The game code alone (no docs): what the turn-end gate compares with the current tree.
    codeRevision: code.revision,
    files: after.files,
    manifest: after.manifest,
    engine: eng,
    capturedAt: now().toISOString(),
  };
  // The Codex session that ran the verification (when the runtime names it), beside the
  // revision: a lesson's `ev=verify:` proof binds to the session that verified (lib/lesson-proof.mjs).
  // The commit beside the source hash: `revision` catches an uncommitted edit, `head` names the
  // build for a human (handoff-note's lastVerified reads both to call a record stale).
  const head = gitHeadSha(root);
  if (head) provenance.head = head.slice(0, 12);
  const session = env.CODEX_THREAD_ID;
  if (session) provenance.session = session;
  if (pngPath) {
    const sha = fullSha256(pngPath);
    if (sha) provenance.pngSha256 = sha;
  }
  return { ...record, provenance };
}

// Bind a record to the feature it verifies, and to WHEN it ran. The gate compares both
// against the ledger (feature.id / feature.startedAt) so a record left over from a previous
// feature — or from before the latest reviewed->fixed code change — no longer reads as a pass.
// When `root` is supplied it ALSO stamps provenance (the runner path), so a runner authors the
// full { featureId, ranAt, provenance } shape in one call.
export function stampFreshness(
  record,
  { featureId = null, now = () => new Date(), root = null, engine, gameDir, pngPath = null } = {},
) {
  const stamped = { ...record, featureId: featureId ?? null, ranAt: now().toISOString() };
  return root == null ? stamped : stampProvenance(stamped, { root, engine, gameDir, pngPath, now });
}

// The active feature id from the gate ledger (null when there is none / the ledger is absent
// or corrupt — a record is then still tool-authored, just unbound).
export function readFeatureId(root = HARNESS_ROOT) {
  const s = readJsonSafe(path.join(root, SCOPE_STATE), null);
  return s?.feature?.id ?? null;
}

// A pass remembers when the same check failed before for this feature: that pair is what proves a
// lesson about it (lib/lesson-proof.mjs). A run that judged nothing is not a failure.
const NOT_JUDGED = /missing|unverifiable|not-verified|no[-_]tests|unparseable|skipped/;
function withFailure(record, prev) {
  if (record?.ok !== true || !prev || (prev.featureId ?? null) !== (record.featureId ?? null))
    return record;
  const at =
    prev.ok === false && !NOT_JUDGED.test(prev.status ?? "")
      ? (prev.ranAt ?? "earlier")
      : prev.failedBefore;
  return at ? { ...record, failedBefore: at } : record;
}

// Merge `record` into feature-verify.json under `section`, atomically.
// Returns { ok, path, locked, state } — `ok:false` + `error` when even the fail-open write
// failed (the caller warns; the gate then blocks for a missing record, which is correct).
export function writeVerifyRecord(
  section,
  record,
  { root = HARNESS_ROOT, warn = console.error, lockOpts = {} } = {},
) {
  if (!SECTIONS.includes(section))
    throw new TypeError(`writeVerifyRecord: unknown section "${section}" (${SECTIONS.join("|")})`);
  const target = verifyPathFor(root);
  let held = null;
  const log = (m) => warn(String(m).replace("[sprite-studio]", "[feature-verify]"));
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    held = acquireLock(lockPathFor(root), { waitMs: LOCK_WAIT_MS, log, ...lockOpts });
    let existing = readJsonSafe(target, {});
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) existing = {};
    const state = { ...existing, [section]: withFailure(record, existing[section]) };
    const tmp = `${target}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
    try {
      writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
      renameSync(tmp, target);
    } catch (e) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* nothing to clean */
      }
      throw e;
    }
    return { ok: true, path: target, locked: true, state };
  } catch (e) {
    return { ok: false, path: target, locked: held !== null, error: String(e?.message ?? e) };
  } finally {
    if (held) releaseLock(held, { log });
  }
}
