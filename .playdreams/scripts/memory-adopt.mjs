#!/usr/bin/env node
// The memory of a persona adopted in the main session (/civi, /jen, /dani): the command text runs this
// and the agent reads what it prints (lib/memory-adopted.mjs).
//
//   node .playdreams/scripts/memory-adopt.mjs --role <persona>
//
// ALWAYS exits 0. The memory modules are loaded inside the try: one that is missing, or that the project edited, costs only the memory.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";

if (isEntrypoint(import.meta.url)) {
  try {
    const { adopt } = await import("./lib/memory-adopted.mjs");
    const { storeLine } = await import("./lib/memory-block.mjs");
    const { MEMORY_ROLES } = await import("./lib/agent-memory.mjs");
    const { HARNESS_ROOT } = await import("./paths.mjs");
    const at = process.argv.indexOf("--role");
    const role = at < 0 ? "" : process.argv[at + 1];
    if (!Object.hasOwn(MEMORY_ROLES, role ?? "")) throw new Error("--role <persona>");
    const session = process.env.CODEX_THREAD_ID;
    const block = await adopt(HARNESS_ROOT, role, { session, keep: true });
    console.log(block || `[memory] nothing for ${role} yet. ${storeLine(role)}`);
  } catch (e) {
    const why = String(e?.message ?? e).split("\n")[0];
    console.log(`[memory] no project memory this time (${why}). Go on without it.`);
  }
  process.exitCode = 0;
}
