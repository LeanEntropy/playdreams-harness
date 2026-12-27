// For the secrets guard, which refuses a variable or `$(…)` beside any mention of a secret file. Here are
// the few commands that only NAME one: the prompt of a review, the pattern of a search, the path of an
// existence test. The name is cut out and the same guard judges the rest. Kept narrow on purpose: the
// shape is the WHOLE command, but for plain values set before it. Anything else stays as typed, and so
// refused. Pure, no spawn, no fs.
import { spans } from "./shell-spans.mjs";

const GREP = /^(?:[ef]?grep|rg)$/;
const GREP_FLAG = /^(?:-[rRnicloLHhwxEFPqsa]+|-[ABCm]\d+)$/;
const FILTERS = /^(?:head|tail|wc|sort|uniq)$/;
const FILTER_ARG = /^(?:-[a-z]*\d*|\d+)$/;
// `for f in A "$W/B"; do [ -f "$f" ] && echo "$f yes" || echo "$f no"; done`
const SAYS = String.raw`echo (?:\w+|"(?:[^"$\x60\\\n]|\$\1(?!\w))*")`;
const TEST_LOOP = new RegExp(
  String.raw`^for ([a-z]\w*) in [^;&|<>()\x60\n]+; do (?:\[ -[efds] "\$\1" \]|test -[efds] "\$\1")(?: && ${SAYS})?(?: \|\| ${SAYS})?; done$`,
);
// PowerShell: plain values, then a test or a listing of one double-quoted path, and nothing after it.
const PS_SET = String.raw`(?:\$\w+ ?= ?(?:"[^"$\x60\n]*"|'[^'\n]*'); ?)*`;
const PS_PATH = String.raw`"[^"\x60$()\n]*\$(?:env:)?\w+[^"\x60$()\n]*"`;
const PS_SHAPE = new RegExp(
  String.raw`^(${PS_SET})(?:Test-Path (?:-(?:Literal)?Path )?${PS_PATH}|(?:Get-ChildItem|Get-Item|gci|gi)(?: -Force)? ${PS_PATH}(?: -Force)?(?: \| (?:Select-Object|Format-Table|Format-List) \w+(?:, ?\w+)*)?)$`,
  "i",
);

const v = (w) => w?.v ?? "";

/** The words of a shape that only name something; none when it is no listed shape. */
function named(seg, text) {
  const [verb, ...args] = seg.words;
  const typed = (w) => text.slice(w.s, w.e);
  const sentence = (w) => w?.plain && !w.glob && /^(["'])[\s\S]*\s[\s\S]*\1$/.test(typed(w));
  // A path: plain, or one double-quoted string.
  const path = (w) => (w.plain && !w.glob) || /^"[^"]*"$/.test(typed(w));
  const name = v(verb);
  if (name === "codex" && v(args[0]) === "exec") return args.slice(1).filter(sentence);
  if (name === "node" && /(?:^|\/)codex-review\.mjs$/.test(v(args[0])))
    return args.filter((w, i) => /^--(?:prompt|extra)$/.test(v(args[i - 1])) && sentence(w));
  if (name === "ls") {
    const files = args.filter((w) => !v(w).startsWith("-"));
    return files.every(path) ? files : [];
  }
  if (name === "test" || name === "[") {
    const whole = name === "test" ? args.length === 2 : args.length === 3 && v(args[2]) === "]";
    return whole && /^-[efds]$/.test(v(args[0])) && path(args[1]) ? [args[1]] : [];
  }
  if (GREP.test(name)) {
    let i = 0;
    while (GREP_FLAG.test(v(args[i]))) i++;
    if (v(args[i]) === "-e") i++;
    const pattern = args[i];
    const files = args.slice(i + 1);
    const known = files.length && files.every((w) => path(w) && !v(w).startsWith("-"));
    return known && pattern?.plain && !pattern.glob && !v(pattern).startsWith("-") ? [pattern] : [];
  }
  return [];
}

/** May this part follow the shape: a counter down the pipe, or what a test says? */
function follows(seg, shape) {
  const [verb, ...args] = seg.words;
  if (seg.pipeIn)
    return (
      (shape === "ls" || GREP.test(shape)) &&
      FILTERS.test(v(verb)) &&
      args.every((w) => w.plain && FILTER_ARG.test(v(w)))
    );
  return /^(?:test|\[)$/.test(shape) && v(verb) === "echo" && args.length === 1 && args[0].plain;
}

/** The command without the words that only name a file; the same text when it is no listed shape. */
export function withoutMentions(command, { ps = false } = {}) {
  const typed = String(command);
  const line = typed.trim();
  if (ps) return PS_SHAPE.test(line) ? line.replace(PS_SHAPE, "$1Get-Date") : typed;
  if (TEST_LOOP.test(line)) return "true";
  const text = line.replaceAll("$(pwd)", "$PWD__");
  const segs = spans(text);
  if (!segs) return typed;
  const sets = (s) => s.words.length === 1 && /^[A-Za-z_]\w*=/.test(v(s.words[0]));
  const from = segs.findIndex((s) => !sets(s));
  if (from < 0) return typed;
  const [shape, ...rest] = segs.slice(from);
  const verb = v(shape.words[0]);
  // With a value set in the same command, the name beside a search may be what the variable holds.
  if (from > 0 && GREP.test(verb)) return typed;
  if (!segs.slice(0, from).every((s) => s.words[0].plain && !s.words[0].glob)) return typed;
  if (shape.pipeIn || !rest.every((s) => follows(s, verb))) return typed;
  for (const s of segs) {
    if (s.heredoc || s.redirs.some((r) => v(r.word) !== "/dev/null")) return typed;
    if (s.words.some((w) => !w.plain && /\$\(|`/.test(text.slice(w.s, w.e)))) return typed;
  }
  let out = text;
  for (const c of named(shape, text).sort((a, b) => b.s - a.s))
    out = `${out.slice(0, c.s)}_${out.slice(c.e)}`;
  return out;
}

/** `judge`'s verdict, lifted when the command passes without the words that only name a file. */
export function judgeMentions(judge, payload) {
  const d = judge(payload);
  const command = payload?.tool_input?.command;
  if (!d.block || d.limit || d.code === "error" || typeof command !== "string") return d;
  const text = withoutMentions(command, { ps: payload.tool_name === "PowerShell" });
  if (text === command) return d;
  const rest = judge({
    ...payload,
    tool_input: { ...payload.tool_input, command: text },
    cleared: command,
  });
  return rest.block ? d : rest;
}
