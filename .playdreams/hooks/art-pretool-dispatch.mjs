// PreToolUse dispatcher for the ART-ONLY install profile (.playdreams/profiles/art/). The art
// install ships no production gates, so it cannot run pretool-dispatch.mjs (whose groups import
// every gate). This sequences only the cores the art studio needs, each the SAME pure `decide`
// the full dispatcher runs:
//   every tool            -> block-secret-reads, studio-secret-gate (both self-filter by tool)
//   Bash|PowerShell       -> art-record-guard, art-actor-gate, art-bypass-gate
//   Write|Edit|NotebookEdit -> art-record-guard, art-actor-gate (MultiEdit: the first only)
//   mcp__playdreams__art_* -> art-actor-gate (stamps pd_actor; never blocks)
// Same contract as pretool-dispatch: first block wins (deny JSON alone on stdout, exit 0); rewrites
// compose (each core sees the previous core's updatedInput). A secret gate that throws, malformed input
// and a crash of the dispatcher refuse the call; any other throwing core is skipped and the rest run.
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { decide as artActorGate, isArtTool } from "./art-actor-gate.mjs";
import { decide as artBypassGate } from "./art-bypass-gate.mjs";
import { decide as artRecordGuard } from "./art-record-guard.mjs";
import {
  decide as blockSecretReads,
  limitedDispatch,
  runGuard,
  withPart,
} from "./block-secret-reads.mjs";
import { guardErrorReason, MALFORMED } from "./hook-io.mjs";
import { decide as studioSecretGate } from "./studio-secret-gate.mjs";

const SHELL = new Set(["Bash", "PowerShell"]);
const WRITE = new Set(["Write", "Edit", "NotebookEdit"]);

/** The ordered cores for a payload. */
export function artChecksFor(payload) {
  const tool = String(payload?.tool_name ?? "");
  const checks = [
    { name: "block-secret-reads", protected: true, run: blockSecretReads },
    { name: "studio-secret-gate", protected: true, run: studioSecretGate },
  ];
  const record = { name: "art-record-guard", pure: true, run: artRecordGuard };
  const actor = { name: "art-actor-gate", run: artActorGate };
  if (SHELL.has(tool)) checks.push(record, actor, { name: "art-bypass-gate", run: artBypassGate });
  else if (WRITE.has(tool)) checks.push(record, actor);
  else if (tool === "MultiEdit") checks.push(record);
  else if (isArtTool(tool)) checks.push(actor);
  return checks;
}

/** → { block, gate?, message? } | { block: false, advisories, updatedInput? }. */
export function artDispatch(payload, checks) {
  return limitedDispatch("art-pretool-dispatch", payload, () =>
    runChecks(payload, checks ?? artChecksFor(payload)),
  );
}

function runChecks(payload, checks) {
  if (payload?.[MALFORMED]) {
    const gate = "art-pretool-dispatch";
    return { block: true, gate, message: guardErrorReason(gate, "malformed hook input") };
  }
  const advisories = [];
  const notices = [];
  let current = payload;
  let rewritten = false;
  for (const c of checks) {
    const d = runGuard(c, current);
    if (d?.block)
      return {
        block: true,
        gate: c.name,
        message: withPart(String(d.reason ?? ""), current, c, d),
      };
    if (d?.warn && d?.reason) advisories.push(String(d.reason));
    if (d?.notice) notices.push(d.notice);
    if (d?.updatedInput && typeof d.updatedInput === "object") {
      current = { ...current, tool_input: d.updatedInput };
      rewritten = true;
    }
  }
  const notice = notices.length ? { notice: notices.join("\n") } : {};
  return {
    block: false,
    advisories,
    ...notice,
    ...(rewritten ? { updatedInput: current.tool_input } : {}),
  };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, writeDeny, writeNotice, writeRewriteInput } = await import(
      "./hook-io.mjs"
    );
    const payload = await readStdinJson();
    const r = artDispatch(payload);
    if (r.block) writeDeny(r.message);
    else {
      for (const a of r.advisories) process.stderr.write(`${a}\n`);
      if (r.notice) writeNotice(r.notice, r.updatedInput);
      else if (r.updatedInput) writeRewriteInput(r.updatedInput);
    }
    process.exit(0);
  } catch {
    // The checks did not finish, so the call is refused: an exit code alone would let it run.
    const { writeDeny } = await import("./hook-io.mjs");
    writeDeny(guardErrorReason("art-pretool-dispatch"));
    process.exit(0);
  }
}
