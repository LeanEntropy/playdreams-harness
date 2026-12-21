// design-provenance — THE IMPLEMENTATION CHECKPOINT for the reference lane. Before a line of game
// code or art, every design document the route's own stages wrote must carry provenance the
// measurement ledger backs. It runs the REAL gdd-provenance audit over the real docs with the real
// ledger, and returns a verdict.mjs verdict:
//
//   no design document  -> unverifiable (nothing to look at — you may not implement against nothing)
//   any audit problem    -> fail        (an untagged claim, an [observed] with no id or a ghost id)
//   an audit exception   -> unverifiable (fail-closed: an undecidable checkpoint never passes)
//   every doc clean       -> pass
//
// The gate (reference-production-gate) blocks code/art on anything but `pass`; a DESIGN DOCUMENT
// write is exempt from this verdict (D4) — the brief is authored and repaired there, so an invalid
// brief must stay editable.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditDocs } from "./gdd-provenance.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

const MEASUREMENTS = ".playdreams/var/reference/measurements.json";
const UNIT = "design document(s)";

// The documents the route's own stages write, that EXIST on disk (repo-relative, sorted).
export function designDocsFor({ root = "." } = {}) {
  const out = [];
  for (const rel of ["docs/game-brief.md", "docs/GDD.md"])
    if (existsSync(join(root, rel))) out.push(rel);
  const featuresDir = join(root, "docs", "features");
  if (existsSync(featuresDir))
    for (const e of readdirSync(featuresDir, { withFileTypes: true }))
      if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(`docs/features/${e.name}`);
  return out.sort();
}

export function designProvenanceVerdict({
  root = ".",
  state: _state,
  measurements = existsSync(join(root, MEASUREMENTS)) ? join(root, MEASUREMENTS) : null,
  audit = auditDocs,
} = {}) {
  const docs = designDocsFor({ root });
  if (!docs.length)
    return unverifiable(
      "no design document exists under docs/ — there is nothing whose provenance to check before implementation",
      { of: 0, unit: UNIT },
    );
  const problems = [];
  try {
    for (const rel of docs) {
      const r = audit(join(root, rel), { measurements, requireLedger: true });
      problems.push(...(r.problems ?? []));
    }
  } catch (e) {
    return unverifiable(`the design provenance audit threw: ${e?.message ?? e}`, {
      of: docs.length,
      unit: UNIT,
    });
  }
  if (problems.length)
    return verdict({ status: "fail", unit: UNIT, detail: problems.slice(0, 6).join(" | ") });
  return verdict({ status: "pass", checked: docs.length, of: docs.length, unit: UNIT });
}
