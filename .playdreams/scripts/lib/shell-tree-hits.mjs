// Does a glob, or a folder that a copy, an unpack or a download fills, reach protected files? The
// fail-closed rules of the guards. Pure, no spawn, no fs.
import { resolve } from "node:path";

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

// `*.png` in the project's root: a fixed ending that no protected file or folder there has. Kept as they
// were: the harness's own endings, settings, notes agents load, key files, and what copies of those end in.
const ENDING = /[*?](?:[\w -]*)\.([a-z\d]+)$/i;
const HELD =
  /^(?:jsonl?|[cm]?js|lock|ya?ml|toml|md|playdreams|env(?:rc)?|netrc|pypirc|pem|key|p12|pfx|p8|jks|keystore|bak|old|orig|save|copy|backup|local|\d+)$/i;
const ownEnding = (s, globs) => {
  const name = s.replace(/^(?:\.\/)+/, "");
  const end = ENDING.exec(name)?.[1];
  return (
    Boolean(end) &&
    !/[/,{}()[\]]/.test(name) &&
    !globs.some((g) => s.includes(g)) &&
    !HELD.test(end)
  );
};

/**
 * A globbed SUSPECT (an operand an unseen command MAY write: `node --test scripts/*.test.mjs`): it
 * hits when its literal directory prefix (the path up to the first segment holding a metacharacter,
 * resolved against cwd) is the project root, a protected dir (`dirs`) or an ancestor of one, is
 * unresolvable, or a protected dir's name or `..` follows the glob — or a later segment can CLIMB
 * or name a dot dir (see DOT_REACH). A plain `dist/*` cannot, nor can `*.png` (ownEnding). `inside`
 * includes protected subdirs.
 */
export function globReaches(p, cwd, dirs, inside = false, globs = []) {
  const s = String(p).replaceAll("\\", "/");
  const at = globAt(s, globs);
  if (at === -1) return false;
  const rest = s.slice(at).toLowerCase();
  if (/[$%`]|^~/.test(s) || rest.includes("..")) return true;
  if (ownEnding(s, globs)) return false;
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
 * "named" (p = destination/<source name>), "unpack" (an archive or a download fills p). Resolved against
 * cwd, case-folded; an unresolvable p (a variable, `~`, relative after the directory was lost) reaches
 * one: fail closed, but for "unpack" (`unzip -d "$TMP"` is ordinary). A glob hits where globHits says. */
export function treeHits(t, cwd, dirs, lost = false, globs = []) {
  const p = String(t?.p ?? "");
  const strict = t.kind !== "unpack";
  const ends = (d) =>
    p
      .replace(/[\\/]+$/, "")
      .toLowerCase()
      .endsWith(`/${d.toLowerCase()}`);
  if (/[$%`]|^~/.test(p)) return strict || dirs.some(ends);
  const gone = lost && strict && !/^(?:[A-Za-z]:)?[\\/]/.test(p);
  if (gone || globHits(p, cwd, dirs, lost && strict, globs)) return true;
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
    // An unpack into the root is ordinary; into a harness folder above `d` it counts as a merge.
    if (!strict && r.startsWith(`${root}/.playdreams/`) && pd.startsWith(`${r}/`)) return true;
  }
  return false;
}
