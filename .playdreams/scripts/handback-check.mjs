// handback-check — the hand-back RESULT block check for runtimes without a SubagentStop hook
// (Codex: the dispatch wrapper's hand-back bullet routes here). Same rules as hooks/handback-gate.mjs (scripts/lib/handback-block.mjs).
//
//   node .playdreams/scripts/handback-check.mjs <file>   check a saved subagent/worker return
//   node .playdreams/scripts/handback-check.mjs -        read the return from stdin
//   add --json for { ok, kind, problems, block }
//
// Exit 0: the return ends with a complete RESULT block. Exit 1: it does not; stderr carries the
// fix-it message to send back to the worker (once: a second miss is reported, not re-sent).
// Exit 2 (unverifiable): usage error or unreadable input — there was no return to look at.
// The verdict line (verdict.mjs) goes to stderr so stdout stays the human line or the --json body.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import { checkHandback, fixItMessage } from "./lib/handback-block.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "handback-check";
const UNIT = "hand-back(s)";
const toStderr = { log: (t) => console.error(t), error: (t) => console.error(t) };

export function runCheck(text) {
  const r = checkHandback(text);
  const v = r.ok
    ? verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: UNIT,
        detail: `status: ${r.block.status}`,
      })
    : verdict({ status: "fail", checked: 1, of: 1, unit: UNIT, detail: r.kind });
  return { verdict: v, result: r, message: r.ok ? "" : fixItMessage(r) };
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const src = args.find((a) => a !== "--json");
  if (!src) {
    process.stderr.write("usage: handback-check.mjs <file|-> [--json]\n");
    process.exit(report(TOOL, unverifiable("no return file given", { unit: UNIT }), toStderr));
  }
  let text;
  try {
    text = readFileSync(src === "-" ? 0 : src, "utf8");
  } catch (err) {
    process.stderr.write(`handback-check: cannot read ${src}: ${err.message}\n`);
    process.exit(report(TOOL, unverifiable(`cannot read ${src}`, { unit: UNIT }), toStderr));
  }
  const { verdict: v, result, message } = runCheck(text);
  if (json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else if (v.status === "pass")
    process.stdout.write(`[V] hand-back complete (status: ${result.block.status})\n`);
  if (message) process.stderr.write(`${message}\n`);
  process.exit(report(TOOL, v, toStderr));
}
