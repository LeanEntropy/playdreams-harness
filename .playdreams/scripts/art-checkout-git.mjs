// Git facts for the worktree-aware Art Studio index (plan 2026-11-18 §6, §12). Async; every call
// takes `{ runGit, timeoutMs = 5000 }` and runs at most one git process at a time (calls are
// sequential inside each function). Answers whose inputs are immutable are cached on disk under
// `<home>/.playdreams/var/art/registry/checkouts/` and in-process; a failed or timed-out call
// yields the empty answer (gitFailed() says so; never cached), or null where null means unknown.
// These run off the read path only — through art-index-jobs.mjs, never awaited by a reader.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { clearFactsMemo } from "./art-checkout-git-facts.mjs";
import { computeGraph, parseParents } from "./art-checkout-git-graph.mjs";
import {
  checkoutsDir,
  createOnce,
  failedAnswer,
  publish,
  readJson,
  runTimed,
} from "./art-checkout-git-io.mjs";
import { pathKey } from "./art-registry.mjs";
import { classifyLocation, isMediaPath, locationContext } from "./art-registry-media.mjs";

export { gitIds, ignoredIn } from "./art-checkout-git-facts.mjs";
export { gitFailed } from "./art-checkout-git-io.mjs";
export const MAX_CHANGE_COMMITS = 5000; // a longer canonical range skips changes.json (§6)
export const MAX_GRAPH_COMMITS = 50000;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const isCommit = (s) => typeof s === "string" && COMMIT.test(s);
const ZERO = /^0+$/;
const memo = {
  graph: new Map(),
  tree: new Map(),
  changes: new Map(),
  subject: new Map(),
};

/** The key graph.json is stored under (readers compare it with the current one). */
export const graphKey = (canonicalHead, heads) =>
  sha256([canonicalHead, ...[...new Set(heads ?? [])].filter(isCommit).sort()].join("\n"));
/** The key changes.json is stored under. */
export const changesKey = (canonicalHead, oldestBase, scopeDirs) =>
  sha256([canonicalHead, oldestBase, ...[...new Set(scopeDirs ?? [])].sort()].join("\n"));

/** Test seam: forget every in-process answer (disk caches stay). */
export function clearGitMemo() {
  for (const m of Object.values(memo)) m.clear();
  clearFactsMemo();
}

const gitOpts = (o) => ({ timeoutMs: o.timeoutMs, cwd: o.cwd, input: o.input });
const run = (o, args, extra = {}) => runTimed(o.runGit, args, gitOpts({ ...o, ...extra }));

// ---- commitGraph ----------------------------------------------------------------------------

const graphFromJson = (j) =>
  new Map(
    Object.entries(j.heads ?? {}).map(([h, v]) => [h, { bases: v.bases, after: new Set(v.after) }]),
  );

/**
 * Merge-bases of the canonical head with each head, and the commits `base..canonicalHead` per head.
 * Two git calls: `merge-base --all --octopus`, then `rev-list --parents` of the walked range.
 */
export async function commitGraph(home, canonicalHead, heads, opts = {}) {
  const all = [...new Set([canonicalHead, ...(heads ?? [])])].filter(isCommit);
  if (!isCommit(canonicalHead)) return failedAnswer(new Map());
  const key = graphKey(canonicalHead, heads);
  const mk = `${home}\0${key}`;
  if (memo.graph.has(mk)) return memo.graph.get(mk);
  const stored = readJson(join(checkoutsDir(home), "graph.json"), opts.fsLike);
  if (stored?.v === 1 && stored.key === key) {
    const g = graphFromJson(stored);
    memo.graph.set(mk, g);
    return g;
  }
  const o = { ...opts, cwd: home };
  let octopus = [];
  try {
    octopus = (await run(o, ["merge-base", "--all", "--octopus", ...all]))
      .split(/\s+/)
      .filter(isCommit);
  } catch (e) {
    if (e?.code !== 1) return failedAnswer(new Map()); // exit 1 = no common ancestor
  }
  const cap = opts.maxGraphCommits ?? MAX_GRAPH_COMMITS;
  let parents;
  try {
    const args = [
      "rev-list",
      "--parents",
      `--max-count=${cap + 1}`,
      ...all,
      ...octopus.map((c) => `^${c}`),
    ];
    parents = parseParents(await run(o, args));
  } catch {
    return failedAnswer(new Map());
  }
  if (parents.size > cap) return failedAnswer(new Map());
  const graph = computeGraph(canonicalHead, all, parents, octopus);
  memo.graph.set(mk, graph);
  const headsJson = Object.fromEntries(
    [...graph].map(([h, v]) => [h, { bases: v.bases, after: [...v.after].sort() }]),
  );
  publish(home, "graph.json", () => ({ v: 1, key, heads: headsJson }), opts);
  return graph;
}

// ---- commitTree ------------------------------------------------------------------------------

/** `ls-tree -r -z` → { rel: gitId } for media blobs (scope is applied at read time, not stored). */
function parseTree(text) {
  const files = {};
  for (const entry of String(text).split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, id] = entry.slice(0, tab).split(" ");
    const rel = entry.slice(tab + 1);
    if (type === "blob" && mode !== "120000" && isMediaPath(rel)) files[rel] = id;
  }
  return files;
}

/** In-scope media `pathKey → git id` at one commit. Cached forever in `tree-<commit>.json`. */
export async function commitTree(home, commit, ctx, opts = {}) {
  if (!isCommit(commit)) return failedAnswer(new Map());
  const mk = `${home}\0${commit}`;
  let files = memo.tree.get(mk);
  if (!files) {
    const stored = readJson(join(checkoutsDir(home), `tree-${commit}.json`), opts.fsLike);
    if (stored?.v === 1 && stored.commit === commit) files = stored.files;
  }
  if (!files) {
    try {
      files = parseTree(await run({ ...opts, cwd: home }, ["ls-tree", "-r", "-z", commit]));
    } catch {
      return failedAnswer(new Map());
    }
    createOnce(home, `tree-${commit}.json`, { v: 1, commit, files }, opts);
  }
  memo.tree.set(mk, files);
  const where = ctx ?? locationContext(home);
  const out = new Map();
  for (const [rel, id] of Object.entries(files))
    if (classifyLocation(rel, where) !== "excluded") out.set(pathKey(rel), id);
  return out;
}

// ---- canonicalChanges ------------------------------------------------------------------------

/** `log -z --raw -m` → Map<pathKey, [{ commit, gitId|null }]> for media paths. */
function parseChanges(text) {
  const out = new Map();
  const tokens = String(text).split("\0");
  let commit = null;
  let commits = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].replace(/^\n/, "");
    if (isCommit(t)) {
      if (t !== commit) commits++;
      commit = t;
    } else if (t.startsWith(":") && commit) {
      const [, , , dst, status] = t.split(" ");
      const rel = tokens[++i];
      if (!rel || !isMediaPath(rel)) continue;
      const gitId = status?.startsWith("D") || ZERO.test(dst ?? "") ? null : dst;
      const k = pathKey(rel);
      const list = out.get(k) ?? [];
      if (!list.some((x) => x.commit === commit && x.gitId === gitId)) list.push({ commit, gitId });
      out.set(k, list);
    }
  }
  return { out, commits };
}

/**
 * Every `(commit, git id | null for a deletion)` the canonical history recorded per in-scope path in
 * `oldestBase..canonicalHead`. null = unknown: the range is over the cap (`rangeSize`, or the log
 * itself), or git failed — committed changes are then judged by trees alone.
 */
export async function canonicalChanges(home, oldestBase, canonicalHead, scopeDirs, opts = {}) {
  if (!isCommit(oldestBase) || !isCommit(canonicalHead)) return null;
  const cap = opts.maxCommits ?? MAX_CHANGE_COMMITS;
  if (Number(opts.rangeSize) > cap) return null;
  if (oldestBase === canonicalHead) return new Map();
  const dirs = [...new Set(scopeDirs ?? [])].sort();
  const key = changesKey(canonicalHead, oldestBase, dirs);
  const mk = `${home}\0${key}`;
  if (memo.changes.has(mk)) return memo.changes.get(mk);
  const stored = readJson(join(checkoutsDir(home), "changes.json"), opts.fsLike);
  const revive = (paths) =>
    new Map(
      Object.entries(paths).map(([k, l]) => [k, l.map(([commit, gitId]) => ({ commit, gitId }))]),
    );
  if (stored?.v === 1 && stored.key === key) {
    const m = revive(stored.paths ?? {});
    memo.changes.set(mk, m);
    return m;
  }
  const args = ["log", "--format=%H", "--raw", "--no-abbrev", "--no-renames", "-m", "-z"];
  args.push(`--max-count=${cap + 1}`, `${oldestBase}..${canonicalHead}`, "--", ...dirs);
  let parsed;
  try {
    parsed = parseChanges(await run({ ...opts, cwd: home }, args));
  } catch {
    return null;
  }
  if (parsed.commits > cap) return null;
  memo.changes.set(mk, parsed.out);
  const paths = Object.fromEntries(
    [...parsed.out].map(([k, l]) => [k, l.map((x) => [x.commit, x.gitId])]),
  );
  publish(home, "changes.json", () => ({ v: 1, key, paths }), opts);
  return parsed.out;
}

// ---- aheadSubject ----------------------------------------------------------------------------

/** Newest commit subject in `base..head` (the checkout's own work), or null. Memoised per pair. */
export async function aheadSubject(home, base, head, opts = {}) {
  if (!isCommit(base) || !isCommit(head) || base === head) return null;
  const mk = `${base}..${head}`;
  if (memo.subject.has(mk)) return memo.subject.get(mk);
  let subject;
  try {
    subject = (await run({ ...opts, cwd: home }, ["log", "-1", "--format=%s", mk]))
      .split(/\r?\n/)[0]
      .trim();
  } catch {
    return null; // not cached: the next call may succeed
  }
  const value = subject || null;
  memo.subject.set(mk, value);
  return value;
}
