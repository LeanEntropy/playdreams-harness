// The project the guard tables are judged in, and the judge: dispatch(), so the real hook
// registration is covered. A command is text here: nothing in the tables is ever executed.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dispatch } from "../../hooks/pretool-dispatch.mjs";
import { ENTRY_FILES } from "./approval-entry-guard.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const FILES = {
  ".playdreams/config.json": '{"engine":"godot","costLedger":{"perRunUsd":5}}',
  ".playdreams/compat-keys.json": "{}",
  ".playdreams/tool-compat.json": "{}",
  ".playdreams/hooks/a.mjs": "",
  ".playdreams/scripts/a.mjs": "",
  ".env.example": "KEY=",
  "docs/a.md": "",
  "README.md": "",
  "src/env.ts": "",
  // As installed: a glob over these folders also reaches the files that record approvals.
  ...Object.fromEntries(ENTRY_FILES.map((f) => [`.playdreams/${f}`, `// stand-in for ${f}`])),
};

/** A small game project; `env`: it also holds a .env. */
export function guardProject({ env = true } = {}) {
  const dir = makeTempDir("guard-table-");
  for (const [f, text] of Object.entries({
    ...FILES,
    ...(env ? { ".env": "KEY=not-real" } : {}),
  })) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

/**
 * The hooks' decision on one call: { block, gate, message, notices }. Judged from the project's own
 * folder, where an installed hook runs: some gates ask process.cwd(), and one of them
 * (suite-route-gate) sends `npm test` elsewhere inside the harness's own clone only.
 */
export function judge(cwd, command, tool = "Bash") {
  const tool_input = typeof command === "string" ? { command } : command;
  const from = process.cwd();
  process.chdir(cwd);
  try {
    return dispatch({ hook_event_name: "PreToolUse", tool_name: tool, tool_input, cwd });
  } finally {
    process.chdir(from);
  }
}
