// The FAIL-CLOSED verifier the Android store-upload gate calls before it will push an artifact to a
// store track, plus the override-validity check it relies on. Every uncertainty blocks: missing
// ledger, malformed JSON, no matching record, stale, digest mismatch, or an ok-flag whose evidence
// artifact is absent / hash-wrong. Absence of evidence blocks the upload. (Contrast feature-verify's
// hook, which fails OPEN on a missing toolchain so a broken box never blocks a turn — the opposite of
// what a release needs.)
//
// This file owns IDENTITY (which record speaks for the bytes on disk right now) and delegates the
// question "is this record allowed to ship" to the ONE policy evaluator in release-policy.mjs. The
// 2026-08-03 review's finding #1 was that the requirement list lived here, inline, and had silently
// fallen behind the ledger: conformance, device perf, the placeholder gate and the package audit
// were written and never read. Requirements are now a table in one module that every export,
// promotion, upload, bundle and validation path resolves through.
//
// Threat model (honest scope): the corroboration below defeats ACCIDENTAL and CASUAL forgery — an
// ok-flag flipped by hand with no real screenshot behind it. It does NOT defeat a determined local
// operator who can fabricate a hash-matching artifact; that is out of scope by design.
import { existsSync, readFileSync } from "node:fs";
import { exceptionFor } from "./lib/release-exception-approval.mjs";
import { evaluateReleasePolicy, normalizeTrackClass } from "./release-policy.mjs";
import {
  fileHashMatches,
  HARNESS_ROOT,
  latestRecordFor,
  releasePathFor,
  sha256File,
  TRACKS,
} from "./release-verify-core.mjs";

// ── override validity ────────────────────────────────────────────────────────

// An override is trusted ONLY when it is scoped to exactly this artifact + version + store + track,
// carries explicit approval, and has not expired. Exact-track match is deliberate: an internal
// override never satisfies a promoted/future track. A production override additionally demands
// acknowledgedRisk. Policy limits the scope to Tier 1 and, with a recorded reason,
// unverifiable export smoke or feature verification.
export function overrideValid(override, { record, store, track, now = () => new Date() }) {
  if (!override || typeof override !== "object") return false;
  if (override.artifactHash !== record.artifactHash) return false;
  if (override.versionCode !== record.versionCode) return false;
  if (override.store !== store) return false;
  if (override.track !== track) return false;
  if (!override.approvedBy) return false;
  const exp = Date.parse(override.expiresAt);
  if (!Number.isFinite(exp) || now().getTime() > exp) return false;
  if (track === "production" && override.acknowledgedRisk !== true) return false;
  // UNITY INTERIM (owner decision, B17): a Unity AAB is graded by Unity-native Tier 0/0.5 checks, but
  // has no Unity-proven Tier 1 launch smoke yet, so its override is confined to the INTERNAL track —
  // rejected on every other track, acknowledgedRisk or not. Tier 0 itself is never substitutable.
  if (record.engine === "unity" && track !== "internal") return false;
  return true;
}

// Why an override the record carries was not honoured, when the reason is the Unity interim rule —
// appended to the block reason so the operator is not left hunting for a missing launch smoke.
function unityOverrideNote(record, track) {
  if (record?.engine !== "unity" || !record.override || track === "internal") return "";
  return ` | Unity interim rule: an approvedBy override is honoured on the internal track only — "${track}" needs a real Tier 1 launch smoke`;
}

// ── verifier (the FAIL-CLOSED gate the store boundary calls) ─────────────────

export function verifyForUpload({
  artifactPath,
  store,
  track,
  root = HARNESS_ROOT,
  now = () => new Date(),
  maxAgeMs = null,
  hashFn = sha256File,
  manifestDigestFn = null,
  existsFn = existsSync,
  stage = "upload",
  contract = undefined,
} = {}) {
  const block = (reason, record = null) => ({ ok: false, reason, record });
  if (!artifactPath) return block("no artifactPath given");
  if (!TRACKS.includes(track)) return block(`unknown track "${track}"`);

  const statePath = releasePathFor(root);
  if (!existsFn(statePath)) return block("no release-verify ledger — nothing recorded");

  let list;
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    if (!Array.isArray(parsed)) return block("release-verify ledger is not an array (malformed)");
    list = parsed;
  } catch {
    return block("release-verify ledger is malformed JSON");
  }

  // Re-derive identity AT CHECK TIME from the artifact on disk right now.
  if (!existsFn(artifactPath)) return block(`artifact file missing at ${artifactPath}`);
  let artifactHash;
  try {
    artifactHash = hashFn(artifactPath);
  } catch (e) {
    return block(`could not hash artifact: ${String(e?.message ?? e)}`);
  }
  let record = latestRecordFor(list, artifactHash);
  if (!record) return block(`no ledger record matches artifact hash ${artifactHash}`);

  // Staleness (when a max age is supplied).
  if (maxAgeMs != null) {
    const age = now().getTime() - Date.parse(record.ts);
    if (!Number.isFinite(age) || age > maxAgeMs) return block("record is stale", record);
  }

  // Re-derive the manifest digest where feasible — a mismatch means artifact and record diverge.
  if (manifestDigestFn) {
    let derived = null;
    try {
      derived = manifestDigestFn(artifactPath);
    } catch {
      derived = null;
    }
    if (!derived || derived !== record.manifestDigest)
      return block("manifest digest mismatch (record does not correspond to artifact)", record);
  }

  // ONE evaluator decides every requirement. Corroboration (evidence present AND hash-matched) is
  // injected so the policy module stays pure; the override is validated here, where the store/track
  // it is scoped to is known. Policy decides which outcomes can be overridden.
  const corr = { existsFn, hashFn };
  const judge = () =>
    evaluateReleasePolicy({
      record,
      track,
      trackClass: normalizeTrackClass(track),
      stage,
      contract,
      root,
      corroborate: (p, h) => fileHashMatches(p, h, corr),
      overrideOk: overrideValid(record.override, { record, store, track, now }),
    });
  let policy = judge();
  const exception = policy.ok ? null : exceptionFor({ root, record, store, track, policy, now });
  if (exception?.override) {
    record = { ...record, override: exception.override };
    policy = judge();
  }
  // `tier3Source` is surfaced on the RESULT (not just buried in the policy object) because the
  // question "which witness satisfied Tier 3 — a person or a device farm?" is exactly what a later
  // reader of an upload decision needs, and the whole point of the two-slot design is that the answer
  // is knowable rather than laundered.
  if (!policy.ok)
    return {
      ok: false,
      reason: `${policy.reason}${unityOverrideNote(record, track)}${exception?.ask ? ` | ${exception.ask}` : ""}`,
      record,
      exception: exception?.ask,
      policy,
      tier3Source: policy.tier3Source,
    };
  return {
    ok: true,
    reason: `verified for ${track} — ${policy.reason}`,
    record,
    policy,
    tier3Source: policy.tier3Source,
  };
}
