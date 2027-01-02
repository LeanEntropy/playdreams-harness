#!/usr/bin/env node
// growth-review — Dani's UA-economics engine: LTV→CPI→ROAS over the authored growth-model, the
// measured growth-observations, and Civi's economy-model (read-only, via solvencyVerdict in-process,
// exactly as economy-review.mjs does). Verdicts scalable|marginal|underwater|unmeasured; a
// data-driven measured-cohort conquest gate. ADVISORY — any verdict exits 0 (a verdict is not an
// error); only a schema-invalid growth-model / growth-observations exits 1.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  applyLtvBasis,
  blendedPaidCpi,
  conquestGate,
  growthVerdictFor,
  ltvAtEvaluationDay,
} from "./growth-join.mjs";
import {
  assumptionShare,
  GROWTH_OBS_SCHEMA,
  validateGrowthModelFile,
  validateObservations,
} from "./growth-validate.mjs";
import {
  ECONOMY_MODEL,
  GROWTH_MODEL,
  GROWTH_OBSERVATIONS,
  GROWTH_RESULTS_DIR,
  GROWTH_REVIEW,
  SCOPE_STATE,
} from "./paths.mjs";
import { round2, val } from "./solvency-report.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

// growth-review.mjs is the public interface of the engine (Interface Contracts): the pure math lives
// in growth-join.mjs for the 300-line cap, but callers and tests import all of it from here.
export { applyLtvBasis, blendedPaidCpi, conquestGate, growthVerdictFor, ltvAtEvaluationDay };

// The only LTV bases the join understands. A basis outside this set is NOT a pass-through: a typo
// like "net" would silently skip the gross haircut and overstate ROAS, so it degrades to unmeasured.
const VALID_BASES = new Set(["gross", "netOfStore", "contributionMargin"]);

// Best-effort side channels — never fail the review run. Both are root-scoped: the ledger a review
// refreshes is the one under the root it reviewed, never the caller's cwd.
async function recordRun(review, root, deps) {
  try {
    const t = deps.telemetry ?? (await import("./telemetry.mjs")).appendEvent;
    t(
      "growth",
      {
        verdict: review.verdict,
        roas: review.roasAtEvaluationDay ?? null,
        cohorts: review.conquest.qualifyingCohorts.length,
        evaluationDay: review.evaluationDay,
      },
      { root },
    );
  } catch {
    /* telemetry is optional */
  }
  try {
    const ss = deps.scopeState ?? (await import("./scope-state.mjs"));
    const statePath = join(root, SCOPE_STATE);
    const state = ss.loadState?.(statePath);
    if (state && ss.setGrowthVerdict)
      ss.saveState(
        ss.setGrowthVerdict(state, {
          verdict: review.verdict,
          roas: review.roasAtEvaluationDay ?? undefined,
          evaluationDay: review.evaluationDay,
        }),
        statePath,
      );
  } catch {
    /* ledger update is optional */
  }
}

// `now` is ONE injected epoch-ms clock (default Date.now) threaded into BOTH generatedAt and the
// conquest freshness window. Verdicts scalable|marginal|underwater|unmeasured — a missing/invalid
// ltvBasis, no positive paid CPI basis, a missing economy model, an over-budget assumption share, or
// a sim throw is "unmeasured" (a verdict, exit 0), NEVER a wrong measured verdict. Only a
// schema-invalid growth-model / growth-observations is status "invalid" (exit 1).
export async function runGrowthReview({
  root = ".",
  evaluationDay,
  fsLike = nodeFs,
  deps = {},
  now = () => Date.now(),
} = {}) {
  const modelPath = join(root, GROWTH_MODEL);
  const v = validateGrowthModelFile({ modelPath, fsLike });
  if (v.absent)
    return {
      status: "absent",
      messages: [
        `no growth model at ${modelPath} — run the growth-model-generation skill (positioning pass) first.`,
      ],
    };
  if (!v.ok) return { status: "invalid", messages: v.errors };
  const model = JSON.parse(fsLike.readFileSync(modelPath, "utf8"));

  // Validate observations BEFORE any conquest math — a malformed file fails loudly, never gets fed
  // silently to the gate. exit-1 semantics.
  const obsPath = join(root, GROWTH_OBSERVATIONS);
  let observations = { cohorts: [] };
  if (fsLike.existsSync(obsPath)) {
    let obsSchema;
    try {
      obsSchema = JSON.parse(fsLike.readFileSync(GROWTH_OBS_SCHEMA, "utf8"));
    } catch (e) {
      return { status: "invalid", messages: [`cannot read observations schema: ${e.message}`] };
    }
    observations = JSON.parse(fsLike.readFileSync(obsPath, "utf8"));
    const ov = validateObservations(observations, obsSchema);
    if (!ov.ok) return { status: "invalid", messages: ov.errors.map((e) => `observations: ${e}`) };
  }

  const evalDay = evaluationDay ?? model.acquisition?.evaluationDay ?? 7;
  const channels = model.acquisition?.channels ?? [];
  const cpi = blendedPaidCpi(channels);
  const conquest = conquestGate(model, observations, { now }); // ONE threaded clock

  const base = {
    ltvBasis: null,
    ltvAtEvaluationDay: null,
    horizonLtvUsd: null,
    ltvNote:
      "modeled IAP-basis cumulative revenue per user at the evaluation day; horizonLtvUsd adds retention-weighted ad revenue over the full horizon",
    blendedPaidCpiUsd: cpi,
    roasAtEvaluationDay: null,
    perChannel: [],
    organicInstallShare: val(model.acquisition?.organicInstallShare) ?? null,
    assumptionShare: round2(assumptionShare(model)),
    conquest,
    evaluationDay: evalDay,
    generatedAt: new Date(now()).toISOString(),
  };
  function finish(review) {
    fsLike.mkdirSync(join(root, GROWTH_RESULTS_DIR), { recursive: true });
    fsLike.writeFileSync(join(root, GROWTH_REVIEW), `${JSON.stringify(review, null, 2)}\n`);
    return review;
  }
  const unmeasured = (reason) => finish({ ...base, verdict: "unmeasured", reason });

  const econPath = join(root, ECONOMY_MODEL);
  const maxShare = model.verdictThresholds?.maxAssumptionShare;
  let review;
  if (!fsLike.existsSync(econPath))
    review = unmeasured(
      "no economy model — LTV cannot be modeled (author it via economy-model-generation).",
    );
  else if (!channels.length || !(cpi > 0))
    review = unmeasured("no positive paid CPI basis — declare paid channels with cpiUsd > 0.");
  else if (maxShare != null && assumptionShare(model) > maxShare)
    review = unmeasured(
      `assumption share ${round2(assumptionShare(model))} exceeds maxAssumptionShare ${maxShare} — too speculative to judge.`,
    );
  else {
    // Read the economy model raw (read-only; it is already-validated internal state — economy-review
    // validates it on write). The basis MUST be in the enum.
    const econModel = JSON.parse(fsLike.readFileSync(econPath, "utf8"));
    const basis = econModel.monetization?.ltvBasis;
    if (!VALID_BASES.has(basis))
      review = unmeasured(
        basis
          ? `economy model declares an unknown LTV basis "${basis}" (expected gross|netOfStore|contributionMargin).`
          : "economy model does not declare its LTV basis (monetization.ltvBasis).",
      );
    else {
      let econVerdict;
      try {
        econVerdict = solvencyVerdict(econModel);
      } catch (e) {
        econVerdict = null;
        review = unmeasured(`solvency sim failed: ${e.message}`);
      }
      if (econVerdict) {
        const rawLtv = ltvAtEvaluationDay(econVerdict, econModel, evalDay);
        const ltv = applyLtvBasis(rawLtv, basis, model.acquisition?.netRevenueShare ?? 1);
        const roas = round2(ltv / cpi); // cpi > 0 guaranteed above
        const perChannel = channels.map((c) => ({
          id: c.id,
          cpiUsd: val(c.cpiUsd),
          roas: round2(ltv / val(c.cpiUsd)),
        }));
        review = finish({
          ...base,
          verdict: growthVerdictFor(roas, model.verdictThresholds),
          ltvBasis: basis,
          ltvAtEvaluationDay: ltv,
          horizonLtvUsd: econVerdict.ltvUsd,
          roasAtEvaluationDay: roas,
          perChannel,
        });
      }
    }
  }
  await recordRun(review, root, deps);
  return {
    status: "ok",
    verdict: review.verdict,
    review,
    messages: [
      `growth: ${review.verdict}${review.roasAtEvaluationDay != null ? ` (roas ${review.roasAtEvaluationDay})` : ""}${review.reason ? ` — ${review.reason}` : ""}`,
    ],
  };
}

// CLI: node .playdreams/scripts/growth-review.mjs [--root <dir>] [--evaluation-day N]
// ADVISORY: any verdict exits 0; only a schema-invalid model/observations file exits 1.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const ed = flag("evaluation-day");
  runGrowthReview({
    root: flag("root") ?? ".",
    evaluationDay: ed !== undefined ? Number(ed) : undefined,
  }).then(
    (r) => {
      for (const m of r.messages) console.log(m);
      process.exit(r.status === "invalid" ? 1 : 0);
    },
    (err) => {
      console.error(`[growth-review] ${err?.message ?? err}`);
      process.exit(1);
    },
  );
}
