// THE LEXICAL RULE behind memory-transcript-audit.mjs: is an approved memory record backed by,
// contradicted by, or absent from this project's own transcripts? Pure — no fs, no index, no model.
//
//   1. KEY TERMS. tokenize() (the transcript index's own tokenizer) over the record's heading (date
//      dropped) and body; drop stopwords, tokens under 4 chars and pure numbers; rank
//      identifier-shaped terms (a `.`, `/`, `_`, `-`, digit or camelCase hump) first, then longer
//      words; keep the top KEY_TERMS. A record with fewer than MIN_TERMS makes no checkable claim
//      and is `unchecked`.
//   2. EVIDENCE. A transcript sentence (split on . ! ? ; and newlines) that holds at least
//      need = max(2, ceil(terms / 2)) of the key terms. A message that merely COPIES the record (the
//      replay block in a dispatch prompt, or the record's own opening words) is never evidence.
//   3. POLARITY. A sentence is negative when it carries a negation or reversal cue (NEG_RE). The
//      record's polarity is that of its own sentence holding the most key terms.
//   4. VERDICT. `contradicted` when an evidence sentence from the record's date or later has the
//      OPPOSITE polarity (a later statement disagrees); otherwise `supported` when any evidence
//      sentence has the SAME polarity; otherwise `no-evidence`.
//
// It is a cue detector, not a judge: "contradicted" means "a later sentence about the same terms
// flips negation", which the owner reads and decides. Nothing here changes a record.
import { tokenize } from "../transcript-query.mjs";

export const KEY_TERMS = 6;
export const MIN_TERMS = 3;
export const NEG_RE =
  /\b(?:not|no|never|none|cannot|can't|don't|doesn't|didn't|isn't|aren't|wasn't|won't|shouldn't|no longer|stop(?:ped)?|avoid|removed|reverted|wrong|incorrect|false|broken|instead)\b|n't\b/i;
const STOP = new Set(
  (
    "this that with from have been were will would should could they them their there then than " +
    "when what which while where into onto also only just more most some such very each every " +
    "about after before over under again once here because does done make made uses used using " +
    "like keep kept said says note notes record records approved lesson lessons agent agents"
  ).split(" "),
);
const IDENT_RE = /[./_\-\d]|[a-z][A-Z]/;
const norm = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The record's distinctive terms, identifier-shaped first. */
export function keyTerms(record) {
  const text = `${String(record.heading ?? "")
    .replace(/^#+\s*/, "")
    .replace(/\d{4}-\d{2}-\d{2}/g, "")}\n${record.body ?? ""}`;
  const seen = new Set();
  const cands = [];
  for (const raw of String(text).match(/[A-Za-z0-9_./\\:+#@-]{2,}/g) ?? []) {
    for (const t of tokenize(raw)) {
      if (t.length < 4 || STOP.has(t) || /^\d+$/.test(t) || seen.has(t)) continue;
      seen.add(t);
      cands.push({
        t,
        ident: IDENT_RE.test(raw) && raw.toLowerCase().includes(t),
        i: cands.length,
      });
    }
  }
  return cands
    .sort((a, b) => b.ident - a.ident || b.t.length - a.t.length || a.i - b.i)
    .slice(0, KEY_TERMS)
    .map((c) => c.t);
}

export const sentences = (text) =>
  String(text ?? "")
    .split(/[.!?;\n]+(?:\s|$)|\n/)
    .map((s) => s.trim())
    .filter(Boolean);

const termsIn = (sentence, terms) => {
  const toks = new Set(tokenize(sentence));
  return terms.filter((t) => toks.has(t)).length;
};
export const isNegative = (s) => NEG_RE.test(String(s));

/** The record's own claim sentence: the one holding the most key terms. */
export function claimSentence(record, terms) {
  let best = "";
  let n = -1;
  for (const s of sentences(record.body)) {
    const k = termsIn(s, terms);
    if (k > n) [best, n] = [s, k];
  }
  return best;
}

/** A hit that only repeats the record (the replay block, or the record's opening words). */
export function isCopy(text, record, blockOpen) {
  const t = norm(text);
  if (blockOpen && t.includes(norm(blockOpen))) return true;
  const head = norm(record.body).slice(0, 60);
  return head.length >= 20 && t.includes(head);
}

/**
 * Classify one record against its search hits (`{ text, ts, source }`). Returns
 * `{ verdict, terms, claim, evidence: [{ source, ts, sentence, agrees }] }`.
 */
export function classifyRecord(record, hits = [], { blockOpen = null, maxEvidence = 3 } = {}) {
  const terms = keyTerms(record);
  if (terms.length < MIN_TERMS) return { verdict: "unchecked", terms, claim: "", evidence: [] };
  const need = Math.max(2, Math.ceil(terms.length / 2));
  const claim = claimSentence(record, terms);
  const negClaim = isNegative(claim);
  const since = (String(record.heading ?? "").match(/\d{4}-\d{2}-\d{2}/) ?? [""])[0];
  const evidence = [];
  for (const h of hits) {
    if (!h?.text || isCopy(h.text, record, blockOpen)) continue;
    for (const s of sentences(h.text)) {
      if (termsIn(s, terms) < need) continue;
      evidence.push({
        source: h.source,
        ts: h.ts ?? null,
        sentence: s.slice(0, 240),
        agrees: isNegative(s) === negClaim,
      });
    }
  }
  const later = (e) => !since || !e.ts || String(e.ts).slice(0, 10) >= since;
  const against = evidence.filter((e) => !e.agrees && later(e));
  const pro = evidence.filter((e) => e.agrees);
  const verdict = against.length ? "contradicted" : pro.length ? "supported" : "no-evidence";
  const shown = verdict === "contradicted" ? against : pro;
  return { verdict, terms, claim: claim.slice(0, 240), evidence: shown.slice(0, maxEvidence) };
}
