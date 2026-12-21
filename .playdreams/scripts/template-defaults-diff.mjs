import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Where the template's shipped defaults and the reference's measured constants
// DISAGREE (plan v2 I3).
//
// It reports. It never resolves. That is not a limitation to be fixed later —
// the whole reason v1 was rejected is that it presented template defaults as
// evidence of target fidelity. A tool that silently overwrote one with the other
// would reproduce exactly that error with a progress bar. Choosing between them
// is a human decision, and sometimes the template is RIGHT and the recovered
// claim is wrong, which no automatic rule can know.
//
// Claim -> template-field mapping is likewise a JUDGMENT (plan v2 §9): the script
// matches field names against a human-supplied map and LISTS what it could not
// map. It never guesses a mapping.

export const VERDICTS = [
  "agree", // same value, within tolerance
  "disagree", // both present, different — a human decides
  "refused", // the trace declined to answer; the template value stands, unbacked
  "unbacked", // template has a value, no reference claim addresses it at all
  "unmapped", // reference claim with no mapping into this codebase
  "template-missing", // mapped claim, but the template has no such field
];

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function valuesAgree(a, b, tolerance) {
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return Math.abs(na - nb) <= (tolerance ?? 0);
  return JSON.stringify(a) === JSON.stringify(b);
}

// Flatten a trace's claims to { field -> claim }. Refusals are carried through as
// refusals; they are the trace's most valuable output and must not be dropped.
export function referenceConstants(trace) {
  const out = new Map();
  for (const c of trace?.claims ?? []) {
    if (!c?.field) continue;
    out.set(c.field, c);
  }
  return out;
}

function rowFor(templateDefaults, claim, claimField, mapping) {
  const base = { claimId: claim.id, claimField, templatePath: mapping.path };
  const templateValue = templateDefaults[mapping.path];
  if (claim.unknown) {
    return {
      ...base,
      templateValue,
      referenceValue: null,
      verdict: "refused",
      note: `the trace refused this: ${claim.reason ?? "no reason recorded"} — the template default stands UNBACKED by the reference`,
    };
  }
  const referenceValue = mapping.pick ? claim.value?.[mapping.pick] : claim.value;
  if (templateValue === undefined) {
    return {
      ...base,
      referenceValue,
      verdict: "template-missing",
      note: "the reference asserts something the template has no field for",
    };
  }
  return {
    ...base,
    templateValue,
    referenceValue,
    confidence: claim.confidence,
    verdict: valuesAgree(templateValue, referenceValue, mapping.tolerance) ? "agree" : "disagree",
    note: mapping.note,
  };
}

// `fieldMap`: { "<claim field>": { path, pick?, tolerance?, note? } } — or an ARRAY
// of those, because one claim can measure several constants at once (RULE-002
// carries both a base and an increment). Mapping a composite claim to a single
// field made its other measured values look `unbacked`, which is the very
// mislabelling this tool exists to prevent.
// A claim absent from the map is reported `unmapped`, never inferred.
export function diffDefaults(templateDefaults, trace, fieldMap = {}) {
  const refs = referenceConstants(trace);
  const rows = [];
  const seenTemplatePaths = new Set();

  for (const [claimField, claim] of refs) {
    const mappings = fieldMap[claimField] === undefined ? null : [fieldMap[claimField]].flat();
    if (!mappings?.length) {
      rows.push({
        claimId: claim.id,
        claimField,
        templatePath: null,
        verdict: "unmapped",
        note: "no mapping into this codebase was supplied — mapping a claim to an implementation field is a judgment, so it is listed, not guessed",
      });
      continue;
    }
    for (const mapping of mappings) {
      seenTemplatePaths.add(mapping.path);
      rows.push(rowFor(templateDefaults, claim, claimField, mapping));
    }
  }

  for (const [path, templateValue] of Object.entries(templateDefaults)) {
    if (seenTemplatePaths.has(path)) continue;
    rows.push({
      claimId: null,
      claimField: null,
      templatePath: path,
      templateValue,
      verdict: "unbacked",
      note: "no reference claim addresses this — it is a template default, not a measurement",
    });
  }

  const counts = Object.fromEntries(
    VERDICTS.map((v) => [v, rows.filter((r) => r.verdict === v).length]),
  );
  // Deliberately absent: any "resolved", "winner", "applied" or "suggested" key.
  return { rows, counts };
}

export function renderDiff({ rows, counts }) {
  const lines = [
    "template defaults vs reference constants — REPORT ONLY, nothing is resolved here",
    "",
  ];
  for (const v of VERDICTS) {
    const group = rows.filter((r) => r.verdict === v);
    if (!group.length) continue;
    lines.push(`${v} (${group.length}):`);
    for (const r of group) {
      const t = r.templateValue === undefined ? "-" : JSON.stringify(r.templateValue);
      const ref =
        r.referenceValue === undefined || r.referenceValue === null
          ? "-"
          : JSON.stringify(r.referenceValue);
      lines.push(
        `  ${r.templatePath ?? r.claimField}  template=${t}  reference=${ref}${r.claimId ? `  [${r.claimId}]` : ""}`,
      );
      if (r.note) lines.push(`      ${r.note}`);
    }
    lines.push("");
  }
  lines.push(
    `totals: ${VERDICTS.map((v) => `${v} ${counts[v]}`).join(" | ")}`,
    "A disagreement is a decision for a human. This tool does not make it.",
  );
  return lines.join("\n");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (f) => {
    const i = argv.indexOf(f);
    return i === -1 ? undefined : argv[i + 1];
  };
  const defaultsPath = arg("--defaults");
  const tracePath = arg("--trace");
  const mapPath = arg("--map");
  if (!defaultsPath || !tracePath) {
    console.error(
      "usage: template-defaults-diff.mjs --defaults <json> --trace <reference-trace.json> [--map <fieldmap.json>] [--json]",
    );
    process.exit(1);
  }
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const result = diffDefaults(read(defaultsPath), read(tracePath), mapPath ? read(mapPath) : {});
  console.log(argv.includes("--json") ? JSON.stringify(result, null, 2) : renderDiff(result));
  // ALWAYS 0: reporting a disagreement is the deliverable, not a failure.
  process.exit(0);
}
