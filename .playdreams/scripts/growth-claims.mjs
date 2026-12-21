// growth-claims — every claim row Dani writes names its source (A33). A store plan once asserted
// unverified "truth fixes" and invented a feature claim that contradicted a recorded owner decision;
// free-text evidence let it through. The decidable part is the SHAPE: a claim row must cite a GDD
// section, a feature (file or id) or a decision id. Whether the cited source supports the claim stays
// the director's read. ADVISORY like the rest of growth-validate: uncited rows are warnings.
const CITE_RES = [
  /\bGDD(?:\.md)?\s*(?:§|#|section\s+)\s*[\w.-]+/i, // GDD §4.2 · docs/GDD.md#streaks · GDD section 3
  /\bdocs\/features\/[\w.-]+\.md\b/i, // docs/features/<file>.md
  /\bfeature:\s*[\w.-]+/i, // feature: <ID>
  /\bDL?-\d+\b/, // decision ids: D-<n> (decision-id.mjs) or a project's DL-<n>
];

const HOW =
  "cite `GDD §<section>`, `docs/features/<file>.md`, `feature: <ID>` or a decision id (D-<n> / DL-<n>) — an uncited claim never reaches store copy";

/** The first citation in `text`, or null when it cites nothing. */
export function claimCitation(text) {
  const s = String(text ?? "");
  for (const re of CITE_RES) {
    const m = re.exec(s);
    if (m) return m[0];
  }
  return null;
}

/** Warnings for growth-model claim rows with no citation: differentiator evidence + approvedClaims. */
export function uncitedClaimWarnings(model) {
  const p = model?.positioning ?? {};
  const out = [];
  for (const [i, d] of (p.differentiators ?? []).entries())
    if (d?.evidence && !claimCitation(d.evidence))
      out.push(
        `positioning.differentiators[${i}].evidence: "${d.evidence}" cites no GDD section, feature or decision id — ${HOW}.`,
      );
  for (const [i, c] of (p.approvedClaims ?? []).entries()) {
    const claim = typeof c === "string" ? c : c?.claim;
    const source = typeof c === "string" ? c : c?.source;
    if (!claimCitation(source))
      out.push(
        `positioning.approvedClaims[${i}]: "${claim}" cites no GDD section, feature or decision id — ${HOW}.`,
      );
  }
  return out;
}

/** Warnings for listing-notes rows under an "Approved claims" heading that cite nothing. */
export function listingNotesWarnings(text, label = "listing-notes.md") {
  const out = [];
  let inClaims = false;
  for (const [i, line] of String(text ?? "")
    .split(/\r?\n/)
    .entries()) {
    const h = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      inClaims = /\bapproved claims?\b/i.test(h[1]);
      continue;
    }
    const row = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)/.exec(line);
    if (inClaims && row && !/^\s{2,}\S/.test(line) && !claimCitation(row[1]))
      out.push(
        `${label}:${i + 1}: "${row[1]}" cites no GDD section, feature or decision id — ${HOW}.`,
      );
  }
  return out;
}
