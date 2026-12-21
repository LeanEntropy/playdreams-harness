// The ONE path check every art-gen path input goes through (--out, --ref, --art-direction,
// --batch, --layers). A path is accepted only when it is repo-relative, stays inside the repo
// lexically AND after resolving links (the deepest existing ancestor's realpath must sit under the
// repo's realpath), and is not itself a symlink or junction. An --out may also never land in the
// harness's own state (.playdreams/: the studio store, plans, ledger, art registry, identity
// sheets) or .git/, nor overwrite a character's approved baseline or view. And an --out obeys the
// owning-checkout rule (plan 2026-11-18 §9.1): no existing directory between the root and the
// destination may hold a `.git` entry (a nested worktree or repository, registered or not), and,
// given the checkout list, the destination's owning checkout must be the root's.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { matchCheckout } from "./lib/art-project.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

const bad = (m) => {
  throw new StoreError("BAD_PATH", m);
};
const SHEET_DIR = ".playdreams/var/jen";
const OUT_DENY = [/^\.playdreams(\/|$)/i, /^\.git(\/|$)/i];

/** `rel` as forward slashes, or null when it escapes `base` (`..`, another drive, absolute). */
function inside(base, target) {
  const rel = relative(base, target);
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return rel === "" ? "" : null;
  const fwd = rel.replaceAll("\\", "/");
  return fwd === ".." || fwd.startsWith("../") ? null : fwd;
}

function deepestExisting(p) {
  let cur = p;
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) return cur;
    cur = up;
  }
  return cur;
}

function isLink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Every repo-relative baseline/view path the identity sheets pin (lower-cased for comparison). */
function pinnedArt(repoRoot) {
  const dir = join(repoRoot, SHEET_DIR);
  let names = [];
  try {
    names = readdirSync(dir).filter((f) => /^character-sheet-.+\.json$/.test(f));
  } catch {
    return new Set();
  }
  const out = new Set();
  for (const f of names)
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
      for (const img of [s.baseline, ...(s.views ?? [])])
        if (img?.path)
          out.add(inside(resolve(repoRoot), resolve(repoRoot, img.path))?.toLowerCase());
    } catch {
      // an unreadable sheet pins nothing here; the character guard reports it
    }
  return out;
}

const OTHER =
  "this path belongs to another working copy; write it from that checkout or import into this one";

/** PATH_OTHER_CHECKOUT when a directory on the way from `root` to `rel` (itself included) holds .git. */
export function assertNoNestedCheckout(root, rel, owner) {
  let cur = root;
  for (const seg of rel.split("/")) {
    cur = join(cur, seg);
    if (!existsSync(cur)) break;
    if (existsSync(join(cur, ".git"))) throw new StoreError("PATH_OTHER_CHECKOUT", OTHER);
  }
  if (owner && matchCheckout(owner.checkouts, join(root, rel)) !== owner.id)
    throw new StoreError("PATH_OTHER_CHECKOUT", OTHER);
}

/**
 * `p` as a checked forward-slash repo-relative path, or a BAD_PATH refusal naming `what`.
 * `{ out: true }` adds the destination rules (no harness state, no pinned identity art, the
 * owning-checkout rule: PATH_OTHER_CHECKOUT). `owner: { checkouts, id }` (art-write-root.mjs)
 * also requires the destination's owning checkout to be `id`.
 */
export function safeRepoPath(repoRoot, p, what, { out = false, owner = null } = {}) {
  const s = String(p ?? "");
  if (!s || isAbsolute(s) || /^[a-zA-Z]:/.test(s) || s.startsWith("\\\\"))
    bad(`${what} must be a repo-relative path; got "${s}"`);
  const root = resolve(repoRoot);
  const abs = resolve(root, s);
  const rel = inside(root, abs);
  if (!rel) bad(`${what} leaves the repo: "${s}"`);
  let realRoot;
  try {
    realRoot = realpathSync.native(root);
  } catch {
    bad(`the repo root ${root} cannot be resolved`);
  }
  if (inside(realRoot, realpathSync.native(deepestExisting(abs))) === null)
    bad(`${what} resolves outside the repo through a link: "${s}"`);
  if (isLink(abs)) bad(`${what} is a symlink or junction: "${s}"`);
  if (out) {
    if (OUT_DENY.some((re) => re.test(rel)))
      bad(
        `--out may not write into harness state or .git ("${rel}"): write art under the project's art dirs`,
      );
    if (pinnedArt(root).has(rel.toLowerCase()))
      bad(
        `--out "${rel}" is a character's approved baseline or view: write the new image elsewhere`,
      );
    assertNoNestedCheckout(root, rel, owner);
  }
  return rel;
}
