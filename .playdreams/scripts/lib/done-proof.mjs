// done-proof — may this feature (or project) be called done? The ONE set of proof checks, asked by the
// command that closes it (scope-state-done.mjs) and by the turn-end gate (hooks/verify-feature-gate.mjs).
//
// IT ONLY READS. With `save:false` even the hash caches stay as they are. Saving the toolchain record,
// blocking once per code version and honouring an owner's override are the gate's own rules.
//
// proofSteps yields the checks in order and LAZILY: the gate stops at the first block, as it always
// did, while doneProof (the command, and the gate under an override) collects every finding.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { artGateBlock } from "../../hooks/art-verdict-gate.mjs";
import { footageRemedy } from "../../hooks/footage-remedy.mjs";
import {
  captureStaleReason,
  referenceCompletionDecision,
  runReferenceCompletion,
  unverifiablePayload,
} from "../../hooks/reference-completion-gate.mjs";
import { gameDirRel, readConfig } from "../game-dir.mjs";
import { FEATURE_VERIFY, readJsonSafe as readJson } from "../paths.mjs";
import { resolvedReferenceAdapter } from "../reference-engine-adapter.mjs";
import { requireStage, stageBlockReason } from "../reference-stage-order.mjs";
import { isReferenceProject } from "../scope-state-reference.mjs";
import { featureVerdict, freshnessProblem } from "../verify-feature.mjs";
import { checksRemedy, featureChecksRequirement } from "../verify-feature-checks.mjs";
import {
  blockPayload,
  gateDecision,
  packageJsonPresent,
  unityProjectPresent,
} from "./done-proof-scope.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { resolveGodotBin } from "./godot-bin.mjs";
import { proofAge, REFRESH } from "./proof-freshness.mjs";
import { auditRecord, readRecord, testFirstBlock } from "./test-first-store.mjs";

const runFor = (section, engine) =>
  REFRESH[engine ?? "godot"]?.[section] ??
  (section === "featureChecks" ? checksRemedy({ missing: [section] }).trim() : undefined) ??
  (section === "playerDriven" || section === "artWired" ? footageRemedy(engine).trim() : undefined);

// One finding per section the verdict refused. verify-feature.mjs keeps `missing` and `details` paired.
function recordFindings(verdict, recorded, bind, engine) {
  return verdict.missing.map((section, i) => {
    const rec = recorded?.[section];
    const outdated =
      freshnessProblem(rec ?? {}, bind) ||
      // the capture and the smoke describe different code: a re-run, not a bad frame
      (section === "capture" && verdict.basis.capture === "re-derived");
    const kind = verdict.basis[section] === "absent" ? "missing" : outdated ? "outdated" : "failed";
    const why = verdict.details[i].slice(section.length + 2);
    return { id: `${section}:${kind}`, why, run: runFor(section, engine) };
  });
}

const whole = (id, payload, why = payload.reason) => ({ payload, findings: [{ id, why }] });
const undecided = (id, err, why = err?.message ?? String(err)) =>
  whole(id, unverifiablePayload(err), why);

// Records bind to the ACTIVE feature and verify epoch (a prior feature's or pre-fix record fails).
// A footage-derived build (validated reference intake) also owes player-driven + art-wired.
function recordStep({ cwd, state, recorded, engine }) {
  const bind = {
    scopeFeatureId: state?.feature?.id ?? null,
    featureStartedAt: state?.feature?.startedAt ?? null,
  };
  const verdict = featureVerdict(recorded ?? { smoke: null, tests: null, capture: null }, {
    ...bind,
    requireFootageGates: state?.referenceIntake?.status === "validated",
    featureChecks: featureChecksRequirement(cwd, bind.scopeFeatureId),
  });
  if (verdict.ok) return null;
  const findings = recordFindings(verdict, recorded, bind, engine);
  return { payload: blockPayload(verdict, { engine }), findings };
}

// A reference project's per-feature check: the ordered stage walk, which also covers source freshness.
// Task 1.7: a stale-revision capture blocks with a precise STALE before the freshness walk.
function walkStep(ctx, gameDir, adapter) {
  const { cwd, state, engine, all } = ctx;
  const stale = captureStaleReason({ cwd, engine, gameDir, readJson });
  const unmet =
    stale && !all
      ? null
      : requireStage("feature-complete", { root: cwd, state, engine, gameDir, adapter });
  const reason = stale ?? (unmet ? stageBlockReason(unmet) : null);
  if (!reason) return null;
  const findings = stale ? [{ id: "capture:outdated", why: stale }] : [];
  if (unmet) {
    // The two stages that read the runner records name the records, so a new failure reads as new.
    const records = /^(runtime-evidence|feature-complete)$/.test(unmet.stage) && recordStep(ctx);
    if (records) findings.push(...records.findings);
    else {
      const kind = unmet.stage === "freshness" ? "outdated" : "failed";
      findings.push({ id: `stage.${unmet.stage}:${kind}`, why: stageBlockReason(unmet) });
    }
  }
  return { payload: { decision: "block", reason }, findings };
}

// A reference project at stage done: its route-level completion check.
function routeStep(ctx, gameDir, adapter) {
  const { cwd, state, engine } = ctx;
  const { payload, verdict } = runReferenceCompletion({ state, cwd, engine, gameDir, adapter });
  if (!payload) return null;
  const run = "`node .playdreams/scripts/reference-route.mjs`";
  const open = verdict.ok ? verdict.cannotJudge : verdict.checks.filter((c) => c.status !== "PASS");
  const findings = open.map((c) => {
    const failed = c.status === "FAIL" || c.class === "unresolved-findings";
    const id = `route.${c.id}:${failed ? "failed" : "missing"}`;
    return { id, why: c.reason ?? c.status ?? "not run", run };
  });
  if (!findings.length) {
    const kind = verdict.checks.length ? "outdated" : "missing";
    findings.push({ id: `route:${kind}`, why: verdict.problems.join("; ") || payload.reason, run });
  }
  return { payload, findings, featureId: "" };
}

const JEN_RUN = "Jen's verdict: `node .playdreams/scripts/jen-verdict.mjs`";

// Findings only the full question asks. The turn end neither stops for them nor calls them proof.
function* commandOnly({ cwd, env, recorded }) {
  const set = resolveEnv({ root: cwd, osEnv: env, warn: () => {} }).env;
  const key = set.GODOT_BIN?.trim() ? "GODOT_BIN" : "GODOT_EDITOR_PATH";
  const path = set[key]?.trim();
  if (path && /[\\/]/.test(path) && !nodeFs.existsSync(path))
    yield {
      id: "godot:failed",
      why: `${key} names a program that does not exist; correct it in .env or Art Studio Settings`,
      commandOnly: true,
    };
  // An everyday smoke run may pass without proving that anything moved; closing a feature may not.
  const smoke = recorded?.smoke;
  if (smoke?.ok === true && !smoke.progress)
    yield {
      id: "smoke:missing",
      why: "it passed but recorded no progress ([SMOKE-PROGRESS]), so nothing shows the game moved",
      run: REFRESH.godot.smoke,
      commandOnly: true,
    };
}

function* featureSteps(ctx, walk = null) {
  const { cwd, env, state, onPath, engine, save } = ctx;
  const godot = (engine ?? "godot") === "godot";
  let configError, godotPresent;
  if (godot) {
    try {
      godotPresent = !!resolveGodotBin({ root: cwd, env, onPath });
    } catch (e) {
      if (!(e instanceof EnvConfigError)) throw e;
      configError = e;
    }
  }
  const decision = gateDecision({
    lane: state?.lane ?? "production",
    stage: state?.stage,
    featureStatus: state?.feature?.status ?? null,
    godotPresent,
    engine,
    packageJsonPresent: engine === "web" && packageJsonPresent(cwd),
    unityPresent: engine === "unity" && unityProjectPresent(cwd),
    referenceProject: !!walk,
  });
  if (decision.run === "unverifiable") {
    if (configError)
      yield undecided("settings:failed", configError, `PUBLISHER_ENV_FILE: ${configError.message}`);
    else if (godot) yield { unavailable: decision.reason };
    else {
      const err = new Error(`${decision.reason} — resolve it with /select-engine`);
      yield undecided("engine:failed", err);
    }
    return;
  }
  if (!decision.run) {
    yield { skip: decision.reason };
    return;
  }
  const recorded = readJson(nodePath.join(cwd, FEATURE_VERIFY));
  const at = { ...ctx, recorded };
  yield { engine: engine ?? "godot" };

  const records = walk ? walk(at) : recordStep(at);
  if (records) yield records;

  const id = state?.feature?.id ?? "";
  const tf = testFirstBlock(cwd, state, id);
  if (tf.block) {
    const weakened = auditRecord(cwd, cwd, id, readRecord(cwd, id)).violations.length;
    yield whole(`test-first:${weakened ? "failed" : "missing"}`, tf.payload);
  } else if (tf.warning) yield { warning: tf.warning };

  if (engine !== "web" && !walk) {
    const age = proofAge({ cwd, state, recorded, save });
    const findings = age.stale.map((k) => ({
      id: `${k}:outdated`,
      why: "ran before the code last changed",
      run: runFor(k, engine),
    }));
    if (findings.length) yield { age, findings };
    else if (age.warning) yield { warning: age.warning };
  }

  const art = artGateBlock({ cwd, state, recorded, engine, save });
  if (art?.decision === "block") {
    const rejected = recorded?.art?.featureId === id && recorded.art.verdict === "rejected";
    const why = art.reason.split(". Dispatch Jen")[0];
    const f = { id: `art:${rejected ? "failed" : "missing"}`, why, run: JEN_RUN };
    yield { payload: art, findings: [f] };
  } else if (art?.warning) yield { warning: art.warning };
  if (ctx.all && godot) for (const f of commandOnly(at)) yield { findings: [f] };
}

/**
 * The checks, in order. A step is one of { skip } (does not apply), { unavailable } (no Godot here),
 * { engine } (the checks run), { warning }, { age, findings } (outdated records: the caller decides) or
 * { payload, findings, featureId? } (a Stop-hook block).
 * ctx: { cwd, env, state, onPath?, save = true, all = false } — `all` also yields what only the
 * command asks.
 */
export function* proofSteps({ save = true, ...ctx }) {
  const { cwd, state } = ctx;
  if (!isReferenceProject(state)) {
    yield* featureSteps({ ...ctx, save, engine: state?.engine?.engine ?? null });
    return;
  }
  // Reference projects fail closed on unknown engines and validator errors.
  // Preserve the raw config engine so the adapter can refuse it by name.
  try {
    const cfg = readConfig(cwd);
    // C1: RESOLVED config engine + engine gate resolved — never the pre-seeded Godot default.
    // Throws EngineUnknownError (/select-engine) on an unresolved gate or unsupported engine.
    const adapter = resolvedReferenceAdapter({ cfg, state });
    const gameDir = gameDirRel(cfg);
    const at = { ...ctx, save, engine: cfg?.engine };
    if (referenceCompletionDecision({ referenceProject: true, stage: state?.stage }).run) {
      const route = routeStep(at, gameDir, adapter);
      if (route) yield route;
    } else yield* featureSteps(at, (c) => walkStep(c, gameDir, adapter));
  } catch (err) {
    yield undecided("reference:failed", err);
  }
}

/**
 * The whole question, saving nothing: { findings: [{ id, why, run?, commandOnly? }], warnings,
 * skip?, unavailable? }. `state` is the ledger as it WOULD be (feature or stage already done).
 */
export function doneProof(ctx) {
  const out = { findings: [], warnings: [] };
  for (const s of proofSteps({ ...ctx, save: false, all: true })) {
    if (s.skip) out.skip = s.skip;
    if (s.unavailable) out.unavailable = s.unavailable;
    if (s.warning) out.warnings.push(s.warning);
    // A section is reported once, by the first check that refused it.
    for (const f of s.findings ?? []) {
      const section = f.id.split(":")[0];
      if (!out.findings.some((o) => o.id.split(":")[0] === section)) out.findings.push(f);
    }
  }
  return out;
}
