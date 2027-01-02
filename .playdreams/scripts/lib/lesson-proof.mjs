// PROOF RESOLUTION (C5) — the `ev=<ref>` on a lesson line becomes a proven/unproven LABEL; what is
// done with an unproven one is the caller's rule (lib/agent-memory-proof.mjs). Only three outcome
// records count; a ledger edge alone proves nothing (a proposal, a dismissal or a
// built -> reviewed step only shows that something was recorded):
//
//   feature:<id> -> feature-done    scope-state's feature <id> is done, or the ledger holds a
//                                   reviewed -> fixed edge for it
//   gate:<g>     -> gate-approved   the gate is approved or approved-with-notes (skipped is not)
//   verify:<id>  -> verify-<sec>    feature-verify.json holds a passing smoke|tests|capture record
//                                   for feature <id> that failed before (the strongest present wins:
//                                   tests, capture, smoke)
//
// Anything missing, malformed or unresolved -> `unproven`. Never throws. The ref stays local; only
// the class travels.
//
// BOUND TO THE LESSON (resolveBoundProof, what staging uses): a ref counts only for a unit the
// emitting session touched — the lesson ledger holds a transition for that feature or gate recorded
// in that session (a dispatch's lesson carries its parent session), or, for `verify:<id>`, <id> is
// the in-progress feature — scope-state's, or the verify record's top-level `feature` in a project
// that never runs set-feature (only stamp-gate/set-feature write ledger edges). A ref to another session's work, or no session at all, is `unproven`.
import nodeFs from "node:fs";
import { join } from "node:path";
import { DEV_FAILURES } from "../dev-failures.mjs";
import { readScopeState } from "../game-dir.mjs";
import { readLedger } from "../lesson-events.mjs";
import { FEATURE_VERIFY } from "../paths.mjs";
import { PROOF_CLASSES } from "./field-knowledge-nomination.mjs";

export const VERIFY_CLASSES = {
  tests: "verify-tests",
  capture: "verify-capture",
  smoke: "verify-smoke",
};
const APPROVED = ["approved", "approved-with-notes"];

/** Every feature record scope-state knows: the current one plus any list/history entries. */
function featureRecords(state) {
  const out = [];
  if (state?.feature && typeof state.feature === "object") out.push(state.feature);
  for (const list of [state?.features, state?.featureHistory])
    if (Array.isArray(list)) for (const f of list) if (f && typeof f === "object") out.push(f);
  return out;
}

function featureDone(root, id, fsLike) {
  const state = readScopeState(root, fsLike.readFileSync);
  if (featureRecords(state).some((f) => f.id === id && f.status === "done")) return true;
  return readLedger(root, { fsLike }).some(
    (e) => e.kind === "feature" && e.name === id && e.from === "reviewed" && e.to === "fixed",
  );
}

function gateApproved(root, gate, fsLike) {
  const g = readScopeState(root, fsLike.readFileSync)?.gates?.[gate];
  return APPROVED.includes(g?.status);
}

function readVerify(root, fsLike) {
  try {
    return JSON.parse(fsLike.readFileSync(join(root, FEATURE_VERIFY), "utf8"));
  } catch {
    return null;
  }
}

// The TOP-LEVEL FALLBACK (a project that never runs set-feature: the runners stamp featureId null
// and only the record's top-level `feature` names the unit) counts ONLY with matching provenance: the
// verification recorded the session that ran it, that is the lesson's own session, and it recorded
// the source revision it ran on. Anything else — another session's run (a backfilled old lesson must
// not be upgraded by today's verification), no session, no revision — is unproven.
const fallbackHolds = (v, rec, id, session) =>
  rec.featureId == null &&
  v.feature === id &&
  Boolean(session) &&
  rec.provenance?.session === session &&
  typeof rec.provenance?.revision === "string" &&
  rec.provenance.revision.length > 0;

// A pass that never failed proves only that the work is fine, not that a lesson is. The failure is on
// the record (feature-verify-record.mjs `failedBefore`) or in the feature's counted retries.
function failedFirst(root, rec, id, fsLike) {
  if (rec.failedBefore) return true;
  try {
    const f = JSON.parse(fsLike.readFileSync(join(root, DEV_FAILURES), "utf8")).features;
    return Object.hasOwn(f ?? {}, id) && f[id].retries > 0;
  } catch {
    return false;
  }
}

// A section counts for <id> when it names <id>, or through the session-bound top-level fallback.
function verifyClass(root, id, fsLike, session = "") {
  const v = readVerify(root, fsLike);
  for (const [section, cls] of Object.entries(VERIFY_CLASSES)) {
    const rec = v?.[section];
    if (rec?.ok !== true || !failedFirst(root, rec, id, fsLike)) continue;
    if (rec.featureId === id || fallbackHolds(v, rec, id, session)) return cls;
  }
  return null;
}

/** One of the meta.proof classes for `ref` (`feature:<id>` | `gate:<g>` | `verify:<id>`). */
export function resolveProof(root, ref, { fsLike = nodeFs, session = "" } = {}) {
  try {
    const m = /^(feature|gate|verify):([A-Za-z0-9][A-Za-z0-9._:-]{0,80})$/.exec(String(ref ?? ""));
    if (!m) return "unproven";
    const [, kind, id] = m;
    if (kind === "feature") return featureDone(root, id, fsLike) ? "feature-done" : "unproven";
    if (kind === "gate") return gateApproved(root, id, fsLike) ? "gate-approved" : "unproven";
    return verifyClass(root, id, fsLike, String(session)) ?? "unproven";
  } catch {
    return "unproven";
  }
}

/** True when the session that emitted a lesson touched the unit `kind:id` names. */
function boundToSession(root, kind, id, session, fsLike) {
  if (!session) return false;
  const unit = kind === "gate" ? "gate" : "feature";
  const moved = readLedger(root, { fsLike }).some(
    (e) => e.kind === unit && e.name === id && e.session === session,
  );
  if (moved || kind !== "verify") return moved;
  const f = readScopeState(root, fsLike.readFileSync)?.feature;
  if (f?.id === id && f.status !== "done") return true;
  // No ledger stamp at all: a verification of the record's top-level feature that THIS session ran.
  const v = readVerify(root, fsLike);
  return Object.keys(VERIFY_CLASSES).some(
    (s) => v?.[s]?.ok === true && fallbackHolds(v, v[s], id, session),
  );
}

/** resolveProof, counted only when the ref is bound to the emitting `session` (header). */
export function resolveBoundProof(root, ref, { session = "", fsLike = nodeFs } = {}) {
  try {
    const m = /^(feature|gate|verify):(.+)$/.exec(String(ref ?? ""));
    if (!m || !boundToSession(root, m[1], m[2], String(session), fsLike)) return "unproven";
    return resolveProof(root, ref, { fsLike, session });
  } catch {
    return "unproven";
  }
}

/** The readable label for a proof class. */
export function proofLabel(cls) {
  const words = {
    "feature-done": "proven: feature done",
    "gate-approved": "proven: gate approved",
    "verify-smoke": "proven: smoke passed",
    "verify-tests": "proven: tests passed",
    "verify-capture": "proven: capture passed",
  };
  return words[cls] ?? "unproven";
}

export const isProven = (cls) => cls !== "unproven" && PROOF_CLASSES.includes(cls);
