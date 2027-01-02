// Does a whole shell command only read? The guards refuse on a protected NAME wherever they cannot
// follow a command (a loop, a variable, a substitution). This follows it: every part, the ones in
// loops, substitutions and `bash -c` included, must be a known reader, or write only to a scratch
// folder or a plain new file of the project. One part that is neither, and the refusal stands.
// PowerShell: only-reads-ps.mjs. Pure, no spawn, no fs.
import { codeOnlyReads } from "./read-only-code.mjs";
import { fill, inScratch, mayWrite } from "./scratch-paths.mjs";
import { normalizeContinuations, stripHeredocs, tokenize } from "./shell-lex.mjs";
import { READERS, xargsCommand } from "./shell-readers.mjs";
import {
  awkParts,
  hasInPlace,
  leaf,
  readerFlags,
  SED_W,
  scriptAndFiles,
} from "./shell-write-args.mjs";

const words = (s) => new Set(s.trim().split(/\s+/));
const NESTING = 12;
const CONTROL = words("{ } if then else elif fi do done while until !");
const PREFIX = words("command builtin time nohup");
const PLAIN = words(
  ": read shift break continue exit return set local declare typeset unset sleep seq wait date uname " +
    "hostname whoami jq yq tasklist pgrep df cksum b2sum rev fold expand paste join mktemp cygpath " +
    "cd pushd popd nproc id tsort numfmt expr let sum diff3",
);
const GIT_READS = words(
  "status diff log show ls-files ls-tree cat-file rev-parse rev-list blame grep merge-base check-ignore " +
    "check-attr describe name-rev shortlog diff-tree diff-index diff-files for-each-ref show-ref " +
    "hash-object count-objects range-diff whatchanged cherry var version annotate merge-tree",
);
// A listing form of a command that can also change something.
const GIT_LISTS =
  /^(?:stash (?:list|show)\b|worktree list\b|branch(?: (?:-[avr]+|--list|--show-current|--contains|--merged|--all))*$|remote(?: -v)?$|tag(?: (?:-l|--list).*)?$|config (?:--get|--list|-l)\b|reflog(?: show.*)?$|submodule status\b|notes (?:list|show)\b)/;
// Display settings of git diff; `diff.external` and `diff.<driver>.command` name a program.
const GIT_SETTING =
  /^(?:core\.(?:quotepath|autocrlf|safecrlf)|color\.\w+|diff\.(?:algorithm|colormoved\w*|context|interhunkcontext|noprefix|mnemonicprefix|renames|renamelimit|relative|submodule|indentheuristic|wserrorhighlight|suppressblankempty|statgraphwidth))=[\w-]*$/i;
const SETS_UP =
  /^(?:PATH|IFS|ENV|BASH_ENV|SHELLOPTS|PAGER|LD_|DYLD_|NODE_|PYTHON|GIT_|CODEX_|HARNESS_|PD_)/;
/** Does a variable of this name change how later programs run? `IFS=,` is only how a line is split. */
const setsUp = (name, value) => SETS_UP.test(name) && !(name === "IFS" && value.length < 3);
/** The index after the bracket that closes the one before `i`, quotes respected; -1: it is not closed. */
export function closing(s, i, ps = false) {
  let depth = 1;
  for (let quote = null; i < s.length; i++) {
    const c = s[i];
    if (!ps && c === "\\" && quote !== "'") i++;
    else if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && c === "$" && s[i + 1] === "(") {
        i = closing(s, i + 2, ps) - 1;
        if (i < 0) return -1;
      }
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

/** The text with each substitution replaced by a word, the substitutions apart, comments dropped. */
function lift(s) {
  const subs = [];
  let out = "";
  let quote = null;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    const opens = quote !== "'" && (s.startsWith("$(", i) || (!quote && s.startsWith("<(", i)));
    if (c === "\\" && quote !== "'") {
      out += s.slice(i, i + 2);
      i += 2;
    } else if (quote !== "'" && s.startsWith("$((", i) && s.indexOf("))", i) > 0) {
      const end = s.indexOf("))", i) + 2;
      if (/\$\(|`/.test(s.slice(i + 3, end))) return null;
      out += "0";
      i = end;
    } else if (opens || (c === "`" && quote !== "'")) {
      const end = opens ? closing(s, i + 2) : s.indexOf("`", i + 1) + 1;
      if (end <= 0) return null;
      const body = s.slice(i + (opens ? 2 : 1), end - 1);
      subs.push(body);
      out += /^\s*mktemp\b/.test(body) ? "/tmp/pd-mktemp" : "SUBSTITUTED";
      i = end;
    } else if (!quote && c === "#" && /(?:^|[\s;|&(])$/.test(out)) {
      const end = s.indexOf("\n", i);
      i = end < 0 ? s.length : end;
    } else {
      if (quote ? c === quote : c === "'" || c === '"') quote = quote ? null : c;
      out += c;
      i++;
    }
  }
  return quote ? null : { text: out, subs };
}

/** Commands of the text: { w, out }: the words and the files it redirects to. null: not understood. */
function parts(text) {
  const segs = [];
  let seg = { w: [], out: [] };
  const toks = tokenize(text, { bash: true });
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "word") seg.w.push(t.v);
    else if (t.t === "sep") {
      segs.push(seg);
      seg = { w: [], out: [] };
    } else if (t.dir !== "dup") {
      const next = toks[++i];
      if (next?.t !== "word") return null;
      if (t.dir === "out" || t.dir === "readwrite") seg.out.push(next.v);
    }
  }
  return [...segs, seg].filter((x) => x.w.length || x.out.length);
}

const MAX_VALUE = 1000; // characters: a longer one is no path
const operands = (w) => w.filter((v) => !/^-./.test(v));
function gitReads(ops, state) {
  let i = 0;
  for (; ops[i]?.startsWith("-"); i++) {
    if (ops[i] === "-C") i++;
    else if (ops[i] === "-c") {
      if (!GIT_SETTING.test(ops[++i] ?? "")) return false;
    } else if (
      !/^(?:--no-pager|-P|--no-optional-locks|--literal-pathspecs|--git-dir=.*)$/.test(ops[i])
    )
      return false;
  }
  const [sub, ...rest] = ops.slice(i);
  if (sub === "merge-file") return rest.includes("-p") || inScratch(operands(rest)[0] ?? "", state);
  if (GIT_LISTS.test([sub, ...rest].join(" "))) return true;
  if (!GIT_READS.has(sub) || (sub === "hash-object" && rest.includes("-w"))) return false;
  if (rest.some((v) => /^--(?:ext-diff|textconv)$/.test(v))) return false; // they run a program
  if (sub === "grep" && rest.some((v) => /^-O|^--open-files/.test(v))) return false;
  return rest.every(
    (v, k) => !/^--output\b/.test(v) || mayWrite(v.split("=")[1] ?? rest[k + 1] ?? "", state),
  );
}

function interpreter(name, ops, state) {
  const language = /^py/.test(name) ? "python" : "js";
  if (language === "js" && ops[0] === "--check")
    return !ops.slice(1).some((v) => v.startsWith("-"));
  if (language === "python" && ops[0] === "-m") return ops[1] === "json.tool" && !ops[3];
  if (ops[0] === "-") return state.bodies.length > 0;
  const at = ops.findIndex((v) => /^(?:-c|-e|-p|-pe|--eval|--print)$/.test(v));
  if (at < 0 || ops.slice(0, at).some((v) => !/^(?:--input-type=\w+|-[IBSsu]+)$/.test(v)))
    return false;
  const code = fill(ops[at + 1] ?? "", state.vars);
  if (/^\s*(?:SUBSTITUTED|\?|\$\{?\w+\}?)\s*$/.test(code)) return false; // all of it comes from elsewhere
  if (ops.length > at + 2 && !/argv/.test(code)) return false; // files the code never asked for
  return codeOnlyReads(code, language);
}

function writer(name, ops, state) {
  const paths = operands(ops);
  const scratch = (p) => inScratch(p, state);
  if (/^(?:tee|rm|touch|mkdir|rmdir|mv)$/.test(name))
    return paths.length > 0 && paths.every(scratch);
  return (
    /^cp$/.test(name) && !ops.some((v) => /^-t|^--target/.test(v)) && scratch(paths.at(-1) ?? "")
  );
}

/** One command: nothing it does can write to a file that matters. `fed`: it gets its paths from others. */
function reads(w, state, fed = false) {
  const name = leaf(w[0]);
  const ops = w.slice(1);
  if (state.functions.has(w[0])) return true; // its body is judged where it stands
  if (name === "git") return gitReads(ops, state);
  if (name === "find") return findOnlyReads(ops, state);
  if (name === "xargs") {
    const run = xargsCommand(ops.filter((v) => v !== "-r"));
    return Boolean(run) && (!run.length || reads(run, state, true));
  }
  if (name === "timeout") return ops.length > 1 && reads(ops.slice(1), state, fed);
  if (/^(?:bash|sh|zsh|dash)$/.test(name))
    return /^-l?c$/.test(ops[0] ?? "") && bashReads(ops[1] ?? "", state);
  if (/^(?:pwsh|powershell)$/.test(name)) {
    const at = ops.findIndex((v) => /^-c(?:ommand)?$/i.test(v));
    return at >= 0 && Boolean(state.ps?.(ops.slice(at + 1).join(" ")));
  }
  if (/^(?:node|bun|python[\d.]*|py)$/.test(name)) return interpreter(name, ops, state);
  if (name === "sed") {
    const { scripts } = scriptAndFiles(ops);
    const odd = (s) => [...String(s).matchAll(SED_W)].length || /(?:^|[;}\d$/])\s*e\b/.test(s);
    return !hasInPlace(ops) && !ops.includes("-f") && !scripts.some(odd);
  }
  if (/^g?awk$/.test(name)) {
    const { inPlace, program } = awkParts(ops);
    const text = String(program).replace(/"(?:[^"\\]|\\.)*"|\/(?:[^/\\\n]|\\.)+\//g, "_");
    return !inPlace && !/[|]\s*(?:_|getline)|>>?\s*_|print[^;}]*>|system\s*\(|@/.test(text);
  }
  if (/^[jy]q$/.test(name) && hasInPlace(ops)) return false;
  if (name === "sort" && ops.some((v) => /^--compress/.test(v))) return false;
  if (name !== "jq" && ops.some((v) => v[0] === "{" && v !== "{}")) return false; // a script block
  const flags = readerFlags(name, ops);
  if (flags) return !flags.unsafe && flags.writes.every((p) => mayWrite(p, state));
  if (/^(?:read|local|declare|typeset|set)$/.test(name))
    for (const v of ops) {
      const [set, value = ""] = v.split("=");
      if (setsUp(set, value)) return false;
      state.vars.set(set, "?");
    }
  if (name === "wmic") return !ops.some((v) => /^(?:call|create|delete|set)$/i.test(v));
  if (name === "sdiff") return !ops.some((v) => /^(?:-\w*o|--output)/.test(v));
  if (name === "printf" && /^-v/.test(ops[0] ?? "")) return false;
  if (READERS.has(name) || PLAIN.has(name)) return true;
  return !fed && writer(name, ops, state);
}

function findOnlyReads(ops, state) {
  for (let i = 0; i < ops.length; i++) {
    if (/^-(?:delete|ok|okdir|fprint0?|fprintf|fls)$/.test(ops[i])) return false;
    if (!/^-exec(?:dir)?$/.test(ops[i])) continue;
    const end = ops.findIndex((v, k) => k > i && /^(?:;|\\;|\+)$/.test(v));
    const run = ops.slice(i + 1, end < 0 ? undefined : end);
    if (!run.length || !reads(run, state, true)) return false;
  }
  return true;
}

/** Take the assignments and control words off the front; false when one of them is not harmless. */
function start(w, state) {
  while (w.length) {
    const set = /^([A-Za-z_]\w*)\+?=(.*)$/s.exec(w[0]);
    if (set) {
      if (setsUp(set[1], set[2])) return false;
      const known = fill(set[2], state.vars);
      const value = known.length > MAX_VALUE ? "?" : known;
      // Set twice: it stands for neither.
      if (state.vars.has(set[1]) && state.vars.get(set[1]) !== value) state.vars.set(set[1], "?");
      else state.vars.set(set[1], value);
    } else if (!CONTROL.has(w[0]) && !PREFIX.has(w[0])) break;
    w.shift();
  }
  return true;
}

function bashReads(command, outer) {
  if (outer.depth >= NESTING) return false;
  const { stripped, bodies } = stripHeredocs(normalizeContinuations(command));
  if (bodies.some((b) => /\$\(|`/.test(b))) return false;
  const functions = new Set(outer.functions);
  const lifted = lift(stripped);
  if (!lifted) return false;
  const text = lifted.text.replace(/(^|[;\n]\s*)([a-z_]\w*)\s*\(\)\s*\{/g, (_, before, name) => {
    functions.add(name);
    return `${before}{`;
  });
  const vars = new Map(outer.vars);
  const state = { ...outer, depth: outer.depth + 1, functions, bodies, vars };
  const segs = parts(text);
  if (!segs) return false;
  state.moved ||= segs.some((s) => s.w.some((v) => /^(?:cd|pushd)$/.test(v)));
  const code = segs.some((s) => s.w.some((v) => /^(?:node|bun|python[\d.]*|py)$/.test(leaf(v))));
  const python = segs.some((s) => s.w.some((v) => /^py/.test(leaf(v))));
  if (code && !bodies.every((b) => codeOnlyReads(b, python ? "python" : "js"))) return false;
  for (const { w, out } of segs) {
    if (w[0] === "for" || (w[0] === "do" && w[1] === "for")) {
      state.vars.delete(w[w.indexOf("for") + 1]);
      continue;
    }
    if (!start(w, state) || !out.every((p) => mayWrite(p, state))) return false;
    if (w[0] === "for") continue; // `if x; then for …`
    if (w.length && !reads(w, state)) return false;
  }
  return lifted.subs.every((s) => bashReads(s, { ...state, functions, vars: state.vars }));
}

/** `ps`: how to judge a PowerShell command handed to `powershell -Command`. */
export const bashOnlyReads = (command, { ps = null, cwd = null } = {}) =>
  bashReads(String(command), {
    depth: 0,
    functions: new Set(),
    vars: new Map(),
    bodies: [],
    ps,
    cwd,
    moved: false,
  });
