// What a Codex project runs at which event (hooks/codex-hook.mjs starts it), and the words of our
// refusals that are different there. A web project runs the short list, every other the whole
// one. Nothing that is not on these lists is ever started.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * After a tool only these calls have work: a child agent's start and an MCP tool, in Codex's names.
 * Codex starts nothing of ours after a command or a patch. A new entry in LOGS belongs here too.
 */
export const AFTER_TOOLS = "^mcp__|spawn_agent$";
const LOGS = [
  { tools: /^Agent$/, file: "log-dispatch.mjs" },
  { tools: /^mcp__/, file: "log-mcp.mjs" },
];
const WEB = {
  PreToolUse: [
    { tools: /^(?:Edit|Bash|PowerShell)$/, file: "block-secret-reads.mjs" },
    { tools: /^Agent$/, file: "memory-routes.mjs" },
  ],
  PostToolUse: LOGS,
  UserPromptSubmit: [{ file: "prompt-record.mjs" }],
  Stop: [{ file: "memory-routes.mjs" }],
  SubagentStart: [{ file: "memory-replay-start.mjs" }],
  SubagentStop: [{ file: "memory-routes.mjs" }],
  PreCompact: [{ file: "precompact-save.mjs" }],
  SessionStart: [{ file: "session-memory.mjs" }],
};
// The tools for which pretool-dispatch.mjs runs.
export const DISPATCH_TOOLS =
  "Write|Edit|NotebookEdit|Read|Bash|PowerShell|Grep|WebFetch|Task|Agent|SendMessage|Skill|mcp__playdreams__art_(?!(?:list|show|lineage)$).*|mcp__playdreams__char_(?!(?:extensions|list|show|lineage|validate|face_info|job_status|request_status|sketchfab_search)$).*|mcp__playdreams__godot_.*|mcp__[\\w-]+__(script-create|script-modify|create_script|modify_script)";
const WHOLE = {
  PreToolUse: [
    { tools: /^apply_patch$/, file: "codex-patch-checks.mjs" },
    { tools: new RegExp(`^(?:${DISPATCH_TOOLS})$`), file: "pretool-dispatch.mjs" },
  ],
  PostToolUse: LOGS,
  UserPromptSubmit: [{ file: "prompt-record.mjs" }],
  Stop: [{ file: "stop-dispatch.mjs" }],
  SubagentStart: [{ file: "memory-replay-start.mjs" }],
  SubagentStop: [{ file: "ownership-grant.mjs" }],
  PreCompact: [{ file: "precompact-save.mjs" }],
  SessionStart: [{ file: "session-dispatch.mjs" }],
};
export const CHECKS = { web: WEB, whole: WHOLE };

/** "web" or "whole", for the project at `root`. An engine that cannot be read gets the whole list. */
export function listFor(root) {
  try {
    const { engine } = JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));
    return engine === "web" ? "web" : "whole";
  } catch {
    return "whole";
  }
}

// A command after `!` has not been tried on Codex, and typed words approve nothing there
// (prompt-record.mjs, codexAnswer, says the same to who types them).
const OWN = "in a terminal of their own";
const WORDS = [
  [/, or runs a command for it with the `!` prefix in the prompt/g, ""],
  [/,? or (?:click )?Terminal code (?:in|there)[^.\n]*? in this chat/g, ""],
  [/they type `approve spend <id>` in this chat or click/g, "they click"],
  [/, in Settings or by typing in this chat/g, " or in Settings"],
  [/ Commands they type with `!` skip PreToolUse\./g, ""],
  [
    /with\s+the\s+`?!`?\s+prefix(?:\s+or\s+in\s+(?:a|their own)\s+terminal|\s+in\s+the\s+prompt)?/g,
    OWN,
  ],
  [/the(?: user's)? `!` prefix or their terminal/g, "in the user's own terminal"],
  [/\(the `!` prefix\)/g, `(${OWN})`],
  [/a `!` command/g, `a command ${OWN}`],
  [/: ! node /g, `, ${OWN}: node `],
];
/** A refusal or a note of our checks, in words that are right on Codex. */
export const forCodex = (text) =>
  WORDS.reduce((t, [from, to]) => t.replace(from, () => to), String(text));
