// Census of one checkout for the worktree-aware gallery: which in-scope media files are on disk,
// with size, mtime and sha256. Untracked and staged files count because they are on disk; gitignored
// ones do not (the checkout's OWN git facts, art-git-paths.mjs). Scope = the CANONICAL location context the caller passes (the home's,
// never the checkout's own config), the same `classifyLocation` rules the registry scan uses, minus
// the studio store (it exists once, in the home, and is not an overlaid location).
//
// Resumable and budgeted. A generation is a directory walk (an unchanged directory mtime → its
// cached listing is reused, no readdir) followed by a verify pass over every known file from a
// saved cursor (one lstat each; hashed only on a size/mtime change). Every call makes progress.
// Nested checkouts (a directory holding `.git`) and anything that is not a regular file or a real
// directory (links, junctions) are skipped, so links are never followed.
//
// Writes ONLY `<home>/.playdreams/var/art/registry/checkouts/<checkoutId>.scan.json` (tmp +
// rename). It carries a `gen` counter: a write replaces the file only when its stored gen is still
// the one this census started from, and stores gen + 1. `write: false` writes nothing and returns
// `pending` for the caller to `publishScan` under its own lock (art-index-refresh, plan section 6).
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileShaAsync, knownSha } from "./art-file-sha.mjs";
import { gitPaths, gitPolicyOf, unignoredSince } from "./art-git-paths.mjs";
import { pathKey, REGISTRY_REL } from "./art-registry.mjs";
import {
  classifyLocation,
  isMediaPath,
  locationContext,
  MEDIA_POLICY,
  mediaKindOf,
} from "./art-registry-media.mjs";
import { writeCacheBody } from "./art-registry-scan-cache.mjs";

export const SCAN_VERSION = 1;
const ID_RE = /^w-(?:main|[0-9a-f]{12})$/;
const ROOT = ".";
const joinRel = (dir, name) => (dir === ROOT ? name : `${dir}/${name}`);
const inTree = (rel, top) => top === ROOT || rel === top || rel.startsWith(`${top}/`);
// Screenshots are listed from the home only: a checkout's captures are run output, not its work.
const skipped = (cls) => cls === "excluded" || cls === "studio" || cls === "screenshot";
const walkable = (rel, ctx) => rel === ROOT || !skipped(classifyLocation(`${rel}/_`, ctx));
const inScope = (rel, ctx) => isMediaPath(rel) && !skipped(classifyLocation(rel, ctx));
const strings = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string") : []);
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// A model's sha from the per-process memo, or null while one off-thread hash per file identity runs
// (art-file-sha.mjs). A test fsLike never starts one: its files are not on the real disk.
function modelSha(absPath, st, fsLike) {
  if (fsLike !== nodeFs) return null;
  const hit = knownSha(absPath, st);
  if (!hit) fileShaAsync(absPath, st).catch(() => {});
  return hit;
}

/** The census cache file of one checkout. Throws on an id that is not `w-main` / `w-<12 hex>`. */
export function scanCachePath(home, checkoutId) {
  if (!ID_RE.test(String(checkoutId ?? ""))) throw new Error(`invalid checkout id: ${checkoutId}`);
  return join(home, REGISTRY_REL, "checkouts", `${checkoutId}.scan.json`);
}

function readRaw(path, fsLike) {
  try {
    return JSON.parse(fsLike.readFileSync(path, "utf8")) ?? null;
  } catch {
    return null;
  }
}
const genOf = (raw) => (Number.isInteger(raw?.gen) && raw.gen >= 0 ? raw.gen : 0);

function readState(path, fsLike, ctxKey, git = null) {
  const raw = readRaw(path, fsLike);
  const ok = raw?.v === SCAN_VERSION;
  // A dir git no longer ignores (`gd`: the last ignored set) was never listed: relist as on a new ctx.
  const sameCtx = ok && raw.ctx === ctxKey && !unignoredSince(raw.gd, git);
  const files = new Map();
  for (const [rel, f] of Object.entries((ok && raw.files) || {}))
    if (f && Number.isFinite(f.size) && Number.isFinite(f.mtimeMs))
      files.set(pathKey(rel), {
        rel,
        size: f.size,
        mtimeMs: f.mtimeMs,
        sha256: typeof f.sha256 === "string" ? f.sha256 : null,
      });
  const dirs = {};
  for (const [d, v] of Object.entries((ok && raw.dirs) || {}))
    if (v && Array.isArray(v.sub) && Array.isArray(v.media))
      dirs[d] = { m: sameCtx ? (v.m ?? null) : null, sub: strings(v.sub), media: strings(v.media) };
  for (const d of strings(ok ? raw.co : [])) if (dirs[d]) dirs[d].co = true;
  return {
    gen: genOf(raw),
    ctx: ctxKey,
    gd: git?.ok ? [...git.ignoredDirs] : strings(ok ? raw.gd : []),
    // A generation has finished since this cache began (under this ctx): the census is whole.
    settled: sameCtx && raw.settled === true,
    running: sameCtx && raw.running === true,
    queue: sameCtx ? strings(raw.queue) : [],
    after: sameCtx && typeof raw.after === "string" ? raw.after : null,
    retry: new Set(ok ? strings(raw.retry) : []),
    dirs,
    files,
  };
}

function bodyOf(s, gen) {
  const files = {};
  const keys = [...s.files.keys()].sort(byKey);
  for (const k of keys) {
    const { rel, size, mtimeMs, sha256 } = s.files.get(k);
    files[rel] = { size, mtimeMs, sha256 };
  }
  const dirs = {};
  const co = [];
  for (const d of Object.keys(s.dirs).sort(byKey)) {
    const { m, sub, media } = s.dirs[d];
    dirs[d] = { m, sub, media };
    if (s.dirs[d].co) co.push(d);
  }
  const { ctx, settled, running, queue, after, gd } = s;
  const retry = [...s.retry].sort(byKey);
  return JSON.stringify({
    v: SCAN_VERSION,
    gen,
    ctx,
    ...(gd?.length ? { gd } : {}),
    settled,
    running,
    queue,
    after,
    retry,
    co,
    dirs,
    files,
  });
}

const isComplete = (s) =>
  s.settled && !s.retry.size && [...s.files.values()].every((f) => f.sha256);
const hashed = (s) => new Map([...s.files].filter(([, f]) => f.sha256));
const factsOf = (m) =>
  JSON.stringify(
    [...m].sort(([a], [b]) => byKey(a, b)).map(([, f]) => [f.rel, f.size, f.mtimeMs, f.sha256]),
  );

/** The stored census: { gen, complete, files: Map<pathKey, { rel, size, mtimeMs, sha256 }> }. */
export function loadScan(home, checkoutId, { fsLike = nodeFs } = {}) {
  const path = scanCachePath(home, checkoutId);
  const raw = readRaw(path, fsLike);
  const s = readState(path, fsLike, typeof raw?.ctx === "string" ? raw.ctx : "");
  return { gen: s.gen, complete: isComplete(s), files: hashed(s) };
}

/** Write a deferred census iff the stored gen is still `startGen`. → true when written. */
export function publishScan({ path, startGen, body }, { fsLike = nodeFs } = {}) {
  if (genOf(readRaw(path, fsLike)) !== startGen) return false;
  fsLike.mkdirSync(dirname(path), { recursive: true });
  return writeCacheBody(path, body, fsLike);
}

export function scanCheckout(home, checkout, opts = {}) {
  const { deadline = Infinity, fsLike = nodeFs, now = Date.now, write = true } = opts;
  const path = scanCachePath(home, checkout?.id);
  const root = checkout.root;
  const base = opts.ctx ?? locationContext(home, { git: opts.git });
  // Another checkout's gitignored output is its own: ask git there, not the home.
  const own = base.git && base.respectGitignore !== false && resolve(root) !== resolve(home);
  const ctx = own ? { ...base, git: gitPaths(root, opts.git) } : base;
  const gitKey = gitPolicyOf(ctx);
  const ctxKey = JSON.stringify([
    ctx.gameDir ?? ".",
    ctx.gameDirMode ?? "unset",
    Boolean(ctx.devRepo),
    MEDIA_POLICY, // a newly recognised extension re-lists every folder; file hashes are kept
    ...(gitKey ? [gitKey] : []),
  ]);
  const s = readState(path, fsLike, ctxKey, ctx.git);
  const startGen = s.gen;
  const before = bodyOf(s, startGen + 1);
  const factsBefore = factsOf(hashed(s));
  const lstat = fsLike.lstatSync ?? fsLike.statSync;
  const abs = (rel) => (rel === ROOT ? root : join(root, rel));
  const dropTree = (top, keepTop = false) => {
    const hit = (d) => inTree(d, top) && !(keepTop && d === top);
    for (const d of Object.keys(s.dirs)) if (hit(d)) delete s.dirs[d];
    for (const d of [...s.retry]) if (hit(d)) s.retry.delete(d);
    for (const [k, f] of [...s.files]) if (inTree(f.rel, top)) s.files.delete(k);
  };

  if (!s.running) Object.assign(s, { running: true, queue: [ROOT], after: null });
  const queued = new Set(s.queue);
  s.queue = [...queued];
  const enqueue = (d) => {
    if (queued.has(d)) return;
    queued.add(d);
    s.queue.push(d);
  };
  let units = 0;
  const outOfTime = () => units > 0 && now() >= deadline;

  // Walk: one directory per step.
  while (s.queue.length && !outOfTime()) {
    const dir = s.queue.shift();
    queued.delete(dir);
    units++;
    let st = null;
    try {
      if (walkable(dir, ctx)) st = lstat(abs(dir));
    } catch {}
    if (!st?.isDirectory()) {
      dropTree(dir); // excluded now, vanished, or a link: its whole cached subtree goes
      continue;
    }
    const c = s.dirs[dir];
    if (c && c.m !== null && c.m === st.mtimeMs) {
      if (!c.co) for (const n of c.sub) enqueue(joinRel(dir, n));
      continue;
    }
    let entries;
    try {
      entries = fsLike.readdirSync(abs(dir), { withFileTypes: true });
    } catch {
      s.retry.add(dir); // unreadable now: keep what was known, read again next generation
      s.dirs[dir] = { ...(c ?? { sub: [], media: [] }), m: null };
      if (!c?.co) for (const n of c?.sub ?? []) enqueue(joinRel(dir, n));
      continue;
    }
    s.retry.delete(dir);
    if (dir !== ROOT && entries.some((e) => e.name === ".git")) {
      dropTree(dir, true); // another checkout: never this one's art
      s.dirs[dir] = { m: st.mtimeMs, sub: [], media: [], co: true };
      continue;
    }
    const sub = [];
    const media = [];
    for (const e of entries) {
      const rel = joinRel(dir, e.name);
      if (e.isDirectory()) {
        if (walkable(rel, ctx)) sub.push(e.name);
      } else if (e.isFile() && inScope(rel, ctx)) media.push(e.name);
    }
    const subSet = new Set(sub);
    const mediaSet = new Set(media);
    for (const gone of c?.sub ?? []) if (!subSet.has(gone)) dropTree(joinRel(dir, gone));
    for (const gone of c?.media ?? [])
      if (!mediaSet.has(gone)) s.files.delete(pathKey(joinRel(dir, gone)));
    for (const n of media) {
      const rel = joinRel(dir, n);
      const k = pathKey(rel);
      if (!s.files.has(k)) s.files.set(k, { rel, size: -1, mtimeMs: -1, sha256: null });
    }
    for (const n of sub) enqueue(joinRel(dir, n)); // children queued before the mtime is stored
    s.dirs[dir] = { m: st.mtimeMs, sub, media };
  }

  // Verify: every known file from the saved cursor, once the walk of this generation is done.
  if (!s.queue.length && !outOfTime()) {
    const keys = [...s.files.keys()].sort(byKey);
    let i = s.after == null ? 0 : keys.findIndex((k) => k > s.after);
    if (i < 0) i = keys.length;
    for (; i < keys.length; i++) {
      if (outOfTime()) break;
      units++;
      const k = keys[i];
      const f = s.files.get(k);
      s.after = k;
      let st = null;
      try {
        if (inScope(f.rel, ctx)) st = lstat(abs(f.rel));
      } catch {}
      if (!st?.isFile()) {
        s.files.delete(k);
        continue;
      }
      if (f.sha256 && f.size === st.size && f.mtimeMs === st.mtimeMs) continue;
      let sha256 = null;
      if (mediaKindOf(f.rel) === "model") {
        // A model is never read whole on this (request) thread: hashed off the event loop and
        // picked up by a later pass once known.
        sha256 = modelSha(abs(f.rel), st, fsLike);
        s.files.set(k, { rel: f.rel, size: st.size, mtimeMs: st.mtimeMs, sha256 });
        continue;
      }
      try {
        const buf = fsLike.readFileSync(abs(f.rel));
        // A size that moved between stat and read is a write in progress: hashed next time.
        if (buf.length === st.size) sha256 = createHash("sha256").update(buf).digest("hex");
      } catch {}
      s.files.set(k, { rel: f.rel, size: st.size, mtimeMs: st.mtimeMs, sha256 });
    }
    if (i >= keys.length) Object.assign(s, { running: false, after: null, settled: true });
  }

  const files = hashed(s);
  const body = bodyOf(s, startGen + 1);
  const pending = body === before ? null : { path, startGen, body };
  const result = { complete: isComplete(s), changed: factsOf(files) !== factsBefore, files };
  if (!write) return { ...result, pending };
  if (pending && !publishScan(pending, { fsLike })) {
    const stored = loadScan(home, checkout.id, { fsLike });
    return { complete: false, changed: false, files: stored.files };
  }
  return result;
}
