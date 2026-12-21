// Shell WRITE targets of a bash / PowerShell command, for guards that judge what a command writes,
// not what it mentions: bash-io-targets (redirects, write cmdlets) and interpreter-write-targets plus
// the write verbs they miss (sed -i/w, perl/jq -i, tee, sort -o, uniq, tree -o, cp/mv/ln/dd, rm/touch,
// Remove-Item/Copy-Item, git checkout/restore/…), recursing into substitutions and bash -c/pwsh -Command.
// targets: re-anchored through each cd/pushd/Set-Location. suspects: operands of a command it cannot
// see into (unknown tool, xargs, script file, find -exec, a writing awk) and everything piped into
// one: PLAUSIBLE targets, never mere mentions. dirLost: directory untracked. globs: paren groups.
// READERS write or run nothing under ANY flag (xxd/base64/less/rg/file: readerFlags).
import { bashIoTargets } from "./bash-io-targets.mjs";
import {
  interpreterScripts,
  interpreterWriteTargets,
  writeCapable,
} from "./interpreter-write-targets.mjs";
import { copyTargets } from "./shell-copy-targets.mjs";
import {
  allOperands,
  encodedPowerShell,
  gitWrites,
  hasInPlace,
  head,
  leaf,
  readerFlags,
  SED_W,
  scriptAndFiles,
  segments,
} from "./shell-write-args.mjs";

const words = (s) => new Set(s.trim().split(/\s+/));
// Verbs that write or run nothing under any flag. Not here: ag/ack (--pager, ack --output runs
// Perl), most (an interactive pager); xxd, base64, less, more, rg, file go through readerFlags.
const READERS = words(
  "cat tac nl head tail strings od hexdump type gc get-content gi get-item gci get-childitem " +
    "dir ls wc stat du diff cmp comm cut tr column md5sum sha1sum sha256sum sha512sum shasum " +
    "get-filehash test-path resolve-path grep egrep fgrep select-string sls echo printf " +
    "write-output write-host realpath readlink basename dirname which where get-command pwd true " +
    "false test [ [[ convertfrom-json measure-object select-object where-object",
);
const CDS = words("cd pushd push-location set-location sl chdir");
const POPS = words("popd pop-location");
const EVALS = words("eval source . iex invoke-expression invoke-command icm start-process saps");
const SHELLS = words("bash sh zsh dash ksh");
const PWSH = words("pwsh powershell");
const INTERPRETERS = words("node bun deno python python3 py ruby perl");
const SCRIPT_OPTS = words("-e -c -p --eval --print -E");
const DELETERS = words(
  "rm rmdir rd del erase ri remove-item unlink truncate touch shred clear-content clc new-item ni tee",
);
const CONTENT_CMDLETS = words("set-content sc add-content ac out-file tee-object");
const COPIERS = words("cp copy cpi copy-item install rsync scp xcopy robocopy");
const MOVERS = words("mv move mi move-item rename-item ren rni");
const FIND_WRITE = words("-delete -exec -execdir -ok -okdir -fprint -fprint0 -fprintf -fls");

const isOpt = (v) => v.length > 1 && v.startsWith("-");
const isAbs = (p) => /^(?:[A-Za-z]:)?[\\/]|^~/.test(p);
const positional = (w) => w.filter((v) => !isOpt(v));
const literals = (code) => [...String(code).matchAll(/["']>*([^"'\s]+)["']/g)].map((m) => m[1]);
const optValue = (w, names) => {
  const i = w.findIndex((v) => names.includes(v.toLowerCase()));
  return i >= 0 ? w[i + 1] : undefined;
};

function judge(w, acc, push, land, suspect) {
  if (!w.length) return true;
  const name = leaf(w[0]);
  const ops = w.slice(1);
  if (SHELLS.has(name) || PWSH.has(name)) {
    const command = PWSH.has(name) && encodedPowerShell(ops);
    if (command) acc.encoded.push({ command, dir: acc.state.dir });
    const i = ops.findIndex((v) => /^-(?:c|command)$/i.test(v));
    if (i >= 0 && ops[i + 1] != null) {
      acc.uncertain = true; // an inline script: its targets are collected, never trusted complete
      collect(ops[i + 1], acc, { ...acc.state }, acc.depth + 1);
    } else {
      acc.uncertain = true;
      suspect(...allOperands(ops));
    }
    return false;
  }
  if (name === "sed" || name === "jq") {
    const { scripts, files } = scriptAndFiles(ops);
    if (hasInPlace(ops)) push(...files);
    if (name === "sed")
      for (const s of scripts) for (const m of String(s).matchAll(SED_W)) push(m[1]);
    return !hasInPlace(ops);
  }
  if (name === "find") {
    if (!ops.some((v) => FIND_WRITE.has(v))) return true;
    acc.uncertain = true;
    suspect(...allOperands(ops));
    return false;
  }
  if (name === "awk" || name === "gawk") {
    const prog = positional(ops)[0] ?? "";
    if (!/[>|]|system\s*\(/.test(prog)) return true;
    acc.uncertain = true;
    suspect(...allOperands(ops), ...literals(prog));
    return false;
  }
  if (name === "sort" || name === "tree") {
    const o = optValue(ops, ["-o", "--output"]);
    const att = ops.find((v) => /^(?:--output=|-o.)/.test(v));
    if (o) push(o);
    if (att) push(att.replace(/^(?:--output=|-o)/, ""));
    return !(o || att);
  }
  if (name === "uniq") {
    const pos = positional(ops.filter((_v, i) => !/^-[fsw]$/.test(ops[i - 1] ?? "")));
    if (pos.length > 1) push(pos[1]);
    return pos.length < 2;
  }
  const flagged = readerFlags(name, ops);
  if (flagged) {
    push(...flagged.writes);
    if (flagged.unsafe) {
      acc.uncertain = true; // a flag that runs a command
      suspect(...allOperands(ops));
    }
    return !flagged.writes.length && !flagged.unsafe;
  }
  if (READERS.has(name)) {
    if (!acc.brace) return true;
    // A scriptblock or hashtable expression (`Where-Object { … }`, `Select-Object @{e={…}}`) runs code.
    acc.uncertain = true;
    suspect(...allOperands(ops));
    return false;
  }
  if (CONTENT_CMDLETS.has(name)) {
    // -Path / -LiteralPath / -FilePath, else the first positional (its value follows).
    const p = optValue(ops, ["-path", "-literalpath", "-filepath"]) ?? positional(ops)[0];
    if (p) push(p);
    return false;
  }
  if (DELETERS.has(name)) {
    const skip = new Set(["-value", "-s", "--size", "-itemtype", "-encoding"]);
    for (let i = 0; i < ops.length; i++) {
      if (skip.has(ops[i].toLowerCase())) i++;
      else push(...allOperands([ops[i]]));
    }
    return false;
  }
  if (COPIERS.has(name) || MOVERS.has(name)) {
    copyTargets(ops, MOVERS.has(name), push, name, land);
    return false;
  }
  if (name === "ln") {
    const pos = positional(ops);
    if (pos.length) push(pos[pos.length - 1]);
    return false;
  }
  if (name === "dd") {
    for (const v of ops) if (v.startsWith("of=")) push(v.slice(3));
    return false;
  }
  if (name === "git") {
    const writes = gitWrites(ops);
    if (!writes) return true;
    push(...writes);
    return false;
  }
  if (INTERPRETERS.has(name)) {
    if (name === "perl" && hasInPlace(ops)) {
      push(...scriptAndFiles(ops).files);
      return false;
    }
    const rest = [];
    for (let i = 0; i < ops.length; i++) {
      if (SCRIPT_OPTS.has(ops[i]) || ops[i] === "-") {
        // An inline script (`-e`/`-c`/stdin) that can write is uncertain, its literals suspects.
        const code = ops[i] === "-" ? null : (ops[++i] ?? "");
        if (code === null || writeCapable(code)) acc.uncertain = true;
        if (code !== null && writeCapable(code)) suspect(...literals(code));
      } else rest.push(ops[i]);
    }
    // A script file (or `deno eval`, `bun x`): its writes are unseen.
    if (positional(rest).length) acc.uncertain = true;
    suspect(...allOperands(rest));
    return false;
  }
  // A bare PowerShell variable is a value; anything else unknown may write anything.
  if (/^\$\w+$/.test(w[0]) && !ops.length) return true;
  acc.uncertain = true;
  suspect(...allOperands(ops));
  return false;
}

/** Track the effective directory through a cd-like segment: "" = the start, null = lost. */
function changeDir(w, state, acc) {
  const name = leaf(w[0] ?? "");
  if (EVALS.has(name) || w.slice(1).some((v) => CDS.has(leaf(v)) || POPS.has(leaf(v)))) {
    state.changed = true; // `eval "cd x"`, `xargs cd`: where it lands is unknowable
    state.dir = null;
    if (EVALS.has(name)) acc.uncertain = true;
  }
  if (POPS.has(name)) {
    state.changed = true;
    state.dir = null;
    return true;
  }
  if (!CDS.has(name)) return false;
  state.changed = true;
  const ops = w.slice(1);
  const arg = optValue(ops, ["-path", "-literalpath"]) ?? positional(ops)[0];
  if (!arg || arg === "-" || /[$%`*?]/.test(arg)) state.dir = null;
  else if (isAbs(arg)) state.dir = arg.replaceAll("\\", "/");
  else if (state.dir !== null) state.dir = state.dir ? `${state.dir}/${arg}` : arg;
  return true;
}

export const MAX_NEST = 32; // past it, or past MAX_STAGES stages: uncertain, the rest unjudged
export const MAX_STAGES = 256;
function collect(cmd, acc, state, depth = 0, inSub = false) {
  if (depth > MAX_NEST || acc.stages > MAX_STAGES) {
    acc.uncertain = true;
    return;
  }
  const { subs, segs, paren, blanked, globs } = segments(cmd);
  acc.globs = [...(acc.globs ?? []), ...globs];
  const io = inSub ? { writeTargets: [] } : bashIoTargets(cmd); // it already covers nested subs
  const interp = interpreterWriteTargets(cmd);
  acc.targets.push(...io.writeTargets, ...interp);
  for (const s of subs) {
    const sub = { ...state };
    collect(s, acc, sub, depth + 1, true);
    if (sub.changed) Object.assign(state, { changed: true, dir: null }); // PowerShell $(cd x) leaks
  }
  if (/\$\(|`/.test(blanked)) acc.uncertain = true; // a substitution inside quotes
  if (interpreterScripts(cmd).some(writeCapable)) acc.uncertain = true; // a read-only one is certain
  const anchor = (p) => {
    if (state.dir === null) state.lost = true;
    if (/[$%`]/.test(p)) acc.uncertain = true; // a variable-held path
    return !state.dir || isAbs(p) ? p : `${state.dir}/${p}`;
  };
  const push = (...p) => acc.targets.push(...p.filter(Boolean).map(anchor));
  // Tree-copy landings, anchored HERE: a nested `bash -c 'cd x'` collects with its own.
  const land = (p, kind) => acc.trees.push({ p: p && anchor(p), kind });
  // Keep the original operand order and treat a path as literal only if every use is literal.
  const suspect = (seg, ...paths) => {
    for (const p of paths) {
      const path = anchor(p);
      acc.suspects.set(path, seg.literal.has(p) && acc.suspects.get(path) !== false);
    }
  };
  // A pipe into a non-reader (xargs, a write cmdlet, tee, any unknown tool) can be fed paths by
  // the segments upstream of it: every operand there is a suspect.
  let pipeline = [];
  for (const seg of segs) {
    if (++acc.stages > MAX_STAGES) acc.uncertain = true;
    if (acc.stages > MAX_STAGES) break;
    if (!seg.pipeIn) pipeline = [];
    push(...seg.redirs);
    const w = head(seg.w);
    if (changeDir(w, state, acc)) {
      pipeline = [];
      continue;
    }
    acc.state = state;
    acc.depth = depth;
    const off = seg.w.length - w.length; // head() drops words from the front only
    acc.brace = seg.brace.some((b, i) => b && i >= off);
    const reader = judge(w, acc, push, land, (...paths) => suspect(seg, ...paths));
    if (!reader && seg.pipeIn)
      for (const up of pipeline) suspect(up, ...allOperands(up.w.slice(1)));
    pipeline.push(seg);
  }
  if (state.changed && (paren || interp.length || state.dir === null)) state.lost = true;
  acc.changesDir ||= state.changed;
  acc.dirLost ||= state.lost;
}

/**
 * quoted: literal-only suspects. encoded: child PowerShell scripts for the guards to judge in full.
 * @param {string} cmd
 */
export function shellWriteTargets(cmd) {
  const acc = {
    targets: [],
    suspects: new Map(),
    encoded: [],
    trees: [],
    changesDir: false,
    dirLost: false,
    stages: 0,
  };
  if (typeof cmd === "string" && cmd) collect(cmd, acc, { dir: "", changed: false, lost: false });
  const clean = (a) => [...new Set(a.filter((s) => typeof s === "string" && s !== ""))];
  return {
    targets: clean(acc.targets),
    suspects: clean([...acc.suspects.keys()]),
    quoted: new Set([...acc.suspects.keys()].filter((p) => acc.suspects.get(p))),
    encoded: acc.encoded,
    trees: acc.trees.filter((x) => x.p), // { p, kind } tree-copy landings: judge with treeHits
    globs: [...new Set(acc.globs ?? [])], // unquoted paren groups: pass to hasGlob / glob*
    changesDir: acc.changesDir,
    dirLost: acc.dirLost,
    // The guards' backstop: only a CERTAIN parse may allow a command naming a protected file.
    uncertain: acc.uncertain || acc.dirLost || acc.trees.some((x) => x.kind === "uncertain"),
  };
}
