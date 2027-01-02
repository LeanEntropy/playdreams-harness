// Incremental, resumable art scan. Two passes, each with its own share of one time budget and each
// resuming where the last call stopped (state in scan-cache.json, art-registry-scan-cache.mjs):
//   discovery — a tree walk from the root over a PERSISTED queue. An unchanged directory (same
//     mtime) is not listed; its cached subdirectories are queued instead. A changed one is listed,
//     its new media registered, its subdirectories queued, and only then its mtime stored.
//   verify — every known file (indexed or cached) is stat'ed from a saved path cursor, re-hashed
//     only on a size/mtime change, so an in-place overwrite is caught without trusting dir mtimes.
// The two passes form a generation: both start together, and the next starts only when both have
// finished. `complete` is true when this call ends a generation with no directory in the queue
// and no failed read waits for a retry. Every call makes progress (at least one directory and one
// file), so repeated small calls reach everything. New records go out in one batched append.
// Writes only the registry dir (events, scan-cache, pending-authored) — never the game dir.
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { gitPolicyOf, unignoredSince } from "./art-git-paths.mjs";
import { adoptionEvent, matchHarvest, upgradeEvents } from "./art-provenance-adopt.mjs";
import { dropHarvest, harvestForScan } from "./art-provenance-harvest.mjs";
import { foldEvents, loadIndex, pathKey, registryPaths } from "./art-registry.mjs";
import {
  classifyLocation,
  isMediaPath,
  locationContext,
  MEDIA_POLICY,
  probeMedia,
} from "./art-registry-media.mjs";
import {
  appendEvents,
  beginGeneration,
  cacheBody,
  readCache,
  readPending,
  scanProgress,
  writeCacheBody,
} from "./art-registry-scan-cache.mjs";
import {
  inCheckout,
  inTree,
  isCheckout,
  isExcludedDir,
  joinRel,
  verifyItems,
} from "./art-registry-scan-paths.mjs";

export { backfillArt } from "./art-registry-backfill.mjs";
export { listMedia } from "./art-registry-scan-paths.mjs";

export function scanArt(repoRoot, opts = {}) {
  const { full = false, budgetMs = Infinity, now = Date.now, fsLike = nodeFs } = opts;
  // preempt(): true while a user request is in flight (art-scan-gate.mjs). It halts the scan at once,
  // even mid-file; the file's partial work is dropped and that file is scanned again next pass.
  const userPreempt = typeof opts.preempt === "function" ? opts.preempt : null;
  const preempt = userPreempt ?? (() => false);
  const isPreempt = (e) => e?.code === "PREEMPTED";
  const paths = registryPaths(repoRoot);
  // Created up front, so making the registry dir never moves a scanned parent's mtime mid-run.
  nodeFs.mkdirSync(paths.dir, { recursive: true });
  // opts.git: gitPaths test seams. runAsync null: the scan persists records, so it never takes a stale
  // (stale-while-revalidate) answer that could register a newly ignored dir.
  const ctx = locationContext(repoRoot, { git: { runAsync: null, ...opts.git } });
  // The clock starts after the location context: its `git status` is one call per TTL, not scan
  // work, and a slow spawn (a loaded box) must not leave a tiny project's read incomplete.
  const start = now();
  const discoverEnd = start + budgetMs / 2; // discovery's guaranteed share; verify gets the rest
  const verifyEnd = start + budgetMs;
  const index = loadIndex(repoRoot);
  // Records from linked checkouts, harvested BEFORE the scan meets their files (plan §9.5.3).
  const harvest =
    opts.harvest === false ? null : harvestForScan(repoRoot, { fsLike, records: index.records });
  const taken = new Set(index.records.keys());
  const cache = readCache(paths.scanCache, fsLike, pathKey);
  const before = cacheBody(cache);
  const known = new Set([...index.byPath.keys(), ...index.byMember.keys()]);
  const addedNow = new Set();
  let pending = readPending(paths.pendingAuthored, fsLike);
  const pendingStart = pending.length;
  const batch = []; // { ev, superseded? } — appended once, at the end
  const result = { added: [], superseded: [], missing: [], complete: true, preempted: false };
  const halt = () => (result.preempted ||= preempt());

  const probe = (rel, st) => {
    const p = probeMedia(join(repoRoot, rel), { fsLike, preempt: userPreempt });
    cache.files.set(pathKey(rel), { rel, size: st.size, mtimeMs: st.mtimeMs, sha256: p.sha256 });
    return { path: rel, ...p, durationSec: null, members: null };
  };
  const register = (file, rec) => {
    const key = pathKey(file.path);
    const claim = rec ? -1 : pending.findIndex((l) => pathKey(l.path) === key);
    const m = harvest && matchHarvest(harvest.hx, { key, sha256: file.sha256 });
    const ev =
      m && (m.match !== "claim" || claim < 0)
        ? adoptionEvent(m, file, rec, taken) // §9.5.4: harvested record, copy-of, or claim
        : claim >= 0
          ? { type: "created", file, origin: "hand-authored", actor: pending[claim].actor }
          : { type: "observed", file, ...(rec ? { supersedes: rec.artId } : {}) };
    if (m) harvest.consumed.add(m.key);
    if (claim >= 0) pending = pending.filter((_, i) => i !== claim);
    known.add(key);
    addedNow.add(key);
    batch.push({ ev, rec, path: file.path });
  };
  const dropTree = (top, keepTop = false) => {
    for (const d of Object.keys(cache.dirs))
      if (inTree(d, top) && !(keepTop && d === top)) delete cache.dirs[d];
    for (const set of [cache.retry, cache.checkouts])
      for (const d of [...set]) if (inTree(d, top) && !(keepTop && d === top)) set.delete(d);
  };

  // A generation = one discovery round + one verify cycle, started together; the next one starts
  // only when both have finished. `full` forgets every stored mtime; `force` (the manual Rescan)
  // starts a forced generation that trusts no cached hash or listing until it ends.
  // The exclusion policy moved (an Ignored folders edit): every folder is listed again in a fresh
  // generation, so a newly included one is discovered and a newly excluded one is dropped.
  // The media policy (MEDIA_EXT) is part of it: a newly recognised extension is found in folders an
  // older cache already listed and filtered.
  // A dir git no longer ignores was skipped by every earlier listing: relist. A NEWLY ignored dir
  // needs nothing — the walk-time isExcludedDir drops it.
  const policy = `${ctx.ignore.hash}:${MEDIA_POLICY}${gitPolicyOf(ctx)}`;
  const policyMoved =
    (cache.policy != null && cache.policy !== policy) || unignoredSince(cache.gitDirs, ctx.git);
  cache.policy = policy;
  if (ctx.git?.ok) cache.gitDirs = [...ctx.git.ignoredDirs];
  else if (ctx.git?.reason) result.gitPaths = ctx.git.reason; // failed open: today's behaviour
  beginGeneration(cache, { full: full || policyMoved, force: opts.force === true });
  const forced = cache.forced === true;
  if (!cache.discovering) cache.queue = [];
  const queued = new Set(cache.queue);
  cache.queue = [...queued];
  const enqueue = (d) => {
    if (!queued.has(d)) {
      queued.add(d);
      cache.queue.push(d);
    }
  };
  let dirsDone = 0;
  let probes = 0;
  discovery: while (cache.queue.length) {
    if (halt() || (dirsDone > 0 && now() >= discoverEnd)) break;
    const dir = cache.queue[0];
    const take = () => {
      cache.queue.shift();
      queued.delete(dir);
      dirsDone++;
      cache.dirsDone++;
    };
    if (isExcludedDir(dir, ctx) || inCheckout(dir, cache.checkouts)) {
      take();
      dropTree(dir);
      continue;
    }
    let st;
    try {
      st = fsLike.statSync(join(repoRoot, dir));
    } catch {
      st = null;
    }
    if (!st?.isDirectory()) {
      take(); // vanished or no longer a directory: its whole cached subtree goes with it
      dropTree(dir);
      continue;
    }
    const c = cache.dirs[dir];
    if (c && c.m === st.mtimeMs && !forced) {
      take();
      if (!c.co) for (const n of c.sub) enqueue(joinRel(dir, n));
      continue;
    }
    let entries;
    try {
      entries = fsLike.readdirSync(join(repoRoot, dir), { withFileTypes: true });
    } catch {
      take(); // unreadable now: retried next round
      cache.retry.add(dir);
      cache.dirs[dir] = { m: null, sub: c?.sub ?? [] };
      continue;
    }
    if (isCheckout(dir, entries)) {
      take();
      dropTree(dir, true);
      cache.checkouts.add(dir);
      cache.retry.delete(dir);
      cache.dirs[dir] = { m: st.mtimeMs, sub: [], co: true };
      continue;
    }
    cache.checkouts.delete(dir);
    const subs = [];
    let ok = true;
    for (const e of entries) {
      const rel = joinRel(dir, e.name);
      if (e.isDirectory()) {
        if (!isExcludedDir(rel, ctx)) subs.push(e.name);
        continue;
      }
      if (!e.isFile() || !isMediaPath(rel) || known.has(pathKey(rel))) continue;
      if (classifyLocation(rel, ctx) === "excluded") continue;
      // Out of time mid-directory: it stays at the queue head, unstored; what is registered is known.
      if (halt() || (probes > 0 && now() >= discoverEnd)) break discovery;
      probes++;
      try {
        register(probe(rel, fsLike.statSync(join(repoRoot, rel))));
      } catch (e) {
        if (isPreempt(e)) {
          result.preempted = true;
          break discovery; // the dir stays at the queue head, read again next pass
        }
        ok = false; // vanished or unreadable between readdir and probe: this dir is read again
      }
    }
    take();
    for (const gone of c?.sub ?? []) if (!subs.includes(gone)) dropTree(joinRel(dir, gone));
    for (const n of subs) enqueue(joinRel(dir, n)); // children queued before the mtime is stored
    cache.dirs[dir] = { m: ok ? st.mtimeMs : null, sub: subs };
    if (ok) cache.retry.delete(dir);
    else cache.retry.add(dir);
  }
  if (!cache.queue.length) cache.discovering = false;
  if (cache.discovering || cache.retry.size) result.complete = false;

  // Verify — from the saved cursor to the end of the sorted list; a finished cycle resets it.
  const items = verifyItems(index, cache, ctx).filter((it) => !addedNow.has(it.key));
  const after = cache.verifyAfter;
  let i = after == null ? 0 : items.findIndex((it) => it.key > after);
  if (i < 0 || !cache.verifying) i = items.length;
  let checked = 0;
  for (; i < items.length; i++) {
    if (result.preempted || halt() || (checked > 0 && now() >= verifyEnd)) break;
    checked++;
    const { key, rel, rec, expected } = items[i];
    const cursor = cache.verifyAfter;
    cache.verifyAfter = key;
    let st;
    try {
      st = fsLike.statSync(join(repoRoot, rel));
    } catch {
      cache.files.delete(key);
      if (rec) result.missing.push(rel);
      continue;
    }
    if (!st.isFile()) continue;
    const c = cache.files.get(key);
    let sha = !forced && c && c.size === st.size && c.mtimeMs === st.mtimeMs ? c.sha256 : null;
    let file = null;
    try {
      if (sha == null) {
        file = probe(rel, st);
        sha = file.sha256;
      }
      if (rec && sha === expected) continue;
      file ??= probe(rel, st);
    } catch (e) {
      result.complete = false; // unreadable right now: the next cycle tries again
      if (!isPreempt(e)) continue;
      result.preempted = true; // halted mid-file: the cursor goes back so this file is read again
      cache.verifyAfter = cursor;
      break;
    }
    register(file, rec);
  }
  if (result.preempted) result.complete = false;
  if (i < items.length) result.complete = false;
  else {
    cache.verifyAfter = null;
    cache.verifying = false;
  }

  const stamped = appendEvents(
    repoRoot,
    batch.map((b) => b.ev),
    fsLike,
    { taken },
  );
  const folded = foldEvents(stamped);
  stamped.forEach((ev, n) => {
    result.added.push(folded.get(ev.artId));
    const { rec, path } = batch[n];
    if (rec) result.superseded.push({ artId: rec.artId, newArtId: ev.artId, path });
  });
  if (harvest) {
    // A canonical observed record whose match turned up since gets one enriched event; the harvest
    // entries used are then dropped.
    const up = upgradeEvents(index.records, harvest.hx, { skip: addedNow });
    appendEvents(repoRoot, up.events, fsLike);
    for (const k of up.keys) harvest.consumed.add(k);
    result.enriched = up.events.length;
    dropHarvest(harvest.home, harvest.consumed, { fsLike });
  }
  if (pending.length !== pendingStart)
    fsLike.writeFileSync(
      paths.pendingAuthored,
      pending.map((l) => `${JSON.stringify(l)}\n`).join(""),
    );
  result.ended = !cache.discovering && !cache.verifying; // this call finished its generation
  if (result.ended) cache.forced = false;
  const body = cacheBody(cache);
  if (body !== before) writeCacheBody(paths.scanCache, body, fsLike);
  result.remaining = { dirs: cache.queue.length + cache.retry.size, files: items.length - i };
  result.progress = scanProgress(cache, i, items.length);
  if (forced && !result.ended) result.forced = true;
  return result;
}
