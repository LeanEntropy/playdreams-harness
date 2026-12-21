// Copy / move write targets for shell-write-targets.mjs (cp, mv, install, Copy-Item, rsync, scp,
// robocopy, xcopy): the destination and its landings, a tree copy's landings for the guards (treeHits),
// and the fail-closed glob rules (hasGlob, globReaches, globHits). Pure, no spawn, no fs.
import { resolve } from "node:path";

const isOpt = (v) => v.length > 1 && v.startsWith("-");
const baseOf = (p) => String(p).replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop();
const attached = (v) => {
  const m = /^-{1,2}[\w-]+[=:](.+)$/.exec(v) ?? /^\w+=(.+)$/.exec(v);
  return m ? [m[1]] : [];
};

const trimSlash = (p) => String(p).replaceAll("\\", "/").replace(/\/+$/, "");
const isMerge = (s, rsync) =>
  /(?:^|\/)(?:\.|\*)$/.test(trimSlash(s)) || (rsync && /[\\/]$/.test(String(s)));
const recursiveOpt = (v) =>
  /^--(?:recursive|archive|mirror)$/i.test(v) || (/^-[A-Za-z]+$/.test(v) && /[rRa]/.test(v));

// Wildcards, brace lists/ranges and unquoted paren groups (bash extglob and zsh qualifiers).
export const hasGlob = (p, globs = []) => globAt(String(p), globs) !== -1;

// Scan nested braces once. A comma or range separator must be inside braces.
function globAt(s, globs) {
  const all = [s.search(/[*?[\]]/), ...globs.map((g) => s.indexOf(g))];
  const open = [];
  for (let i = 0, end = s.lastIndexOf("}"); i < end; i++) {
    if (s[i] === "{") open.push(i);
    else if (s[i] === "}") open.pop();
    else if (open.length && (s[i] === "," || s.startsWith("..", i))) {
      all.push(open[0]);
      break;
    }
  }
  const hits = all.filter((i) => i !== -1);
  return hits.length ? Math.min(...hits) : -1;
}

// Glob tails can form dot names through braces, dot-led segments, bracket sets or paren groups.
const DOT_REACH = /\{|(?:^|\/)(?:\.[^/]*[*?[\]()]|\[[^\]/]*\.|[@+*?]?\([^/)]*[.[(]|[@+*?]*!\()/;

/**
 * A globbed SUSPECT (an operand an unseen command MAY write: `node --test scripts/*.test.mjs`): it
 * hits when its literal directory prefix (the path up to the first segment holding a metacharacter,
 * resolved against cwd) is the project root, a protected dir (`dirs`) or an ancestor of one, is
 * unresolvable, or a protected dir's name or `..` follows the glob — or a later segment can CLIMB
 * or name a dot dir (see DOT_REACH). A plain `dist/*` cannot. `inside` includes protected subdirs.
 */
export function globReaches(p, cwd, dirs, inside = false, globs = []) {
  const s = String(p).replaceAll("\\", "/");
  const at = globAt(s, globs);
  if (at === -1) return false;
  const rest = s.slice(at).toLowerCase();
  if (/[$%`]|^~/.test(s) || rest.includes("..")) return true;
  const tail = s.slice(s.lastIndexOf("/", at) + 1); // from the first globbed segment on
  if (DOT_REACH.test(tail.replaceAll("{}", ""))) return true;
  const fold = (x) => resolve(cwd, x).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const r = fold(s.slice(0, at).replace(/[^/]*$/, "") || ".");
  const root = fold(".");
  return dirs.some((d) => {
    const pd = `${root}/${d.toLowerCase()}`;
    return (
      r === pd ||
      pd.startsWith(`${r}/`) ||
      (inside && r.startsWith(`${pd}/`)) ||
      r.endsWith(`/${d.toLowerCase()}`) ||
      rest.includes(d.toLowerCase())
    );
  });
}

/**
 * A globbed WRITE TARGET or tree landing hits the protected files when globReaches does (a prefix
 * inside a protected dir included) or, relative, the directory was lost (`lost`). A protected file
 * name can only be matched where the path so far could be the root or a protected dir — a prefix
 * globReaches already denies, or a dot-led segment it denies. Otherwise (`rm dist/*.js`,
 * `rm -rf dist/*`) the caller judges the ordinary path it spells.
 */
export const globHits = (p, cwd, dirs, lost = false, globs = []) =>
  hasGlob(p, globs) &&
  ((lost && !/^(?:[A-Za-z]:)?[\\/]/.test(String(p))) || globReaches(p, cwd, dirs, true, globs));

/**
 * Does a tree-copy LANDING { p, kind } reach a protected dir (`dirs`, relative to the project root
 * `cwd`)? kind: "merge" (a source's CONTENTS poured into p), "into" (p is the copy's destination),
 * "named" (p = destination/<source name>). Resolved against cwd, case-folded; an unresolvable p (a
 * variable, `~`, a relative p after the directory was lost) reaches one: fail closed. A glob hits
 * where globHits says; otherwise it is judged as the ordinary path it spells.
 */
export function treeHits(t, cwd, dirs, lost = false, globs = []) {
  const p = String(t?.p ?? "");
  if (/[$%`]|^~/.test(p) || globHits(p, cwd, dirs, lost, globs)) return true;
  if (lost && !/^(?:[A-Za-z]:)?[\\/]/.test(p)) return true;
  const fold = (x) => resolve(cwd, x).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const r = fold(p);
  const root = fold(".");
  for (const d of dirs) {
    const pd = `${root}/${d.toLowerCase()}`;
    // Landing ON the project's protected dir (its files sit directly in it; a subdir is harmless).
    if (r === pd) return true;
    if (t.kind === "named") continue; // `cp -r .playdreams /tmp/b`: a copy OUT is not a write
    if (r.endsWith(`/${d.toLowerCase()}`)) return true; // another checkout's protected dir
    if (t.kind === "merge" && pd.startsWith(`${r}/`)) return true; // the root or an ancestor
  }
  return false;
}

// robocopy SRC DST [FILE…] [/OPT…] and xcopy SRC DST [/OPT…]: `/X`, `/X:v` options are never paths.
const WIN_OPT = /^\/[A-Za-z0-9+]+(?::.*)?$/;
const WIN_LOG = /^\/(?:UNI)?LOG\+?:(.+)$/i;
function winCopyTargets(w, robo, push, land) {
  const pos = [];
  let recursive = false;
  let move = "";
  let skipList = false;
  for (const v of w) {
    if (WIN_OPT.test(v)) {
      const log = WIN_LOG.exec(v);
      if (log) push(log[1]);
      if (/^\/(?:S|E|MIR|MOVE)$/i.test(v)) recursive = true;
      if (robo && /^\/MOVE?$/i.test(v)) move = v.toUpperCase(); // the source is deleted
      skipList = robo && /^\/(?:XF|XD|IF)$/i.test(v); // the exclusion / include list follows
    } else if (!skipList) pos.push(v);
  }
  const [src, dst, ...files] = pos;
  if (dst == null) return;
  const d = trimSlash(dst);
  push(dst);
  if (robo) {
    for (const f of files) push(`${d}/${f}`);
    if (!files.length || recursive) land(dst, "merge"); // robocopy pours src's contents into dst
    if (move && src) {
      const s = trimSlash(src);
      push(...(files.length && !recursive ? files.map((f) => `${s}/${f}`) : [`${s}/*`]));
      if (move === "/MOVE") push(src);
    }
    return;
  }
  if (src) push(`${d}/${baseOf(src)}`);
  // xcopy DIR DST copies DIR's files INTO DST even without /S or /E; no fs to tell a dir from a file.
  land(dst, "merge");
}

const GNU_COPY = new Set(["cp", "mv", "install"]);
// GNU takes any unambiguous abbreviation of a long option: judged by prefix, failing closed.
const GNU_LONG = new Set(
  (
    "archive attributes-only backup compare context copy-contents debug dereference directory " +
    "exchange force group help interactive keep-directory-symlink link mode no-clobber " +
    "no-dereference no-preserve one-file-system owner parents preserve preserve-context " +
    "preserve-timestamps recursive reflink remove-destination sparse strip strip-program " +
    "strip-trailing-slashes suffix symbolic-link update verbose version"
  )
    .split(" ")
    .map((o) => `--${o}`),
);
const prefixOf = (v, full, min) => v.length >= min && full.startsWith(v);
/** A GNU long option of cp/mv/install: { merge } (--no-t…), { dest } (--t…[=DIR]), { tree }, or { unsure }. */
function gnuLong(v, next) {
  const [opt, val] = v.includes("=")
    ? [v.slice(0, v.indexOf("=")), v.slice(v.indexOf("=") + 1)]
    : [v];
  if (prefixOf(opt, "--no-target-directory", 5)) return { merge: true };
  if (prefixOf(opt, "--target-directory", 3))
    return val === undefined ? { dest: next, used: 1 } : { dest: val };
  if (prefixOf(opt, "--recursive", 5) || prefixOf(opt, "--archive", 3)) return { tree: true };
  return GNU_LONG.has(opt) ? {} : { unsure: true };
}

// cp/mv/install short options (their union); S t g m o take a value (the cluster's rest, else the
// next word). Decoded left to right as getopt does: `-rtDIR` and `-rt DIR` both name DIR.
const GNU_SHORT = new Set("abcCdDfHilLnpPrRsuvxZT");
const GNU_VALUE = new Set("Stgmo");
function gnuShort(v, next) {
  const out = {};
  for (let k = 1; k < v.length; k++) {
    const c = v[k];
    if (GNU_VALUE.has(c)) {
      const val = v.slice(k + 1);
      if (!val) out.used = 1;
      if (c === "t") out.dest = val || next;
      return out;
    }
    if (!GNU_SHORT.has(c)) return { ...out, unsure: true }; // a cluster this parse cannot decode
    if (c === "T") out.merge = true;
    if ("rRa".includes(c)) out.tree = true;
  }
  return out;
}

const PS_COPY = new Set("copy cpi copy-item move mi move-item rename-item ren rni".split(" "));
// Copy-Item / Move-Item parameters:src / dest take a value; skip-valued and switches do not move it.
const PS_NAMES = Object.entries({
  path: "src",
  literalpath: "src",
  newname: "src",
  destination: "dest",
  filter: "valued",
  include: "valued",
  exclude: "valued",
  credential: "valued",
  tosession: "valued",
  fromsession: "valued",
  recurse: "switch",
  force: "switch",
  container: "switch",
  passthru: "switch",
  whatif: "switch",
  confirm: "switch",
  verbose: "switch",
});
/** A multi-letter `-Word[:v]` naming a PowerShell parameter by prefix: { role, val, recurse }. */
function psParam(v) {
  const m = /^-([A-Za-z]{2,})(?:[:=](.*))?$/.exec(v);
  if (!m) return null;
  const n = m[1].toLowerCase();
  const hits = PS_NAMES.filter(([k]) => k.startsWith(n));
  const roles = new Set(hits.map(([, r]) => r));
  if (!roles.size) return null;
  const recurse = hits.some(([k]) => k === "recurse"); // -Recurse, -Rec, -Recurse:$true, …
  return { role: roles.size === 1 ? [...roles][0] : "ambiguous", val: m[2], recurse };
}

/**
 * A cp / mv / Copy-Item / rsync / robocopy / xcopy: `push` its targets, `land` its tree landings.
 * `dialect` ("ps" | "gnu") reads every word both dialects accept one way: one shell runs the whole
 * command, so the two whole-command readings are the only real ones (linear, never per word).
 */
export function copyTargets(w, move, push, name = "", land = () => {}, dialect = null) {
  if (name === "robocopy" || name === "xcopy")
    return winCopyTargets(w, name === "robocopy", push, land);
  const srcs = [];
  let dest = null;
  let tree = move;
  let merge = false;
  let ended = false; // after `--`, every word is an operand
  for (let i = 0; i < w.length; i++) {
    const v = w[i];
    const low = v.toLowerCase(); // PowerShell parameters are case-insensitive, GNU options not
    if (recursiveOpt(v)) tree = true;
    // PowerShell first (cp / mv / copy / move alias Copy-Item / Move-Item): -Path, -LiteralPath,
    // -NewName, -Destination, any case, any prefix, `-Name:v` / `-Name=v` attached.
    let ps = ended ? null : psParam(v);
    // A word both readings accept (cp `-de`, `-pa`): take BOTH, every target of each, uncertain.
    const both = ps && GNU_COPY.has(name) && !v.startsWith("--") && !gnuShort(v).unsure;
    if (both && !dialect) {
      // Nothing was pushed yet (targets are pushed after the loop): restart as two full passes.
      land(null, "uncertain");
      for (const r of ["ps", "gnu"]) copyTargets(w, move, push, name, land, r);
      return;
    }
    if (both && dialect === "gnu") ps = null;
    if (ps?.role === "dest" || ps?.role === "src") {
      const val = ps.val ?? w[++i];
      if (ps.role === "dest") dest = val;
      else if (val) srcs.push(val);
      continue;
    }
    if (ps) {
      // -Recurse:<v> copies a tree unless v is a literal false; a variable or other value fails closed.
      if (ps.recurse && !/^(?:\$false|0)$/i.test(ps.val ?? "")) tree = true;
      // A switch, a valued filter or an ambiguous prefix: its value stays an operand (fail closed).
      if (ps.role !== "switch") land(null, "uncertain");
      continue; // a GNU reading of the same word, if any, ran as its own pass above
    }
    // cp/mv/install -T (`-rT`, --no-target-directory): DEST is the copy itself, SRC poured into it.
    const gnu = GNU_COPY.has(name) && !ended && v.length > 1 && v.startsWith("-");
    if (gnu && v === "--") ended = true;
    else if (gnu) {
      const g = v.startsWith("--") ? gnuLong(v, w[i + 1]) : gnuShort(v, w[i + 1]);
      if (g.merge) merge = true;
      if (g.tree) tree = true;
      if (g.unsure) land(null, "uncertain"); // an option this parse does not know
      if (g.dest !== undefined) dest = g.dest;
      i += g.used ?? 0;
    } else if (ended) srcs.push(v);
    else if (low === "-destination" || v === "-t" || v === "--target-directory") dest = w[++i];
    else if (/^-destination[:=]/.test(low) || v.startsWith("--target-directory="))
      dest = attached(v)[0];
    else if (low === "-path" || low === "-literalpath" || low === "-newname") srcs.push(w[++i]);
    else if (isOpt(v)) {
      if (PS_COPY.has(name) && /^-[A-Za-z]{2,}/.test(v)) land(null, "uncertain"); // unknown -Word
      srcs.push(...attached(v));
    } else srcs.push(v);
  }
  if (dest == null && srcs.length > 1) dest = srcs.pop();
  if (move) push(...srcs);
  if (dest == null) return;
  push(dest);
  const d = dest.replace(/[\\/]+$/, "");
  for (const s of srcs) if (s) push(`${d}/${baseOf(s)}`);
  if (merge) land(dest, "merge"); // even a file copy or a move replaces DEST itself
  if (!tree) return;
  if (!move) land(dest, "into"); // a move never merges into an existing dir
  for (const s of srcs) {
    if (!s) continue;
    if (isMerge(s, name === "rsync")) land(dest, "merge");
    else land(`${d}/${baseOf(s)}`, "named");
  }
}
