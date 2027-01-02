// feature-contract-provenance — the two Stage-3 checks feature-contract.mjs runs beside its writes.
//
// matchQuote: may a rule quote claim `provenance: direct`? Only when the archive holds it: a whole
// archived feedback comment, one of its lines or sentences, or an owner prompt (whole, line or
// sentence) recorded as a hash by hooks/prompt-record.mjs. Matching is on normalized text (case,
// whitespace, surrounding quotes and end punctuation ignored).
//
// revalidateReport: what changed in a contract since a dispatch was pinned to revision `pinned`
// (the `revision` in the injected FEATURE CONTRACT header / the dispatch row's featurePins).
// Per-revision history is stored IN the contract — each clause carries `addedRevision` and, once
// replaced, `supersededRevision`; each check its last-write `revision`. The contract is the
// committed, portable record (the event store is machine-local and gitignored), and two integers
// per clause are enough to diff any pin against the current revision without replaying history.
import { ContractError, PROVENANCE } from "./feature-contract-core.mjs";
import { eventsRoot, isOwnerFeedback, readEvents } from "./feature-events-store.mjs";
import { matchPrompt, normalizeQuote, textPieces } from "./owner-prompts.mjs";

/**
 * { via: "feedback", seq, source } | { via: "prompt", at, session } | null. Only hook-captured
 * feedback from an `owner` comment counts (isOwnerFeedback); CLI-appended or non-owner feedback
 * never makes a quote direct — `{ via: "unverified", seq }` reports that it only matched such a row.
 */
export function matchQuote(root, quote) {
  const want = normalizeQuote(quote);
  if (!want) return null;
  let unverified = null;
  for (const e of readEvents(root)) {
    if (e.kind !== "feedback" || e.elided || typeof e.text !== "string") continue;
    if (!textPieces(e.text).includes(want)) continue;
    if (isOwnerFeedback(e)) return { via: "feedback", seq: e.seq, source: e.source };
    unverified ??= { via: "unverified", seq: e.seq };
  }
  const p = matchPrompt(root, quote);
  return p ? { via: "prompt", at: p.at, session: p.session ?? null } : unverified;
}

const NON_DIRECT = PROVENANCE.filter((p) => p !== "direct");
const refuse = (msg) => {
  throw new ContractError("PROVENANCE", msg);
};

const NO_PROMPTS =
  "On Codex typed words prove only a memory entry, so here they are second-hand. ";

/** { provenance, evidence } for an add: direct only when the archive holds the quote; others need --note. */
export function provenanceOf(root, quote, flags) {
  const declared = flags.provenance ?? "direct";
  if (!PROVENANCE.includes(declared)) refuse(`--provenance must be one of ${PROVENANCE.join("|")}`);
  if (declared !== "direct") {
    if (!flags.note || !String(flags.note).trim())
      refuse(`--provenance ${declared} needs --note "<where the words came from>"`);
    return { provenance: declared, evidence: null };
  }
  const m = matchQuote(eventsRoot(root), quote);
  if (m?.via === "unverified")
    refuse(
      `provenance direct refused: the quote matches only feedback seq ${m.seq}, which is unverified ` +
        "(CLI-appended, or not an owner comment). Record it with --provenance second-hand --note " +
        '"<where it came from>"',
    );
  if (!m)
    refuse(
      "provenance direct refused: the quote matches no archived feedback comment (whole, line or " +
        `sentence) and no recorded owner prompt line or sentence. ${NO_PROMPTS}Quote the owner's words exactly, or ` +
        `record it honestly with --provenance ${NON_DIRECT.join("|")} --note "<where it came from>"`,
    );
  return { provenance: "direct", evidence: m };
}

/** { changed, lines } — the clauses added / superseded and checks written since `pinned`. Pure. */
export function revalidateReport(c, pinned) {
  const cur = c.revision ?? 0;
  const lines = [`REVALIDATE ${c.feature} — pinned revision ${pinned}, current revision ${cur}`];
  if (pinned >= cur) {
    lines.push("No change since the pin.");
    return { changed: false, lines };
  }
  const known = (n) => Number.isInteger(n);
  const added = c.clauses.filter((k) => known(k.addedRevision) && k.addedRevision > pinned);
  const superseded = c.clauses.filter(
    (k) => known(k.supersededRevision) && k.supersededRevision > pinned,
  );
  const unknown = c.clauses.filter((k) => !known(k.addedRevision));
  const checks = c.checks.filter((k) => known(k.revision) && k.revision > pinned);
  const ruleOf = (k) => c.rules.find((r) => r.id === k.rule);
  for (const k of added) {
    const tag = k.status === "exception" ? `exception to ${k.exceptionOf}` : k.status;
    lines.push(
      `ADDED r${k.addedRevision} ${k.id} [${tag}] ${k.expect} — checks: ${k.checks?.join(", ") || "none"}`,
    );
    const r = ruleOf(k);
    if (r)
      lines.push(
        `  rule ${r.id} (${r.source}, ${r.provenance}): ${r.quote.split("\n").join(" / ")}`,
      );
  }
  for (const k of superseded)
    lines.push(`SUPERSEDED r${k.supersededRevision} ${k.id} -> ${k.supersededBy} (${k.expect})`);
  for (const k of checks)
    lines.push(
      `CHECK r${k.revision} ${k.id} ${k.kind}${k.required ? "" : " (optional)"} ${k.target} -> ${k.clauses.join(", ")}`,
    );
  if (unknown.length)
    lines.push(
      `UNKNOWN revision (written before revision tracking): ${unknown.map((k) => k.id).join(", ")} — treat as possibly new`,
    );
  const ids = new Set([...added.map((k) => k.id), ...superseded.map((k) => k.supersededBy)]);
  const req = c.checks.filter(
    (k) => k.required && (k.clauses.some((x) => ids.has(x)) || checks.includes(k)),
  );
  lines.push(
    `Checks to run before merging: ${req.length ? req.map((k) => k.id).join(", ") : "none linked"}`,
  );
  if (added.length || superseded.length)
    lines.push(
      `Re-render the live contract: node .playdreams/scripts/feature-contract.mjs render ${c.feature}`,
    );
  const changed = added.length + superseded.length + checks.length + unknown.length > 0;
  if (!changed) lines.push("Only rules, paths or other metadata changed since the pin.");
  return { changed, lines };
}
