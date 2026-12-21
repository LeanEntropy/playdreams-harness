// PreToolUse(Task) core: DOMAIN OWNERSHIP ROUTING, as an advisory nudge.
//
// Doctrine's default is that art goes to Jen, game/product design goes to Civi, and
// growth/marketing goes to Dani — handled by ADOPTING the persona or DISPATCHING the agent, never
// by the orchestrator doing it itself. The failure this exists to catch is the quiet one: the
// orchestrator hands a clearly art-shaped (or design-, or growth-shaped) job to a GENERIC agent —
// `general-purpose`, `claude`, `Explore`, `Plan`, or none at all — and the domain owner never sees
// the work. Non-negotiable #8 says a decidable rule belongs in code; this is the decidable half.
//
// IT NEVER BLOCKS. Routing intent is not recoverable from free text with anything like the
// confidence a denial needs (the same reasoning as model-routing-gate.mjs's "what is not
// decidable"), and a false block on real work is far worse than a missed nudge. So this core only
// ever returns `{block:false}` or `{block:false, warn, reason}` — the dispatcher prints `warn`
// notes to stderr on allow. Anything that throws returns a bare allow.
//
// THE THRESHOLD, and why it is shaped this way. A single ambiguous word ("theme", "icon", "scope")
// is not evidence — every engineering dispatch contains a few. So a domain fires only on either:
//   * ONE STRONG phrase — a multi-word term that names the domain's own artifact or practice
//     ("art direction", "game design document", "store listing"); or
//   * TWO DISTINCT weak terms from that domain — corroboration, not repetition (the same word
//     appearing five times still counts once).
// And a dispatch where MORE THAN ONE domain clears the threshold stays SILENT: a prompt talking
// about art AND design AND growth at once is almost always meta-work about the harness itself
// (this very file's dispatch would have tripped all three), not a single domain's job.
//
// Two more cases (agents KB Stage 4): a single-domain job sent to the WRONG domain agent (a design
// job to jen), and an implementation/review dispatch whose text holds a STRONG phrase of one domain
// (weak terms are everyday engineering vocabulary there, so they stay silent).
//
// Everything else resolves to silence: a dispatch routed to its own domain owner, an impl/review
// dispatch with only weak terms, and any explicit user override in the text ("just answer it
// yourself", "skip Jen") — because the rule is a DEFAULT the user may override per request, not a
// law. A firing dispatch records one `domain-route` telemetry event (enums only).
import { resolveActor } from "../scripts/lib/actor.mjs";
import {
  COMPILED,
  classifyDomain,
  OVERRIDE_RE,
  scoreDomain,
} from "../scripts/lib/domain-classifier.mjs";
import { DOMAIN_OWNER, recordRoute } from "../scripts/lib/domain-route.mjs";
import { isDispatchTool } from "./hook-io.mjs";

// Generic dispatch targets. A Task with one of these (or with no subagent_type at all) is the only
// thing this core looks at; a dispatch already aimed at a real domain agent is by definition fine.
const GENERIC_AGENTS = new Set(["", "general-purpose", "claude", "explore", "plan"]);

// What the dispatch IS, per its own label + prompt. Implementation and code review live on their
// own lane (fresh impl dispatch, separate review dispatch) and are never Jen/Civi/Dani work.
const IMPL_INTENT_RE =
  /\b(?:implement|implementation|refactor|debug|bugfix|hotfix|revie(?:w|wer|wing)|unit test|regression|compile|typecheck)\b/i;

// The explicit per-request override (OVERRIDE_RE) lives in the shared classifier.

// The signal table, the whole-term matcher and the per-domain scorer live in the shared classifier
// (scripts/lib/domain-classifier.mjs), which lesson attribution also uses. Re-exported here so every
// existing import site keeps working.
export { DOMAINS, scoreDomain } from "../scripts/lib/domain-classifier.mjs";

export function isGenericAgent(subagentType) {
  return GENERIC_AGENTS.has(
    String(subagentType ?? "")
      .trim()
      .toLowerCase(),
  );
}

export function reason(match, sentTo = null) {
  const evidence = [...match.strong, ...match.weak].slice(0, 4).join(", ");
  return [
    `ADVISORY (domain-routing): this looks like ${match.what} — ${match.agent} owns it by default${sentTo ? `, but it was sent to ${sentTo}` : ""}.`,
    `  Signals: ${evidence}.`,
    `  Route it: adopt ${match.command} for conversation + light work, or dispatch Task(subagent_type="${match.subagent}") for heavy work.`,
    "  The orchestrator handling it inline is the default this rule exists to prevent (harness-doctrine.md § Domain ownership).",
    "  If the user asked for it done without the agent, say so in the dispatch text and this note stops.",
  ].join("\n");
}

// An impl/review dispatch also declares itself with a whole `ROLE: impl|architect` line (wrapper).
const ROLE_LINE_RE = /^ROLE: (?:impl|architect)[ \t]*$/m;
// Inside an impl/review dispatch a strong phrase followed by a code noun names CODE ("the art
// direction loader"), not the domain's job, so it is not evidence there.
const CODE_NOUN =
  /\s+(?:loader|parser|resolver|module|file|script|schema|reader|writer|test|tests|validator|importer|exporter|class|function|hook)\b/i;

function strongOnly(text, impl) {
  const fired = [];
  for (const d of COMPILED) {
    const strong = d.strongRe
      .filter(([, re]) => {
        const g = new RegExp(re.source, "gi");
        for (let m = g.exec(text); m; m = g.exec(text)) {
          if (
            !impl ||
            !CODE_NOUN.test(text.slice(m.index + m[0].length, m.index + m[0].length + 20))
          )
            return true;
        }
        return false;
      })
      .map(([t]) => t);
    if (strong.length) fired.push({ ...d, strong, weak: [] });
  }
  return fired;
}

/**
 * The pure decision. Never blocks; returns `{block:false}` (silent) or `{block:false, warn, reason,
 * route}`. Fires on: a domain job sent to a GENERIC agent; a single-domain job sent to the WRONG
 * domain agent; an impl/review dispatch whose text has a STRONG phrase of exactly one domain.
 * With `record`, a firing writes one `domain-route` telemetry event (lib/domain-route.mjs).
 */
export function decide(payload, opts = {}) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const ti = payload.tool_input ?? {};
  const description = typeof ti.description === "string" ? ti.description : "";
  const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
  const text = `${description}\n${prompt}`;
  if (!text.trim()) return { block: false };
  if (OVERRIDE_RE.test(text)) return { block: false }; // an explicit per-request override
  const target = String(ti.subagent_type ?? "")
    .trim()
    .toLowerCase();
  let match = null;
  let sentTo = null;
  if (!isGenericAgent(target)) {
    const owned = COMPILED.find((d) => d.subagent === target);
    if (!owned) return { block: false }; // an implementer-type or unknown agent: not ours to judge
    const c = classifyDomain(text);
    if (!c.domain || c.domain === owned.domain) return { block: false };
    match = { ...COMPILED.find((d) => d.domain === c.domain), ...scoreDomain(text, c.domain) };
    sentTo = target;
  } else {
    const impl =
      IMPL_INTENT_RE.test(`${description} ${ti.subagent_type ?? ""}`) || ROLE_LINE_RE.test(prompt);
    const matches = impl
      ? strongOnly(text, true)
      : COMPILED.map((d) => ({ ...d, ...scoreDomain(text, d.domain) })).filter((m) => m.fires);
    // Exactly one domain, or nothing: two domains at once is meta-work about the harness itself.
    if (matches.length !== 1) return { block: false };
    match = matches[0];
  }
  if (opts.record) recordDispatch(payload, match.domain, opts);
  return { block: false, warn: true, reason: reason(match, sentTo), route: match.domain };
}

function recordDispatch(payload, domain, { append, track, root } = {}) {
  try {
    const at = root ?? (process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd());
    const { actor } = resolveActor(payload, { root: at, track });
    const fields = { point: "dispatch", domain, owner: DOMAIN_OWNER[domain], actor };
    recordRoute(fields, { root: at, ...(append ? { append } : {}) });
  } catch {
    /* advisory: a telemetry problem never affects the dispatch */
  }
}
