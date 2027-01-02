// Per-process memo of the per-item filesystem facts the Gallery LIST route needs — the missing
// flag, a clip's duration, a card's presentation rev — so a warm list does no per-item file I/O.
// Every one of those costs a realpath / stat walk (~5-15 ms an item on Windows), which made a page
// of 24 clips take 1-2 s. The list only DISPLAYS these facts; every route that serves bytes still
// resolves and verifies the file itself (resolveSafe + sha256), so a stale fact never serves a byte.
//
//   fact(key, compute) -> value
//     Unknown key: computed now and memoised (the cold read). Known key: the memo answers at once;
//     when the entry is older than FRESH_MS (or was marked stale), ONE background revalidation is
//     queued and the next read sees its answer. A compute that throws memoises nothing.
//   task(key, fn)  queue one background job (deduped by key; its result is not memoised) — the
//     warm-up (art-gallery-warm.mjs) runs the list's own pipeline per record through it
//   setFact(key, value)  a route that just computed a fact first-hand records it (the item route's
//     clip metadata), so the next list shows it without waiting for a revalidation
//   staleAll()  every entry revalidates on its next read (the registry or scan cache moved)
//   settleFacts()  run the background queue to empty, now (test seam)
//   factStats() -> { computed, served, revalidated, queued }  (tests and profiling)
//   setFactSeams({ now, defer }) / resetFacts()  test seams: the clock and the background tick
//
// The background queue runs one compute per tick (setTimeout 0, unref'd), so a user request that
// arrives meanwhile is served between two computes, never behind a whole page of them.
const FRESH_MS = 3000;
const MAX_ENTRIES = 20000;

const memo = new Map(); // key -> { value, at }
const queue = new Map(); // key -> { compute, keep } (keep: memoise the result)
let stats = { computed: 0, served: 0, revalidated: 0 };
let draining = false;
const defaults = {
  now: () => Date.now(),
  defer: (fn) => setTimeout(fn, 0).unref?.(),
};
let seams = { ...defaults };

export function setFactSeams(next = {}) {
  seams = { ...defaults, ...(next ?? {}) };
}

export function resetFacts() {
  memo.clear();
  queue.clear();
  draining = false;
  stats = { computed: 0, served: 0, revalidated: 0 };
  seams = { ...defaults };
}

export const factStats = () => ({ ...stats, queued: queue.size });

function store(key, value) {
  if (memo.size >= MAX_ENTRIES && !memo.has(key)) memo.delete(memo.keys().next().value);
  memo.set(key, { value, at: seams.now() });
}

function drain() {
  const next = queue.entries().next();
  if (next.done) {
    draining = false;
    return;
  }
  const [key, { compute, keep }] = next.value;
  queue.delete(key);
  try {
    const value = compute();
    if (keep) {
      store(key, value);
      stats.revalidated++;
    }
  } catch {
    if (keep) memo.delete(key); // the next read computes it again, in its own request
  }
  seams.defer(drain);
}

function enqueue(key, compute, keep = true) {
  if (queue.has(key)) return;
  queue.set(key, { compute, keep });
  if (!draining) {
    draining = true;
    seams.defer(drain);
  }
}

export function fact(key, compute) {
  const hit = memo.get(key);
  if (hit) {
    stats.served++;
    if (seams.now() - hit.at >= FRESH_MS) enqueue(key, compute);
    return hit.value;
  }
  const value = compute();
  stats.computed++;
  store(key, value);
  return value;
}

export const setFact = (key, value) => store(key, value);

export function settleFacts() {
  for (let n = 0; queue.size && n < 100000; n++) {
    const [key, { compute, keep }] = queue.entries().next().value;
    queue.delete(key);
    try {
      const value = compute();
      if (keep) store(key, value);
    } catch {
      if (keep) memo.delete(key);
    }
  }
}

export const task = (key, fn) => enqueue(`task\0${key}`, fn, false);

export function staleAll() {
  for (const e of memo.values()) e.at = Number.NEGATIVE_INFINITY;
}
