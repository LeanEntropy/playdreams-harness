import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { loadState } from "../scripts/scope-state.mjs";

const TARGET = "technical-design.md";

export function decide(payload, getState = loadState) {
  const fp = (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/");
  if (!fp.endsWith(TARGET)) return { block: false };
  const s = getState();
  if (!s) return { block: false }; // no project state yet; gate not engaged
  if (s.engine?.engineGate === "resolved") return { block: false };
  return {
    block: true,
    reason:
      "Engine gate not resolved. Run /select-engine (default Godot) before writing docs/technical-design.md.",
  };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) process.exit(0);
  await logHookGateBlock("engine", (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"));
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
