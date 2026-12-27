// implementer-brief — print the implementer or reviewer brief for a runtime without a SubagentStart
// hook (Codex): paste its output into the worker's prompt, the same way the AGENT MEMORY block is
// pasted. It is the whole text of the generated agents pd-implementer and pd-reviewer, which Claude
// Code starts instead. A prompt that already carries the brief is never given it twice.
//
//   node .playdreams/scripts/implementer-brief.mjs                   the implementer brief
//   node .playdreams/scripts/implementer-brief.mjs --kind reviewer   the reviewer brief
//   add --root <dir> to read another project
//
// On by default, with the hook's off switch: HARNESS_IMPLEMENTER_BRIEF=0 or config
// `implementerBrief.enabled: false`. Switched off: prints nothing on stdout, says so on stderr, exit 0.
// Exit 2 (unverifiable): unknown --kind or a missing brief file. Read-only: writes nothing.
// The verdict line (verdict.mjs) goes to stderr so stdout stays the brief alone.
import "./lib/script-run.mjs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  BRIEF_ENV,
  BRIEF_KINDS,
  briefClose,
  briefFlagOn,
  briefOpen,
  buildWorker,
} from "./lib/implementer-brief.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "implementer-brief";
const toStderr = { log: (t) => console.error(t), error: (t) => console.error(t) };

/** -> { verdict, out } for argv (no side effects). */
export function runBrief(args, { env = process.env, root = HARNESS_ROOT } = {}) {
  const val = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const kind = val("--kind") ?? "implementer";
  const dir = resolve(val("--root") ?? root);
  if (!BRIEF_KINDS.includes(kind))
    return { verdict: unverifiable(`--kind must be ${BRIEF_KINDS.join("|")}`), out: "" };
  if (!briefFlagOn({ env, root: dir }))
    return {
      verdict: verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: "flag check(s)",
        detail: `the brief is switched off (${BRIEF_ENV}=0 or config implementerBrief.enabled: false); nothing to paste`,
      }),
      out: "",
    };
  const { text } = buildWorker(kind, { root: dir });
  if (!text) return { verdict: unverifiable(`no ${kind} brief file under ${dir}`), out: "" };
  const v = verdict({ status: "pass", checked: 1, of: 1, unit: "brief(s)", detail: kind });
  return { verdict: v, out: `${briefOpen(kind)}\n\n${text}\n\n${briefClose(kind)}\n` };
}

if (isEntrypoint(import.meta.url)) {
  const r = runBrief(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  process.exit(report(TOOL, r.verdict, toStderr));
}
