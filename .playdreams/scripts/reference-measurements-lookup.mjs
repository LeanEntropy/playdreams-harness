// reference-measurements-lookup — read a measurement ledger into a by-id record map. Split from the
// consumers (gdd-provenance's motion rule) so `reference-measurements.mjs` (2200 lines, at its
// ceiling) is not edited to add a lookup. Uses that file's own `loadMeasurements` + `ID_RE`.
import { ID_RE, loadMeasurements } from "./reference-measurements.mjs";

/** Map<id, record> for every well-formed `M-###` in the ledger. An absent/unreadable ledger yields
 *  an empty map (the caller decides what that means). This is a LOOKUP, not a validator — it keeps
 *  every record whose id is shaped `M-###`, so a rule can read a record's fields even if the record
 *  would fail full validation elsewhere. */
export function recordsById(path) {
  const doc = loadMeasurements(path)?.doc;
  const out = new Map();
  for (const m of Array.isArray(doc?.measurements) ? doc.measurements : [])
    if (typeof m?.id === "string" && ID_RE.test(m.id)) out.set(m.id, m);
  return out;
}
