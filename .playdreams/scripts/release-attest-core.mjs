// release-attest-core — WHAT a release attestation is: the artifact binding, the three recorders
// (Tier 3 human-device, Tier 3 test-lab, Layer D), the status read, and the remedy table. The CLI
// surface around it is release-attest.mjs, which re-exports this whole module so callers keep ONE
// import site (same split, and the same reason, as release-verify-core / -writer / -record).
//
// WHY IT EXISTS. These three records gate every closed/open/production store upload and the gate is
// fail-closed, yet the only documented way to write one was to call an internal ES-module function by
// hand — `release-policy.mjs` literally said "record it: release-verify-record.mjs recordHumanAck(...)".
// A mandatory gate whose remedy nobody can execute is not a gate, it is a wall; and a hand-written
// `node -e` guessing at the record shape is exactly how an unverified claim gets written as verified.
//
// WHAT IT DELIBERATELY REFUSES TO MAKE EASY. These records assert that a PERSON or a FARM saw a
// signed artifact run on real hardware. A tool that makes recording an unverified claim convenient is
// worse than no tool, so every fact that CAN be derived is derived, and the rest is refused rather
// than defaulted:
//   * the artifact hash is COMPUTED from `--artifact` on disk. There is no `--artifact-hash` flag, so
//     an attestation cannot be aimed at a build this machine does not have;
//   * the artifact must ALREADY be in the ledger. Tier 3 witnesses a build this project exported and
//     gated — a hash matching no record is the wrong file, not a new record;
//   * the screenshot hash is COMPUTED from `--screenshot`. A pass with no corroborable evidence is
//     refused here rather than written and blocked later;
//   * Layer D's `referenceTraceSha` is READ from the frozen contract. An approval that names its own
//     trace digest approves nothing;
//   * nothing is inferred: `--who`, `--verdict`, `--device-type` are typed by the operator or the
//     command refuses, naming the legal set.
// Every validation the recorders enforce is kept, and several are TIGHTENED here: the writer accepts a
// human ack with no screenshot, the fail-closed gate does not, so this refuses it at the point where
// the operator can still fix it.
import { existsSync } from "node:fs";
import path from "node:path";
import { readContract } from "./release-contract.mjs";
import { BASE_DEVICE_PLATFORM, matrixCoversBaseDevice, readBaseDevice } from "./release-policy.mjs";
import {
  HARNESS_ROOT,
  latestRecordFor,
  readRecords,
  recordHumanAck,
  recordLayerDVerdict,
  recordTestLabAck,
  sha256File,
  verifyForUpload,
} from "./release-verify-record.mjs";

export const VERDICTS = ["approved", "rejected"];
export const DEVICE_TYPES = ["physical", "virtual"];
const SELF = "node .playdreams/scripts/release-attest.mjs";

// Every requirement the gate can BLOCK on resolves to a command an operator can actually run. The
// self-test asserts this map covers every id in REQUIREMENTS (plus the synthetic `frozenContract`),
// that each named script exists on disk — the check that was missing when a gate shipped with no
// tool — and that every flag a script's OWN "re-run as:" line declares mandatory appears here. That
// last assertion exists because `--project` became mandatory on the two gates below while these
// strings still omitted it, so following the printed remedy exited 2 and recorded nothing
// (2026-08-17 external review, finding #5): "the script exists" was never the same claim as "this
// command runs".
export const REMEDIES = {
  jsPackageAudit: "node .playdreams/scripts/mobile-release.mjs release --id <id>",
  jsOwnerUpload:
    "the owner uploads it in the Play Console. The folder for it: node .playdreams/scripts/store-deploy.mjs bundle --store play --release new --artifact <aab>",
  manifestGate:
    "node .playdreams/scripts/verify-manifest.mjs <aab> --project <dir containing project.godot>",
  packageAudit:
    "node .playdreams/scripts/audit-package.mjs <aab> --project <dir containing project.godot>",
  placeholderGate: "node .playdreams/scripts/placeholder-verify.mjs <aab> --track <track>",
  launchSmoke: "node .playdreams/scripts/local-launch-smoke.mjs --artifact <aab>",
  secretsInApp:
    "take it out of the game and build again. To upload it anyway, the user types: ! node .playdreams/scripts/secret-in-build.mjs record-unverified --platform <platform> --step upload --file <file> --name <name> --reason <why>",
  exportSmoke:
    "node .playdreams/scripts/export-smoke.mjs   (only the platform of this build counts; one you already built or released needs none)",
  humanAck: `${SELF} human-device --artifact <aab> --who <name> --screenshot <png>   (or: test-lab --run-ref <matrix> --device <model> --device-type physical --logcat <ref>)`,
  deviceSignal: `${SELF} human-device --artifact <aab> --who <name> --screenshot <png>`,
  conformanceGate:
    "node .playdreams/scripts/conformance-run.mjs --reference <trace.json> --artifact <aab> --serial <s>",
  devicePerf: "node .playdreams/scripts/local-launch-smoke.mjs --artifact <aab> --perf",
  layerDVerdict: `${SELF} layer-d --artifact <aab> --verdict approved --who <name>`,
  featureVerify:
    "node .playdreams/scripts/export-android.mjs --release   (fix what `node .playdreams/scripts/build-verify.mjs check` reports first)",
  frozenContract:
    "node .playdreams/scripts/release-contract.mjs freeze --trace <trace.json> --by <who>",
};

const refuse = (msg) => {
  throw new Error(msg);
};
const nonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;

// ── artifact binding ─────────────────────────────────────────────────────────
// The whole point of the CLI: an attestation is bound to ONE build, and the operator never types the
// binding. Two refusals live here and both are the "wrong build" case — a file that is not on this
// machine, and a file whose bytes match no record this project ever gated.
export function resolveArtifact(
  artifactPath,
  { root = HARNESS_ROOT, existsFn = existsSync, hashFn = sha256File } = {},
) {
  if (!nonEmptyStr(artifactPath))
    refuse(
      "--artifact <path> is required — an attestation names the exact build it covers, and the hash is read from that file (there is no --artifact-hash)",
    );
  const abs = path.resolve(artifactPath);
  if (!existsFn(abs))
    refuse(
      `--artifact: no file at ${abs} — point it at the exact .aab/.apk you installed and tested; the attestation is bound to those bytes`,
    );
  const hash = hashFn(abs);
  const record = latestRecordFor(readRecords(root), hash);
  if (!record)
    refuse(
      `no ledger record matches ${abs}\n  (${hash})\n  Tier 3 witnesses a build this project exported and gated, so a hash matching nothing is the WRONG FILE, not a new record. ` +
        "Export it here (node .playdreams/scripts/export-android.mjs --release, which records Tier 0/0.5), or point --artifact at the artifact you actually shipped to the device. Nothing was written.",
    );
  return { abs, hash, record };
}

// What build does this record cover? Printed on every write, so the operator sees which build they
// just attested rather than trusting they passed the right path.
export function identityOf(record) {
  const pkg = record?.packageName ?? "(package unrecorded)";
  const vc = record?.versionCode ?? "?";
  const kind = record?.artifactKind ?? "artifact";
  return `${pkg} versionCode ${vc} (${kind}${record?.artifactPath ? `, exported to ${record.artifactPath}` : ""})`;
}

function evidence(p, flagName, { existsFn = existsSync, hashFn = sha256File } = {}) {
  if (!nonEmptyStr(p))
    refuse(
      `--${flagName} <path> is required for a passing attestation — the screenshot is the one part of the claim the release gate can corroborate on disk, and it blocks without it anyway`,
    );
  const abs = path.resolve(p);
  if (!existsFn(abs)) refuse(`--${flagName}: no file at ${abs}`);
  return { path: abs, hash: hashFn(abs) };
}

// ── the three attestations ───────────────────────────────────────────────────

export function attestHumanDevice({ artifact, who, screenshot, ok = true }, opts = {}) {
  const { abs, hash, record } = resolveArtifact(artifact, opts);
  // Required in BOTH directions: an unattributable record is useless as evidence and useless as a
  // bug report. The writer only enforces it for test-lab; the gate enforces it for both.
  if (!nonEmptyStr(who))
    refuse(
      "--who <name> is required — a Tier 3 record is attributable to the person who witnessed it",
    );
  const shot = ok ? evidence(screenshot, "screenshot", opts) : null;
  const res = recordHumanAck(
    {
      artifactHash: hash,
      ok,
      who,
      screenshotHash: shot?.hash,
      screenshotPath: shot?.path,
      now: opts.now,
    },
    opts,
  );
  return { res, abs, hash, record, shot, ok };
}

export function attestTestLab(
  { artifact, who, runRef, devices = [], deviceType, logcatRef, screenshot, ok = true },
  opts = {},
) {
  const { abs, hash, record } = resolveArtifact(artifact, opts);
  if (!nonEmptyStr(who))
    refuse("--who <name> is required — a Tier 3 record is attributable to whoever ran the matrix");
  if (!nonEmptyStr(runRef))
    refuse(
      "--run-ref <matrix-id|results-uri> is required — a farm claim must name the run it came from, in either direction; an unresolvable claim is untraceable",
    );
  if (ok && !devices.length)
    refuse(
      "--device <model> is required (repeatable) — list the physical models the matrix actually ran on, e.g. --device redfin-30 --device a51-31; a farm claim naming no hardware names nothing",
    );
  if (ok && !DEVICE_TYPES.includes(deviceType))
    refuse(
      `--device-type: invalid value ${JSON.stringify(deviceType ?? null)} — expected one of: ${DEVICE_TYPES.join(", ")}. ` +
        "Declare it, never assume it: both are recordable, only a physical matrix satisfies Tier 3, and an emulator run is written honestly and simply does not ship",
    );
  if (ok && !nonEmptyStr(logcatRef))
    refuse(
      "--logcat <path|uri> is required — the retained device log is the record that the run happened at all, and a farm claim without one cannot be audited later",
    );
  const shot = ok ? evidence(screenshot, "screenshot", opts) : null;
  // recordTestLabAck re-validates all of the above and throws on its own; these refusals exist so the
  // operator gets the FLAG name and the fix rather than a function-argument error.
  const res = recordTestLabAck(
    {
      artifactHash: hash,
      ok,
      who,
      runRef,
      devices: devices.length ? devices : undefined,
      deviceType: deviceType || undefined,
      logcatRef: logcatRef || undefined,
      screenshotHash: shot?.hash,
      screenshotPath: shot?.path,
      now: opts.now,
    },
    opts,
  );
  // The base-device comparison blocks a production upload later. Saying it HERE turns a rejected
  // upload into a matrix the operator can still fix, and it is a warning (never a refusal) because
  // which track this claim has to satisfy is release-policy's answer, not this command's.
  const base = readBaseDevice(BASE_DEVICE_PLATFORM, opts.root ?? HARNESS_ROOT);
  const warnings =
    ok && base && !matrixCoversBaseDevice(devices, base)
      ? [
          `the matrix [${devices.slice(0, 5).join(", ")}] does not include the declared base target device "${base.label ?? base.model}" (${base.model}) — recorded, but this BLOCKS a production upload and warns on closed/open`,
        ]
      : [];
  return { res, abs, hash, record, shot, ok, warnings };
}

export function attestLayerD({ artifact, verdict, who, companionPage, notes }, opts = {}) {
  const { abs, hash, record } = resolveArtifact(artifact, opts);
  if (!VERDICTS.includes(verdict))
    refuse(
      `--verdict: invalid value ${JSON.stringify(verdict ?? null)} — expected one of: ${VERDICTS.join(", ")} (typed explicitly; a Layer-D verdict is never defaulted)`,
    );
  if (!nonEmptyStr(who))
    refuse(
      "--who <name> is required — a Layer-D verdict is a person's judgement and must name them",
    );
  const contract = readContract(opts.root ?? HARNESS_ROOT);
  // An APPROVAL must name the approved trace, and it reads that digest from the frozen contract —
  // never from a flag. A rejection does not need one: it can never mint a pass, and requiring a freeze
  // before an operator can record "this build does not play like the reference" is friction that buys
  // nothing. It still carries the digest when a contract exists.
  if (verdict === "approved" && !contract)
    refuse(
      "no frozen release contract — Layer D approves a build against the APPROVED reference trace, and an approval that names no trace approves nothing. " +
        `Freeze it first: ${REMEDIES.frozenContract}`,
    );
  const res = recordLayerDVerdict(
    {
      artifactHash: hash,
      verdict,
      who,
      referenceTraceSha: contract?.referenceTraceSha,
      companionPage,
      notes,
      now: opts.now,
    },
    opts,
  );
  return { res, abs, hash, record, contract };
}

// ── status ───────────────────────────────────────────────────────────────────
// What does the gate still want for THIS artifact, and which command produces it.
export function statusFor({ artifact, track = "production", store = "play" }, opts = {}) {
  const { abs, hash, record } = resolveArtifact(artifact, opts);
  const verdict = verifyForUpload({
    artifactPath: abs,
    store,
    track,
    root: opts.root ?? HARNESS_ROOT,
  });
  return { abs, hash, record, track, store, verdict };
}
