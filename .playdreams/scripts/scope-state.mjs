import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_FIX_BUDGET, fixBudgetOf } from "./fix-budget.mjs";
import { classifyVersion, invalidVersionMessage, isKnownEngine } from "./lib/engine-version.mjs";
import { GAME_DIR_MODES } from "./lib/game-dir-config.mjs";
import { resolveRead, SCOPE_STATE } from "./paths.mjs";

export const STATE_PATH = SCOPE_STATE;
export const STAGES = [
  "intake",
  "discovery",
  "visual-direction",
  "gdd",
  "engine-select",
  "tech-design",
  "implementation",
  "reconcile",
  "done",
];

export class GateError extends Error {}

// Two lanes: "production" = the full gate-driven pipeline; "prototype" =
// fun-finding first (brief only, no doc gates, quick-lane builds) — /promote
// backfills the docs and flips the lane. States written before this field
// existed read as production (every check treats missing lane as production).
const LANES = ["prototype", "production"];

export function initState(project = {}, now = () => new Date().toISOString()) {
  return {
    schemaVersion: 1,
    project: { name: project.name ?? "Untitled", mode: project.mode ?? "scratch" },
    lane: LANES.includes(project.lane) ? project.lane : "production",
    stage: "intake",
    engine: { engineGate: "pending", engine: "godot", engineVersion: null },
    gates: {
      A_artDirection: { status: "pending", approvedAt: null },
      B_gdd: { status: "pending", approvedAt: null },
      C_readiness: { status: "pending", approvedAt: null },
    },
    feature: { id: null, title: null, status: null, fixAttempts: 0, fixBudget: null },
    templateScan: { status: "pending", templateId: null, decidedAt: null },
    uiTemplates: { proposed: false, proposedAt: null, consolidatedScreens: [], appliedAt: null },
    vfxPlan: { proposed: false, proposedAt: null },
    economyModel: { proposed: false, proposedAt: null, lastVerdict: null, registryPage: null },
    growthModel: { proposed: false, proposedAt: null, lastVerdict: null, registryPage: null },
    // "The GDD holds systems, not values; the tuned numbers live in docs/balancing.csv." NEW projects
    // are born under the rule (required:true), so the gdd-balancing-gate enforces emission once a
    // production GDD exists. Projects written before this field existed read as required:false — they
    // are GRANDFATHERED and never forced to create a sheet (the gate fails open). `sheet` optionally
    // names a balancing sheet under a non-canonical path (an existing project pointing at its own).
    balancing: { required: true, sheet: null },
    // The third intake route (/start-from-reference). "none" for the two older
    // routes; transitions live in scope-state-reference.mjs (same split, and same
    // safe cycle, as scope-state-report.mjs — the binding is used in a function body).
    referenceIntake: initialReferenceIntake(),
    updatedAt: now(),
  };
}

// Template-first discovery: before any from-scratch game code is authored the
// orchestrator must record what the code-template scan found. "matched" = a
// shipped template fits (build on it — templateId required); "none" = the scan
// ran and nothing suitable exists (genuine original mechanic — build fresh);
// "skipped-by-user" = a match exists but the user chose to build fresh anyway.
// Absent (states written before this field existed) reads as "pending" — the
// template-scan gate engages on the first NEW .gd/.tscn write.
export const TEMPLATE_SCAN_STATUSES = ["matched", "none", "skipped-by-user"];

export function stampTemplateScan(s, opts = {}, now = () => new Date().toISOString()) {
  const { status, templateId = null, notes } = opts;
  if (!TEMPLATE_SCAN_STATUSES.includes(status))
    throw new GateError(
      `Unknown template-scan status: ${status} (allowed: ${TEMPLATE_SCAN_STATUSES.join(", ")})`,
    );
  if (status === "matched" && !templateId)
    throw new GateError(
      "template-scan 'matched' requires a templateId (the chosen template's id).",
    );
  const ts = now();
  const next = structuredClone(s);
  next.templateScan = {
    status,
    templateId: status === "matched" ? templateId : null,
    decidedAt: ts,
  };
  if (notes) next.templateScan.notes = notes;
  next.updatedAt = ts;
  return next;
}

// UI templates — Jen's proactive popup/screen consolidation, a ONE-SHOT mirroring templateScan.
// `proposed` flips when Jen publishes the consolidation registry page (so the session-banner nudge
// fires exactly once, on success); `consolidatedScreens`+`appliedAt` record the post-approval refactor.
// Absent (states written before this field existed) reads as not-proposed.
export function uiTemplatesProposed(s) {
  return !!s?.uiTemplates?.proposed;
}

export function stampUiTemplatesProposed(s, opts = {}, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.uiTemplates ?? { consolidatedScreens: [], appliedAt: null };
  next.uiTemplates = {
    consolidatedScreens: [],
    appliedAt: null,
    ...cur,
    proposed: true,
    proposedAt: ts,
  };
  if (opts.registryPage) next.uiTemplates.registryPage = opts.registryPage;
  next.updatedAt = ts;
  return next;
}

export function stampUiTemplatesApplied(s, opts = {}, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.uiTemplates ?? { proposed: false, proposedAt: null };
  next.uiTemplates = { ...cur, consolidatedScreens: opts.screens ?? [], appliedAt: ts };
  next.updatedAt = ts;
  return next;
}

// VFX/juice plan — Jen's proactive feel-layer offer, a ONE-SHOT mirroring uiTemplates.
// `proposed` flips when Jen publishes/reviews the vfx-plan.json (so the session-banner
// juice nudge fires exactly once, on success). The readiness signal that arms the nudge is
// computed from files (vfx-readiness.mjs), not stored here — this field only records the offer.
// Absent (states written before this field existed) reads as not-proposed.
export function vfxPlanProposed(s) {
  return !!s?.vfxPlan?.proposed;
}

export function stampVfxPlanProposed(s, opts = {}, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.vfxPlan ?? {};
  next.vfxPlan = { ...cur, proposed: true, proposedAt: ts };
  if (opts.registryPage) next.vfxPlan.registryPage = opts.registryPage;
  next.updatedAt = ts;
  return next;
}

// Economy model — Civi's proactive commercial-design offer, a ONE-SHOT mirroring vfxPlan.
// `proposed` flips when Civi publishes the design-economy companion review page (so the
// session-banner economy nudge fires exactly once); readiness is computed from files
// (economy-readiness.mjs), never stored here. `lastVerdict` is a small {verdict, segment, day,
// recordedAt} record economy-review.mjs refreshes on every run — it feeds the /game-status line.
// Absent (states written before this field existed) reads as not-proposed.
export function economyModelProposed(s) {
  return !!s?.economyModel?.proposed;
}

export function stampEconomyModelProposed(s, opts = {}, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.economyModel ?? { lastVerdict: null, registryPage: null };
  next.economyModel = {
    lastVerdict: null,
    registryPage: null,
    ...cur,
    proposed: true,
    proposedAt: ts,
  };
  if (opts.registryPage) next.economyModel.registryPage = opts.registryPage;
  next.updatedAt = ts;
  return next;
}

// Refresh the last solvency verdict (economy-review.mjs calls this best-effort after every real
// run). `verdict` = { verdict, segment?, day? }; the timestamp is added here.
export function setEconomyVerdict(s, verdict, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.economyModel ?? { proposed: false, proposedAt: null, registryPage: null };
  next.economyModel = { ...cur, lastVerdict: { ...verdict, recordedAt: ts } };
  next.updatedAt = ts;
  return next;
}

// Growth model — Dani's proactive positioning/UA offer, a ONE-SHOT mirroring economyModel.
// `proposed` flips when Dani publishes the growth-positioning companion page; readiness is computed
// from files (growth-readiness.mjs), never stored here. `lastVerdict` = { verdict, roas?,
// evaluationDay?, recordedAt } refreshed by growth-review.mjs on every real run — it feeds /game-status.
export function growthModelProposed(s) {
  return !!s?.growthModel?.proposed;
}

export function stampGrowthModelProposed(s, opts = {}, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.growthModel ?? { lastVerdict: null, registryPage: null };
  next.growthModel = {
    lastVerdict: null,
    registryPage: null,
    ...cur,
    proposed: true,
    proposedAt: ts,
  };
  if (opts.registryPage) next.growthModel.registryPage = opts.registryPage;
  next.updatedAt = ts;
  return next;
}

export function setGrowthVerdict(s, verdict, now = () => new Date().toISOString()) {
  const ts = now();
  const next = structuredClone(s);
  const cur = next.growthModel ?? { proposed: false, proposedAt: null, registryPage: null };
  next.growthModel = { ...cur, lastVerdict: { ...verdict, recordedAt: ts } };
  next.updatedAt = ts;
  return next;
}

// Stamp variants (traceability instead of prohibition): a user may approve,
// approve with recorded reservations, or explicitly skip a gate. Any non-pending
// status satisfies downstream prerequisites — sequencing (A before B, engine
// before C) still holds even for skips.
const STAMP_VARIANTS = ["approved", "approved-with-notes", "skipped-by-user"];
const satisfied = (gateState) => gateState.status !== "pending";

export function stampGate(s, gate, now = () => new Date().toISOString(), opts = {}) {
  if (!s.gates[gate]) throw new GateError(`Unknown gate: ${gate}`);
  const variant = opts.variant ?? "approved";
  if (!STAMP_VARIANTS.includes(variant)) throw new GateError(`Unknown stamp variant: ${variant}`);
  if (variant === "approved-with-notes" && !opts.notes)
    throw new GateError("approved-with-notes requires notes (the user's reservations, verbatim).");
  if (gate === "B_gdd" && !satisfied(s.gates.A_artDirection))
    throw new GateError("Gate B (GDD) requires Gate A (art direction) stamped first.");
  if (gate === "C_readiness" && s.engine.engineGate !== "resolved")
    throw new GateError("Gate C (readiness) requires the engine gate resolved first.");
  // C requires B directly. Greenfield already guarantees this transitively (the engine gate needs
  // B, and C needs the engine gate), so this line never fires there. Brownfield resolves the engine
  // EARLY as a detected fact (adoptBrownfield), which would otherwise let C be stamped before the
  // GDD — this restores the C-after-B guarantee on that path.
  if (gate === "C_readiness" && !satisfied(s.gates.B_gdd))
    throw new GateError("Gate C (readiness) requires Gate B (GDD) stamped first.");
  const ts = now();
  const next = structuredClone(s);
  const stamp = { status: variant };
  if (variant === "skipped-by-user") stamp.skippedAt = ts;
  else stamp.approvedAt = ts;
  if (opts.notes) stamp.notes = opts.notes;
  next.gates[gate] = stamp;
  next.updatedAt = ts;
  return next;
}

// Target platforms the project focuses on — an intake decision like lane/engine.
// The harness assumes NONE: `targets` is absent until the user chooses, so the
// orchestrator can tell "not asked yet" (absent) from "explicitly none" ([]).
export const TARGETS = ["web", "android", "ios"];

export function setTargets(s, targets, now = () => new Date().toISOString()) {
  if (!Array.isArray(targets)) throw new GateError("targets must be an array");
  const deduped = [...new Set(targets)];
  for (const t of deduped)
    if (!TARGETS.includes(t))
      throw new GateError(`Unknown target platform: ${t} (allowed: ${TARGETS.join(", ")})`);
  const next = structuredClone(s);
  next.targets = deduped;
  next.updatedAt = now();
  return next;
}

// The BASE TARGET DEVICE — the hardware this game is actually built for, declared per mobile
// platform at intake beside `targets`.
//
// WHY IT EXISTS. Tier 3 requires a device-farm claim to LIST the physical models its matrix ran on
// (release-policy.mjs), and that made the claim specific about nothing: the list was checked for
// shape and compared against no declared target, because the harness never asked which device the
// game targets. A matrix can be complete, physical and traceable and still have skipped the only
// phone that matters. This field is the other half of that comparison.
//
// Keyed BY PLATFORM rather than one flat record: a project declaring both `android` and `ios` has
// two base devices and a single field would force a wrong answer, and the Tier 3 match must know
// which platform a declaration speaks for (a farm logcat is Android evidence — an iOS base device
// must never silently satisfy it).
//
// Three fields, each with a reader — the schema is small on purpose:
//   model       the identifier a farm matrix entry is matched against ("redfin", "a51",
//               "iPhone14,5"). Read by the Tier 3 match; it is the whole reason the question is asked.
//   label       the human name the user actually gave ("Pixel 5"). Farm ids are opaque, and the line
//               an operator reads when the gate blocks has to name the device they chose.
//   declaredAt  provenance, like every other stamp in this ledger.
// Deliberately NOT stored: OS/API level, RAM, screen size, perf tier. Nothing reads them today, and
// a field no consumer requires is an archival note rather than a gate — the same lesson
// release-policy.mjs's own header records.
export const DEVICE_PLATFORMS = ["android", "ios"];

// Which mobile platforms still owe a base-device answer. THE ASK IS DECIDED IN CODE, not in prose:
// a web-only project returns [] and is never asked, and so does a project that was never asked about
// targets at all (absent `targets` means "unknown", and the harness must not invent a platform).
export function baseDeviceNeeded(s) {
  const targets = s?.targets;
  if (!Array.isArray(targets)) return [];
  return DEVICE_PLATFORMS.filter((p) => targets.includes(p) && !baseDeviceFor(s, p));
}

export function baseDeviceFor(s, platform) {
  const d = s?.baseDevice?.[platform];
  return d && typeof d.model === "string" && d.model.trim() ? d : null;
}

export function setBaseDevice(s, platform, device = {}, now = () => new Date().toISOString()) {
  if (!DEVICE_PLATFORMS.includes(platform))
    throw new GateError(
      `Unknown base-device platform: ${platform} (allowed: ${DEVICE_PLATFORMS.join(", ")})`,
    );
  const model = typeof device.model === "string" ? device.model.trim() : "";
  const label = typeof device.label === "string" ? device.label.trim() : "";
  if (!model)
    throw new GateError(
      'base device requires a model — the identifier a device-farm matrix entry is matched against (e.g. "redfin" for a Pixel 5)',
    );
  if (!label)
    throw new GateError(
      'base device requires a label — the human device name the user chose (e.g. "Pixel 5")',
    );
  // A declaration for a platform the project does not target is a mis-answered intake question, not
  // a harmless extra: it would be compared against farm evidence for a platform nobody ships.
  // `targets` absent means the question was never asked, so nothing is contradicted.
  if (Array.isArray(s?.targets) && !s.targets.includes(platform))
    throw new GateError(
      `base device declared for "${platform}", which this project does not target (targets: ${s.targets.join(", ") || "none"})`,
    );
  const ts = now();
  const next = structuredClone(s);
  next.baseDevice = { ...(next.baseDevice ?? {}), [platform]: { model, label, declaredAt: ts } };
  next.updatedAt = ts;
  return next;
}

// Balancing rule (docs/balancing.csv). `required` marks the project as "under the rule" — the
// turn-end gdd-balancing-gate only requires an emitted base sheet when this is true, so an existing
// project (field absent => false) is never forced to migrate. balancing-seed.mjs stamps this on write
// (so /promote and an opt-in migration adopt the rule), and initState sets it for every new project.
// `sheet` optionally records a balancing sheet at a NON-canonical path, satisfying the gate by ANY
// name/location per the director's grandfather decision.
export function balancingRequired(s) {
  return s?.balancing?.required === true;
}

export function balancingSheet(s) {
  const p = s?.balancing?.sheet;
  return typeof p === "string" && p.trim() ? p : null;
}

export function setBalancingRequired(s, opts = {}, now = () => new Date().toISOString()) {
  const next = structuredClone(s);
  const cur = next.balancing ?? { sheet: null };
  next.balancing = { ...cur, required: true };
  if (opts.sheet !== undefined) next.balancing.sheet = opts.sheet;
  next.updatedAt = now();
  return next;
}

export function setLane(s, lane, now = () => new Date().toISOString()) {
  if (!LANES.includes(lane)) throw new GateError(`Unknown lane: ${lane}`);
  const next = structuredClone(s);
  next.lane = lane;
  next.updatedAt = now();
  return next;
}

// The resolved-engine record, built one way so every resolver (greenfield resolveEngineGate,
// brownfield adoptBrownfield) produces an IDENTICAL engine object — they may differ only in their
// PRECONDITION (greenfield needs Gate B; brownfield resolves the detected engine before it), never
// in the shape they write. resolveEngineGate does no name/version validation, so this is a plain
// constructor, not a validator; keeping it shared is what makes the two paths provably equal.
function resolvedEngineRecord(engine, engineVersion, ts) {
  return { engineGate: "resolved", engine, engineVersion, resolvedAt: ts };
}

// A version is recorded only when it is at or above the engine's minimum. Below the floor (legacy
// shapes included: Unity "2022.3"/"5.6.7f1", Godot "3.x"/"4.5.1") and unparseable ("4.x") are both
// refused — nothing is let through silently. A MISSING version stays allowed (detection may not know
// it): omit --version rather than pass "unknown".
function assertAtOrAboveFloor(engine, version) {
  // The engine is checked even with no version: an unknown engine is never stamped resolved.
  if (!isKnownEngine(engine)) throw new GateError(invalidVersionMessage(engine));
  if (version === undefined || version === null || version === "") return;
  const c = classifyVersion(engine, version);
  if (c === "below-floor") throw new GateError(invalidVersionMessage(engine, version));
  if (c === "invalid")
    throw new GateError(
      `[engine-version] "${version}" is not a concrete ${engine} version — omit --version when detection has no exact one`,
    );
}

export function resolveEngineGate(s, engine, engineVersion, now = () => new Date().toISOString()) {
  assertAtOrAboveFloor(engine, engineVersion);
  if (s.lane !== "prototype" && !satisfied(s.gates.B_gdd))
    throw new GateError("Engine gate can only be resolved after Gate B (GDD) is stamped.");
  const ts = now();
  const next = structuredClone(s);
  next.engine = resolvedEngineRecord(engine, engineVersion, ts);
  next.updatedAt = ts;
  return next;
}

// Brownfield onboarding posture (/setup-game over an EXISTING game). Greenfield encodes the order
// A -> B -> engine -> C. Brownfield inverts two of those: the engine is a DETECTED FACT known before
// any design, and design (Gates A/B) is captured RETROACTIVELY. This helper records the import
// posture (`intake:"import"`) and resolves the engine gate from the detected engine WITHOUT the
// greenfield B_gdd precondition — you cannot require a GDD approval before a game that already
// compiles. It STAMPS NO GATE: Gate A is still driven with the user at the art-ethos touchpoint and
// Gate B at the GDD gate, later in setup, never auto-approved. resolveEngineGate stays strict for
// greenfield; the two paths differ only here.
export function adoptBrownfield(s, opts = {}, now = () => new Date().toISOString()) {
  const { engine, engineVersion, gameDirMode } = opts;
  if (!engine) throw new GateError("adoptBrownfield requires the detected engine.");
  assertAtOrAboveFloor(engine, engineVersion);
  // An unset placement reads exactly like a deliberate repo-root one, so adoption refuses it.
  if (!GAME_DIR_MODES.includes(gameDirMode))
    throw new GateError(
      "adoptBrownfield: the game's placement is not recorded (config.gameDirMode unset). Record it first: " +
        "node .playdreams/scripts/game-dir.mjs --set <gameDir> --mode subdir, or --set . --mode repo-root --declined-move",
    );
  const ts = now();
  const next = structuredClone(s);
  next.intake = "import";
  // Same builder as resolveEngineGate — identical engine record, differing only in that this path
  // skipped the B_gdd precondition. The version falls back to a version already RESOLVED for this
  // same engine (then null) since a detected engine may not carry an explicit version at the adopt
  // call — never to the intake seed (pending, null), which no project decided.
  const prior = next.engine;
  const kept =
    prior?.engineGate === "resolved" && prior.engine === engine ? prior.engineVersion : null;
  next.engine = resolvedEngineRecord(engine, engineVersion ?? kept ?? null, ts);
  next.updatedAt = ts;
  return next;
}

// /select-engine precheck, decidable from the ledger (code, not command-doc prose). Greenfield must
// have Gate B approved before the engine is chosen (a designed decision). Brownfield already resolved
// the engine as a detected fact during /setup-game — import posture OR an already-resolved engine
// gate — so re-running /select-engine there must not STOP on a not-yet-stamped B_gdd. The prototype
// lane never gated the engine on B (resolveEngineGate skips it), so it passes here too.
export function canSelectEngine(s) {
  if (!s) return false;
  if (s.lane === "prototype") return true;
  if (s.intake === "import") return true;
  if (s.engine?.engineGate === "resolved") return true;
  return satisfied(s.gates?.B_gdd ?? { status: "pending" });
}

// Update ONLY the active per-project engine version; preserve the gate + engine choice. Written by
// the engine-version reconciler when the .env GODOT_BIN moves to a new Godot build.
export function setEngineVersion(s, version, now = () => new Date().toISOString()) {
  const next = structuredClone(s);
  next.engine = { ...(next.engine ?? {}), engineVersion: version };
  next.updatedAt = now();
  return next;
}

export function setStage(s, stage, now = () => new Date().toISOString()) {
  if (!STAGES.includes(stage)) throw new GateError(`Unknown stage: ${stage}`);
  if (stage === "implementation" && s.lane !== "prototype" && !satisfied(s.gates.C_readiness))
    throw new GateError("Cannot enter implementation before Gate C is stamped.");
  const next = structuredClone(s);
  next.stage = stage;
  next.stageEnteredAt = now(); // entry time — lets the timing report measure stage durations
  return next;
}

// Feature lifecycle: the reject -> fix -> re-review loop.
//   planned -> built -> reviewed -> (fixed | done)
//   fixed -> reviewed (re-review)   reviewed -> fixed (reject) | done (approve)
const FEATURE_TRANSITIONS = {
  planned: ["built"],
  built: ["reviewed"],
  reviewed: ["fixed", "done"],
  fixed: ["reviewed"],
  done: [],
};

// 4.5/D4: each reviewed->fixed transition spends one fix attempt; the budget replaces the old
// one-fix cap. The budget in effect is fix-budget.mjs fixBudgetOf: the feature's own override, else
// the owner's default (PLAYDREAMS_FIX_BUDGET in the project's env file, then Studio Settings), else 3.
// Only the OWNER raises it (Studio Settings, the env file, or the `!` CLI via setFixBudget).
// Pre-4.5 feature objects lack the fields — they read as 0 attempts / the default budget.
export { DEFAULT_FIX_BUDGET };

// The VERIFY EPOCH (G1): `feature.startedAt` marks the moment the code under verification
// last changed, so the Stop gate can reject a smoke/capture/tests record that ran BEFORE it.
// Stamped on the two transitions that open new code:
//   - `built`  — the first real entry (`planned` is the default state, never a transition target);
//   - `fixed`  — EVERY reviewed->fixed reject opens a NEW epoch. Without this reset, a record
//                from before the fix still reads fresh at `done`, shipping the fix unverified.
// `reviewed` and `done` do NOT re-stamp it (they change no code). Absent startedAt (states
// written before this field existed) reads as "no freshness constraint" — existing projects
// are never trapped.
const EPOCH_TRANSITIONS = new Set(["built", "fixed"]);

export function setFeatureStatus(s, status, now = () => new Date().toISOString()) {
  if (!Object.hasOwn(FEATURE_TRANSITIONS, status))
    throw new GateError(`Unknown feature status: ${status}`);
  const from = s.feature?.status ?? "planned";
  const allowed = FEATURE_TRANSITIONS[from] ?? [];
  if (!allowed.includes(status))
    throw new GateError(`Illegal feature transition: ${from} -> ${status}`);
  const next = structuredClone(s);
  if (status === "fixed") {
    const attempts = s.feature?.fixAttempts ?? 0;
    const budget = fixBudgetOf(s);
    if (attempts >= budget)
      throw new GateError(
        `Fix budget exhausted (${attempts}/${budget}) for feature ${s.feature?.id ?? "?"} — STOP and ask the user; only the user can raise the budget (Studio Settings > Owner controls, or PLAYDREAMS_FIX_BUDGET).`,
      );
    next.feature.fixAttempts = attempts + 1;
  }
  const ts = now();
  if (EPOCH_TRANSITIONS.has(status)) next.feature.startedAt = ts;
  next.feature.status = status;
  next.updatedAt = ts;
  return next;
}

export function setFixBudget(s, budget, now = () => new Date().toISOString()) {
  if (!Number.isInteger(budget) || budget < 1)
    throw new GateError(`Fix budget must be a positive integer, got: ${budget}`);
  const next = structuredClone(s);
  next.feature = { ...(next.feature ?? {}), fixBudget: budget };
  next.updatedAt = now();
  return next;
}

// Gap-2: a gate stamp is the mandatory step where a Civi/Jen deliverable is judged, so the
// agent-performance event (accepted/revised) is emitted as a BYPRODUCT of the stamp rather
// than a separable manual `telemetry.mjs agent ...` call (which in practice never happened).
// Pure mapping: gate -> owning agent + deliverable; stamp variant -> outcome. Returns null
// for a gate with no Civi/Jen owner (C_readiness) or when nothing was judged (skipped-by-user).
const GATE_OWNER = {
  A_artDirection: { agent: "jen", deliverable: "art-direction" },
  B_gdd: { agent: "civi", deliverable: "gdd" },
};
const VARIANT_OUTCOME = { approved: "accepted", "approved-with-notes": "revised" }; // skipped-by-user -> no event

// `attempt` = recorded rejections + 1 (scope-state-rejections.mjs gateAttempt; 1 when not given);
// `fields` = the deliverable's attribution event fields (roleRev, baseRev, depsRev, localRev,
// revSource, ref — agent base/role-layer plan 10.2), all optional.
export function gateAgentEvent(gate, variant, { reason = "", attempt = 1, fields = {} } = {}) {
  const owner = GATE_OWNER[gate];
  const outcome = VARIANT_OUTCOME[variant];
  if (!owner || !outcome) return null;
  return {
    agent: owner.agent,
    mode: "dispatch",
    deliverable: owner.deliverable,
    outcome,
    attempt,
    reason,
    ...fields,
  };
}

// Best-effort emission of the agent event. Telemetry is imported lazily (the same direction
// the gate/stage events use — telemetry.mjs reads scope-state.json directly, never imports
// this module, so there is no cycle) and `appendEvent` respects HARNESS_TELEMETRY.
// NEVER throws: a telemetry failure must not fail the gate stamp. `deps` is injectable for tests.
export async function emitGateAgent(gate, variant, opts = {}, deps = {}) {
  try {
    const ev = gateAgentEvent(gate, variant, opts);
    if (!ev) return null;
    const t = deps.telemetry ?? (await import("./telemetry.mjs"));
    const { reason, ...rest } = ev;
    return t.appendEvent("agent", { ...rest, reasonCode: t.codeFor(ev.agent, reason) });
  } catch {
    return null; // best-effort — never break the stamp
  }
}

export function loadState(path = STATE_PATH) {
  path = resolveRead(path); // back-compat: read legacy .civi/ if not yet migrated
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    // Corrupt ledger: warn + treat as missing (fail-closed — gates re-pend;
    // never crash the hooks/CLIs that read state, never clobber the file).
    console.error(
      `[scope] WARNING: ${path} is corrupt (${err.message}); treating as missing. Fix the JSON or re-stamp gates.`,
    );
    return null;
  }
}

// STRICT loader for the FAIL-CLOSED gates: an ABSENT ledger returns null (an ordinary repo — the
// caller allows), but a PRESENT-but-unreadable one THROWS. `loadState` collapses both to null, which
// let a corrupt reference ledger read as "no project" and removed both write-time and turn-end
// protection (terra C2). A ledger we cannot read is NOT "no ledger": we cannot prove it is not a
// reference project, so the reference gates must refuse rather than fall open.
export function loadStateStrict(path = STATE_PATH) {
  path = resolveRead(path);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`scope ledger ${path} is present but unreadable: ${err.message}`);
  }
}

export function saveState(s, path = STATE_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(s, null, 2) + "\n");
}

// Reference-game intake transitions (A3-style split, same safe cycle).
import {
  addReferenceClip,
  clipFromExtractionManifest,
  initialReferenceIntake,
  migrateReferenceClips,
  referenceClip,
  referenceClipSpans,
  referenceClips,
  referenceCorpusProblems,
  referenceIntakeStatus,
  referenceIntakeValidated,
  stampReferenceClipSpans,
  stampReferenceIntake,
} from "./scope-state-reference.mjs";
// Reporting views (summarizeState / nextAction / statusReport) live in
// scope-state-report.mjs (A3 split); imported for the CLI below and re-exported
// so existing importers keep working unchanged. (The cycle with
// scope-state-report's import of STATE_PATH is safe: both
// sides use the bindings only inside function bodies.)
import { nextAction, statusReport, summarizeState } from "./scope-state-report.mjs";

export {
  addReferenceClip,
  clipFromExtractionManifest,
  migrateReferenceClips,
  nextAction,
  referenceClip,
  referenceClipSpans,
  referenceClips,
  referenceCorpusProblems,
  referenceIntakeStatus,
  referenceIntakeValidated,
  stampReferenceClipSpans,
  stampReferenceIntake,
  statusReport,
  summarizeState,
};

// CLI: node .playdreams/scripts/scope-state.mjs --summary | --status | stamp-gate |
// set-stage | resolve-engine | set-feature | stamp-ui-templates[-applied] | stamp-vfx-plan
// Implementation lives in scope-state-cli.mjs (A3 split); this entrypoint is the
// stable, documented one - it delegates. NOT top-level-awaited: the CLI module
// statically imports this one, so awaiting it here before this module finishes
// evaluating would deadlock the cycle; .then() runs after evaluation completes.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  import("./scope-state-cli.mjs").then(
    (m) => m.runCli(process.argv.slice(2)),
    (e) => {
      console.error(`[scope] CLI failed to load: ${e?.message ?? e}`);
      process.exit(1);
    },
  );
}
