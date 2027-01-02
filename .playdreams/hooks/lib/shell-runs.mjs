// Which scripts a shell command really runs, and with what arguments. A name inside a search pattern, a
// file name, printed text, a commit message or a note's heredoc runs nothing. For self-unlock-guard and
// attempt-verdict-guard. Pure, no spawn, no fs.
import { GuardLimit } from "../../scripts/lib/guard-limits.mjs";
import { interpreterScripts } from "../../scripts/lib/interpreter-write-targets.mjs";
import { codeOnlyReads } from "../../scripts/lib/read-only-code.mjs";
import { commandForms } from "../../scripts/lib/shell-unwrap.mjs";
import { head, leaf, segments } from "../../scripts/lib/shell-write-args.mjs";
import { quotedSubs } from "./record-writes.mjs";

// They search, print or list: a script's name after one of them is text or a file to read.
const NAMES_ONLY =
  /^(?:echo|printf|write-(?:output|host)|[ef]?grep|rg|git|gh|sed|g?awk|cat|head|tail|wc|ls|dir|diff|cmp|stat|get-content|gc|get-childitem|gci|select-string|sls|for|foreach|test|\[)$/;
/** The command a wrapper starts, given as text: `cmd /c "node x"`, `Start-Process node -ArgumentList "x"`. */
function wrapped([verb, ...args]) {
  const name = leaf(verb ?? "");
  if (/^(?:cmd|eval)$/.test(name)) return args.filter((v) => !/^\/{1,2}\w$/.test(v)).join(" ");
  if (!/^(?:start-process|saps|start)$/.test(name)) return null;
  const given = args.filter((v) => !/^-[a-z]\w+$/i.test(v)); // without -ArgumentList, -Wait
  return given.join(" ").replaceAll(",", " ");
}
const HERE_STRING = /@(["'])\r?\n[\s\S]*?\n\1@/g;

/** The command and every command inside it (`bash -c`, a filled-in variable, a script it writes and runs). */
function readings(command, tool) {
  const own = { tool, command: String(command) };
  try {
    return [own, ...commandForms(own.command, tool)];
  } catch (e) {
    if (e instanceof GuardLimit) return [own];
    throw e;
  }
}

function calls(command, ps, script, test, depth = 0) {
  if (depth > 8) return false;
  const text = ps ? command.replace(HERE_STRING, "_").replace(/`(.)/g, "$1") : command;
  const { segs, subs } = segments(text);
  const found = segs.some((seg) => {
    const w = head(seg.w);
    if (NAMES_ONLY.test(leaf(w[0] ?? ""))) return false;
    const inner = wrapped(w);
    if (inner !== null && calls(inner, ps, script, test, depth + 1)) return true;
    // `ver\dict`: bash drops the backslash.
    const at = w.findIndex((v) => script.test(v) || script.test(v.replaceAll("\\", "")));
    return at >= 0 && test(w.slice(at + 1).map((v) => v.replaceAll("\\", "")));
  });
  const inside = text.includes('"') ? quotedSubs(text).subs : [];
  return found || [...subs, ...inside].some((s) => calls(s, ps, script, test, depth + 1));
}

/** Does it run a script whose name matches `script` with arguments that pass `test`? */
export const runsScript = (command, tool, script, test) =>
  readings(command, tool).some((f) => calls(f.command, f.tool === "PowerShell", script, test));

/** The inline code it hands to an interpreter and that does more than read. */
export const inlineCode = (command, tool) =>
  readings(command, tool)
    .flatMap((f) => interpreterScripts(f.command))
    .filter((code) => !codeOnlyReads(code, "js"));
