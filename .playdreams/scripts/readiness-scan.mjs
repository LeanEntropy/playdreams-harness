// The text scans of readiness-claims.mjs: which phrases claim a resemblance, and which gate lines
// lost their non-claim suffix.

// THE LITERAL NON-CLAIM SUFFIXES (plan §5.3). A `node --test` asserts these are present and
// unaltered; changing one is a deliberate act, not a wording tidy-up.
export const NON_CLAIMS = {
  artWired: "wiring only; resemblance not evaluated",
  artDecency: "known broken-art detectors only",
};
export const CLAIM_WINDOW = 60;

const REFERENCE_WORDS = "reference|footage|original|source clip";
export const CLAIM_PATTERNS = [
  { id: "resembles", re: /\bresembles?\b/i },
  { id: "reference-faithful", re: /\breference[- ]faithful\b/i },
  { id: "faithful to the reference", re: /\bfaithful to the (reference|footage)\b/i },
  { id: "looks like the reference", re: /\blooks like the (reference|footage)\b/i },
  {
    id: "matches",
    re: new RegExp(
      `\\bmatch(es|ed|ing)?\\b[^\\n]{0,${CLAIM_WINDOW}}\\b(${REFERENCE_WORDS})\\b` +
        `|\\b(${REFERENCE_WORDS})\\b[^\\n]{0,${CLAIM_WINDOW}}\\bmatch(es|ed|ing)?\\b`,
      "i",
    ),
  },
];

export function scanArtifact(path, text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const p of CLAIM_PATTERNS) {
      const m = line.match(p.re);
      if (m) found.push({ path, line: i + 1, phrase: p.id, text: line.trim().slice(0, 160) });
    }
  });
  return found;
}

/** Every gate line an artifact carries must still carry its exact non-claim suffix. */
export function scanSuffixes(path, text) {
  const bad = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [gate, suffix] of Object.entries(NON_CLAIMS)) {
      if (!line.includes(`${gate}:`)) continue;
      if (!line.includes(suffix))
        bad.push({ path, line: i + 1, gate, expected: suffix, text: line.trim().slice(0, 160) });
    }
  });
  return bad;
}
