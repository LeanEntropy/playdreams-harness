// build-snapshot — the identity of what a build was made from: every tracked and untracked-not-ignored
// file under the game dir, read from the WORKING TREE (dirty files included), hashed and digested.
//
//   snapshotDigest = sha256 over the sorted lines `<path>\0<sha256 | "deleted">\n`
//
// Paths are posix and relative to the game dir, so the digest does not depend on where the checkout
// sits. Three git spawns, no shell: `rev-parse HEAD --show-prefix` (commit + where the game dir sits
// in the repo), ONE `ls-files -co --exclude-standard -z` (the file set), and `status --porcelain -z`
// (dirty paths; git applies its own eol rules there, so a CRLF checkout is not "all dirty").
// Outside a git repo the file set is the plain walk and commit/dirty are null (`git: false`).
// BUILD PRODUCTS are not identity (isBuildProduct): engine caches and the export's own outputs are
// written BY the export, so counting them would make every post-export digest differ.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "./env-child.mjs";
import { listFiles } from "./feature-contract-store.mjs";

export const SHA_RE = /^[0-9a-f]{7,64}$/i;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const PRODUCT_SEGMENTS = new Set([".godot", ".import", ".export", ".git", "node_modules"]);
// `screenshots/` is where the capture runners write (feature checks run before the export).
const PRODUCT_PREFIXES = ["android/build/build/", "android/build/.gradle/", "screenshots/"];

/** Is game-dir path `p` written by an export (engine cache, export output, export-ios backup)? */
export function isBuildProduct(p) {
  const s = String(p).replaceAll("\\", "/");
  return (
    s.split("/").some((seg) => PRODUCT_SEGMENTS.has(seg)) ||
    PRODUCT_PREFIXES.some((x) => s.startsWith(x)) ||
    s.endsWith(".export-ios-bak")
  );
}

const defaultGit = (dir) => (args) =>
  String(
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    }),
  );

/** NUL-separated porcelain v1 -> repo-relative paths (a rename's old path is skipped). */
export function parsePorcelainZ(out) {
  const toks = String(out).split("\0");
  const paths = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.length < 4) continue;
    paths.push(t.slice(3));
    if (t[0] === "R" || t[0] === "C") i++;
  }
  return paths;
}

/**
 * The commit that `dir` is at, or null when that does not say what a build there was made from: no git,
 * or changes that are not committed. The built app files themselves are no such change.
 */
export function cleanCommit(dir, git = defaultGit(dir)) {
  try {
    const head = git(["rev-parse", "HEAD"]).trim();
    const changed = parsePorcelainZ(
      git(["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]),
    ).filter((p) => !isBuildProduct(p) && !/\.(aab|apk|idsig)$/i.test(p));
    return SHA_RE.test(head) && !changed.length ? head : null;
  } catch {
    return null;
  }
}

/** Pure: the digest over (path, sha) pairs, order-independent. */
export function digestOf(files) {
  const lines = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}\0${f.sha256}\n`)
    .join("");
  return sha256(lines);
}

/**
 * Snapshot `projectDir`. Returns { git, commit, dirty, dirtyPaths, files: [{path, sha256}],
 * snapshotDigest }. `deps.git(args)` replaces the spawn (tests), `deps.read` the file read.
 */
export function snapshot(projectDir, deps = {}) {
  const git = deps.git ?? defaultGit(projectDir);
  const read = deps.read ?? ((p) => readFileSync(p));
  let commit = null;
  let prefix = "";
  let names = null;
  let dirtyPaths = null;
  try {
    const [head, pre = ""] = git(["rev-parse", "HEAD", "--show-prefix"]).split(/\r?\n/);
    commit = SHA_RE.test(head.trim()) ? head.trim() : null;
    prefix = pre.trim();
    names = [
      ...new Set(git(["ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean)),
    ];
    dirtyPaths = parsePorcelainZ(
      git(["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]),
    )
      .filter((p) => p.startsWith(prefix))
      .map((p) => p.slice(prefix.length))
      .filter((p) => !isBuildProduct(p))
      .sort();
  } catch {
    names = null;
  }
  const isGit = names !== null;
  if (!isGit) names = listFiles(projectDir);
  names = names.filter((p) => !isBuildProduct(p));
  const files = names.map((p) => {
    let sha;
    try {
      sha = sha256(read(join(projectDir, p)));
    } catch {
      sha = "deleted";
    }
    return { path: p.replaceAll("\\", "/"), sha256: sha };
  });
  return {
    git: isGit,
    commit,
    dirty: isGit ? dirtyPaths.length > 0 : null,
    dirtyPaths: isGit ? dirtyPaths : null,
    files,
    snapshotDigest: digestOf(files),
  };
}

/** Paths whose (path, sha) differs between two snapshots. */
export function snapshotDiff(a, b) {
  const m = new Map(a.files.map((f) => [f.path, f.sha256]));
  const out = new Set();
  for (const f of b.files) if (m.get(f.path) !== f.sha256) out.add(f.path);
  for (const f of a.files) if (!b.files.some((g) => g.path === f.path)) out.add(f.path);
  return [...out].sort();
}

/** Game-dir paths whose content changed since `commit` (tracked diff + untracked). Null = unknown. */
export function changedSince(projectDir, commit, snap, deps = {}) {
  if (!commit || !SHA_RE.test(commit) || !snap?.git) return null;
  const git = deps.git ?? defaultGit(projectDir);
  try {
    const diff = git(["diff", "--name-only", "-z", "--relative", commit, "--", "."])
      .split("\0")
      .filter(Boolean);
    return [...new Set([...diff, ...(snap.dirtyPaths ?? [])])]
      .filter((p) => !isBuildProduct(p))
      .sort();
  } catch {
    return null;
  }
}

/** Is `commit` an ancestor of HEAD? true | false | null (unknown commit / not a repo). Diagnostic only. */
export function isAncestor(projectDir, commit, deps = {}) {
  if (!SHA_RE.test(String(commit ?? ""))) return null;
  const git = deps.git ?? defaultGit(projectDir);
  try {
    git(["merge-base", "--is-ancestor", commit, "HEAD"]);
    return true;
  } catch (e) {
    return e?.status === 1 ? false : null;
  }
}
