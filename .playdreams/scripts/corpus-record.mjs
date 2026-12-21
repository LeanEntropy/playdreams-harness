#!/usr/bin/env node
// corpus-record — THE CONTRACT EVERY CORPUS PRODUCER OWES: emit the FULL STRUCTURED RECORD, and
// treat the derived view as a projection of it, never as a replacement for it. Then state your own
// per-section recall on the same line as the output.
//
// THE DEFECT THIS EXISTS FOR — measured, not hypothetical. A research scraper built a corpus of 550
// pages with ONE selector. The pages carried nine structured sections each; the selector matched
// one of them, and the derived table was written from that one while the other eight were parsed,
// discarded, and never written anywhere. The loss was invisible because everything downstream read
// the derived table, which was internally consistent and complete-looking, and because no output
// ever stated how much of each page it had reached. Depth and occlusion vocabulary reaching a
// queryable field was 4.8%; emitting the full record beside the derived view took it to 41.8%, and
// two whole mechanic families turned out to have been sitting in the discarded text the entire
// time — while the design document denied them under an "observed" stamp.
//
// WHAT IS AND IS NOT THE FIX. The fix is NOT a better filter and NOT a relevance ranker: no filter
// existed, eight of nine sections were never selected for at all, and a ranker fed the same input
// would have discarded exactly the same text with a score attached. The fix is structural and has
// two halves, both checkable:
//
//   1. THE RECORD IS EMITTED. The producer writes the full structured record; the derived view is
//      an additional, narrower file. A derived view with no record behind it is the defect.
//   2. THE PRODUCER STATES ITS RECALL, per declared section, as `<section>: N/total`. A section
//      that matched NOTHING across the whole corpus is a broken selector announcing itself, which
//      is the one signal the original scraper could never produce.
//
// HONEST CEILING: this proves the record was emitted and reports how much of it was populated. It
// cannot know what the source contained but the producer never declared a section for — a section
// nobody thought to name is still invisible. Declaring sections generously is the defence.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { nonEmpty, report, unverifiable, verdict } from "./verdict.mjs";

/** A section counts as REACHED when it holds something — "" / [] / {} / null are all misses. */
export function isPopulated(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/**
 * Per-section recall over the corpus: `{ [section]: { reached, of } }`.
 * `of` is the record count, so every section is denominated against the SAME population and a
 * section reporting 0/550 is unmistakable beside one reporting 548/550.
 */
export function sectionRecall(records, sections) {
  const list = Array.isArray(records) ? records : [];
  const out = {};
  for (const s of sections ?? []) {
    out[s] = { reached: list.filter((r) => isPopulated(r?.[s])).length, of: list.length };
  }
  return out;
}

/** `layout: 412/550` — the recall line, printed beside the output rather than in a separate audit. */
export function recallLines(recall) {
  return Object.entries(recall ?? {}).map(([s, { reached, of }]) => `${s}: ${reached}/${of}`);
}

/**
 * Sections the records carry that were never DECLARED. Not a defect — it is the recovered material
 * the whole contract exists to preserve, and it is reported so a producer can promote it to a
 * declared section rather than discovering it by accident a second time.
 */
export function undeclaredSections(records, sections) {
  const declared = new Set(sections ?? []);
  const seen = new Set();
  for (const r of Array.isArray(records) ? records : [])
    for (const k of Object.keys(r ?? {})) if (!declared.has(k) && isPopulated(r[k])) seen.add(k);
  return [...seen].sort();
}

/**
 * The refusals. Every entry is a real defect, with the remedy in the sentence:
 *
 *  - a declared section reaching ZERO records — a selector that never matched once is not a
 *    selector, and this is the exact shape that discarded eight of nine sections;
 *  - a derived view emitted with NO record behind it — the replacement, not the projection;
 *  - a derived view carrying MORE items than the record — the projection cannot be a projection of
 *    something smaller than itself;
 *  - a derived field naming no section the record declares or carries — either the projection
 *    invented it or the record is not actually the source of truth.
 */
export function recordProblems({ records, sections, derived = null } = {}) {
  const list = Array.isArray(records) ? records : [];
  const declared = sections ?? [];
  const problems = [];
  const recall = sectionRecall(list, declared);
  for (const [s, { reached, of }] of Object.entries(recall))
    if (of > 0 && reached === 0)
      problems.push(
        `section "${s}" was declared and reached 0 of ${of} records — a selector that never matched once is not a narrow selector, it is an absent one, and every record's copy of this section was parsed and thrown away`,
      );
  if (derived === null) return problems;
  const view = Array.isArray(derived) ? derived : [];
  if (!list.length && view.length)
    problems.push(
      `a derived view of ${view.length} item(s) was emitted with no structured record behind it — the derived view is a PROJECTION of the record, never a replacement for it, and nothing downstream can recover what the projection dropped`,
    );
  // Only when a record exists at all — an empty record is already reported above, and saying it
  // twice makes one defect look like two.
  if (list.length && view.length > list.length)
    problems.push(
      `the derived view carries ${view.length} item(s) and the record ${list.length} — a projection cannot be wider than what it projects, so one of the two was not built from the other`,
    );
  const known = new Set([...declared, ...undeclaredSections(list, declared)]);
  const stray = new Set();
  for (const item of view)
    for (const k of Object.keys(item ?? {})) if (!known.has(k)) stray.add(k);
  for (const k of [...stray].sort())
    problems.push(
      `the derived view carries a field "${k}" that appears in no record — either the projection invented it, or the record is not the source of truth the contract assumes`,
    );
  return problems;
}

/**
 * The verdict. The denominator is the DECLARED SECTIONS, because that is the population this check
 * ranges over — a corpus of 550 records with one declared section has checked one thing, and
 * counting 550 there is how a check reports success in proportion to how badly its declaration
 * broke. No declared sections, or no records, is `unverifiable` — never a pass.
 */
export function corpusVerdict({ records, sections, derived = null } = {}) {
  const list = Array.isArray(records) ? records : [];
  const declared = sections ?? [];
  const noSections = nonEmpty(
    declared.length,
    "declared section(s)",
    "the producer declared no sections — a corpus check with nothing to check cannot report recall, and a producer that names no sections cannot notice a selector that stopped matching",
  );
  if (noSections) return { v: noSections, problems: [], recall: {} };
  if (!list.length)
    return {
      v: unverifiable(
        "the corpus holds no records — every section would report 0/0, which is not the same as a selector that matched nothing",
        { of: declared.length, unit: "declared section(s)" },
      ),
      problems: [],
      recall: {},
    };
  const problems = recordProblems({ records: list, sections: declared, derived });
  const recall = sectionRecall(list, declared);
  return {
    v: verdict({
      status: problems.length ? "fail" : "pass",
      checked: declared.length,
      of: declared.length,
      unit: "declared section(s)",
      subject: `${list.length} record(s)`,
      detail: problems.length ? problems.join("; ") : recallLines(recall).join(", "),
    }),
    problems,
    recall,
  };
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const USAGE = `usage:
  node corpus-record.mjs --records <records.json> --sections a,b,c [--derived <derived.json>]

Asserts the corpus producer's contract: the full structured record was emitted, the derived view is
a projection of it, and every declared section reports its own recall as <section>: N/total.`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const die = (msg) => {
    console.error(`[X] ${msg}\n\n${USAGE}`);
    process.exit(2);
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(0);
  }
  for (const required of ["records", "sections"]) if (!flag(required)) die(`--${required} is required`);
  const recordsPath = flag("records");
  if (!existsSync(recordsPath)) die(`no records file at ${recordsPath}`);
  const derivedPath = flag("derived");
  if (derivedPath && !existsSync(derivedPath)) die(`no derived file at ${derivedPath}`);
  const sections = flag("sections")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const { v, problems, recall } = corpusVerdict({
    records: readJson(recordsPath),
    sections,
    derived: derivedPath ? readJson(derivedPath) : null,
  });
  for (const line of recallLines(recall)) console.log(`  ${line}`);
  for (const p of problems) console.error(`[X] ${p}`);
  const extra = undeclaredSections(readJson(recordsPath), sections);
  if (extra.length)
    console.log(`  undeclared sections present in the record: ${extra.join(", ")}`);
  process.exit(report("corpus-record", v));
}
