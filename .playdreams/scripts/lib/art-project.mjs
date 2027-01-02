// Project identity, checkout discovery and checkout ids for the worktree-aware Art Studio.
//
// Identity = the realpath of the git common dir. Home = the primary working tree's root. Only a
// `.git` entry DIRECTLY in the launch root counts: this module never walks up looking for a
// repository (test roots live inside this repo's own tree). Everything is filesystem-only except
// listCheckouts, which runs `git worktree list --porcelain` (callers re-run it only when the
// spawn-free checkoutSignature moves).
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const readText = (fs, p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const statOf = (fs, p) => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};
const real = (fs, p) => {
  try {
    return (fs.realpathSync.native ?? fs.realpathSync)(p);
  } catch {
    return null;
  }
};
const parseGitdir = (text) => /^gitdir:\s*(.+?)\s*$/m.exec(text ?? "")?.[1] ?? null;

/** "w-main" for the primary working tree, else "w-" + 12 hex of the git admin dir name. */
export function checkoutIdFor(adminName) {
  if (adminName === null || adminName === undefined) return "w-main";
  return `w-${sha256(String(adminName)).slice(0, 12)}`;
}

/** The admin dir a linked checkout's `.git` file points at, or null. */
function adminDirOf(root, fs) {
  const gd = parseGitdir(readText(fs, nodePath.join(root, ".git")));
  return gd ? nodePath.resolve(root, gd) : null;
}

/**
 * { git: false, home: launchRoot } when the launch root has no `.git` entry (or unreadable
 * metadata); otherwise the realpath of the common dir, the primary working tree's root and the
 * launch root's checkout id.
 */
export function projectIdentity(launchRoot, { fs = nodeFs } = {}) {
  const root = nodePath.resolve(launchRoot);
  const off = { git: false, home: root };
  const st = statOf(fs, nodePath.join(root, ".git"));
  if (!st) return off;
  if (st.isDirectory()) {
    const commonDir = real(fs, nodePath.join(root, ".git"));
    if (!commonDir) return off;
    return { git: true, commonDir, home: real(fs, root) ?? root, launchCheckoutId: "w-main" };
  }
  const admin = adminDirOf(root, fs);
  if (!admin || !statOf(fs, admin)) return off;
  const cd = readText(fs, nodePath.join(admin, "commondir"));
  if (cd === null) {
    // A submodule: its admin dir is its own common dir and the root is its own primary tree.
    const commonDir = real(fs, admin);
    if (!commonDir) return off;
    return { git: true, commonDir, home: real(fs, root) ?? root, launchCheckoutId: "w-main" };
  }
  const commonDir = real(fs, nodePath.resolve(admin, cd.trim()));
  // The .git entry is directly in `root`, so this resolves without walking up.
  const home = mainCheckoutRootFs(root, fs, () => {});
  if (!commonDir || !home) return off;
  return {
    git: true,
    commonDir,
    home: real(fs, home) ?? home,
    launchCheckoutId: checkoutIdFor(nodePath.basename(admin)),
  };
}

/** The studio home: the launch root when git is off, or (for studio-run state) while not shared. */
export function studioHome(launchRoot, { fs = nodeFs, shared = true } = {}) {
  const id = projectIdentity(launchRoot, { fs });
  if (!id.git || !shared) return nodePath.resolve(launchRoot);
  return id.home;
}

/**
 * Spawn-free signature of the checkout set: names in the common dir's `worktrees/`, each one's
 * `logs/HEAD` size, `HEAD`, `gitdir` and `locked` text and whether its checkout still exists, plus
 * the common dir's `HEAD` text and `logs/HEAD` size. Any change → a worktree came, went, or moved.
 */
export function checkoutSignature(home, { fs = nodeFs } = {}) {
  const id = projectIdentity(home, { fs });
  if (!id.git) return sha256("no-git");
  const common = id.commonDir;
  const parts = [
    `HEAD=${readText(fs, nodePath.join(common, "HEAD")) ?? ""}`,
    `log=${statOf(fs, nodePath.join(common, "logs", "HEAD"))?.size ?? -1}`,
  ];
  let names = [];
  try {
    names = fs.readdirSync(nodePath.join(common, "worktrees")).sort();
  } catch {
    /* no linked worktrees */
  }
  for (const n of names) {
    const dir = nodePath.join(common, "worktrees", n);
    const gitdir = (readText(fs, nodePath.join(dir, "gitdir")) ?? "").trim();
    parts.push(
      [
        `wt=${n}`,
        `log=${statOf(fs, nodePath.join(dir, "logs", "HEAD"))?.size ?? -1}`,
        `HEAD=${readText(fs, nodePath.join(dir, "HEAD")) ?? ""}`,
        `gitdir=${gitdir}`,
        `locked=${readText(fs, nodePath.join(dir, "locked")) ?? "\u0000"}`,
        `live=${gitdir ? Boolean(statOf(fs, nodePath.resolve(dir, gitdir))) : false}`,
      ].join("\n"),
    );
  }
  return sha256(parts.join("\n\u0001\n"));
}

/** Porcelain blocks → raw entries. */
function parseWorktreePorcelain(text) {
  const out = [];
  let cur = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    const sp = line.indexOf(" ");
    const key = sp < 0 ? line : line.slice(0, sp);
    const val = sp < 0 ? "" : line.slice(sp + 1);
    if (key === "worktree") {
      if (cur) out.push(cur);
      cur = { path: val, head: null, branch: null };
      Object.assign(cur, { detached: false, bare: false, locked: false, prunable: false });
      continue;
    }
    if (!cur) continue;
    if (key === "HEAD") cur.head = val || null;
    else if (key === "branch") cur.branch = val.replace(/^refs\/heads\//, "") || null;
    else if (key === "detached") cur.detached = true;
    else if (key === "bare") cur.bare = true;
    else if (key === "locked") cur.locked = true;
    else if (key === "prunable") cur.prunable = true;
  }
  if (cur) out.push(cur);
  return out;
}

const defaultRunGit = (args, options = {}) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
    ...options,
  });

const samePath = (a, b) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * The checkouts of the repository whose primary working tree is `home`: the primary tree and every
 * linked worktree whose directory exists and whose admin dir lives in this common dir. Bare,
 * prunable and missing entries are skipped. Order: primary first, then by root path. Git failure → `available: false`, never a throw.
 */
export function listCheckouts(home, { runGit = defaultRunGit, fs = nodeFs } = {}) {
  const signature = checkoutSignature(home, { fs });
  const id = projectIdentity(home, { fs });
  if (!id.git) return { available: false, error: "not a git checkout", signature, checkouts: [] };
  let text;
  try {
    text = runGit(["worktree", "list", "--porcelain"], { cwd: id.home });
  } catch (e) {
    const error = String(e?.stderr || e?.message || e).trim() || "git failed";
    return { available: false, error, signature, checkouts: [] };
  }
  const entries = parseWorktreePorcelain(text);
  const checkouts = [];
  for (const [i, e] of entries.entries()) {
    if (e.bare || e.prunable) continue;
    const root = real(fs, nodePath.resolve(e.path));
    if (!root || !statOf(fs, root)?.isDirectory()) continue;
    let adminName = null;
    const primary = i === 0;
    if (!primary) {
      const admin = adminDirOf(root, fs);
      const adminReal = admin && real(fs, admin);
      if (!adminReal) continue;
      const owner = real(fs, nodePath.dirname(nodePath.dirname(adminReal)));
      if (!owner || !samePath(owner, id.commonDir)) continue;
      adminName = nodePath.basename(adminReal);
    } else if (!samePath(root, id.home)) continue;
    checkouts.push({
      id: checkoutIdFor(adminName),
      root,
      adminName,
      head: e.head,
      branch: e.branch,
      detached: e.detached,
      locked: e.locked,
      primary,
    });
  }
  // Stable order: the primary tree, then linked checkouts by root path (git lists them its own way).
  checkouts.sort((a, b) =>
    a.primary !== b.primary ? (a.primary ? -1 : 1) : a.root < b.root ? -1 : a.root > b.root ? 1 : 0,
  );
  return { available: true, signature, checkouts };
}

/** Realpath of the deepest existing ancestor, plus the not-yet-existing remainder. */
function realish(fs, p) {
  let dir = nodePath.resolve(p);
  const rest = [];
  for (;;) {
    const r = real(fs, dir);
    if (r) return nodePath.join(r, ...rest.reverse());
    const up = nodePath.dirname(dir);
    if (up === dir) return nodePath.resolve(p);
    rest.push(nodePath.basename(dir));
    dir = up;
  }
}

/** The id of the checkout that owns `absPath` (realpath prefix, longest root wins), or null. */
export function matchCheckout(checkouts, absPath, { fs = nodeFs } = {}) {
  const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const target = fold(realish(fs, absPath));
  let best = null;
  let bestLen = -1;
  for (const c of checkouts ?? []) {
    const root = fold(realish(fs, c.root));
    const inside =
      target === root ||
      target.startsWith(root.endsWith(nodePath.sep) ? root : root + nodePath.sep);
    if (inside && root.length > bestLen) {
      best = c.id;
      bestLen = root.length;
    }
  }
  return best;
}
