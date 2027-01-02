// A role's PROJECT MEMORY (var/<role>/memory.jsonl) is written one entry at a time by its script
// (agent-memory.mjs), never by Write or Edit. Routed by art-record-guard.mjs (pretool-dispatch).
// Pure: no file reads, no spawns.
import { isAbsolute, relative, resolve } from "node:path";
import { MEMORY_ROLES, memoryRel } from "./agent-memory.mjs";

const MEMORY_FILES = new Set(Object.keys(MEMORY_ROLES).map(memoryRel));

/** The refusal reason for a payload that would hand-write a project memory file, or null. */
export function journalRefusal(payload, { root = process.cwd() } = {}) {
  const ti = payload?.tool_input ?? {};
  const p = ti.file_path ?? ti.notebook_path;
  if (!p) return null;
  const rel = relative(root, isAbsolute(p) ? resolve(p) : resolve(root, p)).replaceAll("\\", "/");
  return MEMORY_FILES.has(rel)
    ? `${rel} is written one entry at a time by .playdreams/scripts/agent-memory.mjs (add | revise | wrong)`
    : null;
}
