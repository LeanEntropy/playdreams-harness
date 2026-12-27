// Which linked worktrees are DONE — merged into the main branch, clean, unowned — and so safe to
// remove? The owner rule: "when the work in a worktree is merged, remember to clean the worktree".
// Decidable, so it is code (doctrine Non-negotiable #8); worktree-hygiene.mjs is the CLI and the
// remover, this module the classifier plus the cheap SessionStart line.
//
// SPAWN BUDGET (Windows ~0.5 s each): `git worktree list --porcelain` + ONE `for-each-ref --merged`
// for every branch worktree at once; one `git status` per merged candidate (dirty check) and one
// `merge-base --is-ancestor` per DETACHED worktree. The banner skips both of those (cheap mode), is
// zero-spawn when the repo has no linked worktree, and reuses a cache keyed by art-project's
// spawn-free checkout signature, so a repeat session costs no spawn at all.
//
// "main" is the branch the PRIMARY checkout (first porcelain entry) is on — the shared tree every
// other worktree merges into, the same tree playable-worktree.mjs measures against — falling back to
// `main` when the primary is detached. Worktrees vanish at any moment: a missing directory is just
// `missing` (pruned by --apply), never an error.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { PLAYABLE_STATE } from "../playable-worktree.mjs";
import { checkoutSignature } from "./art-project.mjs";
import { spawnSync } from "./env-child.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { unlinkLinks } from "./unlink-links.mjs";

export const CACHE = `${STATE_DIR}/worktree-hygiene.json`;
export const KEEP_REASONS = ["unmerged", "dirty", "playable", "locked-live", "detached-unknown"];
const APPLY = "node .playdreams/scripts/worktree-hygiene.mjs --apply";

const norm = (p) => {
  const s = nodePath.resolve(p).replaceAll("\\", "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
};
const silent = () => {};

/** git with no shell; never throws. → { ok, code, out, why } */
export function runGit(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const why = String(r.error?.message || r.stderr || "")
    .trim()
    .split("\n")[0];
  return { ok: r.status === 0, code: r.status, out: String(r.stdout ?? "").trim(), why };
}

// New files count as work. No lock: asking must not look like using the worktree.
const STATUS = ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"];

/**
 * `git worktree remove`, never forced. On Windows its links come out first, because some Git versions
 * delete through a junction (lib/unlink-links.mjs); a worktree that git would refuse keeps them.
 */
export function removeWorktree(main, path) {
  const s = runGit(path, STATUS);
  if (!s.ok) return s;
  if (s.out)
    return { ...s, ok: false, why: `new or changed files: ${s.out.split("\n")[0].trim()}` };
  const left = process.platform === "win32" ? unlinkLinks(path) : [];
  if (left.length) return { ...s, ok: false, why: `${left.length} link(s) would not come out` };
  return runGit(main, ["worktree", "remove", path]);
}

export function parsePorcelain(text) {
  const out = [];
  let cur = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const sp = line.indexOf(" ");
    const key = sp < 0 ? line : line.slice(0, sp);
    const val = sp < 0 ? "" : line.slice(sp + 1);
    if (key === "worktree") {
      cur = { path: val, head: null, branch: null, detached: false, bare: false };
      Object.assign(cur, { locked: false, lockReason: "", prunable: false });
      out.push(cur);
    } else if (!cur || !line) continue;
    else if (key === "HEAD") cur.head = val || null;
    else if (key === "branch") cur.branch = val.replace(/^refs\/heads\//, "") || null;
    else if (key === "detached") cur.detached = true;
    else if (key === "bare") cur.bare = true;
    else if (key === "locked") Object.assign(cur, { locked: true, lockReason: val });
    else if (key === "prunable") cur.prunable = true;
  }
  return out;
}

/** The pid a lock reason records (Claude Code writes `claude agent agent-<id> (pid N)`). */
export const lockPid = (reason) => {
  const m = /\bpid[\s:=]*(\d+)/i.exec(String(reason ?? ""));
  return m ? Number(m[1]) : null;
};
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM"; // exists, owned by someone else
  }
}
/** A lock blocks removal unless its recorded pid is dead; a lock naming no pid is never stale. */
const lockState = (w) =>
  !w.locked ? "none" : w.lockPid !== null && !pidAlive(w.lockPid) ? "stale" : "live";

function playablePath(main, fs) {
  try {
    const p = JSON.parse(fs.readFileSync(nodePath.join(main, PLAYABLE_STATE), "utf8"))?.path;
    return p ? norm(nodePath.isAbsolute(p) ? p : nodePath.join(main, p)) : null;
  } catch {
    return null;
  }
}

/** The main checkout's root, or null when `root` is not in a git checkout. */
export const mainRootOf = (root, fs = nodeFs) => mainCheckoutRootFs(root, fs, silent);

function linkedCount(main, fs) {
  try {
    return fs.readdirSync(nodePath.join(main, ".git", "worktrees")).length;
  } catch {
    return 0;
  }
}

/**
 * Every linked worktree with a verdict: `removable`, or `keep` + one of KEEP_REASONS. `cheap` skips
 * the dirty and detached checks (the banner's mode — fewer spawns, a candidate list, not a verdict).
 */
export function classifyWorktrees(root = ".", { cheap = false, fs = nodeFs, cwd } = {}) {
  const main = mainRootOf(root, fs);
  if (!main) return { ok: false, why: `${root} is not inside a git checkout`, worktrees: [] };
  const list = runGit(main, ["worktree", "list", "--porcelain"]);
  if (!list.ok) return { ok: false, why: `git worktree list failed: ${list.why}`, worktrees: [] };
  const [primary, ...linked] = parsePorcelain(list.out).filter((e) => !e.bare);
  const mainBranch = primary?.branch ?? "main";
  const here = cwd ? norm(cwd) : null;
  const wts = linked.filter((e) => norm(e.path) !== here);
  let merged = new Set();
  if (wts.some((e) => e.branch)) {
    const r = runGit(main, [
      "for-each-ref",
      "--merged",
      mainBranch,
      "--format=%(refname:short)",
      "refs/heads",
    ]);
    if (!r.ok) return { ok: false, why: `cannot resolve ${mainBranch}: ${r.why}`, worktrees: [] };
    merged = new Set(r.out.split(/\r?\n/).filter(Boolean));
  }
  const playable = playablePath(main, fs);
  const worktrees = wts.map((e) => {
    const missing = e.prunable || !fs.existsSync(e.path);
    const w = { path: e.path, branch: e.branch, head: e.head, missing };
    Object.assign(w, { locked: e.locked, lockPid: e.locked ? lockPid(e.lockReason) : null });
    const keep = (reason) => Object.assign(w, { verdict: "keep", reason });
    const isMerged = Boolean(e.branch && e.branch !== mainBranch && merged.has(e.branch));
    w.branchMerged = isMerged;
    if (playable && norm(e.path) === playable) return keep("playable");
    if (lockState(w) === "live") return keep("locked-live");
    if (missing) return Object.assign(w, { verdict: "removable", reason: "missing" });
    if (e.branch) {
      if (!isMerged) return keep("unmerged");
    } else if (!e.head || cheap) return keep("detached-unknown");
    else {
      const a = runGit(main, ["merge-base", "--is-ancestor", e.head, mainBranch]);
      if (a.code === 1) return keep("unmerged");
      if (!a.ok) return keep("detached-unknown");
    }
    if (!cheap) {
      const s = runGit(e.path, STATUS);
      if (!s.ok && fs.existsSync(e.path)) return keep("detached-unknown");
      if (s.out) return keep("dirty");
    }
    return Object.assign(w, { verdict: "removable", reason: "merged" });
  });
  return { ok: true, main, mainBranch, worktrees };
}

function readCache(main, fs) {
  try {
    return JSON.parse(fs.readFileSync(nodePath.join(main, CACHE), "utf8"));
  } catch {
    return null;
  }
}
function writeCache(main, data, fs) {
  try {
    const p = nodePath.join(main, CACHE);
    fs.mkdirSync(nodePath.dirname(p), { recursive: true });
    fs.writeFileSync(p, `${JSON.stringify(data)}\n`);
  } catch {
    /* a cache that cannot be written is recomputed next session */
  }
}

/**
 * The SessionStart line, or null. Zero spawns without linked worktrees or on a warm cache; two on a
 * cold one. Lock liveness, the playable registry and directory presence are re-read every time (no
 * spawn), so a cached candidate whose agent is still alive stays silent until that agent exits.
 */
export function worktreesBanner(root = ".", { fs = nodeFs } = {}) {
  const main = mainRootOf(root, fs);
  if (!main || linkedCount(main, fs) === 0) return null;
  const sig = checkoutSignature(main, { fs });
  let cache = readCache(main, fs);
  if (cache?.sig !== sig) {
    const res = classifyWorktrees(main, { cheap: true, fs });
    if (!res.ok) return null;
    const candidates = res.worktrees
      .filter((w) => w.verdict === "removable" || w.reason === "locked-live")
      .filter((w) => w.missing || w.branchMerged)
      .map((w) => ({ path: w.path, locked: w.locked, lockPid: w.lockPid, missing: w.missing }));
    cache = { sig, candidates };
    writeCache(main, cache, fs);
  }
  const playable = playablePath(main, fs);
  const n = (cache.candidates ?? []).filter(
    (w) => norm(w.path) !== playable && lockState(w) !== "live",
  ).length;
  return n ? `[worktrees] ${n} merged worktree(s) can be removed: ${APPLY}` : null;
}
