// Branches without a worktree for the Art Studio's In Progress filter (plan 2026-11-20 §4.3, §6.8).
// Async, off the read path: callers run these through the git job queue (art-index-jobs.mjs, as a
// `{ key, run }` question), never on a Gallery read. Every git call goes through runTimed (hard
// timeout). A failed or timed-out call yields the empty answer (gitFailed() says so; never cached).
//
// listBranchTips: one `for-each-ref`, newest first; skips branches checked out in any worktree,
// branches whose tip is an ancestor of the canonical head (merged, or merely lagging), and
// everything past the MAX_BRANCHES most recently committed.
// branchChanges: one `diff-tree` + one `log` per (base, tip), cached forever in-process and on disk
// (`branch-<key>.json`): both commits are immutable, so the answer never changes.
import { createHash } from "node:crypto";
import nodePath, { join } from "node:path";
import {
  checkoutsDir,
  createOnce,
  failedAnswer,
  readJson,
  runTimed,
} from "./art-checkout-git-io.mjs";
import { pathKey } from "./art-registry.mjs";
import { isMediaPath, MEDIA_POLICY } from "./art-registry-media.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const MAX_BRANCHES = 200;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const isCommit = (s) => typeof s === "string" && COMMIT.test(s);
const ZERO = /^0+$/;
const KINDS = { A: "added", M: "modified", T: "modified", D: "deleted" };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const memo = new Map();

/** Test seam: forget every in-process answer (disk caches stay). */
export function clearBranchMemo() {
  memo.clear();
}

const gitOpts = (opts, cwd) => ({ cwd, timeoutMs: opts.timeoutMs });
// A repo-relative path from git output that stays inside the checkout (defence in depth).
const safeRel = (rel) =>
  typeof rel === "string" && rel !== "" && !escapesDir(nodePath.normalize(rel));

/**
 * Branch tips that may hold work not on the canonical head, newest first.
 * @param {string} home the primary checkout
 * @param {{ runGit?: Function, timeoutMs?: number, canonicalHead?: string, maxBranches?: number }} opts
 * @returns {Promise<Array<{ ref: string, tip: string, committedAt: number }>>} committedAt in ms
 */
export async function listBranchTips(home, opts = {}) {
  const canonical = isCommit(opts.canonicalHead) ? opts.canonicalHead : "HEAD";
  const args = [
    "for-each-ref",
    "--sort=-committerdate",
    `--no-merged=${canonical}`,
    "--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(worktreepath)",
    "refs/heads",
  ];
  let text;
  try {
    text = await runTimed(opts.runGit, args, gitOpts(opts, home));
  } catch {
    return failedAnswer([]);
  }
  const cap = opts.maxBranches ?? MAX_BRANCHES;
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const [ref, tip, unix, worktree] = line.split("\0");
    if (!ref?.startsWith("refs/heads/") || !isCommit(tip) || worktree) continue;
    out.push({ ref, tip, committedAt: Number(unix) * 1000 || 0 });
    if (out.length >= cap) break;
  }
  return out;
}

/** `diff-tree -r -z` → Map<rel, { kind, gitId }> for media paths. */
function parseDiff(text) {
  const out = new Map();
  const tokens = text.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].replace(/^\n/, "");
    if (!t.startsWith(":")) continue;
    const rel = tokens[++i];
    const [srcMode, dstMode, , dst, status] = t.slice(1).split(" ");
    const kind = KINDS[status?.[0]];
    if (!kind || !safeRel(rel) || !isMediaPath(rel)) continue;
    if (srcMode === "120000" || dstMode === "120000") continue; // symlinks are not art
    const gitId = kind === "deleted" || ZERO.test(dst ?? "") ? null : dst;
    out.set(rel, { kind, gitId });
  }
  return out;
}

/** `log --format=%x01%ct --name-only -z` → Map<rel, newest committer time in ms>. */
function parseDates(text) {
  const out = new Map();
  let at = null;
  for (const raw of text.split("\0")) {
    const t = raw.replace(/^\n/, "");
    if (t.startsWith("\x01")) at = Number(t.slice(1)) * 1000 || null;
    else if (t && at !== null && at > (out.get(t) ?? -1)) out.set(t, at);
  }
  return out;
}

const toMap = (paths) => new Map(Object.entries(paths ?? {}));

/**
 * Art changed on a branch since its merge-base with the canonical head.
 * @returns {Promise<Map<string, { kind: "added"|"modified"|"deleted", gitId: string|null,
 *   changedAt: number, rel: string }>>} keyed by pathKey; rel = the real-case path from git;
 *   changedAt = the latest commit in base..tip that touched the path (ms), never the tip's date.
 */
export async function branchChanges(home, base, tip, scopeDirs, opts = {}) {
  if (!isCommit(base) || !isCommit(tip)) return failedAnswer(new Map());
  if (base === tip) return new Map();
  const dirs = [...new Set(scopeDirs ?? [])].filter(safeRel).sort();
  // The media policy is part of the key: a newly recognised extension re-asks unchanged tips.
  const key = sha256([base, tip, ...dirs, `media:${MEDIA_POLICY}`].join("\n"));
  const mk = `${home}\0${key}`;
  if (memo.has(mk)) return memo.get(mk);
  const name = `branch-${key}.json`;
  const stored = readJson(join(checkoutsDir(home), name), opts.fsLike);
  if (stored?.v === 1 && stored.key === key) {
    const m = toMap(stored.paths);
    memo.set(mk, m);
    return m;
  }
  const spec = dirs.length ? ["--", ...dirs] : [];
  let diff;
  let dates;
  try {
    const d = ["diff-tree", "-r", "-z", "--no-renames", "--no-abbrev", base, tip, ...spec];
    diff = parseDiff(await runTimed(opts.runGit, d, gitOpts(opts, home)));
    if (!diff.size) dates = new Map();
    else {
      // A merge on the branch counts as touching what it brought in (diff against first parent).
      const l = ["log", "--format=%x01%ct", "--name-only", "-z", "--no-renames"];
      l.push("--diff-merges=first-parent", `${base}..${tip}`);
      dates = parseDates(await runTimed(opts.runGit, [...l, ...spec], gitOpts(opts, home)));
    }
  } catch {
    return failedAnswer(new Map());
  }
  const out = new Map();
  for (const [rel, v] of diff) out.set(pathKey(rel), { ...v, changedAt: dates.get(rel) ?? 0, rel });
  memo.set(mk, out);
  createOnce(home, name, { v: 1, key, paths: Object.fromEntries(out) }, opts);
  return out;
}
