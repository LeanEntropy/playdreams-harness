// ROUTE TO THE HARNESS OWNER — in a game project nothing lesson-shaped is put in front of the
// project's user; it goes to the harness owner's channel automatically:
//
//   harness lesson    -> the insight queue (appendInsight, the lesson's own insight record)
//   architect lesson  -> the insight queue as a `gotcha` (this-project scope; recurrence promotes it)
//   skill gap         -> the insight queue as a `tool-gap`
//   persona lesson    -> re-staged as an agent lesson (`lesson: [rule universal] …`) through the
//                        normal automatic path (checks, local apply, outbox); a claim that does not
//                        fit the line grammar is refused there and recorded in withheld.jsonl
//
// The candidate becomes `routed` (with where it went) and any Companion page that asked the user
// about it is retired. Used by the add path in projects, by skill-gap-detect --propose, and at Stop
// for candidates an older harness left pending. Only the dev repo (lib/dev-repo.mjs) decides by hand.
import nodeFs from "node:fs";
import { join } from "node:path";
import { COMPANION_DIR } from "../decision-companion.mjs";
import { appendInsight } from "../harness-insights.mjs";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { insightFor } from "../lesson-routes.mjs";
import { knowledgeRoles } from "./roles.mjs";

const AGENT_KINDS = ["agent-lesson", "agent-finding"];
const PERSONA_ROLES = knowledgeRoles();
const one = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** The insight a non-persona candidate becomes, or null for a persona lesson. */
export function insightOf(c) {
  if (c.kind === "skill-gap")
    return {
      category: "tool-gap",
      observation: one(
        `skill gap "${c.proposedName}" (${c.role}): nothing covered "${c.queryKey}"`,
      ),
      suggestion: one(`author ${c.destination ?? c.proposedName}`),
      severity: "minor",
      scope: "any-project",
    };
  if (c.role === "harness") return insightFor({ ...c, scope: c.scope || "any-project" });
  if (c.role === "architect")
    return {
      category: "gotcha",
      observation: one(c.lesson),
      suggestion: "",
      severity: "info",
      scope: "this-project",
    };
  return null;
}

function retirePage(root, c, fsLike) {
  const slug = c.companion?.slug;
  if (!slug || !/^[a-z0-9-]+$/i.test(slug)) return;
  for (const rel of [join("pages", `${slug}.page.json`), `${slug}.html`])
    fsLike.rmSync(join(root, COMPANION_DIR, rel), { force: true });
}

function markRouted(root, c, to, { fsLike, now }) {
  retirePage(root, c, fsLike);
  writeCandidate(root, { ...c, status: "routed", routedAt: now(), routedTo: to }, { fsLike });
}

/** Route a harness/architect lesson or a skill gap to the insight queue, synchronously, or null. */
export function routeInsight(
  root,
  c,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const insight = insightOf(c);
  if (!insight) return null;
  const r = appendInsight(insight, { root, fsLike });
  const to = `insight ${r.fingerprint}${r.skipped ? " (already queued)" : ""}`;
  markRouted(root, c, to, { fsLike, now });
  return { id: c.id, to };
}

/** Route one candidate. `{ id, to }`. Persona lessons need the async staging path. */
export async function routeToOwner(
  root,
  c,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const viaInsight = routeInsight(root, c, { fsLike, now });
  if (viaInsight) return viaInsight;
  if (!PERSONA_ROLES.includes(c.role)) return { id: c.id, to: null };
  const { stageLessons } = await import("./agent-lesson-stage.mjs");
  const s = await stageLessons({
    root,
    source: "dispatch",
    subagentType: c.role === "engineering" ? "" : c.role,
    text: `lesson: [rule universal] ${one(c.lesson)}`,
    edge: `routed:${c.id}`,
    session: String(c.session ?? ""),
    fsLike,
    now,
  });
  const to = s.staged.length
    ? `agent lesson ${s.staged[0]}`
    : `not staged (${Object.keys({ ...s.dropped, ...(s.refused ? { refused: 1 } : {}) }).join(", ") || "duplicate"})`;
  markRouted(root, c, to, { fsLike, now });
  return { id: c.id, to };
}

/** Route every pending non-agent candidate. `{ routed: [ids], to: {id: where} }`. */
export async function routePending(root, opts = {}) {
  const out = { routed: [], to: {} };
  for (const c of readCandidates(root, { fsLike: opts.fsLike ?? nodeFs })) {
    // A skill gap stays in the project as an offer to its user (skill-author.mjs); insightOf keeps
    // its skill-gap branch only for gaps an older harness already routed.
    if (c.status !== "proposed" || AGENT_KINDS.includes(c.kind) || c.kind === "skill-gap") continue;
    const r = await routeToOwner(root, c, opts);
    if (!r.to) continue;
    out.routed.push(c.id);
    out.to[c.id] = r.to;
  }
  return out;
}
