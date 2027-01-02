// What `find`, `xargs` and `Where-Object` may write, and the folder a `D=$(mktemp -d)` stands for. For
// shell-write-targets.mjs. Pure, no spawn, no fs.
import { READERS, xargsCommand } from "./shell-readers.mjs";
import { allOperands, leaf } from "./shell-write-args.mjs";

const WRITES = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/;
const RUNS = /^-(?:exec|execdir)$/;
const NAMES = /^-i?name$/;

/** The words of a find command as the paths it finds: `find a -name '*.md'` finds `a/*.md`. */
export function findPaths(ops) {
  const at = ops.findIndex((v) => /^[-(!]/.test(v));
  const starts = ops.slice(0, at < 0 ? undefined : at);
  if (!starts.length) starts.push(".");
  const named = ops.flatMap((v, i) =>
    NAMES.test(ops[i - 1] ?? "") && !v.includes("/")
      ? [...starts.map((s) => `${s}/${v}`), ...(/[*?[]/.test(v) ? [] : [v])]
      : [v],
  );
  return allOperands(named);
}

/** `find` writes nothing: no writing action, or it only hands the names to a reader. */
export const findReads = (ops) =>
  ops.every((v, i) => !WRITES.test(v) || (RUNS.test(v) && READERS.has(leaf(ops[i + 1] ?? ""))));

/** `xargs grep x`: the command it runs writes nothing under any option. */
export function xargsReads(ops) {
  const run = xargsCommand(ops);
  return Boolean(run) && (!run.length || READERS.has(leaf(run[0])));
}

const COMPARES =
  /^\{? ?(?:\$_\.)?\w+ -[ci]?(?:like|notlike|eq|ne|match|notmatch|in|notin|contains|gt|ge|lt|le) [^{}$;|&]+?(?: -(?:and|or) (?:\$_\.)?\w+ -[ci]?(?:like|notlike|eq|ne|match|notmatch|in|gt|ge|lt|le) [^{}$;|&]+?)* ?\}?$/i;
/** `Where-Object { $_.Name -like 'x*' }`, `? Name -eq x`: a comparison, no other code. */
export const onlyCompares = (name, ops) =>
  /^(?:\?|where|where-object)$/.test(name) && COMPARES.test(ops.join(" "));

const TEMP_DIR = /(^|[;&|\n]\s*)([A-Za-z_]\w*)=(["']?)\$\(\s*mktemp -d\s*\)\3(?=\s*(?:[;&\n]|$))/g;
/** The command with the folder of a `D=$(mktemp -d)` spelled out, when D is set only once. */
export function fillTempDirs(cmd) {
  let out = cmd;
  for (const [all, before, name] of cmd.matchAll(TEMP_DIR)) {
    if (
      new RegExp(
        `(?:\\b${name}\\+?=|-v\\s*${name}\\b|\\b(?:read|for|unset)\\b[^;\\n]*\\b${name}\\b)`,
      ).test(out.replace(all, () => before))
    )
      continue;
    out = out
      .replace(all, () => `${before}${name}=/tmp/pd-mktemp`)
      .replace(new RegExp(`\\$\\{${name}\\}|\\$${name}(?!\\w)`, "g"), "/tmp/pd-mktemp");
  }
  return out;
}
