// Provenance carry-over (plan 2026-11-18 §9.5): a worktree can vanish at any moment, so records made
// in a linked checkout are copied to the home's `registry/checkouts/harvest.jsonl` AT WRITE TIME;
//   harvestOnRecord  — recordArt/relinkArt in a linked checkout append the record (rules: -adopt).
//   harvestCheckouts — on read, before the canonical scan: every linked checkout's events.jsonl is
//                      read read-only (again only when its size or mtime moved); records not yet
//                      harvested or adopted are added, claims get their checkout's census sha256.
//   findHarvest      — the match for one canonical file.
// Appends are plain O_APPEND lines (the art-actor-gate hook writes claims the same way). Rewrites
// (prune adopted, fill claims, cap at HARVEST_CAP keeping the newest) run under locks/index.lock
// with a zero wait and carry over any line appended while they ran. Ref bytes are copied into the
// home's ignored blobs/ cache (never its committed refs/) only when the name is `blobs/<64 hex>.<ext>`,
// the file is regular, inside that checkout with no link on the way, and hashes to its name
// (art-refs.mjs cacheRefInHome). Never throws out of an exported function.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { indexLockPath, readJson, writeAtomic } from "./art-checkout-git-io.mjs";
import { loadScan } from "./art-checkout-scan.mjs";
import {
  adoptedIds,
  entryKey,
  harvestIndex,
  matchHarvest,
  recordToBirth,
  validEntry,
} from "./art-provenance-adopt.mjs";
import { cacheRefInHome } from "./art-refs.mjs";
import { foldEvents, loadIndex, pathKey, readEvents, registryPaths } from "./art-registry.mjs";
import { writeCacheBody } from "./art-registry-scan-cache.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

export const HARVEST_CAP = 5000;
const HARVEST = ["checkouts", "harvest.jsonl"];
const STATE = ["checkouts", "harvest-state.json"];
const ID_RE = /^w-[0-9a-f]{12}$/;
const quiet = { log: () => {} };

export const harvestPath = (home) => join(registryPaths(home).dir, ...HARVEST);

function parse(buf) {
  const out = [];
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (validEntry(e)) out.push(e);
    } catch {}
  }
  return out;
}

function readBuf(path, fsLike) {
  try {
    return fsLike.readFileSync(path);
  } catch {
    return Buffer.alloc(0);
  }
}

/** Every well-formed harvest entry, oldest first. */
export const readHarvest = (home, { fsLike = nodeFs } = {}) =>
  parse(readBuf(harvestPath(home), fsLike));

const lines = (entries) => entries.map((e) => `${JSON.stringify(e)}\n`).join("");

/** Run `fn` under the index lock with a zero wait. → fn's result, or null when the lock is busy. */
function underIndexLock(home, fn) {
  let held;
  try {
    held = acquireLock(indexLockPath(home), { waitMs: 0, ...quiet });
  } catch {
    return null;
  }
  try {
    return fn();
  } finally {
    releaseLock(held, quiet);
  }
}

/** Replace the harvest with `next` (capped), keeping lines appended since `buf` was read. */
function rewrite(home, buf, next, fsLike) {
  const file = join(registryPaths(home).dir, ...HARVEST);
  const now = readBuf(file, fsLike);
  const tail = now.length > buf.length ? now.subarray(buf.length).toString("utf8") : "";
  fsLike.mkdirSync(dirname(file), { recursive: true });
  return writeCacheBody(file, lines(next.slice(-HARVEST_CAP)) + tail, fsLike);
}

/** Blob names a record points at (refs, workflow …), wherever they sit in it. */
function blobNames(v, out = new Set()) {
  if (Array.isArray(v)) for (const x of v) blobNames(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v))
      if (k === "blob" && typeof x === "string") out.add(x);
      else blobNames(x, out);
  return out;
}

/** Copy one ref of the checkout at `fromRoot` (its blobs/, else its committed refs/) into the
 * home's ignored blobs/ cache (art-refs.mjs). → true when present. */
export const copyBlob = cacheRefInHome;

function entryFor(rec, checkout, fromRoot, home, fsLike) {
  const event = recordToBirth(rec);
  if (!event) return null;
  for (const b of blobNames(event)) copyBlob(fromRoot, home, b, { fsLike });
  return { kind: "event", checkout, at: event.at, event };
}

/**
 * At recording time: when `recordRoot` is a linked checkout, append the record `event` names (a
 * birth, or the record a relinked/enriched event changed) to the home's harvest. → true when added.
 */
export function harvestOnRecord(recordRoot, event, { fsLike = nodeFs } = {}) {
  try {
    if (!recordRoot || !event?.artId) return false;
    const id = projectIdentity(recordRoot, { fs: fsLike });
    if (!id.git || !ID_RE.test(String(id.launchCheckoutId))) return false; // primary: canonical
    const birth = event.type === "created" || event.type === "observed";
    const rec = birth
      ? foldEvents([event]).get(event.artId)
      : loadIndex(recordRoot, { fsLike }).records.get(event.artId);
    const entry = entryFor(rec, id.launchCheckoutId, recordRoot, id.home, fsLike);
    if (!entry) return false;
    const file = join(registryPaths(id.home).dir, ...HARVEST);
    fsLike.mkdirSync(dirname(file), { recursive: true });
    fsLike.appendFileSync(file, lines([entry]));
    return true;
  } catch {
    return false;
  }
}

// The first and the last 4 KB before `end` (as the registry's own index reuse check).
const headOf = (buf, end) =>
  createHash("sha256")
    .update(buf.subarray(0, Math.min(end, 4096)))
    .update(buf.subarray(Math.max(0, end - 4096), end))
    .digest("hex");

const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return null;
  }
};

/**
 * On read, before the canonical scan. `checkouts` = the discovered list (list.json); the primary
 * tree is skipped. `records` = the canonical records when the caller already folded them.
 * → { added } (0 when the lock was busy: nothing written, the next read retries).
 */
export function harvestCheckouts(home, checkouts, { fsLike = nodeFs, records } = {}) {
  try {
    const canonical = records ?? loadIndex(home, { fsLike }).records;
    const adopted = adoptedIds(canonical);
    const state = readJson(join(registryPaths(home).dir, ...STATE), fsLike) ?? {};
    const logs = { ...(state.logs ?? {}) };
    const fresh = [];
    const harvestOne = (c) => {
      const path = registryPaths(c.root).events;
      const sig = statSig(fsLike, path);
      const prev = logs[c.id];
      if (sig === null || prev?.sig === sig) return;
      // Only records the log changed since the last read are offered: an entry dropped by the cap
      // is not re-added. A log rewritten before that offset (a git merge) is read whole again.
      const buf = readBuf(path, fsLike);
      const all = readEvents(c.root);
      const kept =
        Number.isInteger(prev?.offset) &&
        prev.offset <= buf.length &&
        headOf(buf, prev.offset) === prev.head;
      const tail = kept ? readEvents(c.root, { fromOffset: prev.offset }).events : all.events;
      const touched = new Set(tail.map((ev) => ev.artId));
      for (const rec of foldEvents(all.events).values()) {
        if (!touched.has(rec.artId) || adopted.has(rec.artId)) continue;
        const e = entryFor(rec, c.id, c.root, home, fsLike);
        if (e) fresh.push(e);
      }
      logs[c.id] = { sig, offset: all.offset, head: headOf(buf, all.offset) };
    };
    for (const c of checkouts ?? []) {
      if (c?.primary || !ID_RE.test(String(c?.id)) || typeof c.root !== "string") continue;
      try {
        harvestOne(c);
      } catch {} // a malformed or half-deleted checkout never stops the others (or the refresh)
    }
    const census = new Map();
    const shaOf = (e) => {
      if (!census.has(e.checkout))
        try {
          census.set(e.checkout, loadScan(home, e.checkout, { fsLike }).files);
        } catch {
          census.set(e.checkout, new Map());
        }
      return census.get(e.checkout).get(pathKey(e.path))?.sha256 ?? null;
    };
    const r = underIndexLock(home, () => {
      const buf = readBuf(harvestPath(home), fsLike);
      const out = [];
      let changed = false;
      for (const e of parse(buf)) {
        if (e.kind === "event" && adopted.has(e.event.artId)) {
          changed = true; // adopted: dropped
          continue;
        }
        const sha = e.kind === "claim" && !e.sha256 ? shaOf(e) : null;
        out.push(sha ? { ...e, sha256: sha } : e);
        changed ||= Boolean(sha);
      }
      const keys = new Set(out.map((e) => entryKey(e)));
      let added = 0;
      for (const e of fresh)
        if (!keys.has(entryKey(e))) {
          keys.add(entryKey(e));
          out.push(e);
          added++;
        }
      if ((changed || added) && !rewrite(home, buf, out, fsLike)) return { added: 0 };
      if (JSON.stringify(logs) !== JSON.stringify(state.logs ?? {}))
        writeAtomic(join(registryPaths(home).dir, ...STATE), { v: 1, logs }, fsLike);
      return { added };
    });
    return r ?? { added: 0 };
  } catch {
    return { added: 0 };
  }
}

/** Drop the entries the canonical scan used (by entryKey). → true when written. */
export function dropHarvest(home, keys, { fsLike = nodeFs } = {}) {
  if (!keys?.size) return false;
  try {
    const r = underIndexLock(home, () => {
      const buf = readBuf(harvestPath(home), fsLike);
      const all = parse(buf);
      const keep = all.filter((e) => !keys.has(entryKey(e)));
      return keep.length !== all.length && rewrite(home, buf, keep, fsLike);
    });
    return r === true;
  } catch {
    return false;
  }
}

/** The harvest match for one canonical file → { event, match } | null (art-provenance-adopt). */
export function findHarvest(home, { pathKey: key, sha256 }, { fsLike = nodeFs } = {}) {
  const m = matchHarvest(readHarvest(home, { fsLike }), { key, sha256 });
  return m ? { event: m.event, match: m.match } : null;
}

/**
 * For scanArt: when `repoRoot` is the home of a git project, harvest the linked checkouts named in
 * list.json and return { home, hx, consumed } (hx = harvestIndex) for adoption; else null (no harvest to use).
 */
export function harvestForScan(repoRoot, { fsLike = nodeFs, records } = {}) {
  try {
    const id = projectIdentity(repoRoot, { fs: fsLike });
    if (!id.git || id.launchCheckoutId !== "w-main") return null; // only the home harvests
    const list = readJson(join(registryPaths(id.home).dir, "checkouts", "list.json"), fsLike);
    const checkouts = Array.isArray(list?.checkouts) ? list.checkouts : [];
    harvestCheckouts(id.home, checkouts, { fsLike, records });
    const entries = readHarvest(id.home, { fsLike });
    return entries.length
      ? { home: id.home, hx: harvestIndex(entries), consumed: new Set() }
      : null;
  } catch {
    return null;
  }
}
