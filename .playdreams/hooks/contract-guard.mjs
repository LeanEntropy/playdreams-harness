// contract-guard — PreToolUse core (routed by pretool-dispatch for Write/Edit). Two refusals:
//   1. a feature contract (`*.contract.json`) is written ONLY by feature-contract.mjs, which keeps
//      rules append-only, bumps the revision under the owner-token lock and writes the main checkout;
//   2. THE GOLDEN GUARD: an approved integrated-screen reference (`docs/features/<ID>/reference/…`)
//      is written ONLY by feature-reference.mjs approve, after an owner approval. A direct Write/Edit
//      there is denied; `reference/candidate-*/` stays writable (proposals are not goldens).
//
// A guardrail, not a trust boundary: a shell redirect or a script assembling the path is not seen
// here. The verifier (lib/feature-reference-core.mjs verifyIntegratedReference) recomputes every
// reference manifest and requires its `reference-approved` event, so a golden regenerated any other
// way fails there regardless of how it was written.
const CONTRACT_RE = /\.contract\.json$/i;
// docs/features/<ID>/reference/<first segment>/… anywhere in the path (absolute or relative).
const REFERENCE_RE = /(?:^|\/)docs\/features\/[^/]+\/reference\/([^/]+)(?:\/|$)/i;

/** The reference sub-path a file path writes into, or null when it is not under a reference dir. */
export function referenceTarget(filePath) {
  const fp = String(filePath ?? "").replaceAll("\\", "/");
  const m = REFERENCE_RE.exec(fp);
  return m ? { first: m[1] } : null;
}

export function decide(payload) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Write" && tool !== "Edit") return { block: false };
  const fp = String(payload?.tool_input?.file_path ?? "").replaceAll("\\", "/");
  const base = fp.split("/").pop() ?? "";
  if (CONTRACT_RE.test(base))
    return {
      block: true,
      reason:
        `${base} is a feature contract — never Write/Edit it directly; use feature-contract.mjs ` +
        "(node .playdreams/scripts/feature-contract.mjs add|clause|paths|check …). " +
        "Rules are append-only and every write bumps the revision under the contract lock.",
    };
  const ref = referenceTarget(fp);
  if (ref && !/^candidate-\d+$/i.test(ref.first))
    return {
      block: true,
      reason:
        `${fp} is inside an approved feature reference (golden) — never Write/Edit it. Propose a new ` +
        "candidate (node .playdreams/scripts/feature-reference.mjs propose --feature <ID> --scenario <s>) " +
        "and promote it with `feature-reference.mjs approve` once the owner approves it.",
    };
  return { block: false };
}
