// The immutable review snapshot for the Codex review wrapper (codex integration plan §2.7).
//
// By default a review does NOT read the live tree. The wrapper captures what is under review into
// `<run>/snapshot/` and points Codex there with `-C`:
//   --base <ref>     <ref> and HEAD resolved to commit ids AT LAUNCH; the exact patch
//                    `git diff <baseSha>...<headSha>`; the changed files' bytes at headSha (read
//                    from the object store with `git cat-file --batch`, so a ref moved after launch
//                    changes nothing that was captured).
//   --uncommitted    the exact patch `git diff HEAD`; the current bytes of changed + untracked files.
//   --target <path>  a copy of each target.     --context <path>  extra files (or directories).
// `_codex-review/manifest.json` maps every captured path to its sha256 and each ref to its commit
// id; its own sha256 is the manifest hash recorded in meta.json and repeated in the result. Files
// sit at their repository-relative paths so findings name real paths.
//
// --live keeps a live-tree review: the same inputs are hashed before and after the run and any
// changed input is reported STALE. A live review never claims exact binding.
//
// CONTAINMENT: every source path must resolve (through links) inside the repository, and every
// destination inside the snapshot — both via escapesDir, never a string prefix. A SYMLINK (or a
// Windows junction) is never dereferenced: the snapshot captures its target TEXT, as git stores
// it, and a directory link is never descended. A path whose location resolves outside the
// repository (a linked parent directory) is skipped and listed under `skipped` in the manifest —
// a link inside the repository must never pull ~/.codex/auth.json or ~/.ssh into what Codex reads.
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { execFileSync } from "./env-child.mjs";
import { escapesDir } from "./win-cmd.mjs";

export const REVIEW_DIR = "_codex-review";
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules"]);

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const posixRel = (r) => r.split(sep).join("/");
const gitText = (root, args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

/** Repository-relative posix path of `p`, or throw when it lies outside the repository. */
export function repoRel(root, p) {
  const abs = resolve(root, p);
  let real = abs;
  try {
    real = realpathSync.native(abs);
  } catch {}
  const realRoot = realpathSync.native(root);
  const rel = relative(realRoot, real);
  if (rel === "" || escapesDir(rel)) throw new Error(`outside the repository: ${p}`);
  return posixRel(rel);
}

/**
 * The bytes a tree path contributes: { buf, link? } or { skip: reason }. A link yields its target
 * text (never the referenced bytes); a path located outside the repository yields a skip.
 */
export function readInside(root, rel) {
  const abs = join(root, rel);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return { skip: "missing" };
  }
  const link = st.isSymbolicLink();
  let loc;
  try {
    loc = link ? join(realpathSync.native(dirname(abs)), basename(abs)) : realpathSync.native(abs);
  } catch {
    return { skip: "unresolvable" };
  }
  if (escapesDir(relative(realpathSync.native(root), loc)))
    return { skip: "resolves outside the repository" };
  if (link) return { buf: Buffer.from(readlinkSync(abs), "utf8"), link: true };
  if (!st.isFile()) return { skip: "not a regular file" };
  return { buf: readFileSync(abs) };
}

/** Files under `rel` (a file, link or directory), repository-relative; links are not descended. */
function expand(root, rel, out = []) {
  const abs = join(root, rel);
  const st = lstatSync(abs);
  if (st.isFile() || st.isSymbolicLink()) out.push(rel);
  else if (st.isDirectory())
    for (const e of readdirSync(abs, { withFileTypes: true }))
      if (!SKIP_DIRS.has(e.name)) expand(root, `${rel}/${e.name}`, out);
  return out;
}

const zList = (s) => String(s).split("\0").filter(Boolean);

/** Resolve refs and list what is under review. Pure git reads; nothing is written. */
export function planInputs({ root, base, uncommitted, targets = [], contexts = [] }) {
  const refs = {};
  const entries = []; // { rel, role, from: "head" | "tree" }
  const headSha = gitText(root, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  refs.head = { ref: "HEAD", sha: headSha };
  let patchArgs = null;
  if (base) {
    const baseSha = gitText(root, ["rev-parse", "--verify", `${base}^{commit}`]).trim();
    refs.base = { ref: base, sha: baseSha };
    patchArgs = ["diff", "--no-color", "--no-ext-diff", `${baseSha}...${headSha}`];
    const names = gitText(root, [
      "diff",
      "--name-only",
      "-z",
      "--diff-filter=d",
      `${baseSha}...${headSha}`,
    ]);
    for (const rel of zList(names)) entries.push({ rel, role: "changed", from: "head" });
  } else if (uncommitted) {
    patchArgs = ["diff", "--no-color", "--no-ext-diff", headSha];
    const changed = zList(gitText(root, ["diff", "--name-only", "-z", headSha]));
    const untracked = zList(gitText(root, ["ls-files", "--others", "--exclude-standard", "-z"]));
    for (const rel of [...changed, ...untracked])
      if (readInside(root, rel).skip !== "missing")
        entries.push({ rel, role: "changed", from: "tree" });
  }
  for (const t of targets)
    for (const rel of expand(root, repoRel(root, t)))
      entries.push({ rel, role: "target", from: "tree" });
  for (const c of contexts)
    for (const rel of expand(root, repoRel(root, c)))
      entries.push({ rel, role: "context", from: "tree" });
  const seen = new Set();
  const unique = entries.filter((e) => !seen.has(e.rel) && seen.add(e.rel));
  for (const e of unique)
    if (e.rel === REVIEW_DIR || e.rel.startsWith(`${REVIEW_DIR}/`))
      throw new Error(
        `a reviewed path collides with the snapshot's own ${REVIEW_DIR}/ directory: ${e.rel}`,
      );
  return { refs, entries: unique, patchArgs };
}

/** Blob bytes for `rels` at `sha`, in one `git cat-file --batch` spawn. Non-blobs are skipped. */
export function blobsAt(root, sha, rels) {
  if (!rels.length) return new Map();
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: rels.map((r) => `${sha}:${r}\n`).join(""),
    maxBuffer: MAX_SNAPSHOT_BYTES * 2,
  });
  const map = new Map();
  let at = 0;
  for (const rel of rels) {
    const nl = out.indexOf(10, at);
    const header = out.subarray(at, nl).toString("utf8").split(" ");
    at = nl + 1;
    if (header[1] === "missing" || header.length < 3) continue;
    const size = Number(header[2]);
    if (header[1] === "blob") map.set(rel, out.subarray(at, at + size));
    at += size + 1;
  }
  return map;
}

function put(snapDir, rel, buf) {
  const dest = resolve(snapDir, rel);
  if (escapesDir(relative(snapDir, dest)))
    throw new Error(`refusing to write outside the snapshot: ${rel}`);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf, { flag: "wx" });
  return dest;
}

/**
 * Capture the snapshot into `snapDir` (which must not exist yet). Returns
 * { snapDir, manifest, manifestPath, manifestHash, patchPath, files: [{ rel, abs, bytes, role }] }.
 * Throws on an input outside the repository or a snapshot over MAX_SNAPSHOT_BYTES.
 */
export function captureSnapshot({ root, snapDir, ...sel }) {
  const { refs, entries, patchArgs } = planInputs({ root, ...sel });
  if (existsSync(snapDir)) throw new Error(`snapshot directory already exists: ${snapDir}`);
  mkdirSync(join(snapDir, REVIEW_DIR), { recursive: true });
  const head = blobsAt(
    root,
    refs.head.sha,
    entries.filter((e) => e.from === "head").map((e) => e.rel),
  );
  const files = [];
  const manifestFiles = {};
  const skipped = {};
  let total = 0;
  for (const e of entries) {
    const got = e.from === "head" ? { buf: head.get(e.rel) } : readInside(root, e.rel);
    if (got.skip) skipped[e.rel] = got.skip;
    const buf = got.buf;
    if (!buf) continue;
    total += buf.length;
    if (total > MAX_SNAPSHOT_BYTES)
      throw new Error(
        `the snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes — narrow the review or use --live`,
      );
    files.push({ rel: e.rel, abs: put(snapDir, e.rel, buf), bytes: buf.length, role: e.role });
    manifestFiles[e.rel] = { sha256: sha256(buf), bytes: buf.length, role: e.role };
    if (got.link) manifestFiles[e.rel].link = true;
  }
  let patch = null;
  let patchPath = null;
  if (patchArgs) {
    const buf = execFileSync("git", patchArgs, { cwd: root, maxBuffer: MAX_SNAPSHOT_BYTES });
    patchPath = put(snapDir, `${REVIEW_DIR}/patch.diff`, buf);
    patch = { path: `${REVIEW_DIR}/patch.diff`, sha256: sha256(buf), bytes: buf.length };
  }
  const manifest = { version: 1, refs, patch, files: manifestFiles, skipped };
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestPath = put(snapDir, `${REVIEW_DIR}/manifest.json`, text);
  return { snapDir, manifest, manifestPath, manifestHash: sha256(text), patchPath, files };
}

/** Paths in the snapshot whose bytes no longer match the manifest (or the manifest itself). */
export function verifySnapshot(snapDir, manifest, manifestHash) {
  const bad = [];
  const check = (rel, want) => {
    const p = join(snapDir, rel);
    if (!existsSync(p) || sha256(readFileSync(p)) !== want) bad.push(rel);
  };
  check(`${REVIEW_DIR}/manifest.json`, manifestHash);
  if (manifest.patch) check(manifest.patch.path, manifest.patch.sha256);
  for (const [rel, f] of Object.entries(manifest.files ?? {})) check(rel, f.sha256);
  return bad;
}

/** --live: hash the live inputs. { refs, files: { rel: { sha256, bytes, role } } } */
export function hashLive({ root, ...sel }) {
  const { refs, entries } = planInputs({ root, ...sel });
  const files = {};
  const skipped = {};
  for (const e of entries) {
    const got = readInside(root, e.rel);
    if (got.skip) {
      if (got.skip !== "missing") skipped[e.rel] = got.skip;
      continue;
    }
    files[e.rel] = { sha256: sha256(got.buf), bytes: got.buf.length, role: e.role };
  }
  return { refs, files, skipped };
}

/** --live: the inputs whose current bytes differ from the launch-time hashes. */
export function staleInputs(root, before) {
  const stale = [];
  for (const [rel, f] of Object.entries(before.files ?? {})) {
    const got = readInside(root, rel);
    if (!got.buf || sha256(got.buf) !== f.sha256) stale.push(rel);
  }
  return stale;
}
