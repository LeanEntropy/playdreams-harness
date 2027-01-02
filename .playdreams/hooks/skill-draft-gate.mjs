// skill-draft-gate — a Stop gate that makes an approved skill gap actually get drafted. An approval
// prints the drafting dispatch; this is what keeps it from being forgotten. It blocks the turn ONCE
// per gap with the full dispatch, then never again for that gap: `draftNudgedAt` is stamped BEFORE
// the block is returned, and a gap whose stamp cannot be written is not blocked at all, so the gate
// can never trap a session. Considered: `accepted-open` gaps with no `installed` checkpoint, no
// staged draft and no `draftNudgedAt`. The SessionStart status line keeps naming the gap afterwards.
import nodeFs from "node:fs";
import { join } from "node:path";
import { writeCandidate } from "../scripts/lesson-events.mjs";
import { briefPath, draftPath, subagentFor } from "../scripts/lib/skill-offers.mjs";
import { GAP_TASK_TYPE, gapCandidates, routerTier, stripControl } from "../scripts/skill-gap.mjs";

const ROUTER = `node .playdreams/scripts/model-router.mjs ${GAP_TASK_TYPE}`;

function owesDraft(root, c, fsLike) {
  return (
    c.status === "accepted-open" &&
    !c.installed &&
    !c.draftNudgedAt &&
    !fsLike.existsSync(join(root, draftPath(c.id)))
  );
}

/** The block reason: the whole dispatch, so the turn that continues can run it without a lookup. */
export function draftReason(c, tier) {
  const name = stripControl(String(c.proposedName ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  const model = tier ? `${tier}   (${ROUTER})` : `resolve it first: ${ROUTER}`;
  return [
    `Skill gap ${c.id} "${name}" was approved, but no skill draft exists yet. Dispatch it now (this reminder fires once):`,
    `  subagent: ${subagentFor(c.role)}`,
    `  model: ${model}`,
    `  prompt: run the skill-authoring skill on the brief at ${briefPath(c.id)}; write only ${draftPath(c.id)}`,
    `  then: node .playdreams/scripts/skill-install.mjs install ${c.id}`,
    `  (brief missing? node .playdreams/scripts/skill-author.mjs brief ${c.id})`,
  ].join("\n");
}

/**
 * `{block:false}` or `{block:true, gapId, payload:{decision:"block", reason}}`. `stamp:false` (the
 * runtime's loop guard is up, so the block will be stood down) evaluates without recording, so the
 * nudge is not spent on a turn that cannot show it.
 */
export function runSkillDraftGate({
  cwd = process.cwd(),
  fsLike = nodeFs,
  now = () => new Date().toISOString(),
  resolveTier = () => routerTier(),
  stamp = true,
} = {}) {
  const c = gapCandidates(cwd, { fsLike }).find((g) => owesDraft(cwd, g, fsLike));
  if (!c) return { block: false };
  if (stamp) {
    try {
      writeCandidate(cwd, { ...c, draftNudgedAt: now() }, { fsLike });
    } catch {
      return { block: false }; // an unstampable store would block every turn: fail open instead
    }
  }
  let tier = "";
  try {
    tier = String(resolveTier() ?? "").trim();
  } catch {
    tier = "";
  }
  return {
    block: true,
    gapId: c.id,
    payload: { decision: "block", reason: draftReason(c, tier) },
  };
}
