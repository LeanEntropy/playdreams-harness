// Pure reply-queue logic for the Companion client (companion.js). Kept in its
// own zero-DOM module so it's node:test-covered like every other harness
// script; companion.js (a classic browser <script>) dynamically imports it
// (`import(...)`) ONLY on the served http/https path, so file:// keeps working --
// no duplicated logic. Every function takes an explicit `storage`
// (duck-typed: getItem/setItem, e.g. window.localStorage) so it needs no
// browser globals and is trivially fakeable in tests.

const KEY = "cd.replyQueue";

// Monotonic-ish unique id for queue entries -- Date.now() plus a per-tab counter
// and a random suffix is fine here (unlike the workflow scripts, this is browser
// client code: single-threaded, one tab, no cross-process id coordination needed).
// Ids are what make flushQueue's per-entry removal interleave-safe (see below):
// index-based removal breaks the moment the queue mutates while a flush is
// mid-flight, because "index 0" can silently start meaning a different entry.
let idSeq = 0;
function nextId() {
  idSeq += 1;
  return `${Date.now()}-${idSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

// Read the queue (an array of {id, payload, queuedAt}). Corrupt/missing -> [].
export function readQueue(storage, key = KEY) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeQueue(storage, queue, key = KEY) {
  try {
    storage.setItem(key, JSON.stringify(queue));
  } catch {
    /* storage unavailable -- best effort */
  }
}

// Append a failed reply payload, stamping when it was queued and assigning it a
// stable unique id. `now` injectable for deterministic tests. Returns the new queue.
export function enqueueReply(storage, payload, now = () => new Date().toISOString(), key = KEY) {
  const queue = readQueue(storage, key);
  queue.push({ id: nextId(), payload, queuedAt: now() });
  writeQueue(storage, queue, key);
  return queue;
}

// Drop the entry with the given stable `id` (a successful flush of that one entry).
// Re-reads the CURRENT queue before writing, so this never clobbers an entry that
// was enqueued after the caller last read the queue. Returns the new queue.
export function removeQueued(storage, id, key = KEY) {
  const queue = readQueue(storage, key);
  const filtered = id === undefined ? queue : queue.filter((entry) => entry.id !== id);
  writeQueue(storage, filtered, key);
  return filtered;
}

// Module-level in-flight guard: browser JS is single-threaded, so a plain boolean
// set synchronously before the first `await` and cleared in `finally` is enough to
// make two overlapping flushQueue calls (e.g. a flapping `online` event firing
// twice) collapse into one real pass instead of double-POSTing the same entries.
let flushing = false;

// Flush every queued reply by re-POSTing it; entries that still fail stay queued
// (so a still-down PC doesn't lose them). Interleave-safe: iterates a snapshot to
// decide what to *attempt*, but after EACH successful post removes only that one
// entry by id via a fresh read-modify-write of storage -- never a blind overwrite
// of the whole queue. That means an entry `enqueueReply`d by the main thread while
// this flush is still awaiting an earlier POST is never in this flush's snapshot,
// is never touched by it, and survives untouched for the next flush to pick up.
// A re-entrant call (flushQueue invoked again while one is already running) returns
// immediately without posting anything, so overlapping flushes never double-send.
// `post` is injectable: payload -> Promise<boolean ok>. Returns {flushed, remaining}.
export async function flushQueue(storage, post, key = KEY) {
  if (flushing) {
    return { flushed: 0, remaining: readQueue(storage, key).length, skipped: true };
  }
  flushing = true;
  let flushed = 0;
  try {
    const queue = readQueue(storage, key);
    for (const entry of queue) {
      let ok = false;
      try {
        ok = await post(entry.payload);
      } catch {
        ok = false;
      }
      if (ok) {
        flushed++;
        removeQueued(storage, entry.id, key);
      }
    }
  } finally {
    flushing = false;
  }
  return { flushed, remaining: readQueue(storage, key).length };
}
