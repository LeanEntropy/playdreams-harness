// Chunked upload (plan 0.8). A big backlog (an install whose upload was blocked for months) goes up
// in chunks of at most CHUNK_ROWS rows, and the cursor advances after EACH chunk the collector
// accepted — so one failure resumes at the failed chunk instead of re-sending everything, and no
// single request is large enough to be refused. Pure planning + an IO-injected runner.
//
// Only the streams in CURSOR_KEYS are ever sent: an entry of any other stream is dropped here.
import { coalesceEntries } from "./telemetry-coalesce.mjs";
import { CURSOR_KEYS, PAYLOAD_KEY } from "./telemetry-cursor.mjs";

// Rows read per chunk (the collector takes at most 2,500 a request). Identical telemetry events in a
// chunk then fold into one row (lib/telemetry-coalesce.mjs), so a chunk sends at most this many. At
// 2 estimated D1 writes a stored event, a full chunk stays inside one sender's daily budget even on
// the Workers Free caps; a chunk the collector still refuses as too large (413) is split in halves.
export const CHUNK_ROWS = 2000;

// THE decision point for what names a project on the wire: only `projectId`, the random UUID
// (lib/telemetry-ids.mjs). The project's name and its name-, remote- or folder-derived identity
// (`project`, `projectIdentity`) stay in the local files and are dropped here, from the meta and
// from every row. Stripped AFTER the rows' ids were stamped, so a legacy eventId never changes.
const unnamed = (o) => {
  if (!o || typeof o !== "object" || Array.isArray(o)) return o;
  const { project: _p, projectIdentity: _i, ...rest } = o;
  return rest;
};

const known = (e) => CURSOR_KEYS.includes(e.stream);

// The wire shape: the meta fields plus one array per stream.
export function payloadOf(meta, entries) {
  const payload = unnamed({ ...meta });
  for (const s of CURSOR_KEYS) if (!PAYLOAD_KEY[s]) payload[s] = [];
  for (const e of entries.filter(known))
    payload[PAYLOAD_KEY[e.stream] ?? e.stream].push(unnamed(e.rec));
  return payload;
}

/**
 * Split `all` (stream order, each `{stream, lineNo, rec}`) into chunks. Each chunk carries the
 * absolute cursor values to commit once it is accepted: the line after the stream's last row in
 * the chunk, or the stream's read end when the chunk holds its final row. Streams that moved
 * without any row to send (unparseable lines) advance with the first chunk.
 */
export function planChunks(all, ends, cursor, max = CHUNK_ROWS) {
  const entries = all.filter(known);
  const lastIndex = {};
  entries.forEach((e, i) => {
    lastIndex[e.stream] = i;
  });
  const at = new Map(entries.map((e, i) => [e, i]));
  const adv = (e) => (lastIndex[e.stream] === at.get(e) ? ends[e.stream] : e.lineNo + 1);
  const chunks = [];
  for (let i = 0; i < entries.length; i += max) {
    const slice = entries.slice(i, i + max);
    const advance = {};
    for (const e of slice) advance[e.stream] = adv(e);
    chunks.push({ entries: coalesceEntries(slice), advance });
  }
  const idle = CURSOR_KEYS.filter((s) => !(s in lastIndex) && ends[s] !== cursor[s]);
  if (idle.length) {
    if (!chunks.length) chunks.push({ entries: [], advance: {} });
    for (const s of idle) chunks[0].advance[s] = ends[s];
  }
  return chunks;
}

/**
 * Split a chunk the collector refused as too large into two, each with the absolute cursor values
 * to commit once accepted: in the first half, a stream whose rows continue into the second half
 * advances to the line after its last row there; everything else keeps the chunk's own advance.
 */
export function splitChunk(ch) {
  const mid = Math.ceil(ch.entries.length / 2);
  const [a, b] = [ch.entries.slice(0, mid), ch.entries.slice(mid)];
  const inB = new Set(b.map((e) => e.stream));
  const advA = {};
  for (const e of a) advA[e.stream] = inB.has(e.stream) ? e.lineNo + 1 : ch.advance[e.stream];
  for (const [s, v] of Object.entries(ch.advance))
    if (!a.some((e) => e.stream === s) && !inB.has(s)) advA[s] = v;
  const advB = {};
  for (const e of b) advB[e.stream] = ch.advance[e.stream];
  return [
    { entries: a, advance: advA },
    { entries: b, advance: advB },
  ];
}

/**
 * Send the chunks in order; after each accepted one, commit its cursor. The insight queue is
 * compacted as its rows are accepted (`compact(n)` archives the first n lines), so later insight
 * cursor values are shifted down by what was already archived. A chunk with no rows is a pure
 * cursor move and is not sent. A chunk the collector refuses as too large (HTTP 413: the wire or
 * decompressed cap, or a request over a daily write cap on its own) is split in halves and retried,
 * down to one row; a single row it still refuses is dropped (`onDrop(entry)`, the cursor moves past
 * it) so it can never wedge the upload. Returns `{ sent, chunks, dropped }`; any other failing
 * `send` throws after the accepted chunks are committed, with `.sent` on the error.
 */
export async function uploadChunks({
  chunks,
  cursor,
  meta,
  send,
  compact,
  commit,
  onDrop = () => {},
}) {
  let cur = { ...cursor };
  let shift = 0;
  let sent = 0;
  let dropped = 0;
  const queue = [...chunks];
  while (queue.length) {
    const ch = queue.shift();
    let drop = false;
    if (ch.entries.length) {
      try {
        await send(payloadOf(meta, ch.entries));
      } catch (err) {
        if (err?.status === 413 && ch.entries.length > 1) {
          queue.unshift(...splitChunk(ch));
          continue;
        }
        if (err?.status !== 413) {
          err.sent = sent;
          throw err;
        }
        onDrop(ch.entries[0]);
        dropped++;
        drop = true;
      }
    }
    const next = { ...cur, ...ch.advance };
    if ("insights" in ch.advance) {
      const n = ch.advance.insights - shift;
      if (n > 0 && ch.entries.some((e) => e.stream === "insights")) {
        compact(n);
        shift += n;
        next.insights = 0;
      } else next.insights = n;
    }
    commit(next);
    cur = next;
    if (!drop) sent += ch.entries.length;
  }
  return { sent, chunks: chunks.length, dropped };
}
