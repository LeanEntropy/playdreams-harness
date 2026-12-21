// reference-stage-order — THE one ordered definition of the reference route's stages, and the one
// place every gate consults to ask "may this happen yet?". It holds NO rule of its own: each stage's
// satisfaction is computed from an EXISTING verdict function, IN ORDER (D9). The value it adds is the
// ORDER and the single vocabulary — so a code write, a turn-end and a route-completion all refuse
// against the same sequence, name the same unmet stage, and cannot disagree.
//
// The ordered walk stops at the FIRST unmet stage; every later stage is reported unmet too, with
// `why: "blocked by <first unmet>"`, so a caller sees the whole chain but acts on the first link.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { designProvenanceVerdict } from "./design-provenance.mjs";
import { FEATURE_VERIFY } from "./paths.mjs";
import { codeExtFor, skipDirRe } from "./reference-engine-adapter.mjs";
import { completionVerdict } from "./reference-route.mjs";
import { stageState } from "./reference-stages.mjs";
import { referenceIntakeValidated } from "./scope-state-reference.mjs";
import { buildFingerprint, enumerateFiles, sourceRevision } from "./source-fingerprint.mjs";
import { featureVerdict } from "./verify-feature.mjs";

export const STAGES = [
  "intake",
  "evidence",
  "design",
  "implementation-authorized",
  "implementation",
  "runtime-evidence",
  "freshness",
  "feature-complete",
  "route-complete",
];

const IMPL_STATUSES = new Set(["built", "reviewed", "fixed", "done"]);
const ROUTE_JSON = ".playdreams/var/reference/route.json";
const ROUTE_RESULT = "results/reference-route.json";

const readJsonAt = (p) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  } catch {
    return null;
  }
};
const rd = (ctx) => ctx.readJson ?? readJsonAt;
const ok = { ok: true };
const unmet = (why, remedy) => ({ ok: false, why, remedy });

// The runtime records the turn-end gate requires. The footage-derived pair (playerDriven, artWired)
// is required only when the intake is validated AND the engine actually has a behavioural producer —
// exactly the scope verify-feature.mjs's FOOTAGE_REQUIRED uses.
function requiredSections(ctx) {
  const footage = referenceIntakeValidated(ctx.state) && !!ctx.adapter?.playerDriven?.behavioural;
  return footage
    ? ["smoke", "tests", "capture", "playerDriven", "artWired"]
    : ["smoke", "tests", "capture"];
}
const featureVerify = (ctx) => rd(ctx)(join(ctx.root, FEATURE_VERIFY)) ?? {};

// `ctx.injected` is an OPTIONAL bundle a caller (a gate) may supply to answer the first three stages
// from verdicts IT already computed — the same pass/fail, just without re-reading files the gate has
// in hand. It is injection, not a rule: absent (the module's own callers), every stage computes real.
const PREDICATES = {
  intake: (ctx) =>
    (ctx.injected ? ctx.injected.intakeValidated : referenceIntakeValidated(ctx.state))
      ? ok
      : unmet(
          "the reference intake is not stamped `validated`",
          "stamp it: scope-state.mjs stamp-reference-intake --status validated",
        ),
  evidence: (ctx) => {
    const blockers = ctx.injected
      ? ctx.injected.evidenceBlockers
      : stageState({ root: ctx.root }).blockers;
    return blockers.length === 0
      ? ok
      : unmet(
          `the evidence is incomplete: ${blockers.slice(0, 2).join(" · ")}`,
          "complete the absence list and validate the measurement ledger (reference-absence.mjs, reference-measurements.mjs)",
        );
  },
  design: (ctx) => {
    const v = ctx.injected
      ? ctx.injected.designVerdict
      : designProvenanceVerdict({ root: ctx.root, state: ctx.state });
    return v.status === "pass"
      ? ok
      : unmet(
          `design provenance is ${v.status}: ${v.reason ?? v.detail ?? ""}`,
          "tag every mechanics claim with provenance the ledger backs (design-provenance / gdd-provenance)",
        );
  },
  // The gate a code/art write keys on: it sits after design AND owes the one remaining precondition
  // before the FIRST game-code file — the template scan (Non-negotiable #6), which a separate
  // PreToolUse hook also enforces. Recorded means status is matched | none | skipped-by-user.
  "implementation-authorized": (ctx) => {
    const ts = ctx.state?.templateScan?.status;
    return ts && ts !== "pending"
      ? ok
      : unmet(
          "the template scan is not recorded (Non-negotiable #6) — the first game code is gate-blocked until it is",
          "run match-template.mjs and stamp templateScan (matched | none | skipped-by-user)",
        );
  },
  implementation: (ctx) => {
    const codeRe = codeExtFor(ctx.engine);
    const files = enumerateFiles(ctx.root, ctx.gameDir, skipDirRe(ctx.adapter)).map((f) =>
      f.replaceAll("\\", "/"),
    );
    if (!files.some((f) => codeRe.test(f)))
      return unmet(
        `no ${ctx.engine} source under ${ctx.gameDir} yet`,
        "scaffold the feature's code under the game dir",
      );
    const status = ctx.state?.feature?.status;
    if (!IMPL_STATUSES.has(status))
      return unmet(
        `the feature is not marked built/reviewed/fixed/done (status ${status ?? "none"})`,
        "build the feature and mark it built",
      );
    return ok;
  },
  // REAL evidence, not any object (terra I2): the required records must PASS featureVerdict's own
  // per-section validation (re-derived counts, re-judged capture PNG and player-driven frames) — a
  // stub `{}` or an `{ok:false}` record is not runtime evidence. The feature-EPOCH binding is deferred
  // to `feature-complete`; here we only ask that the runners produced passing records.
  "runtime-evidence": (ctx) => {
    const fv = featureVerify(ctx);
    const v = featureVerdict(fv, { requireFootageGates: requiredSections(ctx).length > 3 });
    return v.ok
      ? ok
      : unmet(
          `the runtime records are missing or not real evidence: ${v.reason}`,
          "run the runners (boot-smoke, tests, capture, player-driven, art-wired) so they author PASSING feature-verify.json records",
        );
  },
  // A record is fresh only if it carries a PRESENT provenance.revision that MATCHES the current source
  // (terra I2: absent is NOT fresh). A `null` current revision (unfingerprintable tree) matches nothing.
  freshness: (ctx) => {
    const fv = featureVerify(ctx);
    const rev = sourceRevision({
      root: ctx.root,
      engine: ctx.engine,
      gameDir: ctx.gameDir,
    }).revision;
    const stale = requiredSections(ctx).filter((k) => {
      const r = fv[k]?.provenance?.revision;
      return typeof r !== "string" || r !== rev; // absent / non-string / mismatched => stale
    });
    return rev && stale.length === 0
      ? ok
      : unmet(
          `the runtime evidence carries no matching source revision (${(stale.length ? stale : requiredSections(ctx)).join(", ")})`,
          "a source file changed since the evidence was recorded (or the runner never stamped one) — re-run the runners so the records match the current source",
        );
  },
  "feature-complete": (ctx) => {
    const fv = featureVerify(ctx);
    const v = featureVerdict(fv, {
      scopeFeatureId: ctx.state?.feature?.id ?? null,
      featureStartedAt: ctx.state?.feature?.startedAt ?? null,
      requireFootageGates: requiredSections(ctx).length > 3,
    });
    return v.ok
      ? ok
      : unmet(
          `the feature is not verified: ${v.reason}`,
          "re-run the runners for the failing sections",
        );
  },
  "route-complete": (ctx) => {
    const route = rd(ctx)(join(ctx.root, ROUTE_JSON));
    const result = rd(ctx)(join(ctx.root, ROUTE_RESULT));
    const fingerprint = buildFingerprint(ctx.root, route?.buildManifest ?? [], {
      skip: skipDirRe(ctx.adapter),
    }).fingerprint;
    const v = completionVerdict(result, { fingerprint });
    return v.ok
      ? ok
      : unmet(
          `the route is not complete: ${(v.problems ?? []).slice(0, 2).join(" · ")}`,
          "run reference-route.mjs against the current tree",
        );
  },
};

// The ordered walk. `ctx = { root, state, engine, gameDir, adapter, readJson? }`.
export function stageStatus(ctx) {
  const satisfied = [];
  const unmetList = [];
  let firstUnmet = null;
  for (const stage of STAGES) {
    if (firstUnmet) {
      unmetList.push({
        stage,
        why: `blocked by ${firstUnmet}`,
        remedy: `resolve ${firstUnmet} first`,
      });
      continue;
    }
    const r = PREDICATES[stage](ctx);
    if (r.ok) satisfied.push(stage);
    else {
      firstUnmet = stage;
      unmetList.push({ stage, why: r.why, remedy: r.remedy });
    }
  }
  return { satisfied, unmet: unmetList };
}

// The first unmet stage at or before `stage`, or null when everything up to it is satisfied. Walks
// ONLY stages 0..stage — so a gate asking `requireStage("design")` never evaluates the later stages
// (which read the adapter, the game tree and the runtime records the gate has no reason to touch).
export function requireStage(stage, ctx) {
  const idx = STAGES.indexOf(stage);
  for (let i = 0; i <= idx; i++) {
    const r = PREDICATES[STAGES[i]](ctx);
    if (!r.ok) return { stage: STAGES[i], why: r.why, remedy: r.remedy };
  }
  return null;
}

export function stageSatisfied(stage, ctx) {
  return requireStage(stage, ctx) === null;
}

// The block message every reference gate shares.
export function stageBlockReason(u) {
  return `BLOCKED (reference lane): unmet stage ${u.stage} — ${u.why}. ${u.remedy}`;
}
