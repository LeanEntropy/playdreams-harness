#!/usr/bin/env node
// kpi-dashboard — render the game's economy + growth KPIs as ONE self-contained HTML page
// (inline CSS, zero external resources, <= 256 KB) for the director to open or publish as a
// claude.ai Artifact (the kpi-dashboard skill publishes it — the Artifact tool is a Claude Code
// tool, never a script path). ADVISORY: never a gate, any state exits 0.
// Reads Civi's economy-model.json (verdict recomputed in-process with the same solvency simulator
// economy-review.mjs runs), Dani's growth-model.json, growth-observations.json and
// results/growth-review.json. Anything absent renders as "not modelled yet" / "unmeasured" —
// never as good (verdict contract: absent = unverifiable). A snapshot: stale until re-run.
// Reads NO env, keys or files outside those four; secret-looking strings are redacted.
//   node .playdreams/scripts/kpi-dashboard.mjs [--root <dir>] [--out <path>] [--title <text>] [--json]
// exit 0 = page written (any verdict) · 1 = page over the size cap / write error · 2 = usage
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { assumptionShare, validateGrowthModelFile } from "./growth-validate.mjs";
import { renderDashboard } from "./kpi-dashboard-render.mjs";
import {
  ECONOMY_MODEL,
  GROWTH_MODEL,
  GROWTH_OBSERVATIONS,
  GROWTH_REVIEW,
  TRACKING_DIR,
} from "./paths.mjs";
import { round2, val } from "./solvency-report.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

export const KPI_DASHBOARD = `${TRACKING_DIR}/kpi-dashboard.html`;
export const SIZE_CAP_BYTES = 256 * 1024;
const LIST_CAP = 12; // rows per table — keeps the page well under the cap whatever the model holds

const readJson = (fsLike, p) => JSON.parse(fsLike.readFileSync(p, "utf8"));
const num = (x) => {
  const n = val(x);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const sourceOf = (v) =>
  v == null ? null : typeof v === "number" ? "assumption" : (v.source ?? "assumption");
const mean = (xs) => (xs.length ? round2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

function economySnapshot(root, fsLike) {
  const p = join(root, ECONOMY_MODEL);
  if (!fsLike.existsSync(p)) return { status: "absent" };
  let model;
  try {
    model = readJson(fsLike, p);
  } catch {
    return { status: "invalid", issues: 1 };
  }
  let v;
  try {
    v = validateEconomyModel(model, readJson(fsLike, ECONOMY_SCHEMA));
  } catch {
    v = { ok: false, errors: ["malformed model"] }; // the validator throws on a wrong-shaped model
  }
  if (!v.ok) return { status: "invalid", issues: v.errors.length };
  let verdict;
  try {
    verdict = solvencyVerdict(model);
  } catch {
    return { status: "error" };
  }
  const flow = (rows) =>
    (rows ?? []).slice(0, LIST_CAP).map((r) => ({
      id: r.id,
      currency: r.currency,
      amount: num(r.amount),
      per: r.per,
      optional: r.optional === true,
    }));
  return {
    status: "ok",
    verdict: verdict.verdict,
    summary: verdict.summary,
    ltvUsd: verdict.ltvUsd,
    horizonDays: verdict.assumptions.horizonDays,
    findingCount: verdict.findings.length,
    findings: verdict.findings.slice(0, LIST_CAP).map((f) => ({
      verdict: f.verdict,
      segment: f.segment,
      day: f.at?.day ?? null,
      reason: f.reason,
    })),
    sensitivityStable: verdict.sensitivity.every((s) => s.verdictStable),
    flips: verdict.sensitivity.filter((s) => !s.verdictStable).map((s) => s.param),
    provenance: verdict.provenance,
    newUserBalanceUsd: verdict.dollars?.newUserBalanceUsd ?? null,
    currencies: (model.currencies ?? [])
      .slice(0, LIST_CAP)
      .map((c) => ({ id: c.id, kind: c.kind, start: num(c.start) })),
    sources: flow(model.faucets),
    sinks: flow(model.drains),
    segments: (model.segments ?? []).slice(0, LIST_CAP).map((s) => ({
      id: s.id,
      share: num(s.share),
      ltvUsd: verdict.perSegment[s.id]?.ltvUsd ?? null,
    })),
    iapProducts: (model.monetization?.iapCatalog ?? []).length,
    ltvBasis: model.monetization?.ltvBasis ?? null,
  };
}

function benchmarkRows(model) {
  const a = model.acquisition ?? {};
  const rows = [
    ["Target ROAS at evaluation day", a.targetRoasAtEvaluationDay],
    ["Net revenue share", a.netRevenueShare],
    ["Organic install share", a.organicInstallShare],
  ];
  for (const c of (a.channels ?? []).slice(0, LIST_CAP)) rows.push([`CPI — ${c.id}`, c.cpiUsd]);
  const out = rows
    .filter(([, v]) => v != null)
    .map(([label, v]) => ({ label, value: num(v), source: sourceOf(v) }));
  const rb = a.retentionBands;
  if (rb) {
    const band = (k) => (Array.isArray(rb[k]) ? `${rb[k][0]}–${rb[k][1]}` : "unmeasured");
    out.push({
      label: "Retention bands",
      text: `D1 ${band("d1")}, D7 ${band("d7")}`,
      source: rb.source ?? "assumption",
    });
  }
  return out;
}

function observationsSnapshot(root, fsLike) {
  const p = join(root, GROWTH_OBSERVATIONS);
  if (!fsLike.existsSync(p)) return null;
  let cohorts;
  try {
    cohorts = readJson(fsLike, p).cohorts;
  } catch {
    return { invalid: true };
  }
  if (!Array.isArray(cohorts) || !cohorts.length) return null;
  const nums = (k) => cohorts.map((c) => c[k]).filter((x) => typeof x === "number");
  const sum = (k) => round2(nums(k).reduce((a, b) => a + b, 0));
  return {
    cohorts: cohorts.length,
    installs: sum("installs"),
    spendUsd: sum("spendUsd"),
    revenueUsd: nums("revenueUsd").length ? sum("revenueUsd") : null,
    meanCpiUsd: mean(nums("cpiUsd")),
    meanD1: mean(nums("d1")),
    meanD7: mean(nums("d7")),
    latest:
      cohorts
        .map((c) => String(c.collectedAt ?? ""))
        .sort()
        .at(-1) || null,
  };
}

function reviewSnapshot(root, fsLike, modelPath) {
  const p = join(root, GROWTH_REVIEW);
  if (!fsLike.existsSync(p)) return null;
  let r;
  try {
    r = readJson(fsLike, p);
  } catch {
    return null;
  }
  const reviewedAt = Date.parse(r.generatedAt ?? "");
  const stale =
    !Number.isFinite(reviewedAt) || fsLike.statSync(modelPath).mtimeMs > reviewedAt + 1000;
  return {
    verdict: r.verdict ?? "unmeasured",
    reason: r.reason ?? null,
    roas: r.roasAtEvaluationDay ?? null,
    ltvUsd: r.ltvAtEvaluationDay ?? null,
    cpiUsd: r.blendedPaidCpiUsd ?? null,
    evaluationDay: r.evaluationDay ?? null,
    ltvBasis: r.ltvBasis ?? null,
    conquestOpen: r.conquest?.open === true,
    blockedBy: (r.conquest?.blockedBy ?? []).slice(0, LIST_CAP),
    generatedAt: r.generatedAt ?? null,
    stale,
  };
}

function growthSnapshot(root, fsLike) {
  const modelPath = join(root, GROWTH_MODEL);
  const v = validateGrowthModelFile({ modelPath, fsLike });
  if (v.absent) return { status: "absent" };
  if (!v.ok) return { status: "invalid", issues: v.errors.length };
  const model = readJson(fsLike, modelPath);
  const pos = model.positioning ?? {};
  return {
    status: "ok",
    genreId: model.meta?.genreId ?? null,
    audience: pos.audience ?? {},
    hook: pos.hook ?? null,
    promise: pos.promise ?? null,
    differentiators: (pos.differentiators ?? []).slice(0, LIST_CAP).map((d) => d.claim),
    competitors: (pos.competitiveSet ?? []).length,
    evaluationDay: model.acquisition?.evaluationDay ?? null,
    assumptionShare: round2(assumptionShare(model)),
    metrics: benchmarkRows(model),
    review: reviewSnapshot(root, fsLike, modelPath),
    observations: observationsSnapshot(root, fsLike),
  };
}

/** Pure-ish: read the four inputs under `root` into one snapshot object (no writes). */
export function collectKpis({ root = ".", fsLike = nodeFs, now = () => Date.now(), title } = {}) {
  return {
    title: title || "Game KPI Dashboard",
    generatedAt: new Date(now()).toISOString(),
    economy: economySnapshot(root, fsLike),
    growth: growthSnapshot(root, fsLike),
  };
}

/** Collect + render + write. Returns { status, outPath, bytes, snapshot }. */
export function buildDashboard({ root = ".", out, fsLike = nodeFs, now, title } = {}) {
  const snapshot = collectKpis({ root, fsLike, now, title });
  const html = renderDashboard(snapshot);
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > SIZE_CAP_BYTES) return { status: "oversize", bytes, snapshot };
  const outPath = resolve(out ?? join(root, KPI_DASHBOARD));
  fsLike.mkdirSync(dirname(outPath), { recursive: true });
  fsLike.writeFileSync(outPath, html);
  return { status: "ok", outPath, bytes, snapshot };
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  for (const n of ["root", "out", "title"])
    if (argv.includes(`--${n}`) && !flag(n)) {
      console.error(
        "usage: kpi-dashboard.mjs [--root <dir>] [--out <path>] [--title <text>] [--json]",
      );
      process.exit(2);
    }
  try {
    const r = buildDashboard({ root: flag("root") ?? ".", out: flag("out"), title: flag("title") });
    if (r.status === "oversize") {
      console.error(`[kpi-dashboard] page is ${r.bytes} bytes, over the ${SIZE_CAP_BYTES} cap`);
      process.exit(1);
    }
    if (argv.includes("--json")) console.log(JSON.stringify(r.snapshot, null, 2));
    console.log(`economy: ${r.snapshot.economy.verdict ?? r.snapshot.economy.status}`);
    console.log(`growth: ${r.snapshot.growth.review?.verdict ?? r.snapshot.growth.status}`);
    console.log(`wrote ${r.outPath} (${r.bytes} bytes)`);
  } catch (err) {
    console.error(`[kpi-dashboard] ${err?.message ?? err}`);
    process.exit(1);
  }
}
