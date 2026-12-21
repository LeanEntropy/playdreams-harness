#!/usr/bin/env node
// solvency-sim — the pure, deterministic economy-verdict module (motion-verdict.mjs shape). For
// each declared player segment it walks an EXPECTED-VALUE trajectory (no randomness — repeatable,
// fast, explainable) over a D1..D30 horizon: per-event rate algebra (faucets/drains subscribe to
// day | session_start | minute_active | level_attempt | level_complete | level_fail | tier_advance),
// optional drains skip-and-record spend pressure when unaffordable, non-optional drains block
// progression, progression gates convert paying segments (expected wait 1/propensity). Verdicts:
// solvent | starved | inflationary | grind-wall | paywall (severity paywall > starved > grind-wall
// > inflationary); thresholds are ADVISORY, per-project/genre-tunable knobs. The day loop lives in
// solvency-segment.mjs; reporting (sensitivity, monetization read, provenance, summary wording) in
// solvency-report.mjs (T2 split, 300-line cap). ADVISORY channel: any verdict exits 0 — findings,
// not failures.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ECONOMY_MODEL } from "./paths.mjs";
import { dollarOverlay } from "./solvency-dollars.mjs";
import { monteCarloPass } from "./solvency-monte.mjs";
import {
  buildSummary,
  DEFAULT_FRICTION,
  DEFAULT_GRIND_WALL_MINUTES,
  DEFAULT_THRESHOLDS,
  monetizationRead,
  provenanceSummary,
  round2,
  SEVERITY,
  sensitivityPass,
  val,
} from "./solvency-report.mjs";
import { simulateSegment } from "./solvency-segment.mjs";

export {
  DEFAULT_FRICTION,
  DEFAULT_GRIND_WALL_MINUTES,
  DEFAULT_THRESHOLDS,
  SEVERITY,
  simulateSegment,
};

// Run every segment; overall verdict = the worst finding by severity (else solvent).
function baseOutcome(model, opts) {
  const perSegment = {};
  const findings = [];
  for (const seg of model.segments ?? []) {
    const e = simulateSegment(model, seg, opts);
    perSegment[seg.id] = e;
    findings.push(...e.findings);
  }
  findings.sort((a, b) => SEVERITY[a.verdict] - SEVERITY[b.verdict] || a.at.day - b.at.day);
  const verdict = findings.length ? findings[0].verdict : "solvent";
  let blended = 0;
  for (const s of model.segments ?? []) blended += val(s.share) * perSegment[s.id].ltvUsd;
  return {
    verdict,
    findings,
    perSegment,
    monetization: monetizationRead(model, perSegment),
    ltvUsd: round2(blended),
  };
}

// The public verdict: base outcome + the REQUIRED sensitivity pass + provenance + summary. Opt-in
// Monte-Carlo (E3): opts.runs adds a seeded joint-variation distribution (deterministic per seed);
// the one-at-a-time sensitivity pass stays the default and the contract.
export function solvencyVerdict(model, opts = {}) {
  const horizonDays = opts.horizonDays ?? model.horizonDays ?? 30;
  const base = baseOutcome(model, { horizonDays });
  const run = (m) => {
    const o = baseOutcome(m, { horizonDays });
    return { verdict: o.verdict, ltvUsd: o.ltvUsd };
  };
  const sensitivity = sensitivityPass(model, run, opts.bands);
  const provenance = provenanceSummary(model);
  const monteCarlo = opts.runs
    ? monteCarloPass(model, run, { runs: opts.runs, seed: opts.seed ?? 1, bands: opts.bands })
    : undefined;
  return {
    ...(monteCarlo ? { monteCarlo } : {}),
    verdict: base.verdict,
    findings: base.findings,
    perSegment: base.perSegment,
    monetization: {
      ...base.monetization,
      ltvNote: "modeled relative LTV under declared assumptions",
    },
    ltvUsd: base.ltvUsd,
    dollars: dollarOverlay(model, base.perSegment),
    sensitivity,
    provenance,
    summary: buildSummary({
      verdict: base.verdict,
      findings: base.findings,
      sensitivity,
      provenance,
      horizonDays,
    }),
    assumptions: {
      horizonDays,
      thresholds: { ...DEFAULT_THRESHOLDS, ...(model.thresholds ?? {}) },
      grindWallMinutes: model.churn?.grindWallMinutes ?? DEFAULT_GRIND_WALL_MINUTES,
      retentionLabel: "assumption-modeled retention",
    },
  };
}

// CLI: node .playdreams/scripts/solvency-sim.mjs [--model <path>] [--root <dir>] [--horizon N]
//        [--runs N] [--seed S]
// Prints the full verdict JSON (--runs adds the seeded Monte-Carlo distribution). exit 0 = analysis
// ran (any verdict) · 1 = real error · 2 = usage.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? ".";
  const modelPath = flag("model") ?? join(root, ECONOMY_MODEL);
  const horizon = flag("horizon");
  const runs = flag("runs");
  const seed = flag("seed");
  const badNum = (v, min) => v !== undefined && !(Number(v) >= min && Number.isFinite(Number(v)));
  if (badNum(horizon, 1) || badNum(runs, 1) || badNum(seed, 0)) {
    console.error(
      "usage: solvency-sim.mjs [--model <path>] [--root <dir>] [--horizon N>=1] [--runs N>=1] [--seed S>=0]",
    );
    process.exit(2);
  }
  try {
    const model = JSON.parse(readFileSync(modelPath, "utf8"));
    const v = solvencyVerdict(model, {
      ...(horizon !== undefined ? { horizonDays: Number(horizon) } : {}),
      ...(runs !== undefined ? { runs: Math.floor(Number(runs)) } : {}),
      ...(seed !== undefined ? { seed: Math.floor(Number(seed)) } : {}),
    });
    console.log(JSON.stringify(v, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(`[solvency] ${err?.message ?? err}`);
    process.exit(1);
  }
}
