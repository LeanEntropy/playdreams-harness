#!/usr/bin/env node
// legal-risk-classify — plan v2 §10. Produces a RISK CLASSIFICATION RECORD and
// nothing more. It is NOT a legal control and the harness never calls it one: a
// script can check that a field exists and is in an enum; it cannot decide
// mechanic vs expression vs scenes a faire vs merger vs trade dress, which are
// fact-specific determinations.
//
// COMMERCIAL CLONING REQUIRES ACTUAL LEGAL COUNSEL. Jurisdiction, trademark and
// trade dress are outside everything in this file. This tooling organises a
// conversation with a lawyer; it does not replace one.
//
// The rules it DOES enforce, because they are decidable:
//   - `uncertain` is a legitimate outcome and it BLOCKS rather than forcing a
//     false choice;
//   - an enum with no rationale fails;
//   - a LOAD-BEARING `mechanic` classification with no reviewer BLOCKS — that is
//     the classification the design leans on, and mislabelling expression as
//     mechanic is the failure that costs exposure;
//   - the aggregate similarity tally is TRACKED and REVIEWED, never scored:
//     matching every screen composition and every level shape and the
//     progression theming at once is what sinks a defence even where each
//     element looks defensible alone.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const RISK_CLASSES = ["mechanic", "expression", "brand", "uncertain"];
export const AGGREGATE_AXES = [
  "screen-composition",
  "level-shape",
  "progression-theming",
  "art-style",
  "naming",
];

export const COUNSEL_NOTICE =
  "RISK CLASSIFICATION ONLY — not legal advice. Commercial cloning requires actual legal counsel; jurisdiction, trademark and trade dress are outside this tool.";

// Validate one record. Returns every violation, not the first.
export function validateRecord(rec) {
  const errors = [];
  const blocking = [];
  const id = rec?.claimId ?? "(no claimId)";
  if (!rec?.claimId) errors.push("record has no claimId");
  if (!RISK_CLASSES.includes(rec?.riskClass))
    errors.push(
      `${id}: riskClass must be one of ${RISK_CLASSES.join(" | ")} (got ${JSON.stringify(rec?.riskClass)})`,
    );
  if (!rec?.rationale || String(rec.rationale).trim().length < 8)
    errors.push(
      `${id}: an enum with no rationale fails schema validation — record WHY, not just what`,
    );
  if (rec?.riskClass === "uncertain")
    blocking.push(
      `${id}: "uncertain" is a legitimate outcome and it blocks — do not force a choice`,
    );
  if (rec?.loadBearing && rec?.riskClass === "mechanic" && !rec?.reviewedBy)
    blocking.push(
      `${id}: load-bearing "mechanic" classification with no reviewedBy — every one of these needs human review`,
    );
  if (rec?.reviewedBy && !rec?.reviewedAt)
    errors.push(`${id}: reviewedBy without reviewedAt — an unreviewable review record`);
  for (const axis of rec?.aggregateAxes ?? [])
    if (!AGGREGATE_AXES.includes(axis))
      errors.push(`${id}: unknown aggregate axis "${axis}" (known: ${AGGREGATE_AXES.join(", ")})`);
  return { ok: errors.length === 0 && blocking.length === 0, errors, blocking };
}

// The aggregate tally. Counted and PRESENTED for review — deliberately not
// reduced to a score, because a number here would invite a threshold and a
// threshold here would be an adjudication this tool must not make.
export function aggregateTally(records = []) {
  const byAxis = Object.fromEntries(AGGREGATE_AXES.map((a) => [a, []]));
  for (const r of records)
    for (const axis of r.aggregateAxes ?? []) if (byAxis[axis]) byAxis[axis].push(r.claimId);
  const populated = Object.entries(byAxis).filter(([, v]) => v.length);
  return {
    byAxis,
    axesMatched: populated.length,
    axesTotal: AGGREGATE_AXES.length,
    review:
      populated.length >= 3
        ? `${populated.length} similarity axes carry matches at once (${populated.map(([k]) => k).join(", ")}). Simultaneous matching across axes is what sinks a defence even where each element looks defensible alone. REVIEW THIS WITH COUNSEL — the tool does not score it.`
        : `${populated.length} similarity axes carry matches. Reviewed, not scored.`,
  };
}

export function classifyAll(records = []) {
  const errors = [];
  const blocking = [];
  const seen = new Set();
  for (const r of records) {
    if (seen.has(r?.claimId)) errors.push(`duplicate classification for ${r.claimId}`);
    seen.add(r?.claimId);
    const v = validateRecord(r);
    errors.push(...v.errors);
    blocking.push(...v.blocking);
  }
  return {
    ok: errors.length === 0 && blocking.length === 0,
    notice: COUNSEL_NOTICE,
    errors,
    blocking,
    aggregate: aggregateTally(records),
    counts: Object.fromEntries(
      RISK_CLASSES.map((c) => [c, records.filter((r) => r?.riskClass === c).length]),
    ),
  };
}

// Seed classification records from a reference trace's claims. This GENERATES
// CANDIDATES ONLY: every record comes back with `reviewedBy: null`, so a
// load-bearing `mechanic` candidate blocks until a human signs it. The
// classification itself is the human's — §9 marks this the one row with no
// calibrated confidence anywhere.
export function candidatesFromTrace(trace) {
  return (trace?.claims ?? []).map((c) => ({
    claimId: c.id,
    riskClass: c.riskClass ?? "uncertain",
    rationale: c.riskClass
      ? `carried from the trace's own riskClass for ${c.field}; NOT reviewed`
      : "no classification proposed — a claim without one is uncertain, and uncertain blocks",
    reviewedBy: null,
    reviewedAt: null,
    loadBearing: !!c.loadBearing,
    aggregateAxes: [],
  }));
}

// CLI: node legal-risk-classify.mjs --records <json> | --from-trace <trace.json>
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const recs = flag("records");
  const fromTrace = flag("from-trace");
  if (!recs && !fromTrace) {
    console.error(
      "usage: legal-risk-classify.mjs --records <records.json> | --from-trace <reference-trace.json>",
    );
    console.error(COUNSEL_NOTICE);
    process.exit(1);
  }
  const records = recs
    ? JSON.parse(readFileSync(recs, "utf8"))
    : candidatesFromTrace(JSON.parse(readFileSync(fromTrace, "utf8")));
  const res = classifyAll(records);
  console.log(JSON.stringify({ ...res, records }, null, 2));
  process.exit(res.ok ? 0 : 1);
}
