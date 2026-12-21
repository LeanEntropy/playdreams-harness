// AGENT-LESSON BOOKKEEPING — the small files the automatic lesson path keeps beside the candidates.
// Shared by staging (agent-lesson-stage.mjs), the automatic apply (lesson-offer.mjs applyStaged),
// the sweep and the local report. There is no consent machinery: the candidate file, the owner's
// log and the knowledge outbox are the whole state.
//
//   marks.jsonl     used / wrong / confirms / moved marks (local; read only by lesson-report.mjs)
//   withheld.jsonl  fingerprints kept local by an automatic check, with the reason (no claim text)
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { readCandidates, readJsonl } from "../lesson-events.mjs";
import { LESSONS_DIR } from "../paths.mjs";
import { knowledgeRoles } from "./roles.mjs";
import { displayNames } from "./roles-derive.mjs";

export const MARKS = `${LESSONS_DIR}/marks.jsonl`;
export const WITHHELD = ".playdreams/var/knowledge/withheld.jsonl";
export const AGENT_KIND = "agent-lesson";
export const FINDING_KIND = "agent-finding";
export const AGENT_KINDS = [AGENT_KIND, FINDING_KIND];
export const OWNER_NAMES = displayNames(knowledgeRoles());

export function append(root, rel, rec, fsLike = nodeFs) {
  const p = join(root, rel);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.appendFileSync(p, `${JSON.stringify(rec)}\n`);
}
export const readLines = (root, rel, fsLike = nodeFs) => readJsonl(join(root, rel), fsLike);

/** Every agent candidate (lessons and findings, any status). */
export const agentCandidates = (root, { fsLike = nodeFs } = {}) =>
  readCandidates(root, { fsLike }).filter((c) => AGENT_KINDS.includes(c.kind));

export function appendMark(
  root,
  mark,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  append(root, MARKS, { ts: now(), ...mark }, fsLike);
}
