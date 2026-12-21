// THE SHARED DOMAIN CLASSIFIER — one signal table for every place that asks "whose domain is this
// text?": the dispatch routing advisory (hooks/domain-routing-advisory.mjs) and lesson attribution
// (lesson-attribution.mjs). Art -> Jen, design -> Civi, growth -> Dani. Engineering is NOT a text
// domain: it is defined by paths and actors (classifyPath -> dev, an implementer/architect dispatch).
//
// The threshold: a domain fires on ONE strong phrase or TWO distinct weak terms. Pure; the only
// dependency is the role registry (one memoized JSON read).

import { trackPersonaIds } from "./roles.mjs";
import { domainTable, idAlternation } from "./roles-derive.mjs";

// The signal table, one row per persona: its `domain` lexicon in .playdreams/personas/roles.json.
// `strong` = a phrase that alone identifies the domain (it names the domain's own artifact or
// practice, and no other domain uses it). `weak` = a term that is real evidence but also appears in
// neighbouring work, so it needs corroboration from a second distinct weak term. Data: adding a
// term, or a role, is a registry edit with a test, not a logic change.
export const DOMAINS = domainTable();

// An explicit, per-request user override of the domain default ("do it yourself", "skip Jen" …).
// Doctrine: never inferred from urgency or triviality — it has to be said. Every routing point
// (dispatch, write, answer) is silent when the request carries one.
const NAMES = idAlternation(trackPersonaIds());
export const OVERRIDE_RE = new RegExp(
  String.raw`\b(?:(?:just )?(?:answer|do|handle) (?:it|this|that) yourself|yourself,? (?:don'?t|do not) (?:route|dispatch)|skip (?:${NAMES}|the agent|the persona)|(?:don'?t|do not|no need to) (?:route|dispatch|involve|use) (?:to )?(?:${NAMES}|an agent|the agent)|without (?:${NAMES})|inline,? no agent)\b`,
  "i",
);

// Whole-term match: a term matches only at word boundaries, so "scope" does not fire on
// "scoped" and "aso" does not fire on "jason". Multi-word phrases tolerate any run of
// whitespace (a prompt may wrap mid-phrase).
function termRe(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i");
}

export const COMPILED = DOMAINS.map((d) => ({
  ...d,
  strongRe: d.strong.map((t) => [t, termRe(t)]),
  weakRe: d.weak.map((t) => [t, termRe(t)]),
}));

// The per-domain evidence in one text: which strong phrases and which DISTINCT weak terms hit.
export function scoreDomain(text, domain) {
  const compiled = COMPILED.find((d) => d.domain === domain) ?? domain;
  const hit = (pairs) => pairs.filter(([, re]) => re.test(text)).map(([t]) => t);
  const strong = hit(compiled.strongRe ?? []);
  const weak = hit(compiled.weakRe ?? []);
  return { strong, weak, fires: strong.length >= 1 || weak.length >= 2 };
}

/**
 * Which ONE domain a text belongs to. `{ domain: "art"|"design"|"growth"|null, multi, domains,
 * evidence }` — `domain` is set only when exactly one domain fires; `multi` when more than one
 * does (`domains` lists them). `evidence` names the hits per firing domain. Never throws.
 */
export function classifyDomain(text) {
  const s = String(text ?? "");
  const evidence = {};
  const domains = [];
  for (const d of COMPILED) {
    const r = scoreDomain(s, d.domain);
    if (!r.fires) continue;
    domains.push(d.domain);
    evidence[d.domain] = [...r.strong, ...r.weak];
  }
  return {
    domain: domains.length === 1 ? domains[0] : null,
    multi: domains.length > 1,
    domains,
    evidence,
  };
}
