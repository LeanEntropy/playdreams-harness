// The sha256 of a file on disk, memoised per process by its stat identity (dev, ino, size, mtimeMs,
// ctimeMs) — stricter than the scan cache's size + mtime, which every Gallery route already trusts.
// A route that has to hash a clip because the census or scan cache does not match records the
// answer, so re-opening the clip, re-streaming it or re-requesting its poster never reads the whole
// file again until it changes. A hash is remembered only when the file's stat is the same after the
// read as before it, so bytes written mid-read are never pinned to the old identity.
//
//   fileSha(abs, st?) -> sha256 hex   sync, 1 MB chunks (st: the caller's fresh fs.Stats, else one)
//   fileShaAsync(abs, st?) -> Promise<sha256 hex>   a read stream: the event loop keeps serving
//   resetFileShas()  test seam
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { pipeline } from "node:stream/promises";

const CHUNK = 1024 * 1024;
const MAX_ENTRIES = 5000;
const memo = new Map(); // abs -> { id, sha }

const idOf = (st) => `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;

export const resetFileShas = () => memo.clear();

function remember(abs, id, sha) {
  try {
    if (idOf(fs.statSync(abs)) !== id) return; // changed while it was read
  } catch {
    return;
  }
  if (memo.size >= MAX_ENTRIES && !memo.has(abs)) memo.delete(memo.keys().next().value);
  memo.set(abs, { id, sha });
}

export function fileSha(abs, st = fs.statSync(abs)) {
  const id = idOf(st);
  const hit = memo.get(abs);
  if (hit?.id === id) return hit.sha;
  const h = createHash("sha256");
  const fd = fs.openSync(abs, "r");
  try {
    const buf = Buffer.alloc(CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      h.update(n === CHUNK ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  const sha = h.digest("hex");
  remember(abs, id, sha);
  return sha;
}

const inflight = new Map(); // `${abs}\0${id}` -> Promise<sha>: one read per file identity

export function fileShaAsync(abs, st = fs.statSync(abs)) {
  const id = idOf(st);
  const hit = memo.get(abs);
  if (hit?.id === id) return Promise.resolve(hit.sha);
  const key = `${abs}\0${id}`;
  if (inflight.has(key)) return inflight.get(key);
  const run = (async () => {
    const h = createHash("sha256");
    await pipeline(fs.createReadStream(abs, { highWaterMark: CHUNK }), h);
    const sha = h.digest("hex");
    remember(abs, id, sha);
    return sha;
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** The memoised sha for this exact stat identity, or null (never reads the file). */
export function knownSha(abs, st) {
  const hit = memo.get(abs);
  return hit && st && hit.id === idOf(st) ? hit.sha : null;
}
