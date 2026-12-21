// Defence in depth for a terminal budget decision (budget-terminal.mjs): is this prompt's Claude Code
// process an interactive, top-level session? The decision itself rests on the confirm code only the
// human saw (budget-confirm.mjs); this check only narrows what a nested session (`claude -p`,
// stream-json input) could try. It is best-effort: a process launched through a system service
// (a scheduled task, WMI) has no Claude ancestor to find, which is why the code is the barrier.
// Fails CLOSED: the walk must reach a known root of the process tree (pid 0 / 1, a parent of
// itself, or an OS root: explorer, wininit, services, launchd, systemd, init); an unreadable row
// before that, or running out of hops, refuses. Trade-off: an IDE or desktop host that drives
// Claude Code through stream-json is refused too; the human decides there in the studio.
import { asPid, isClaude, processTable } from "./lib/claude-pid.mjs";

const NON_INTERACTIVE =
  /(?:^|\s)(?:-p|--print|--output-format|--input-format|--sdk-url)(?=[\s=]|$)|stream-json/i;
const ROOTS = new Set(["explorer", "wininit", "services", "launchd", "systemd", "init"]);
export const WALK_HOPS = 32;
const base = (name) =>
  String(name ?? "")
    .split(/[\\/]/)
    .at(-1)
    .toLowerCase()
    .replace(/\.exe$/, "");

/** Why `pid` is not an interactive top-level Claude Code session, or null when it is. */
export function notTopLevel({ pid, env = {}, lookup }) {
  const me = asPid(pid);
  if (!me) return "no Claude Code process is recorded for this prompt";
  if (/^sdk/i.test(String(env.CLAUDE_CODE_ENTRYPOINT ?? "")))
    return "this Claude Code session runs through the SDK (not typed by a person)";
  let rows;
  try {
    rows = lookup ?? processTable();
  } catch {
    return "the process tree could not be read";
  }
  const row = rows(me);
  if (!row) return "the process tree could not be read";
  if (NON_INTERACTIVE.test(String(row.args ?? "")))
    return "this Claude Code session is non-interactive (-p or stream-json)";
  let cur = me;
  let r = row;
  for (let hop = 0; hop < WALK_HOPS; hop++) {
    const up = Number(r.ppid);
    if (!Number.isInteger(up) || up <= 1 || up === cur) return null; // reached the top
    const next = rows(up);
    if (!next) return ROOTS.has(base(r.name)) ? null : "the process tree could not be read";
    if (isClaude(next)) return "this Claude Code session was started inside another one";
    [cur, r] = [up, next];
  }
  return "the process tree is deeper than expected";
}
