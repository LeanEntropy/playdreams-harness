// THE QUERY KEY — one normalization, so the same question asked three ways is ONE group.
//
// "hex grid layout", "how do I lay out a hex grid?" and "hex-grid layout in Godot" are the same
// unanswered question, and a detector that keys on the raw string sees three singletons and
// proposes nothing. So: tokenize the way the transcript index does (identifiers split on
// separators and camel-case humps), drop stopwords and composites, sort, and cap — the key is a
// SET rendered deterministically, not a phrase.
//
// PURE: node builtins plus the shared tokenizer, no fs, no CLI.
import { tokenize } from "./transcript-search.mjs";

// Words that carry no topic. Kept short on purpose: an over-eager stopword list quietly merges
// distinct gaps, which is worse than a slightly noisier key.
export const STOPWORDS = new Set([
  "and",
  "any",
  "are",
  "best",
  "can",
  "does",
  "for",
  "from",
  "get",
  "give",
  "help",
  "how",
  "into",
  "its",
  "make",
  "need",
  "not",
  "our",
  "please",
  "quick",
  "some",
  "that",
  "the",
  "then",
  "there",
  "this",
  "use",
  "using",
  "want",
  "way",
  "what",
  "when",
  "where",
  "which",
  "with",
  "you",
  "your",
]);

// A token under three characters is a preposition or an abbreviation, never a topic.
export const MIN_TOKEN_LEN = 3;
// The key is sorted, so the cap keeps the LEXICALLY first tokens; a long query still keys stably.
export const MAX_KEY_TOKENS = 8;

/**
 * Topic tokens for a piece of text: lower-cased, composites dropped (only the pure alphanumeric
 * parts survive, so `hex-grid` and `hex grid` normalize identically), stopwords and short tokens
 * dropped, duplicates dropped. Order is the text's; `queryKey` is what sorts.
 */
export function normalizeTokens(text) {
  const out = [];
  const seen = new Set();
  for (const t of tokenize(text)) {
    if (!/^[a-z0-9]+$/.test(t)) continue;
    if (t.length < MIN_TOKEN_LEN || STOPWORDS.has(t) || /^\d+$/.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** The grouping key: normalized topic tokens, sorted and capped, space-joined. "" when empty. */
export function queryKey(text) {
  return normalizeTokens(text).sort().slice(0, MAX_KEY_TOKENS).join(" ");
}

/** A readable slug for the proposed skill: the query's OWN word order, capped. */
export const SLUG_TOKENS = 5;
export function slugFor(text) {
  return normalizeTokens(text).slice(0, SLUG_TOKENS).join("-");
}
