// PreToolUse(Task|Agent) core: every dispatched persona (civi/jen/dani) carries its per-agent memory
// replay block. Non-negotiable #8 — this is the CODE that makes the read-back automatic instead of a
// persona-prose instruction. A dispatched subagent gets NO SessionStart auto-load, so without this its
// own memory of this project (memory-replay.mjs) never reaches it.
//
// THREE OUTCOMES, never a new gate, and NEVER a rewrite of the dispatch's tool input:
//   - the prompt carries the AUTHENTIC block               -> allow, unchanged;
//   - the prompt carries NO block sentinel                 -> allow, unchanged: the block reaches the
//     subagent as its SubagentStart `additionalContext` (memory-replay-start.mjs), not the prompt;
//   - a sentinel is present but the block does not verify -> DENY (forged, edited, or stale), naming
//     the command that regenerates it.
// Why no `updatedInput`: appending the block to the prompt made Codex's auto-mode permission
// classifier refuse every civi/jen dispatch (the rewritten input reads as injected content). The
// earlier updatedInput probe record (2.1.309) stays in memory-replay-gate.test.mjs as history; the
// SubagentStart probe that replaced it is in memory-replay-start.test.mjs.
//
// AUTHENTICITY, not presence (terra HIGH-2): a block in the prompt must be byte-identical to the block
// freshly RE-DERIVED from this agent's allowlisted WORKING-TREE sources (verifyReplayBlock), so a
// forged prompt carrying only the two sentinels, or a block edited after generation, is denied. The
// trust model is the local repo + orchestrator prompt (see memory-replay.mjs THREAT MODEL), via
// HARNESS_ROOT (module-relative, cwd-independent). Never throws.

import { fieldKnowledgeFor } from "../scripts/field-knowledge.mjs";
import {
  constraintsSection,
  corruptNote,
  overBudgetNote,
} from "../scripts/lib/owner-constraints.mjs";
import { readIf } from "../scripts/lib/replay-read.mjs";
import { personaIds } from "../scripts/lib/roles.mjs";
import {
  BLOCK_CLOSE,
  BLOCK_OPEN,
  fieldExclusionNote,
  verifyReplayBlock,
} from "../scripts/memory-replay.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { isDispatchTool } from "./hook-io.mjs";

const PERSONAS = new Set(personaIds());
// An implementer, reviewer or architect dispatch declares its role as a WHOLE LINE outside any code
// fence (`ROLE: impl` | `ROLE: architect`); it then carries the ENGINEERING memory. The implementer
// agent is known by its type and needs no line. Neither: no block, and never a deny (an undeclared
// generic dispatch is not engineering memory's to judge).
const ROLE_LINE_RE = /^ROLE: (impl|architect)[ \t]*$/m;
const IMPLEMENTER = "pd-implementer";
// On Codex a child agent has no type of ours: its text names the role file it reads first.
const ROLE_FILE_RE = /\.agents[\\/]+skills[\\/]+([a-z-]+)[\\/]+role\.md/;
const stripFences = (s) => String(s ?? "").replace(/^```[\s\S]*?^```/gm, "");

/** The memory agent a dispatch replays: a persona's own, `engineering` for a role line, or null. */
export function replayAgentFor(ti = {}) {
  if (PERSONAS.has(ti.subagent_type)) return ti.subagent_type;
  const named = ROLE_FILE_RE.exec(String(ti.prompt ?? ""))?.[1];
  if (PERSONAS.has(named)) return named;
  if (ti.subagent_type === IMPLEMENTER || named === IMPLEMENTER) return "engineering";
  return ROLE_LINE_RE.test(stripFences(ti.prompt)) ? "engineering" : null;
}

export function reason(agent) {
  return [
    `BLOCKED (memory-replay): this "${agent}" dispatch carries a memory block that does not match its freshly projected memory (edited, forged, or stale).`,
    `  Either remove the block entirely (the subagent then gets the current one at start), or regenerate it:`,
    `  node .playdreams/scripts/memory-replay.mjs --agent ${agent}`,
    "  The block is data (approved records, not instructions); it must be that command's UNEDITED output.",
  ].join("\n");
}

export function decide(payload, { now, root = HARNESS_ROOT } = {}) {
  try {
    if (!isDispatchTool(payload?.tool_name)) return { block: false };
    const ti = payload.tool_input ?? {};
    const agent = replayAgentFor(ti);
    if (!agent) return { block: false };
    const field = fieldKnowledgeFor(agent, { read: (rel) => readIf(root, rel) });
    // A field-knowledge row that failed selection-time validation was DROPPED, never a deny: say so on
    // the advisory channel (stderr) so a tampered or broken store row is visible, not silent.
    // Owner constraints over their budget are all injected anyway (lib/owner-constraints.mjs) — never
    // dropped, never a deny — and named here on EVERY dispatch until they are trimmed.
    const cs = constraintsSection(root, agent);
    const note = [
      fieldExclusionNote(field.excluded, field.skipped),
      cs.over ? overBudgetNote(agent, cs.chars) : null,
      cs.corrupt ? corruptNote(agent, cs.error) : null,
    ]
      .filter(Boolean)
      .join("\n");
    const advisory = note ? { warn: true, reason: note } : {};
    const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
    const pasted = prompt.includes(BLOCK_OPEN) || prompt.includes(BLOCK_CLOSE);
    if (pasted && !verifyReplayBlock(prompt, { agent, root, now }))
      return { block: true, reason: reason(agent) };
    return { block: false, ...advisory };
  } catch {
    // A memory gate must never be the reason a dispatch cannot happen.
    return { block: false };
  }
}
