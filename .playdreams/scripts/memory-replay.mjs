// PER-AGENT MEMORY: gathers what one agent of this project receives for one task and prints it as one
// delimited "records, not instructions" block (lib/memory-block.mjs has the order and the budget).
// Sources, a fixed list per role: its standing owner rules, its memory file (lib/agent-memory.mjs), the
// index of its old log (lib/memory-log-index.mjs), the pinned part of MEMORY.md, its research notes and
// the shipped field knowledge. Reads only; never throws.
//
//   node .playdreams/scripts/memory-replay.mjs --agent <role> [--task "<what the task is about>"]
//
// Subagents get the block at their start (hooks/memory-replay-start.mjs). A block pasted into a prompt
// must be this command's unedited output: the dispatch gate derives it again (verifyReplayBlock),
// for the words on its "Chosen for:" line. It checks against the working tree, not a commit.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fieldKnowledgeFor } from "./field-knowledge.mjs";
import {
  BLOCK_CLOSE,
  BLOCK_OPEN,
  buildBlock,
  REPLAY_CEILING,
  TASK_LABEL,
} from "./lib/memory-block.mjs";
import { chooseMemory } from "./lib/memory-choose.mjs";
import { taskOf } from "./lib/memory-select.mjs";
import { constraintsSection } from "./lib/owner-constraints.mjs";
import { fieldExclusionNote } from "./lib/replay-notes.mjs";
import { readIf } from "./lib/replay-read.mjs";
import { researchIndex } from "./lib/research-index.mjs";
import { agentLogs } from "./lib/roles-derive.mjs";
import { GAME_MEMORY, HARNESS_ROOT } from "./paths.mjs";

export { MEMORY_PINNED_BUDGET } from "./lib/memory-block.mjs";
export { LOG_TAIL_BUDGET, projectAgentMemory } from "./lib/memory-frozen.mjs";
export { selectRecords } from "./lib/memory-log-index.mjs";
export { BLOCK_CLOSE, BLOCK_OPEN, fieldExclusionNote, REPLAY_CEILING };

/** Every role with memory, and its log. */
export const AGENT_LOGS = agentLogs();

/** The project files one role's block is made of. */
export function replaySourcesFor(agent) {
  const log = AGENT_LOGS[agent] ?? null;
  return { agent, log, memory: GAME_MEMORY, sources: [log, GAME_MEMORY].filter(Boolean) };
}

/**
 * The block of `agent` for `task` (words, lib/memory-select.mjs taskOf), as buildBlock returns it plus
 * `fieldExcluded` and `fieldSkipped`. `space` is the room the delivery has left, `showTask` prints the
 * words. Without a task: standing rules, general entries and the lookup command.
 */
export function gatherSources(agent, opts = {}) {
  const { root = process.cwd(), task = [], space, showTask = false } = opts;
  const now = opts.now ?? new Date().toISOString();
  if (!AGENT_LOGS[agent]) return buildBlock({});
  const { matched, general, any, off } = chooseMemory(root, agent, { task, now });
  const read = (rel) => readIf(root, rel);
  const field = fieldKnowledgeFor(agent, { read });
  const r = buildBlock({
    role: agent,
    lookup: any,
    task: showTask ? task : [],
    matched,
    general,
    memoryContent: read(GAME_MEMORY),
    research: researchIndex(root, agent, { now }).text,
    field: { selected: field.selected.filter((x) => !off.has(x.id)) },
    constraints: constraintsSection(root, agent).text,
    space,
    now,
  });
  return { ...r, fieldExcluded: field.excluded, fieldSkipped: field.skipped };
}

const countOf = (s, sub) => s.split(sub).length - 1;

/** The one block in a prompt (each delimiter once, in order), or null. */
export function extractReplayBlock(promptText) {
  const s = String(promptText ?? "");
  if (countOf(s, BLOCK_OPEN) !== 1 || countOf(s, BLOCK_CLOSE) !== 1) return null;
  const start = s.indexOf(BLOCK_OPEN);
  const end = s.indexOf(BLOCK_CLOSE) + BLOCK_CLOSE.length;
  return end > start ? s.slice(start, end) : null;
}

export const hasReplayBlock = (promptText) => extractReplayBlock(promptText) !== null;

/** true when the prompt's block is exactly what this project gives `agent` for the block's own words. */
export function verifyReplayBlock(promptText, { agent, root = HARNESS_ROOT, now } = {}) {
  try {
    const found = extractReplayBlock(promptText);
    if (found === null) return false;
    const line = found.split("\n").find((l) => l.startsWith(TASK_LABEL));
    const task = line ? line.slice(TASK_LABEL.length).split(" ") : [];
    return found === gatherSources(agent, { root, now, task, showTask: true }).block;
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const get = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--check")) {
    const { lintRecords } = await import("./lib/memory-records.mjs");
    const file = get("--check");
    const base = String(file).split(/[\\/]/).pop().replace(/\.md$/, "");
    const { ok, errors } = lintRecords(readFileSync(file, "utf-8"), base);
    if (!ok) {
      for (const e of errors) process.stderr.write(`${e.id}: ${e.msg}\n`);
      process.exit(1);
    }
    process.exit(0);
  }
  const agent = get("--agent");
  if (!AGENT_LOGS[agent]) {
    process.stderr.write(`--agent must be one of: ${Object.keys(AGENT_LOGS).join(", ")}\n`);
    process.exit(1);
  }
  const root = get("--root") ?? HARNESS_ROOT;
  const task = taskOf({ prompt: get("--task") ?? "" });
  const r = gatherSources(agent, { root, now: get("--now"), task, showTask: true });
  process.stdout.write(`${r.block}\n`);
  const note = fieldExclusionNote(r.fieldExcluded, r.fieldSkipped);
  if (note) process.stderr.write(`${note}\n`);
  // One real-use sample per block. A CLI-only import: the gate's import graph stays write-free.
  const { emitReplayEvent } = await import("./memory-replay-telemetry.mjs");
  emitReplayEvent(agent, r, { root, ceiling: REPLAY_CEILING });
}
