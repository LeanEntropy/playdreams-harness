// release-policy.mjs — THE ONE release-policy evaluator. Every export, promotion, upload, bundle
// and validation path resolves through this module; nothing decides "is this artifact allowed to
// ship" anywhere else.
//
// WHY IT EXISTS. The 2026-08-03 adversarial review's finding #1: `verifyForUpload()` checked the
// Tier-0 manifest gate, the Tier-1 launch smoke, the Tier-3 human acknowledgement and a device
// signal — and never looked at `conformanceGate`, `devicePerf`, `placeholderGate` or
// `packageAudit`. Those four were written into the ledger and read by nobody, so a production
// upload could pass with no I4 execution at all. A field that no consumer requires is not a gate;
// it is an archival note. The fix is structural: ONE requirement table, evaluated in one place, and
// every consumer calls it.
//
// The requirement set is scoped by STAGE and by TRACK CLASS, because the honest answer differs:
//   export   the artifact is coming into existence. Conformance and device perf are measured ON the
//            packaged artifact AFTER it exists, so requiring them here would be circular. Export
//            requires exactly what can be true at export time.
//   upload | promote | bundle | validate   the artifact is being shipped. Everything applies.
// Track class scopes strictness the same way the rest of the harness does: a gate that blocks
// internal playtesting gets disabled, so the full I4 set is required for `production`.
import path from "node:path";
import { uploadStop } from "./lib/build-secrets.mjs";
import { EXPORT_SMOKE, featureBuildFor, featureVerifyVerdict } from "./lib/build-verify-store.mjs";
import { builtBefore, platformOfFile } from "./lib/built-before.mjs";
import { isJsGameRecord, JS_UPLOAD_REFUSAL } from "./lib/js-upload-rule.mjs";
import { ALLOWED, allowedPack } from "./lib/newer-pack.mjs";
import { exceptionCovers, exceptionId, oldExceptionNote } from "./lib/release-exception.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { notBuildableHere, smokeOfTarget } from "./lib/smoke-target.mjs";
import { openOverrides, overrideLabel, overrideSubject } from "./lib/verify-override.mjs";
import { FEATURE_VERIFY, readJsonSafe, repoRoot, resolveRead, SCOPE_STATE } from "./paths.mjs";
import { contractMismatches, readContract as readFrozenContract } from "./release-contract.mjs";
import { GATE_RECORD_SCHEMA } from "./release-verify-core.mjs";

export const STAGES = ["export", "upload", "promote", "bundle", "validate"];
export const SHIP_STAGES = ["upload", "promote", "bundle", "validate"];
export const TRACK_CLASSES = ["internal", "closed", "open", "production"];
const NON_INTERNAL = ["closed", "open", "production"];
const PRODUCTION = ["production"];

// Unknown / custom track names map to `closed`, never to internal — the same rule
// placeholder-verify and store-deploy already apply, restated here so this module stays
// dependency-light (it must be importable from the gate without dragging in the fastlane surface).
export function normalizeTrackClass(track) {
  const t = String(track ?? "").toLowerCase();
  if (t === "internal") return "internal";
  if (t === "production" || t === "prod" || t === "release") return "production";
  if (t === "beta" || t === "open") return "open";
  if (t === "alpha" || t === "closed") return "closed";
  return "closed";
}

// Strictness order for "was this evidence produced under a policy at least as strict as the target
// track?". A placeholder verdict evaluated for `internal` (warn policy) can never satisfy a
// production upload, however green it looks.
const STRICTNESS = { internal: 0, closed: 1, open: 1, production: 2 };
const atLeastAsStrict = (evaluated, target) =>
  (STRICTNESS[normalizeTrackClass(evaluated)] ?? -1) >= (STRICTNESS[target] ?? 0);

const ok = () => ({ ok: true });
const no = (reason, hint) => ({ ok: false, reason, ...(hint ? { hint } : {}) });
const unavailable = (reason) => ({
  ok: false,
  status: "unverifiable",
  reason: `unverifiable — ${reason}. The user can approve a release override that names this check, with a recorded reason: the refused upload shows the line to type.`,
});

// ── Tier 3: two evidence SOURCES, two SEPARATE ledger slots ──────────────────
// Tier 3 asks one question — "did the packaged, signed artifact launch and render on real hardware,
// witnessed?" — and there are two honest witnesses: a person, or a device farm (Firebase Test Lab et
// al.) running real physical hardware with screenshots + logcat retained. Before this, only the human
// slot existed, so a farm-verified build could not reach `closed` at all and the practical workaround
// was to file the farm screenshot INTO the human slot. That launders provenance: the ledger then
// claims a human check that never happened and no later reader can tell.
//
// The fix is SEPARATE SLOTS, not a `source` discriminator on one slot. Two slots make laundering
// structurally impossible rather than merely discouraged: there is no field to lie in, and a record
// filed in the wrong slot is REJECTED OUTRIGHT (below) instead of silently accepted.
export const TIER3_SOURCES = ["human-device", "test-lab"];
export const TIER3_SLOTS = {
  "human-device": "humanVerifiedOnDevice",
  "test-lab": "testLabVerifiedOnDevice",
};

// WHICH sources satisfy Tier 3, per track class — DATA, so tightening it is a one-line edit and a
// test can assert the policy directly. Both sources are accepted wherever Tier 3 applies. Note what
// this does and does not change: `production` separately requires `layerDVerdict` (a HUMAN
// build-vs-reference approval with who+ts), so production never loses its human. `closed`/`open` do
// not, so a farm-only path there is genuinely machine-witnessed only — that is the deliberate,
// authorised widening, and narrowing it again means deleting "test-lab" from those two lines.
export const TIER3_ACCEPTED_SOURCES = {
  internal: [],
  closed: ["human-device", "test-lab"],
  open: ["human-device", "test-lab"],
  production: ["human-device", "test-lab"],
};

const nonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;

// What a FARM claim must carry, and why each piece is here rather than in a comment.
//
// Split the claim honestly. Exactly ONE part of it is checkable on this machine: the screenshot file,
// which must exist and hash to the recorded value (`corroborate`, below, and it applies to both
// sources alike). Everything else — that a matrix ran, on which hardware, and that a log was kept —
// happened inside a device farm no local process can reach, and can only ever be ASSERTED.
//
// So the unverifiable parts are made MANDATORY AND EXPLICIT instead of optional and silent. The gate
// cannot confirm the run, so it refuses a claim that is not complete, specific and attributable: a
// bare `runRef` string nobody can resolve, with no device list and no log, is precisely the
// unfalsifiable evidence the two-slot design exists to prevent — it was accepted before this, which is
// the 2026-08-13 review's finding #1. Each gap is reported BY NAME, so a blocked operator is told
// which piece of the claim is missing rather than that "Tier 3 failed".
function testLabClaimGaps(r) {
  const gaps = [];
  if (!nonEmptyStr(r.runRef))
    gaps.push("no runRef — a farm claim must name its run/matrix to be traceable");
  if (!Array.isArray(r.devices) || !r.devices.length || !r.devices.every(nonEmptyStr))
    gaps.push(
      "no devices — a farm claim must list the physical models the matrix actually ran on, or it names no hardware at all",
    );
  // Declared, never assumed. Test Lab's own guidance recommends VIRTUAL devices to minimise cost, and
  // an emulator is the exact false-pass class Tier 1 exists to reject (a software-GL context wins boot
  // races real devices lose). A virtual matrix stays RECORDABLE — it is real data — it just is not
  // Tier 3 evidence, and silence about which it was must not read as "physical".
  if (r.deviceType !== "physical")
    gaps.push(
      `deviceType is "${r.deviceType ?? "(undeclared)"}" — only a PHYSICAL matrix satisfies Tier 3; a virtual/emulator run is not real-hardware evidence`,
    );
  if (!nonEmptyStr(r.logcatRef))
    gaps.push(
      "no logcatRef — the retained device log is the record that the run happened at all, and a farm claim without one cannot be audited later",
    );
  return gaps;
}

// ── the declared base target device ──────────────────────────────────────────
// A farm claim must list the physical models its matrix ran on. That made the claim specific about
// NOTHING: the list was checked for shape and compared against no declared target, because the
// harness never asked which device the game is built for. A matrix can be complete, physical and
// traceable and still have skipped the only phone that matters. `scope-state.baseDevice.<platform>`
// (asked at intake beside `targets`) is the other half of that comparison.
//
// WHAT THIS DOES NOT DO. It never admits a claim on LESS evidence: every existing requirement still
// applies unchanged and this is a check ADDED on top. A declared base device also does not make an
// operator attestation true — the run remains not locally verifiable. It makes a MISMATCH
// DETECTABLE, which is the difference between an unfalsifiable claim and a falsifiable one.
export const BASE_DEVICE_PLATFORM = "android";

// Strictness as DATA, per track class:
//   production  BLOCK. The store boundary. A declared base device is the project's own statement of
//               the hardware it must run on, so farm evidence that skipped it is evidence about
//               other phones. Blocking here is the entire reason the question is asked.
//   closed/open WARN. Playtest tracks, where a partial matrix is ordinary — farm inventory rotates
//               and a model can simply be unavailable that day. A block here would push operators to
//               DELETE the declaration rather than fix the matrix, losing the signal altogether.
//   internal    off, like the rest of Tier 3.
// And in every class alike: when NO base device is declared the comparison is skipped and reported,
// never failed. That is the backward-compatibility path and it is structural rather than promised —
// the strictness rides on a field a ledger written before this existed cannot carry, so no project
// that predates it changes verdict.
export const BASE_DEVICE_POLICY = {
  internal: "off",
  closed: "warn",
  open: "warn",
  production: "block",
};

// Farm matrices name devices in vendor codes with the OS level appended — Firebase Test Lab writes
// "redfin-30" (`<model>-<apiLevel>`); other farms write the marketing name. So both sides are
// normalised (case, punctuation, spacing dropped) and an entry matches on its WHOLE form or on its
// leading token, which is precisely what "<model>-<api>" means. Deliberately NOT substring matching:
// "a51" inside "a515" is a different phone, and this decides a production block.
const normDevice = (v) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
const deviceForms = (entry) => {
  const s = String(entry ?? "");
  const head = s.split(/[-_\s/,]+/)[0] ?? "";
  return [normDevice(s), normDevice(head)].filter(Boolean);
};

export function matrixCoversBaseDevice(devices, baseDevice) {
  const want = new Set(
    [normDevice(baseDevice?.model), normDevice(baseDevice?.label)].filter(Boolean),
  );
  if (!want.size) return false;
  return (Array.isArray(devices) ? devices : []).some((e) =>
    deviceForms(e).some((f) => want.has(f)),
  );
}

const POLICY_ROOT = repoRoot(import.meta.url);
// Without a root the evaluator reads no project at all. Every caller that decides a release gives one; a
// test that forgets it must not be judged by the targets and builds of the project it runs in.
const NO_PROJECT = path.join(POLICY_ROOT, ".playdreams/no-project");

// Read the declared base device straight from the gate ledger. Deliberately fs-light (a JSON read
// through paths.mjs, already a transitive dependency) rather than an import of scope-state.mjs, so
// this module stays importable from the gate without dragging in more surface.
export function readBaseDevice(platform = BASE_DEVICE_PLATFORM, root = POLICY_ROOT) {
  const state = readJsonSafe(resolveRead(path.join(root, SCOPE_STATE)), null);
  const d = state?.baseDevice?.[platform];
  return d && typeof d.model === "string" && d.model.trim() ? d : null;
}

// The one line a reader needs to not mistake a farm verdict for a local proof.
function attestationNote(r) {
  const n = Array.isArray(r?.devices) ? r.devices.length : 0;
  return (
    ` — OPERATOR-ATTESTED: farm run "${r?.runRef}" on ${n} physical device(s) [${(r?.devices ?? []).slice(0, 5).join(", ")}], logcat "${r?.logcatRef}".` +
    " Only the screenshot was corroborated on disk; the run itself is not locally verifiable."
  );
}

// Is one slot's record self-consistent and corroborated? `expectSource` is the source the SLOT is for;
// a record whose own `source` names a different one is the laundering attempt and is rejected by name.
// A legacy `humanVerifiedOnDevice` with no `source` at all reads as "human-device", so ledgers written
// before this existed keep validating unchanged.
function tier3SlotVerdict(slotRecord, expectSource, corroborate) {
  if (!slotRecord) return { ok: false, reason: "absent" };
  const declared = slotRecord.source ?? (expectSource === "human-device" ? "human-device" : null);
  if (declared !== expectSource)
    return {
      ok: false,
      mislabelled: true,
      reason: `record in the ${TIER3_SLOTS[expectSource]} slot declares source "${slotRecord.source ?? "(none)"}" — wrong-slot evidence is rejected, not re-filed`,
    };
  if (slotRecord.ok !== true) return { ok: false, reason: "recorded, but not ok" };
  if (!slotRecord.who) return { ok: false, reason: "not attributable (who required)" };
  if (!slotRecord.ts) return { ok: false, reason: "no timestamp" };
  // Enforced HERE, not only in the writer: the ledger is a file, and the fail-closed store boundary is
  // the last place that can refuse a hand-shaped record the writer never saw.
  if (expectSource === "test-lab") {
    const gaps = testLabClaimGaps(slotRecord);
    if (gaps.length) return { ok: false, reason: gaps.join("; ") };
  }
  if (!corroborate(slotRecord.screenshotPath, slotRecord.screenshotHash))
    return { ok: false, reason: "screenshot evidence is absent or hash-wrong" };
  return { ok: true };
}

// Resolve Tier 3 over both slots. Human-device WINS when both are present and valid (the stronger
// witness names the verdict). Any mislabelled slot fails the whole tier — a wrong-slot record is a
// provenance error, and falling through to the other slot would reward it.
export function tier3SourceFor(
  record,
  { trackClass = "production", corroborate = () => false, baseDevice = null } = {},
) {
  const accepted = TIER3_ACCEPTED_SOURCES[trackClass] ?? [];
  if (!accepted.length)
    return { ok: true, source: null, warnings: [], reason: "Tier 3 not required" };
  const verdicts = {};
  for (const source of TIER3_SOURCES)
    verdicts[source] = tier3SlotVerdict(record?.[TIER3_SLOTS[source]], source, corroborate);
  const mislabelled = TIER3_SOURCES.find((s) => verdicts[s].mislabelled);
  if (mislabelled)
    return { ok: false, source: null, verdicts, reason: verdicts[mislabelled].reason };
  const satisfied = TIER3_SOURCES.filter((s) => accepted.includes(s) && verdicts[s].ok);
  if (satisfied.length) {
    const source = satisfied.includes("human-device") ? "human-device" : satisfied[0];
    // A farm verdict carries its attestation note wherever the verdict travels. `attestation` is the
    // suffix consumers append to their own summary line, so the "attested, not verified" distinction
    // survives into the upload decision instead of being flattened to the word "satisfied".
    const attestation =
      source === "test-lab" ? attestationNote(record?.[TIER3_SLOTS["test-lab"]]) : null;
    // The base-device comparison applies to the FARM source only, and only when the farm verdict is
    // the one satisfying the tier. The human slot declares no hardware at all, so there is nothing
    // there to compare — and when a human witnessed the launch, that is the stronger evidence
    // regardless of which models some matrix happened to cover.
    const { warnings, block } =
      source === "test-lab"
        ? baseDeviceCheck(record?.[TIER3_SLOTS["test-lab"]], baseDevice, trackClass)
        : { warnings: [], block: null };
    if (block) return { ok: false, source: null, verdicts, warnings, reason: block };
    return {
      ok: true,
      source,
      attestation,
      verdicts,
      warnings,
      reason: `Tier 3 satisfied (${source})${attestation ?? ""}${warnings.map((w) => ` — WARNING: ${w}`).join("")}`,
    };
  }
  const detail = accepted.map((s) => `${s}: ${verdicts[s].reason}`).join("; ");
  return { ok: false, source: null, verdicts, warnings: [], reason: detail };
}

// Does the farm matrix cover the declared base target device? Returns the warnings to carry and, for
// a `block` track class, the refusal reason. Three distinct answers, kept distinct:
//   nothing declared  → reported, never failed (the legacy / never-asked path);
//   declared + covered → silent;
//   declared + absent  → block on production, warn on closed/open.
function baseDeviceCheck(claim, baseDevice, trackClass) {
  const policy = BASE_DEVICE_POLICY[trackClass] ?? "off";
  if (policy === "off") return { warnings: [], block: null };
  const listed = Array.isArray(claim?.devices) ? claim.devices : [];
  if (!baseDevice)
    return {
      warnings: [
        `no base target device is declared for this project, so the farm matrix [${listed.slice(0, 5).join(", ")}] was compared against nothing — declare one (scope-state \`baseDevice.${BASE_DEVICE_PLATFORM}\`) and the mismatch becomes detectable`,
      ],
      block: null,
    };
  if (matrixCoversBaseDevice(listed, baseDevice)) return { warnings: [], block: null };
  const detail =
    `the farm matrix [${listed.slice(0, 5).join(", ")}] does not include the declared base target device ` +
    `"${baseDevice.label ?? baseDevice.model}" (${baseDevice.model}) — the run happened, on other hardware`;
  return policy === "block" ? { warnings: [], block: detail } : { warnings: [detail], block: null };
}

// ── how much of a gate verdict came FROM THE PROJECT ─────────────────────────
// THE RULE, stated once and used by both gate rows.
//
// `checked` is the artifact-side denominator: manifest-only assertions (launcher, permissions,
// hygiene) and the declared forbidden-root count. Both are nonzero on a run that derived nothing
// from the game at all, so `checked > 0` is the vacuous shape these rows exist to refuse.
// `projectChecked` is the number the verdict is actually about.
//
// WHAT WE DECIDED ABOUT THE LEGACY FALLBACK (2026-08-17 external review, finding #6). It stays —
// but only where it was ever meant to reach. A gate block stamped `schema >= GATE_RECORD_SCHEMA`
// was written by a writer that knows the field, so the field is REQUIRED there and there is no
// fallback: absent or zero is a refusal. An UNSTAMPED block predates the field and falls back to
// `checked`, because refusing every record ever written would invalidate genuine historical
// evidence — a different harm, and the reason the fallback was added.
//
// This is the structural half of finding #1's fix. Persisting `projectChecked` on the automated
// path closes today's hole; requiring it on every stamped block is what stops the SAME hole from
// reopening the next time a call site drops the field, because the gate then fails instead of
// quietly reading `checked` and passing.
export const stampedAsCurrent = (block) => (block?.schema ?? 0) >= GATE_RECORD_SCHEMA;

/** The project-derived count this block may be judged on. `legacyDefault` is what an unstamped
 *  block carrying NEITHER number is worth — 1 for the manifest gate (admit), 0 for the package
 *  audit (refuse); the two rows have always differed there and that difference is preserved. */
export function projectDerived(block, legacyDefault) {
  if (stampedAsCurrent(block)) return block.projectChecked ?? 0;
  return block?.projectChecked ?? block?.checked ?? legacyDefault;
}

// ── the requirement table (data, not prose) ──────────────────────────────────
// Each row: which stages and track classes it applies to, and a pure predicate over the ledger
// record plus the evaluation context. Adding a gate means adding a row here — there is no second
// place where a release decision is taken.
export const REQUIREMENTS = [
  {
    id: "manifestGate",
    label: "Tier 0 manifest gate",
    // SHIP stages only. The export path deliberately supports `--no-verify-manifest`, which records
    // `manifestGate.ok:false` — a skip that unblocks the LOCAL export and leaves the store boundary
    // blocked. Requiring the gate at the export stage would delete that escape hatch; requiring it
    // here is what makes the skip harmless.
    stages: SHIP_STAGES,
    tracks: TRACK_CLASSES,
    // THE SAME DENOMINATOR CLAUSE `packageAudit` CARRIES, and on the same terms. A manifest gate run
    // with no project derives neither `requireBilling` nor `expectedPackage`, so the BILLING
    // permission check is never added to the checks array at all — it does not even print as a SKIP
    // — and the package-name check degrades to advisory. The verdict then records `ok:true` bound to
    // the real artifact hash while having compared the manifest against nothing.
    //
    // The upstream fix is already in place: verify-manifest.mjs's CLI refuses to derive OR record a
    // verdict without a `project.godot`, so no new vacuous record can be written. This clause covers
    // records written before that — AND NO LONGER COVERS ANYTHING ELSE. See `projectDerived` above
    // for the rule and why the grandfather is kept rather than removed.
    check: (r) =>
      r?.manifestGate?.ok === true &&
      typeof r?.manifestDigest === "string" &&
      r.manifestDigest.length > 0 &&
      projectDerived(r.manifestGate, 1) > 0
        ? ok()
        : no(
            r?.manifestGate?.ok === true && projectDerived(r.manifestGate, 1) === 0
              ? `Tier 0 manifest gate derived NOTHING from the project (manifestGate.projectChecked = ${r.manifestGate.projectChecked ?? "absent"}${stampedAsCurrent(r.manifestGate) ? `, block schema ${r.manifestGate.schema} — written by a current writer, so the legacy \`checked\` fallback does not apply` : ""}) — the manifest was compared against itself, so a missing BILLING permission or a package-name mismatch could not have been detected`
              : "Tier 0 manifest gate not satisfied (manifestGate.ok + manifestDigest)",
            "re-run verify-manifest.mjs against this artifact with --project <dir containing project.godot>",
          ),
  },
  {
    id: "packageAudit",
    label: "Tier 0.5 package audit",
    stages: STAGES,
    // Export blocks on it for every track already; the store boundary enforces it from `closed`
    // upward. A missing autoload/.gdextension/plugin .so is a dead build, not a warning — and a
    // `forbidden:<root>` item means a dev-only tree WAS packaged, which is the same audit's other half.
    tracks: NON_INTERNAL,
    // DEFENCE IN DEPTH, and its limit is stated rather than implied. The real fix for the vacuous
    // audit is upstream: audit-package.mjs's CLI now refuses to derive a verdict — or to RECORD one
    // — when it has no project to derive it from, so no new vacuous record can be written. This
    // clause covers records written before that fix. Its weakness was that `checked` folds in the
    // declared forbidden-root count and so is nonzero even on a vacuous run; `projectDerived` above
    // now confines that fallback to blocks no current writer produced.
    check: (r) =>
      r?.packageAudit?.ok === true && projectDerived(r.packageAudit, 0) > 0
        ? ok()
        : no(
            // The vacuous case is NAMED rather than folded into "not satisfied (items: unrecorded)",
            // which is what an audit that found nothing wrong and an audit that examined nothing
            // both used to print. Two states, one sentence, is the reporting half of the same defect.
            r?.packageAudit?.ok === true && projectDerived(r.packageAudit, 0) === 0
              ? `Tier 0.5 package audit derived NOTHING from the project (packageAudit.projectChecked = ${r.packageAudit.projectChecked ?? "absent"}${stampedAsCurrent(r.packageAudit) ? `, block schema ${r.packageAudit.schema} — written by a current writer, so the legacy \`checked\` fallback does not apply` : ""}) — no required autoload, .gdextension or plugin .so was ever looked for, so "nothing missing" is a statement about an empty required set`
              : `Tier 0.5 package audit not satisfied (${r?.packageAudit ? `items: ${(r.packageAudit.missing ?? []).slice(0, 5).join(", ") || "unrecorded"}` : "never run for this artifact"})`,
            "re-export, or run audit-package.mjs against this exact artifact with --project <dir containing project.godot>",
          ),
  },
  {
    // A JS game's internal hand-off too: its audit is what says that no secret is inside, that the
    // upload key signed it, and that it holds the game that was built. Godot and Unity are unchanged.
    id: "jsPackageAudit",
    label: "package audit of a JS game",
    stages: SHIP_STAGES,
    tracks: ["internal"],
    applies: (ctx) => ctx.jsGame,
    check: ({ packageAudit: a }) =>
      a?.ok === true && projectDerived(a, 0) > 0
        ? ok()
        : no(
            a?.ok === false
              ? `the package audit of this app failed: ${(a.missing ?? []).join("; ") || "no detail recorded"}`
              : "the package audit was never made for this very file, or it compared nothing with the game",
            "make the app again: node .playdreams/scripts/mobile-release.mjs release --id <id>",
          ),
  },
  {
    // The user's yes to a build with a password or key inside does not cover sending it out.
    id: "secretsInApp",
    label: "no password or key inside the app",
    stages: SHIP_STAGES,
    tracks: TRACK_CLASSES,
    applies: (ctx) => ctx.secretsInApp?.length > 0,
    check: (_, ctx) => {
      const stop = uploadStop(ctx.root, ctx.platform, ctx.secretsInApp);
      return stop ? no(stop) : ok();
    },
  },
  {
    // Decision D3: the owner uploads a JS game in the Play Console. The web track has no hook that
    // guards the typed approval, so no harness command may send one. `bundle` and `validate` work.
    id: "jsOwnerUpload",
    label: "a JS game is uploaded by its owner",
    stages: ["upload", "promote"],
    tracks: TRACK_CLASSES,
    applies: (ctx) => ctx.jsGame,
    check: () =>
      no(
        JS_UPLOAD_REFUSAL,
        "node .playdreams/scripts/store-deploy.mjs bundle prepares the folder for it",
      ),
  },
  {
    id: "placeholderGate",
    label: "artifact-bound placeholder/provenance gate",
    stages: STAGES,
    tracks: PRODUCTION,
    check: (r, ctx) => {
      const p = r?.placeholderGate;
      if (!p) return no("placeholder/provenance gate never recorded for this artifact");
      const allowed = p.binding === "unreadable" && allowedPack(r);
      if (allowed) {
        ctx.warnings.push(`packed art ${ALLOWED}: "${allowed.reason}"`);
        return { ok: true, via: "override", status: "unverifiable" };
      }
      if (p.binding === "unreadable")
        return {
          ...no(
            "unverifiable — packed art not checked: the pack format is newer than this harness reads",
          ),
          status: "unverifiable",
        };
      if (p.ok !== true) return no(`placeholder gate did not pass: ${p.binding ?? "?"} binding`);
      if (p.binding !== "artifact")
        return no(
          `placeholder gate is binding:"${p.binding}" — a source-bound verdict proves what the export was OFFERED, not what shipped`,
        );
      if (!atLeastAsStrict(p.evaluatedTrack, ctx.trackClass))
        return no(
          `placeholder gate was evaluated for "${p.evaluatedTrack}" (warn policy), which cannot satisfy a ${ctx.trackClass} release`,
          "re-run the placeholder gate for the target track and record it",
        );
      return ok();
    },
  },
  {
    id: "launchSmoke",
    label: "Tier 1 launch + render smoke",
    stages: SHIP_STAGES,
    tracks: TRACK_CLASSES,
    // The user may except even a failed smoke, but only by its own id (lib/release-exception.mjs).
    overridable: true,
    failureOverridable: true,
    check: (r, ctx) => {
      const s = r?.launchSmoke;
      const why = "Tier 1 launch smoke not satisfied";
      if (s && (s.ok !== true || s.blankFrameCheck !== "pass"))
        return no(`${why}: it ran and FAILED`);
      const { screenshotPath, screenshotHash } = r?.deviceEvidence ?? {};
      return s && ctx.corroborate(screenshotPath, screenshotHash)
        ? ok()
        : unavailable(`${why} (it never ran, or its screenshot evidence is absent/hash-wrong)`);
    },
  },
  {
    id: "humanAck",
    // Kept as `humanAck` on purpose: the id is the stable key every consumer and test already reads,
    // and renaming it would be a silent contract break for a cosmetic gain. The LABEL says what it
    // now means. Which sources are accepted is TIER3_ACCEPTED_SOURCES, above.
    label: "Tier 3 on-device verification (human-device or test-lab)",
    stages: SHIP_STAGES,
    tracks: NON_INTERNAL,
    check: (r, ctx) => {
      const t = tier3SourceFor(r, {
        trackClass: ctx.trackClass,
        corroborate: ctx.corroborate,
        baseDevice: ctx.baseDevice,
      });
      // The verdict NAMES the accepted source, so a later reader of the ledger or of a blocked run
      // can tell which witness satisfied the tier without re-deriving it — and, for a farm run, says
      // in the same breath that the run was attested rather than locally verified.
      ctx.tier3Source = t.source ?? null;
      ctx.tier3Attestation = t.attestation ?? null;
      ctx.warnings.push(...(t.warnings ?? []));
      return t.ok
        ? ok()
        : no(
            `Tier 3 on-device verification required for "${ctx.trackClass}" (accepted: ${(TIER3_ACCEPTED_SOURCES[ctx.trackClass] ?? []).join(" | ") || "none"}) — ${t.reason}`,
            "record it: node .playdreams/scripts/release-attest.mjs human-device --artifact <aab> --who <name> --screenshot <png>" +
              " — or `test-lab` with --run-ref <matrix> --device <model> --device-type physical --logcat <ref> --screenshot <png>," +
              " every one of which a farm claim must carry. `release-attest.mjs status --artifact <aab> --track <t>` lists what is still missing.",
          );
    },
  },
  {
    id: "deviceSignal",
    label: "a real-device signal",
    stages: SHIP_STAGES,
    tracks: PRODUCTION,
    check: (r) =>
      r?.farmRun?.ok === true ||
      r?.preLaunch?.ok === true ||
      r?.humanVerifiedOnDevice?.ok === true ||
      r?.testLabVerifiedOnDevice?.ok === true
        ? ok()
        : no("production requires >=1 real-device signal (farm/pre-launch/human/test-lab)"),
  },
  {
    id: "conformanceGate",
    label: "Gate 1 — gameplay conformance vs the frozen reference trace",
    stages: SHIP_STAGES,
    tracks: PRODUCTION,
    check: (r, ctx) => {
      const c = r?.conformanceGate;
      if (!c)
        return no(
          "gameplay conformance was never run against this artifact — an unmeasured build does not reach production",
          "node .playdreams/scripts/conformance-run.mjs --reference <trace> --artifact <aab> --serial <s>",
        );
      if (c.status !== "pass")
        return no(
          `gameplay conformance is "${c.status}"${c.reason ? ` — ${c.reason}` : ""}${(c.blocking ?? []).length ? ` (${c.blocking.length} blocking claim(s))` : ""}`,
        );
      if (c.binding !== "artifact")
        return no(
          `conformance verdict is binding:"${c.binding}" — a source-project replay grades the SOURCE, not the packaged artifact`,
        );
      const mm = contractMismatches(c, ctx.contract);
      if (mm.length)
        return no(
          `conformance verdict is not bound to the approved contract (${mm.join("; ")})`,
          "freeze the approved trace with release-contract.mjs and re-run conformance",
        );
      if (!(Number(c.mandatoryClaims) > 0))
        return no(
          "the graded trace carries no load-bearing claims — a pass over nothing is not a pass",
        );
      const min = Number(ctx.contract?.minCoverage ?? 0);
      if (min > 0 && !(Number(c.coverage) >= min))
        return no(
          `conformance coverage ${c.coverage ?? "unrecorded"} is below the contract's floor ${min}`,
        );
      return ok();
    },
  },
  {
    id: "devicePerf",
    label: "Gate 2 — representative-renderer performance on a real device",
    stages: SHIP_STAGES,
    tracks: PRODUCTION,
    check: (r, ctx) => {
      const d = r?.devicePerf;
      if (!d)
        return no(
          "device performance was never measured on this artifact — `unverifiable` and `unmeasured` are the same answer at the store boundary",
          "node .playdreams/scripts/local-launch-smoke.mjs --artifact <aab> --perf",
        );
      if (d.status !== "pass")
        return no(
          `device performance is "${d.status}"${d.reason ? ` — ${d.reason}` : ""}${(d.breaches ?? []).length ? ` (${d.breaches.length} budget breach(es))` : ""}`,
        );
      const classes = ctx.contract?.perf?.deviceClasses ?? null;
      if (!classes) return no("no frozen contract declares an approved device class");
      if (!classes.includes(d.deviceClass))
        return no(
          `perf was measured on device class "${d.deviceClass}", which the frozen contract does not approve (${classes.join(", ")})`,
        );
      if (!d.budgetDigest) return no("the perf verdict records no budget digest");
      if (d.budgetDigest !== ctx.contract?.perf?.budgetDigest)
        return no(
          "the perf verdict was measured against budgets that differ from the frozen contract",
        );
      return ok();
    },
  },
  {
    // Godot's debug exports, one per declared target. Only the target of the artifact counts: an
    // Android app never waits for the iOS build. Legacy projects without targets or a smoke run
    // have no such requirement. A failed run refuses; a missing one only when the project never built
    // or released this platform before (lib/built-before.mjs).
    id: "exportSmoke",
    label: "export smoke for declared targets",
    stages: STAGES,
    tracks: TRACK_CLASSES,
    overridable: true,
    applies: (ctx) => ctx.exportSmoke != null || ctx.targets != null,
    check: (r, ctx) => {
      const { exportSmoke, targets: declared, platform } = ctx;
      const one = smokeOfTarget({ smoke: exportSmoke, targets: declared, platform });
      if (one?.none) return ok();
      const smoke = one ? one.smoke : exportSmoke; // never another platform's result
      const targets = one ? [platform] : declared;
      const v = smoke?.verdict ?? smoke;
      if (v?.status === "fail" || v?.failed?.length)
        return no(v.detail || v.reason || "export smoke failed");
      if (v?.status !== "pass" && builtBefore(ctx.root, platform, r))
        return { ok: true, via: "built-before" };
      if (notBuildableHere(v)) {
        ctx.warnings.push(`no test build: ${v.reason}. This computer cannot make it`);
        return ok();
      }
      if (v?.status === "unverifiable")
        return unavailable(v.reason || v.detail || "incomplete export");
      if (
        v?.status !== "pass" ||
        !Number.isInteger(v.checked) ||
        v.checked < 1 ||
        v.checked !== v.of
      )
        return unavailable(
          `there is no test build of ${platform ?? "this app"} yet: run export-smoke.mjs, or build it with its export command`,
        );
      if (
        targets &&
        (!Array.isArray(targets) ||
          !Array.isArray(smoke.declared) ||
          targets.length !== v.of ||
          !targets.every((t) => smoke.declared.includes(t)))
      )
        return builtBefore(ctx.root, platform, r)
          ? { ok: true, via: "built-before" }
          : unavailable("export-smoke.mjs did not cover the current declared targets");
      return ok();
    },
  },
  {
    // A distribution record verifies the artifact. An absent contracts directory is valid
    // for older projects. An unreadable one is unverifiable. Unity only warns (unsupported).
    id: "featureVerify",
    label: "feature checks + accepted work verified on this build (build-verify)",
    stages: STAGES,
    tracks: TRACK_CLASSES,
    overridable: true,
    check: (r, ctx) => {
      // Features the owner closed without full proof: said, never a block of its own.
      for (const o of ctx.unverified)
        ctx.warnings.push(`${overrideSubject(o)} is ${overrideLabel(o)}`);
      const fb = ctx.engine === "unity" ? {} : ctx.featureBuild(r);
      const v = featureVerifyVerdict(fb.record, {
        hasContracts: fb.hasContracts,
        engine: ctx.engine,
      });
      if (v.unsupported) {
        ctx.warnings.push(v.note);
        return ok();
      }
      if (v.status === "unverifiable") return unavailable(v.reason);
      const mark = ctx.toolchain;
      if (
        (v.ok || !fb.record) &&
        mark?.status === "unverifiable" &&
        mark.featureId === ctx.feature?.id &&
        (!ctx.feature?.startedAt || Date.parse(mark.ranAt) >= Date.parse(ctx.feature.startedAt))
      )
        return unavailable(mark.reason);
      return v.ok
        ? ok()
        : no(
            v.reason,
            "re-export through export-android.mjs --release (or export-ios.mjs) on a tree whose feature checks pass; build-verify.mjs check shows what fails",
          );
    },
  },
  {
    id: "layerDVerdict",
    label: "Layer D — human build-vs-reference verdict",
    stages: SHIP_STAGES,
    tracks: PRODUCTION,
    check: (r, ctx) => {
      const l = r?.layerDVerdict;
      if (!l)
        return no(
          "no Layer-D human verdict on this artifact — a generic screenshot acknowledgement is not a judgement that the build plays like the reference",
          "node .playdreams/scripts/release-attest.mjs layer-d --artifact <aab> --verdict approved --who <name> (the approved trace digest is read from the frozen contract, never typed)",
        );
      if (l.ok !== true || l.verdict !== "approved")
        return no(`Layer-D verdict is "${l.verdict ?? "unrecorded"}", not an approval`);
      if (!l.who || !l.ts) return no("the Layer-D verdict is not attributable (who + ts required)");
      const mm = contractMismatches(l, ctx.contract, ["referenceTraceSha"]);
      if (mm.length)
        return no(`the Layer-D verdict does not name the approved trace (${mm.join("; ")})`);
      return ok();
    },
  },
];

const PLATFORM_OF = { aab: "android", apk: "android", ipa: "ios" };

// ── the evaluator ────────────────────────────────────────────────────────────

const isFailed = (res) => res.status !== "unverifiable";
// Can an exception cover this row in the state it is in?
const excepts = (q, res) => q.overridable && (q.failureOverridable || !isFailed(res));

// `record` is the latest ledger entry for the artifact. `corroborate(path, hash)` is the evidence
// primitive (true only when the file exists AND hashes to the recorded value) — injected so the
// gate stays testable and so this module needs no fs of its own. `overrideOk` is the caller's
// already-validated override verdict. Which rows it covers: lib/release-exception.mjs.
export function evaluateReleasePolicy({
  record,
  track,
  trackClass = null,
  stage = "upload",
  contract = undefined,
  root = undefined,
  corroborate = () => false,
  overrideOk = false,
  baseDevice = undefined,
  featureBuild = undefined,
} = {}) {
  if (!STAGES.includes(stage)) throw new Error(`evaluateReleasePolicy: unknown stage "${stage}"`);
  const cls = trackClass ?? normalizeTrackClass(track);
  if (!TRACK_CLASSES.includes(cls))
    throw new Error(`evaluateReleasePolicy: unknown track class "${cls}"`);
  // `contract: undefined` means "read the frozen one"; `contract: null` means "there is none" and is
  // honoured as such, so a test can prove the no-contract block without touching disk.
  const project = root ?? NO_PROJECT;
  const frozen = contract === undefined ? readFrozenContract(project) : contract;
  // Same convention as `contract`, for the same reason: `undefined` means "read what the project
  // declared" (so every existing consumer picks the comparison up without changing a line), `null`
  // means "there is none" and is honoured as such, so a test can prove the no-declaration path
  // without touching disk.
  const declaredDevice =
    baseDevice === undefined ? readBaseDevice(BASE_DEVICE_PLATFORM, project) : baseDevice;
  const scope = readJsonSafe(resolveRead(path.join(project, SCOPE_STATE)));
  const engine = record?.engine ?? scope?.engine?.engine ?? "godot";
  const godot = engine === "godot";
  const jsGame = isJsGameRecord(record);
  const ctx = {
    engine,
    jsGame,
    root: project,
    secretsInApp: record?.secretsInApp,
    feature: scope?.feature,
    unverified: openOverrides(scope),
    toolchain: godot ? readJsonSafe(path.join(project, FEATURE_VERIFY))?.toolchain : null,
    targets: godot ? scope?.targets : null,
    platform:
      record?.platform ?? PLATFORM_OF[record?.artifactKind] ?? platformOfFile(record?.artifactPath),
    exportSmoke: godot
      ? (record?.exportSmoke ?? readJsonSafe(path.join(project, EXPORT_SMOKE)))
      : null,
    trackClass: cls,
    stage,
    contract: frozen,
    corroborate,
    baseDevice: declaredDevice,
    tier3Source: null,
    tier3Attestation: null,
    warnings: [],
    // `undefined` = read the build-verify ledger in the main checkout; a function is a test seam.
    featureBuild:
      typeof featureBuild === "function"
        ? featureBuild
        : (r) => featureBuildFor(harnessRoot(project), r?.artifactHash),
  };

  const applicable = REQUIREMENTS.filter(
    (q) => q.stages.includes(stage) && q.tracks.includes(cls) && (!q.applies || q.applies(ctx)),
  );
  const satisfied = [];
  const missing = [];
  // `overrideOk` says that the exception is valid for this build; its ids say what it covers. All but the
  // launch smoke also need the user's reason.
  const reason = record?.override?.reason;
  const reasoned = typeof reason === "string" && reason.trim();
  for (const q of applicable) {
    let res;
    try {
      res = q.check(record ?? null, ctx);
    } catch (e) {
      res = no(`${q.label} check errored: ${String(e?.message ?? e)}`);
    }
    if (res.ok)
      satisfied.push({ id: q.id, ...(res.via ? { via: res.via, status: res.status } : {}) });
    else if (
      overrideOk &&
      excepts(q, res) &&
      (reasoned || q.id === "launchSmoke") &&
      exceptionCovers(record?.override, q.id, { failed: isFailed(res) })
    )
      satisfied.push({ id: q.id, via: "override", ...(res.status ? { status: res.status } : {}) });
    else
      missing.push({
        ...(excepts(q, res) ? { exceptionId: exceptionId(q.id, isFailed(res)) } : {}),
        id: q.id,
        label: q.label,
        reason: res.reason,
        hint: res.hint ?? null,
        ...(res.status ? { status: res.status } : {}),
      });
  }
  const old = oldExceptionNote(record?.override, missing);
  // A production evaluation with no frozen contract blocks even before the individual rows say so,
  // and says why in one line rather than four.
  if (cls === "production" && !frozen && SHIP_STAGES.includes(stage))
    missing.unshift({
      id: "frozenContract",
      label: "a frozen release contract",
      reason:
        "no approved release contract is frozen — production is graded against a contract, and its absence is a block, not a skip",
      hint: "node .playdreams/scripts/release-contract.mjs freeze --trace <trace.json> --by <who>",
    });

  return {
    ok: missing.length === 0,
    stage,
    trackClass: cls,
    required: applicable.map((q) => q.id),
    satisfied,
    missing,
    contractFrozen: !!frozen,
    tier3Source: ctx.tier3Source,
    tier3Attestation: ctx.tier3Attestation,
    baseDevice: declaredDevice ?? null,
    // Non-blocking findings that still change what a reader should believe. Carried in the `reason`
    // line too, because a warning no consumer prints is a warning nobody receives.
    warnings: ctx.warnings,
    reason: missing.length
      ? `release policy BLOCKED (${stage}, ${cls}): ${missing.map((m) => `${m.id} — ${m.reason}`).join(" | ")}${old ? ` | ${old}` : ""}`
      : `release policy satisfied (${stage}, ${cls}): ${applicable.map((q) => q.id).join(", ")}${ctx.tier3Source ? ` [Tier 3 satisfied (${ctx.tier3Source})${ctx.tier3Attestation ?? ""}]` : ""}${ctx.warnings.map((w) => ` [WARNING: ${w}]`).join("")}`,
  };
}
