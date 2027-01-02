// Git path facts for the Art Studio scan and Gallery (plan 2026-12-13 gallery flood, fix 1 + fix 4).
// ONE `git status --ignored=matching` per home per TTL answers both questions the studio asks of a
// (matching, not traditional: traditional walks every ignored tree, 24 s vs 0.6 s on a large
// project; a file is ignored when it or an ancestor dir is listed, the same answer either way)
// path: is it gitignored (never art: the scan skips it, the Gallery hides it) and is it untracked
// (with no source and no star, it is agent output). Never a git call per file: git collapses a wholly
// ignored/untracked dir to one `dir/` entry, and a lookup is O(path depth) Set probes.
// Every failure (not a repo, git missing, timeout) is FAIL-OPEN: GIT_UNKNOWN-shaped, `statusOf` is
// "unknown", and callers behave exactly as before git facts existed. A failure is retried after the TTL.
// Once a home has a good answer, an expired TTL serves it and refreshes off the event loop (one
// `git status` at a time per home; a failed refresh keeps the last good answer).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathKey } from "./art-registry.mjs";
import { normalizeFolder } from "./art-scan-policy.mjs";
import { execFile, execFileSync } from "./lib/env-child.mjs";

export const GIT_PATHS_TTL_MS = 30000;

const unknownOf = (reason) =>
  Object.freeze({
    ok: false,
    reason,
    ignoredDirs: Object.freeze([]),
    statusOf: () => "unknown",
  });
/** The fail-open answer (also what `artStudio.respectGitignore: false` gets). */
export const GIT_UNKNOWN = unknownOf(null);

const memo = new Map(); // home -> { at, value }
const prefixes = new Map(); // home -> show-prefix (process lifetime)

/** Test seam: forget every memoised answer. */
export function clearGitPathsMemo() {
  memo.clear();
  prefixes.clear();
}

const GIT_OPTS = {
  encoding: "utf8",
  timeout: 10000,
  maxBuffer: 256 * 1024 * 1024,
  windowsHide: true,
};
const STATUS_ARGS = Object.freeze([
  "--no-optional-locks",
  "status",
  "--porcelain=v1",
  "-z",
  "--ignored=matching",
  "--untracked-files=normal",
  "--no-renames",
]);
const MEMO_CAP = 500000; // per-status statusOf answers

function defaultRunSync(args, { cwd }) {
  return execFileSync("git", args, { cwd, ...GIT_OPTS, stdio: ["ignore", "pipe", "pipe"] });
}
function defaultRunAsync(args, { cwd }, cb) {
  execFile("git", args, { cwd, ...GIT_OPTS }, cb);
}

function reasonOf(e) {
  if (e?.code === "ENOENT") return "git-missing";
  if (e?.code === "ETIMEDOUT" || (e?.killed && e?.signal)) return "git-timeout";
  const text = `${e?.stderr ?? ""} ${e?.message ?? ""}`;
  if (/not a git repository/i.test(text)) return "not-a-git-repo";
  return "git-failed";
}

const norm = (rel) =>
  String(rel)
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "");

/** Parse `status --porcelain=v1 -z` into home-relative facts (entries outside `prefix` dropped). */
function parse(out, prefix, platform) {
  const ignoredFiles = new Set();
  const ignoredDirSet = new Set();
  const untracked = new Set(); // files and dirs alike: both are matched as an exact key or an ancestor
  const ignoredDirs = [];
  let whole = false; // the home itself sits inside an untracked/ignored dir of an outer repo
  for (const entry of String(out).split("\0")) {
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    if (xy !== "!!" && xy !== "??") continue;
    const path = entry.slice(3);
    const isDir = path.endsWith("/");
    if (prefix && !path.startsWith(prefix)) {
      if (isDir && prefix.startsWith(path)) whole = true;
      continue;
    }
    const rel = path.slice(prefix.length).replace(/\/+$/, "");
    if (!rel) continue;
    const key = pathKey(rel, platform);
    if (xy === "??") untracked.add(key);
    else if (isDir) {
      ignoredDirSet.add(key);
      ignoredDirs.push(rel);
    } else ignoredFiles.add(key);
  }
  // That outer repo does not version this project: no fact about it is evidence (fail open).
  if (whole) return unknownOf("not-a-git-repo");
  ignoredDirs.sort();
  // One answer per path for this (immutable) status: the Gallery asks per record on every read.
  const known = new Map();
  let walks = 0;
  const statusOf = (r) => {
    const hit = known.get(r);
    if (hit !== undefined) return hit;
    walks++;
    const answer = statusOfKey(pathKey(norm(r), platform));
    if (known.size < MEMO_CAP) known.set(r, answer);
    return answer;
  };
  const statusOfKey = (key) => {
    if (ignoredFiles.has(key)) return "ignored";
    const parts = key.split("/");
    let anc = "";
    let untrackedAnc = false;
    for (let i = 0; i < parts.length - 1; i++) {
      anc = i ? `${anc}/${parts[i]}` : parts[i];
      if (ignoredDirSet.has(anc)) return "ignored";
      if (untracked.has(anc)) untrackedAnc = true;
    }
    if (untrackedAnc || untracked.has(key)) return "untracked";
    return "tracked";
  };
  return Object.freeze({
    ok: true,
    reason: null,
    ignoredDirs: Object.freeze(ignoredDirs),
    statusOf,
    /** Diagnostic seam: how many statusOf calls walked the path (memo misses). */
    get walks() {
      return walks;
    },
  });
}

function query(home, runSync, platform) {
  if (!existsSync(home) && runSync === defaultRunSync) return unknownOf("not-a-git-repo");
  try {
    let prefix = prefixes.get(home);
    if (prefix === undefined) {
      prefix = String(runSync(["rev-parse", "--show-prefix"], { cwd: home })).trim();
      prefix = prefix ? `${prefix.replace(/\/+$/, "")}/` : "";
      prefixes.set(home, prefix);
    }
    const out = runSync([...STATUS_ARGS], { cwd: home });
    return parse(out, prefix, platform);
  } catch (e) {
    return unknownOf(reasonOf(e));
  }
}

const refreshing = new Set(); // homes with a refresh in flight
function refreshLater(home, runAsync, platform, now) {
  const prefix = prefixes.get(home);
  if (refreshing.has(home) || prefix === undefined) return;
  refreshing.add(home);
  const done = (error, out) => {
    refreshing.delete(home);
    // A failed refresh keeps the last good answer and retries after the next TTL.
    let value = error ? null : parse(out, prefix, platform);
    if (!value?.ok) value = memo.get(home)?.value;
    if (value) memo.set(home, { at: now(), value });
  };
  try {
    runAsync([...STATUS_ARGS], { cwd: home }, done);
  } catch (e) {
    done(e);
  }
}

/** The git path facts of `home`, memoised per home for GIT_PATHS_TTL_MS (failures included).
 *  An expired good answer is served while `runAsync` refreshes it (stale-while-revalidate); only the
 *  first query of a home, or one after a failure, runs inline. An injected `runSync` without a
 *  `runAsync` keeps every query inline. */
export function gitPaths(
  home,
  {
    runSync = defaultRunSync,
    runAsync = runSync === defaultRunSync ? defaultRunAsync : null,
    now = Date.now,
    platform = process.platform,
  } = {},
) {
  const key = resolve(String(home));
  const t = now();
  const hit = memo.get(key);
  if (hit && t - hit.at < GIT_PATHS_TTL_MS) return hit.value;
  // A sync `git status` over a large tree takes seconds and stalls every studio request on the
  // host's event loop: keep the last answer and refresh off-loop.
  if (hit?.value.ok && runAsync) {
    refreshLater(key, runAsync, platform, now);
    return hit.value;
  }
  const value = query(key, runSync, platform);
  memo.set(key, { at: t, value });
  return value;
}

/** True when a dir in `prevDirs` (an earlier `ignoredDirs`) is no longer ignored: the scan relists.
 *  A failed query (`ok:false`) answers false: an unknown is no evidence anything changed. */
export function unignoredSince(prevDirs, git) {
  if (!Array.isArray(prevDirs) || !prevDirs.length || !git || git.ok === false) return false;
  const now = new Set(git.ignoredDirs ?? []);
  const stillIgnored = (d) => {
    const parts = d.split("/");
    for (let i = 1; i <= parts.length; i++) if (now.has(parts.slice(0, i).join("/"))) return true;
    return false;
  };
  return prevDirs.some((d) => typeof d === "string" && !stillIgnored(d));
}

/** `artStudio.gitignoredArt`: gitignored folders that still hold art (normalizeFolder syntax). */
export function gitAllowOf(cfg) {
  const list = cfg?.artStudio?.gitignoredArt;
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(normalizeFolder).filter(Boolean))].sort();
}

/** The git part of a discovery cache's policy key: "" for the default (respect, nothing allowed),
 *  so a project that never touches the settings keeps its key. */
export function gitPolicyOf(ctx) {
  if (!ctx || !("git" in ctx)) return "";
  const off = ctx.respectGitignore === false ? ":nogit" : "";
  const allow = ctx.gitAllow?.length ? `:allow=${ctx.gitAllow.join(",")}` : "";
  return off + allow;
}
