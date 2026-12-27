// Lexing and argument helpers for shell-write-targets.mjs: the ordered segments of a command line,
// an in-place editor's scripts and files, a reader's write flags. Pure, no spawn, no fs.
import { extractSubs, normalizeContinuations, stripHeredocs, tokenize } from "./shell-lex.mjs";

const isOpt = (v) => v.length > 1 && v.startsWith("-");
/** Values attached to an option (`--out=x`, `-Path:x`) count as operands. */
const attached = (v) => /^-{1,2}[\w-]+[=:](.+)$/.exec(v)?.[1];
const TEST_END = new Set(["]", "]]"]); // test builtin closing tokens, never paths
export const allOperands = (w) =>
  w.flatMap((v) => (TEST_END.has(v) ? [] : isOpt(v) ? (attached(v) ?? []) : [v]));
const words = (s) => new Set(s.split(" "));
const PREFIXES = words("busybox toybox sudo command builtin env exec nohup time");
const CONTROL = words("{ } if then else elif fi do done while until ! case esac");
const GIT_WRITE = words("checkout restore rm mv reset stash switch clean");
const GIT_VALUE_OPTS = words("-C -c --git-dir --work-tree --namespace");
const GIT_OUTPUT = words("diff diff-files diff-index diff-tree log show format-patch range-diff");

export const leaf = (t) => {
  const s = String(t).toLowerCase().replaceAll("\\", "/");
  return s.slice(s.lastIndexOf("/") + 1).replace(/\.exe$/, "");
};

/** From the real command word: assignments (`X=1`, `$x =`), prefixes, control words dropped. */
export function head(w0) {
  let w = w0;
  for (;;) {
    if (w.length > 1 && /^\$[\w:]+$/.test(w[0]) && w[1] === "=") w = w.slice(2);
    else if (w.length && (/^\$?[A-Za-z_][\w:]*=/.test(w[0]) || PREFIXES.has(leaf(w[0]))))
      w = w.slice(1);
    else if (w.length && CONTROL.has(w[0])) w = w.slice(1);
    else return w;
  }
}

export const gitOutput = (ops) => ops.some((v) => /^(?:--output\b|-o)/.test(v));
/** Only the output option writes in the diff family. Paths after -- are inputs. */
export function gitWrites(ops) {
  let k = 0;
  while (k < ops.length && isOpt(ops[k])) k += GIT_VALUE_OPTS.has(ops[k]) ? 2 : 1;
  const args = ops.slice(k + 1);
  if (GIT_WRITE.has(ops[k])) return args.filter((v) => !isOpt(v));
  const archive = ops[k] === "archive";
  if (!archive && !GIT_OUTPUT.has(ops[k])) return null;
  const outputs = optValues(args, archive ? "o" : "", /^--output$/, "");
  return outputs.length ? outputs : null;
}

/** PowerShell's encoded script is Base64 of UTF-16LE. Only inspect host options. */
export function encodedPowerShell(ops) {
  for (let i = 0; i < ops.length; i++) {
    if (/^-(?:c|command|f|file|-)$/i.test(ops[i])) break;
    if (!/^-(?:e|enc|encodedcommand)$/i.test(ops[i])) continue;
    const value = ops[i + 1]?.replace(/\s/g, "");
    if (value && /^[a-z0-9+/]+={0,2}$/i.test(value))
      return Buffer.from(value, "base64").toString("utf16le");
  }
  return "";
}

/** The edit scripts and the file operands after them (`sed -i S F…`, `perl -pi -e S F…`). */
export function scriptAndFiles(w) {
  const files = [];
  const scripts = [];
  let scriptGiven = false;
  for (let i = 0; i < w.length; i++) {
    const v = w[i];
    if (/^(?:-e|-f|--expression|--file|--arg|--argjson)$/.test(v)) {
      scriptGiven = true;
      if (v === "-e" || v === "--expression") scripts.push(w[i + 1] ?? "");
      i += v.startsWith("--arg") ? 2 : 1;
    } else if (/^-[a-z]+e$/.test(v)) {
      scriptGiven = true; // a cluster ending in e (`-pie`) takes the script next
      scripts.push(w[++i] ?? "");
    } else if (isOpt(v)) continue;
    else if (!scriptGiven) {
      scriptGiven = true;
      scripts.push(v);
    } else files.push(v);
  }
  return { scripts, files };
}
export const hasInPlace = (w) => w.some((v) => /^-[a-zA-Z]*i/.test(v) || /^--in-place\b/.test(v));
/** jq's `env` and `$ENV` print the session's variables, keys included; a field (`.env`) does not. */
const JQ_ENV = /\$ENV\b|(?<![\w.$])env\b/;
const JQ_TEXT = /"(?:[^"\\]|\\[^(])*"/g; // a text without `\(…)`, which runs a filter in it
const JQ_FIELDS = /\{\s*\w+(?:\s*:\s*\.[\w.]*)?(?:\s*,\s*\w+(?:\s*:\s*\.[\w.]*)?)*\s*\}/g; // `{id, env}`
export const readsEnv = (filter) =>
  JQ_ENV.test(String(filter).replace(JQ_TEXT, '""').replace(JQ_FIELDS, "{}"));

/** `awk [-v a=1] PROGRAM FILE…`: `inPlace`, the files `-i inplace` rewrites, or null; `program`, the text. */
export function awkParts(w) {
  const lib = (v) => /^(?:.*[\\/])?inplace(?:\.awk)?$/.test(v ?? "");
  const rest = [];
  let inPlace = false;
  let program = false; // given with -f / -e
  let code = "";
  for (let i = 0; i < w.length; i++) {
    const [, opt, glued] = /^(-[ivFfe]|--[a-z-]+)=?(.*)$/.exec(w[i]) ?? [];
    if (!opt) {
      if (!isOpt(w[i])) rest.push(w[i]);
      continue;
    }
    const takes = /^(?:-[ivFfe]|--(?:include|assign|field-separator|file|source))$/.test(opt);
    const value = glued || (takes ? w[++i] : "");
    if (/^(?:-i|--include)$/.test(opt) && lib(value)) inPlace = true;
    if (/^(?:-[fe]|--(?:file|source))$/.test(opt)) program = true;
    if (/^(?:-e|--source)$/.test(opt)) code += `${value}\n`;
  }
  const inPlaceFiles = inPlace ? rest.slice(program ? 0 : 1) : null;
  return { inPlace: inPlaceFiles, program: program ? code : (rest[0] ?? "") };
}
// sed's `w FILE` / `W FILE` command or `s///w FILE` flag: the file after it is written.
export const SED_W = /(?:^|[/;{}\s\d$!])[wW]\s*([^\s;}]+)/g;

// A bash brace list or range glued to a path (`src/{a,b}.mjs`, `x{1..3}`): a spaceless group with a
// comma or `..`, after a character in the same word. PowerShell reads `{` mid-word as text too, so
// such a group is neither a scriptblock nor a hashtable. A `{` that opens a word (`{ $_ }`,
// `{$_.Name`) or follows `@`/`$` (`@{e=…}`, `${x}`) stays a code brace.
const BRACE_LIST = /([^\s{}@$])\{[^\s{}$]*(?:,|\.\.)[^\s{}$]*\}/g;
const braceListsOut = (w) => {
  let s = String(w);
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(BRACE_LIST, "$1_");
  }
  return s;
};

/**
 * The command as ordered segments { w, redirs, pipeIn, brace }. Substitution bodies come first (each
 * its own subshell); `paren` reports a `(`/`)` (a subshell or PowerShell group) anywhere. `brace[i]`:
 * word i holds an unquoted `{` that is not `${` (a PowerShell scriptblock / hashtable, a bash group).
 * `seg.groups`: the brackets it stands in, outermost first; `oddGroups`: they cannot be trusted.
 * `globs`: every word's unquoted paren-group globs (tokenize). `literal` retains quoted operands.
 */
export function segments(cmd) {
  const { stripped } = stripHeredocs(normalizeContinuations(cmd));
  const { blanked, subs } = extractSubs(stripped);
  const out = { subs, segs: [], paren: false, blanked, globs: [] };
  const toks = tokenize(blanked);
  const segment = (pipeIn) => ({ w: [], redirs: [], pipeIn, brace: [], literal: new Set() });
  let seg = segment(false);
  const expanding = new Set();
  let groups = [];
  let opened = 0;
  // A `)` of a case pattern, an array's or a `${x:-)}`'s brackets, one in a comment: no subshell.
  out.oddGroups = /=\(|\bcase\b|(?:^|[\s;&|()])#|\$\{[^}]*[()]/.test(blanked);
  const open = () => {
    out.paren = true;
    groups = [...groups, ++opened];
  };
  const flush = (pipe) => {
    // The same operand can occur both quoted and unquoted. Expansion wins in that case.
    for (const v of expanding) seg.literal.delete(v);
    // find interprets patterns itself even when the shell passes them literally.
    if (seg.literal.size && leaf(head(seg.w)[0]) === "find") seg.literal.clear();
    expanding.clear();
    if (seg.w.length || seg.redirs.length) out.segs.push(Object.assign(seg, { groups }));
    seg = segment(pipe);
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "sep") {
      const pipe = t.op === "|" && toks[i + 1]?.op !== "|" && toks[i - 1]?.op !== "|";
      flush(pipe);
      if (t.op === "(") open();
      if (t.op !== ")") continue;
      out.paren = true;
      out.oddGroups ||= !groups.length;
      groups = groups.slice(0, -1);
    } else if (t.t === "redir") {
      if (t.dir === "dup") continue;
      const next = toks[i + 1];
      if (next?.t === "word") {
        out.globs.push(...(next.globs ?? []));
        if (t.dir === "out" || t.dir === "readwrite")
          if (!next.v.startsWith("&")) seg.redirs.push(next.v);
        i++;
      } else if (next?.t === "sep") {
        flush(false); // `<(` / `>(`: the process substitution is a command of its own
        if (next.op === "(") open();
        out.paren = true;
        i++;
      }
    } else {
      seg.w.push(t.v);
      const literal = t.quoted && !/[*?[\]{}]/.test(t.bare) && !t.globs.length;
      (literal ? seg.literal : expanding).add(attached(t.v) ?? t.v);
      out.globs.push(...(t.globs ?? []));
      seg.brace.push(/(?:^|[^$])\{/.test(braceListsOut(t.bare ?? t.v)));
    }
  }
  flush(false);
  out.oddGroups ||= groups.length > 0;
  return out;
}

/** Every value given to `-<letter>` (`-o x`, `-ox`, clustered `-do x`) or a long option matching
 * `long` (`--log-file x`, `--log-file=x`); `vals` are the other short options that take a value. */
export function optValues(w, letter, long, vals) {
  const out = [];
  for (let i = 0; i < w.length; i++) {
    const v = w[i];
    if (v === "--") break;
    const eq = /^(--[\w-]+)=(.*)$/.exec(v);
    if (eq) {
      if (long.test(eq[1])) out.push(eq[2]);
    } else if (long.test(v)) out.push(w[++i]);
    else if (/^-[^-]/.test(v))
      for (let k = 1; k < v.length; k++) {
        if (v[k] !== letter && !vals.includes(v[k])) continue;
        let val = v.slice(k + 1);
        if (!val) val = w[++i]; // the value is the next word
        if (v[k] === letter) out.push(val);
        break;
      }
  }
  return out.filter((x) => typeof x === "string" && x !== "");
}

// xxd's options that take a value (single-dash long spellings included): never an outfile.
const XXD_VALS = new Set(
  "-c -cols -g -groupsize -l -len -n -name -o -offset -s -seek -R".split(" "),
);
const LESS_VALS = "bhjkoOpPtTxyz#D";
const LOG = /^--log(?:-(?:f(?:i(?:l(?:e)?)?)?)?)?$/i; // less takes any unique abbreviation
const OUTPUT = /^--o(?:u(?:t(?:p(?:u(?:t)?)?)?)?)?$/;
const BASE64_VALS = new Set(["-b", "-w", "-i", "-o", "--wrap", "--input", "--output", "--break"]);

/**
 * Readers that can write or run something under some flag: { writes, unsafe } — the files a flag
 * names for output, and whether a flag runs a command (judged uncertain). null for any other verb.
 * xxd IN OUT · base64 -o/--output (or a second operand) · less/more -o/-O/--log-file, `+cmd` ·
 * sort/tree -o · uniq IN OUT · rg --pre CMD · file -C (compiles a magic file).
 */
export function readerFlags(name, w) {
  if (name === "xxd") {
    const pos = [];
    for (let i = 0; i < w.length; i++)
      if (XXD_VALS.has(w[i])) i++;
      else if (!isOpt(w[i])) pos.push(w[i]);
    return { writes: pos.slice(1), unsafe: false };
  }
  if (name === "base64") {
    const pos = [];
    for (let i = 0; i < w.length; i++)
      if (BASE64_VALS.has(w[i])) i++;
      else if (!isOpt(w[i])) pos.push(w[i]);
    return { writes: [...optValues(w, "o", OUTPUT, "bwi"), ...pos.slice(1)], unsafe: false };
  }
  if (name === "less" || name === "more") {
    const writes = [...optValues(w, "o", LOG, LESS_VALS), ...optValues(w, "O", LOG, LESS_VALS)];
    return { writes, unsafe: w.some((v) => v.startsWith("+")) };
  }
  if (name === "sort" || name === "tree")
    // `-uo FILE` too
    return { writes: optValues(w, "o", /^--output$/, "kStTLPI"), unsafe: false };
  if (name === "uniq") {
    const pos = w.filter((v, i) => !isOpt(v) && !/^-[fsw]$/.test(w[i - 1] ?? ""));
    return { writes: pos.slice(1, 2), unsafe: false };
  }
  if (name === "rg") return { writes: [], unsafe: w.some((v) => /^--pre(?:=|$)/.test(v)) };
  if (name === "file")
    return { writes: [], unsafe: w.some((v) => v === "--compile" || /^-[a-zA-Z]*C/.test(v)) };
  return null;
}
