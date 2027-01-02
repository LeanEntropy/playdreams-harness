import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gradeReport } from "./art-grade.mjs";
import { inventory } from "./art-slot-inventory.mjs";

// art-regrade — run the structural grade against a LIVE build.
//
// grade-before.json was produced from a target document that no longer exists on disk,
// so the number it reports cannot be reproduced or challenged. This closes that: the
// derivation comes from the frozen document (hash-checked), the target comes from the
// build's own source (art-slot-inventory), and the comparison is art-grade.mjs
// untouched. Every input is addressable and none of them is prose.
//
// THE FREEZE CHECK IS NOT CEREMONY. The grade only means anything because the
// derivation predates the build: if the derived pieces could be edited to match
// whatever the build happens to have, a perfect score would prove nothing. So a
// derivation whose hash does not match its freeze stamp FAILS the run rather than
// quietly grading against a moved target.

export function verifyFreeze(derivedText, freeze) {
  const sha = createHash("sha256").update(derivedText).digest("hex");
  return { ok: sha === freeze.sha256, actual: sha, expected: freeze.sha256 };
}

// The headline the stage exists to move, plus enough context to read it honestly.
export function summarize(report, baseline) {
  const c = report.assetCoverage;
  return {
    oneSlot: c.oneSlot,
    total: c.total,
    noSlot: c.noSlot,
    ambiguous: c.ambiguous,
    blockingFindings: report.summary.blockingFindings,
    entitiesMismatched: report.summary.mismatched,
    entitiesMissing: report.summary.missing,
    baseline: baseline
      ? {
          oneSlot: baseline.assetCoverage.oneSlot,
          total: baseline.assetCoverage.total,
          blockingFindings: baseline.summary.blockingFindings,
          entitiesMismatched: baseline.summary.mismatched,
        }
      : null,
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (f, required) => {
    const i = argv.indexOf(f);
    if (i === -1) {
      if (required) {
        console.error(`missing ${f}`);
        process.exit(1);
      }
      return undefined;
    }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`${f} needs a value`);
      process.exit(1);
    }
    return v;
  };
  const project = arg("--project", true);
  const derivedPath = arg("--derived", true);
  const freezePath = arg("--freeze", true);
  const mapPath = arg("--asset-map", true);
  const baselinePath = arg("--baseline");
  const outPath = arg("--out");

  const derivedText = readFileSync(derivedPath, "utf8");
  const freeze = JSON.parse(readFileSync(freezePath, "utf8"));
  const check = verifyFreeze(derivedText, freeze);
  if (!check.ok) {
    console.error(
      `[X] derivation does not match its freeze stamp.\n    expected ${check.expected}\n    actual   ${check.actual}`,
    );
    process.exit(1);
  }
  const mapDoc = JSON.parse(readFileSync(mapPath, "utf8"));
  const target = inventory(project, {
    realAssets: mapDoc.realAssets ?? [],
    assetMap: Object.fromEntries(
      Object.entries(mapDoc.map ?? {}).map(([k, v]) => [k, v.piece ?? v]),
    ),
  });
  const report = gradeReport(JSON.parse(derivedText), target);
  const baseline = baselinePath ? JSON.parse(readFileSync(baselinePath, "utf8")) : null;
  const summary = summarize(report, baseline);
  const doc = { ...report, pin: freeze.sha256, gradedAgainst: project, summaryDelta: summary };
  if (outPath) writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`);

  const b = summary.baseline;
  console.log(`[V] freeze verified ${check.actual.slice(0, 12)}…`);
  console.log(
    `assets with exactly one slot: ${summary.oneSlot} of ${summary.total}` +
      (b ? `  (baseline ${b.oneSlot} of ${b.total})` : ""),
  );
  console.log(
    `blocking findings: ${summary.blockingFindings}` +
      (b ? `  (baseline ${b.blockingFindings})` : ""),
  );
  console.log(
    `entities mismatched: ${summary.entitiesMismatched}` +
      (b ? `  (baseline ${b.entitiesMismatched})` : ""),
  );
  if (summary.noSlot.length) console.log(`still with NO slot: ${summary.noSlot.join(", ")}`);
  if (summary.ambiguous.length)
    console.log(`AMBIGUOUS (more than one slot): ${summary.ambiguous.join(", ")}`);
  for (const e of report.entities) {
    if (!e.findings?.length) continue;
    console.log(`\n${e.entity} — ${e.verdict}`);
    for (const f of e.findings) console.log(`  [${f.severity}] ${f.kind}: ${f.detail}`);
  }
  if (outPath) console.log(`\nwritten: ${outPath}`);
}
