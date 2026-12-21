// LESSON OR LOCAL DECISION — the checks code runs on a claim at staging.
// Code REFUSES only what it can decide (project identifiers, exact store duplicates); wording and
// numbers cannot be decided from text, so they are FLAGS the owner
// sees at review (nobody in the project is asked):
//
//   C2 tuned-value       the claim names a docs/balancing.csv `parameter` AND that row's `value`
//                        (a bare number never matches; a missing/unparseable sheet flags nothing)
//   C3 decision-wording  we chose / we decided / this game / our players / for this project
//   C4 store duplicate   the claim's fingerprint (or a record's lineage) is already in the shipped
//                        store -> not staged; the caller logs one `confirms` mark instead
//
// Never throws: a scanner failure flags nothing and finds no duplicate.
import nodeFs from "node:fs";
import { join } from "node:path";
import { BASE_HEADER } from "../balancing-validate.mjs";
import { parseCsv } from "../csv-codec.mjs";
import { readRefused, readStore } from "./field-knowledge-store.mjs";

export const BALANCING_SHEET = "docs/balancing.csv";
// biome-ignore format: one pinned list
export const DECISION_PHRASES = ["we chose", "we decided", "this game", "our players", "for this project"];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(s)}(?![\\p{L}\\p{N}_])`, "iu");

/** [{ parameter, value }] rows of the balancing sheet, or [] when there is none. */
function balancingRows(root, fsLike) {
  try {
    const { rows } = parseCsv(fsLike.readFileSync(join(root, BALANCING_SHEET), "utf8"));
    const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
    const p = header.indexOf(BASE_HEADER[1]);
    const v = header.indexOf(BASE_HEADER[2]);
    if (p < 0 || v < 0) return [];
    return rows
      .slice(1)
      .map((r) => ({ parameter: String(r[p] ?? "").trim(), value: String(r[v] ?? "").trim() }))
      .filter((r) => r.parameter && r.value);
  } catch {
    return [];
  }
}

/** True when the claim names one balancing parameter together with that row's value. */
export function namesTunedValue(claim, rows) {
  const s = String(claim ?? "");
  return rows.some((r) => {
    const names = [r.parameter, r.parameter.replace(/[_-]+/g, " ")];
    return names.some((n) => word(n).test(s)) && word(r.value).test(s);
  });
}

/** The flags for one claim: a subset of tuned-value | decision-wording, in that order. */
export function flagsOf(root, claim, { fsLike = nodeFs } = {}) {
  const out = [];
  try {
    if (namesTunedValue(claim, balancingRows(root, fsLike))) out.push("tuned-value");
  } catch {
    /* a sheet we cannot read flags nothing */
  }
  if (DECISION_PHRASES.some((p) => word(p).test(String(claim ?? "")))) out.push("decision-wording");
  return out;
}

/** True when the shipped store holds a record with this fingerprint, or one that lists it in its
 * lineage (`fromFingerprints`). Never throws. */
export function storeDuplicate(root, fingerprint, { fsLike = nodeFs } = {}) {
  if (!fingerprint) return false;
  try {
    for (const { text } of readStore(root, fsLike).files)
      for (const line of text.split(/\r?\n/)) {
        if (!line.includes(fingerprint)) continue;
        try {
          const r = JSON.parse(line);
          if (r?.fingerprint === fingerprint) return true;
          if (Array.isArray(r?.fromFingerprints) && r.fromFingerprints.includes(fingerprint))
            return true;
        } catch {
          /* a torn line is not a record */
        }
      }
  } catch {
    return false;
  }
  return false;
}

// The owner's refusal feed (general plan Wave R3), read ONLY through the shipped index
// (field-knowledge-store.mjs readRefused): reading it can only keep a lesson home, never send one, so
// a missing, edited or corrupt feed refuses nothing.
export { REFUSED_FEED } from "./field-knowledge-store.mjs";

/** The owner's refusal category for this fingerprint, or null. Never throws. */
export function refusedCategory(root, fingerprint, { fsLike = nodeFs } = {}) {
  if (!fingerprint) return null;
  try {
    return readRefused(root, { fsLike }).get(fingerprint) ?? null;
  } catch {
    return null;
  }
}
