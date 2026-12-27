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
import { changeDir, isAbs, optValue, positional } from "./shell-cd.mjs";
import { copyTargets } from "./shell-copy-targets.mjs";
import {
  fillTempDirs,
  findPaths,
  findReads,
  onlyCompares,
  xargsReads,
} from "./shell-find-targets.mjs";
import { dotnetTargets, READERS } from "./shell-readers.mjs";
import { dotnetUnpacks, unpackTargets } from "./shell-unpack-targets.mjs";
import {
  allOperands,
  awkParts,
  encodedPowerShell,
  gitOutput,
  gitWrites,
  hasInPlace,
  head,
  leaf,
  optValues,
  readerFlags,
  readsEnv,
  SED_W,
  scriptAndFiles,
  segments,
} from "./shell-write-args.mjs";

const words = (s) => new Set(s.trim().split(/\s+/));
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

const literals = (code) => [...String(code).matchAll(/["']>*([^"'\s]+)["']/g)].map((m) => m[1]);
function judge(w, acc, push, land, suspect, fill, byGit) {
  if (!w.length) return true;
  const name = leaf(w[0]);
  const ops = w.slice(1);
  for (const dir of unpackTargets(name, ops)) land(dir, "unpack");
  if (SHELLS.has(name) || PWSH.has(name)) {
    const command = PWSH.has(name) && encodedPowerShell(ops);
    if (command) acc.encoded.push({ command, dir: acc.state.dir });
    const i = ops.findIndex((v) => /^-(?:c|command)$/i.test(v));
    acc.uncertain = true;
    if (i >= 0 && ops[i + 1] != null) {
      // an inline script: its targets are collected, never trusted complete
      collect(ops[i + 1], acc, { ...acc.state }, acc.depth + 1);
    } else suspect(...allOperands(ops));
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
    if (findReads(ops)) return true;
    acc.uncertain = true;
    suspect(...findPaths(ops));
    return false;
  }
  if ((name === "xargs" && !acc.brace && xargsReads(ops)) || onlyCompares(name, ops)) return true;
  if (name === "awk" || name === "gawk") {
    const { inPlace, program } = awkParts(ops);
    push(...(inPlace ?? []));
    if (inPlace || !/[>|]|system\s*\(/.test(program)) return !inPlace;
    acc.uncertain = true;
    suspect(...allOperands(ops), ...literals(program));
    return false;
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
    copyTargets(ops, MOVERS.has(name), fill, name, land, null, push);
    return false;
  }
  if (name === "ln") {
    push(positional(ops).at(-1));
    return false;
  }
  if (name === "dd") {
    fill(...ops.filter((v) => v.startsWith("of=")).map((v) => v.slice(3)));
    return false;
  }
  if (name === "git") {
    const writes = gitWrites(ops);
    if (!writes) return true;
    (gitOutput(ops) ? push : byGit)(...writes);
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
  // Their other operands stay suspects below; these are written for certain, glued on or not.
  if (name === "curl") fill(...optValues(ops, "o", /^--output$/, "AbcCdDeEFHKmPQrtTuUwxXyYz"));
  if (name === "wget") fill(...optValues(ops, "O", /^--output-document$/, "aeitoTwQPUARDIXBl"));
  // A bare PowerShell variable is a value; anything else unknown may write anything.
  if (/^\$\w+$/.test(w[0]) && !ops.length) return true;
  acc.uncertain = true;
  // gh's filter is a text, unless it reads the environment.
  const filter = (v, i) =>
    (/^(?:-q|--jq)$/.test(ops[i - 1] ?? "") || v.startsWith("--jq=")) && !readsEnv(v);
  suspect(...allOperands(name === "gh" ? ops.filter((v, i) => !filter(v, i)) : ops));
  return false;
}

export const MAX_NEST = 32; // past it, or past MAX_STAGES stages: uncertain, the rest unjudged
export const MAX_STAGES = 256;
function collect(cmd, acc, state, depth = 0, inSub = false) {
  if (depth > MAX_NEST || acc.stages > MAX_STAGES) {
    acc.uncertain = true;
    acc.limited = true;
    return;
  }
  const { subs, segs, paren, blanked, globs, oddGroups } = segments(cmd);
  acc.globs = [...(acc.globs ?? []), ...globs];
  const io = inSub ? { writeTargets: [] } : bashIoTargets(cmd); // it already covers nested subs
  const interp = interpreterWriteTargets(cmd);
  acc.targets.push(...io.writeTargets, ...interp, ...dotnetTargets(cmd));
  for (const s of subs) {
    const sub = { ...state };
    collect(s, acc, sub, depth + 1, true);
    if (sub.changed) Object.assign(state, { changed: true, dir: null }); // PowerShell $(cd x) leaks
  }
  if (/\$\(|`/.test(blanked)) acc.uncertain = true; // a substitution inside quotes
  if (interpreterScripts(cmd).some(writeCapable)) acc.uncertain = true;
  const anchor = (p) => {
    if (state.dir === null) state.lost = true;
    if (/[$%`]/.test(p)) acc.uncertain = true; // a variable-held path
    return !state.dir || isAbs(p) ? p : `${state.dir}/${p}`;
  };
  // git's own changes are targets only; what else is written, deleted or moved away is an edit too.
  const byGit = (...p) => acc.targets.push(...p.filter(Boolean).map(anchor));
  const push = (...p) => {
    byGit(...p);
    acc.edits.push(...p.filter(Boolean).map(anchor));
  };
  const fill = (...p) => {
    byGit(...p);
    acc.fills.push(...p.filter(Boolean).map(anchor));
  };
  // Tree-copy landings, anchored HERE: a nested `bash -c 'cd x'` collects with its own.
  const land = (p, kind) => acc.trees.push({ p: p && anchor(p), kind });
  for (const dir of dotnetUnpacks(cmd)) land(dir, "unpack");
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
  let open = []; // the brackets around this segment, each with the state before it
  const leave = (before) => {
    acc.changesDir ||= state.changed;
    acc.dirLost ||= state.lost || (state.changed && state.dir === null);
    Object.assign(state, before);
  };
  for (const seg of segs) {
    if (acc.subshells && !oddGroups) {
      const kept = open.filter((g) => seg.groups.includes(g.id));
      if (kept.length < open.length) leave(open[kept.length].state); // its `cd` ended with it
      const fresh = seg.groups.slice(kept.length).map((id) => ({ id, state: { ...state } }));
      open = [...kept, ...fresh];
    }
    if (++acc.stages > MAX_STAGES) {
      acc.uncertain = acc.limited = true;
      break;
    }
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
    const reader = judge(w, acc, push, land, (...paths) => suspect(seg, ...paths), fill, byGit);
    if (!reader && seg.pipeIn)
      for (const up of pipeline)
        suspect(up, ...(leaf(up.w[0]) === "find" ? findPaths : allOperands)(up.w.slice(1)));
    pipeline.push(seg);
  }
  if (open.length) leave(open[0].state); // the command ends with its brackets
  if (state.changed && (paren || interp.length || state.dir === null)) state.lost = true;
  acc.changesDir ||= state.changed;
  acc.dirLost ||= state.lost;
}

/**
 * quoted: literal-only suspects. encoded: child PowerShell scripts for the guards to judge in full.
 * bash: brackets are subshells, so a `cd` in them ends with them (in PowerShell it lasts).
 * @param {string} cmd
 * @param {{ bash?: boolean }} [opts]
 */
export function shellWriteTargets(cmd, { bash = false } = {}) {
  const acc = {
    targets: [],
    suspects: new Map(),
    encoded: [],
    trees: [],
    fills: [],
    edits: [],
    subshells: bash && !/powershell|pwsh/i.test(cmd),
    changesDir: false,
    dirLost: false,
    stages: 0,
  };
  if (typeof cmd === "string" && cmd)
    collect(bash ? fillTempDirs(cmd) : cmd, acc, { dir: "", changed: false, lost: false });
  const clean = (a) => [...new Set(a.filter((s) => typeof s === "string" && s !== ""))];
  return {
    targets: clean(acc.targets),
    suspects: clean([...acc.suspects.keys()]),
    quoted: new Set([...acc.suspects.keys()].filter((p) => acc.suspects.get(p))),
    encoded: acc.encoded,
    edits: acc.edits,
    fills: acc.fills, // the targets a copy, a move or a download puts in place, one entry each
    trees: acc.trees.filter((x) => x.p), // { p, kind } tree-copy landings: judge with treeHits
    globs: [...new Set(acc.globs ?? [])], // unquoted paren groups: pass to hasGlob / glob*
    changesDir: acc.changesDir,
    dirLost: acc.dirLost,
    limited: Boolean(acc.limited), // part of it was not judged: any mention counts
    // The guards' backstop: only a CERTAIN parse may allow a command naming a protected file.
    uncertain: acc.uncertain || acc.dirLost || acc.trees.some((x) => x.kind === "uncertain"),
  };
}
