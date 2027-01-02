// skill-offers — what a skill gap says to its user. Pure: no lesson-store import, no fs. A `proposed`
// gap is an OFFER (the one question a project asks: write this skill?); an `accepted-open` gap is a
// STATUS line naming the next command until the skill is installed and the gap closed.
import { personaIds } from "./roles.mjs";
export const DRAFTS_DIR = ".playdreams/var/skill-drafts";

export const draftPath = (id) => `${DRAFTS_DIR}/${id}/SKILL.md`;
export const briefPath = (id) => `${DRAFTS_DIR}/${id}/brief.md`;

const PERSONAS = new Set(personaIds());
/** Who drafts the skill: the gap's owner persona, else a general-purpose subagent. */
export const subagentFor = (role) => (PERSONAS.has(role) ? role : "general-purpose");

const AUTHOR = "node .playdreams/scripts/skill-author.mjs";
const INSTALL = "node .playdreams/scripts/skill-install.mjs install";
const isControl = (code) => code < 32 || code === 127;
// One line, no control characters: a name came from telemetry rows, so it is data.
const clean = (s) =>
  [...String(s ?? "")]
    .map((ch) => (isControl(ch.charCodeAt(0)) ? (ch === "\n" || ch === "\t" ? " " : "") : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

function statusLine(c, exists) {
  const name = clean(c.proposedName);
  if (c.installed)
    return `[skills] ${c.id} "${name}" installed; completion owed — ${INSTALL} ${c.id}`;
  if (exists(draftPath(c.id)))
    return `[skills] ${c.id} "${name}" draft staged; install owed — ${INSTALL} ${c.id}`;
  return `[skills] ${c.id} "${name}" accepted; draft owed — dispatch: ${AUTHOR} brief ${c.id}`;
}

/** One `[skills]` line per proposed gap (the offer) and per accepted-open gap (what it still owes). */
export function offerLines(candidates, { exists = () => false } = {}) {
  const out = [];
  for (const c of candidates ?? []) {
    if (c?.kind !== "skill-gap") continue;
    if (c.status === "proposed")
      out.push(
        `[skills] no skill covers "${clean(c.proposedName)}" (${c.id}) — write it as a skill for this project? yes: ${AUTHOR} approve ${c.id} --by user · no: ${AUTHOR} decline ${c.id} --reason "…"`,
      );
    else if (c.status === "accepted-open") out.push(statusLine(c, exists));
  }
  return out;
}
