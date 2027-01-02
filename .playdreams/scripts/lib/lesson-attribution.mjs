// LESSON ATTRIBUTION — code, not text. A `lesson:` line carries no role; the owner it is filed under
// is computed here from the shared domain classifier and the source of the line. First rule wins:
//
//   1. exactly one domain fires (art/design/growth) -> that domain's owner (Jen/Civi/Dani), whoever
//      wrote the line (a Jen dispatch that learned a growth fact files it under Dani);
//   2. no domain fires and the source is a persona dispatch -> that dispatch's agent;
//   3. no domain fires otherwise (implementer, architect, GDS, general-purpose, main session) ->
//      `engineering`, engine forced to the project's engine; no known engine -> not staged;
//   4. more than one domain fires -> the dispatch's agent when it is among them, else not staged.
//
// Pure: the project engine is passed in (telemetry.mjs readContext at the call site).
import { classifyDomain } from "./domain-classifier.mjs";
import { personaIds } from "./roles.mjs";
import { domainOwner } from "./roles-derive.mjs";

export const DOMAIN_OWNER = domainOwner(undefined, { personasOnly: true });
const PERSONA_AGENTS = personaIds();
const CONCRETE_ENGINES = ["godot", "unity", "web"];
const OWNER_DOMAIN = Object.fromEntries(Object.entries(DOMAIN_OWNER).map(([d, o]) => [o, d]));

/** The persona a dispatch ran as, or null (implementer, generic agent, main session). */
export function personaOf(source, subagentType) {
  if (source !== "dispatch") return null;
  const t = String(subagentType ?? "")
    .trim()
    .toLowerCase();
  return PERSONA_AGENTS.includes(t) ? t : null;
}

/**
 * `{ role, engine }` for a staged line, or `{ drop }` naming why it is not staged
 * (`no-engine` | `multi-domain`). `lineEngine` is the engine the line named (null = any).
 */
export function attribute({ source, subagentType, claim, projectEngine, lineEngine = null }) {
  const persona = personaOf(source, subagentType);
  const c = classifyDomain(claim);
  const keepEngine = lineEngine ?? "any";
  if (c.domain) return { role: DOMAIN_OWNER[c.domain], engine: keepEngine };
  if (c.multi) {
    if (persona && c.domains.includes(OWNER_DOMAIN[persona]))
      return { role: persona, engine: keepEngine };
    return { drop: "multi-domain" };
  }
  if (persona) return { role: persona, engine: keepEngine };
  const engine = String(projectEngine ?? "").toLowerCase();
  if (!CONCRETE_ENGINES.includes(engine)) return { drop: "no-engine" };
  return { role: "engineering", engine };
}
