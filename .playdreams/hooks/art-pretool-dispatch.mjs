// PreToolUse dispatcher for the ART-ONLY install profile (.playdreams/profiles/art/). The art
// install ships no production gates, so it cannot run pretool-dispatch.mjs (whose groups import
// every gate). This sequences only the cores the art studio needs, each the SAME pure `decide`
// the full dispatcher runs:
//   every tool            -> block-secret-reads, studio-secret-gate (both self-filter by tool)
//   Bash|PowerShell       -> art-record-guard, art-actor-gate, art-bypass-gate
//   Write|Edit|NotebookEdit -> art-record-guard, art-actor-gate
//   mcp__playdreams__art_* -> art-actor-gate (stamps pd_actor; never blocks)
// Same contract as pretool-dispatch: first block wins (deny JSON alone on stdout, exit 0); rewrites
// compose (each core sees the previous core's updatedInput); a throwing core is skipped; a crash
// fails open LOUDLY on stderr.
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { decide as artActorGate, isArtTool } from "./art-actor-gate.mjs";
import { decide as artBypassGate } from "./art-bypass-gate.mjs";
import { decide as artRecordGuard } from "./art-record-guard.mjs";
import { decide as blockSecretReads } from "./block-secret-reads.mjs";
import { decide as studioSecretGate } from "./studio-secret-gate.mjs";

const SHELL = new Set(["Bash", "PowerShell"]);
const WRITE = new Set(["Write", "Edit", "NotebookEdit"]);

/** The ordered cores for a payload. */
export function artChecksFor(payload) {
  const tool = String(payload?.tool_name ?? "");
  const checks = [
    { name: "block-secret-reads", run: blockSecretReads },
    { name: "studio-secret-gate", run: studioSecretGate },
  ];
  const record = { name: "art-record-guard", run: artRecordGuard };
  const actor = { name: "art-actor-gate", run: artActorGate };
  if (SHELL.has(tool)) checks.push(record, actor, { name: "art-bypass-gate", run: artBypassGate });
  else if (WRITE.has(tool)) checks.push(record, actor);
  else if (isArtTool(tool)) checks.push(actor);
  return checks;
}

/** → { block, gate?, message? } | { block: false, advisories, updatedInput? }. */
export function artDispatch(payload, checks = artChecksFor(payload)) {
  const advisories = [];
  let current = payload;
  let rewritten = false;
  for (const c of checks) {
    let d;
    try {
      d = c.run(current);
    } catch {
      continue;
    }
    if (d?.block) return { block: true, gate: c.name, message: String(d.reason ?? "") };
    if (d?.warn && d?.reason) advisories.push(String(d.reason));
    if (d?.updatedInput && typeof d.updatedInput === "object") {
      current = { ...current, tool_input: d.updatedInput };
      rewritten = true;
    }
  }
  return { block: false, advisories, ...(rewritten ? { updatedInput: current.tool_input } : {}) };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, writeDeny, writeRewriteInput } = await import("./hook-io.mjs");
    const r = artDispatch(await readStdinJson());
    if (r.block) writeDeny(r.message);
    else {
      for (const a of r.advisories) process.stderr.write(`${a}\n`);
      if (r.updatedInput) writeRewriteInput(r.updatedInput);
    }
    process.exit(0);
  } catch (err) {
    process.stderr.write(
      `[art-pretool-dispatch] GATE ERROR — checks did NOT run, the tool call proceeds UNGATED: ${err?.stack ?? err}\n`,
    );
    process.exit(0);
  }
}
