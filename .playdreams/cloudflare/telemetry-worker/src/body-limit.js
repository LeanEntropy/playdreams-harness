// Hard request limits on POST /ingest: the wire size, the decompressed size, the row count and the
// length of every stored field. Policy for fields: TRUNCATE, never reject — a string over its cap is
// cut to the cap, and a row's serialized `data` over DATA_MAX_BYTES is replaced by the stub
// {"_truncated":<original bytes>} (JSON cannot be cut and stay JSON), so the row still counts.
// Whole-request limits (size, rows, shape) refuse the request with 413/400 and store nothing.
export const MAX_WIRE_BYTES = 1024 * 1024; // compressed (or plain) body, Content-Length and stream
export const MAX_JSON_BYTES = 8 * 1024 * 1024; // decompressed body
export const MAX_ROWS = 2500; // all arrays together; the client sends at most 2000 per chunk
export const DATA_MAX_BYTES = 8192;
export const FIELD_MAX = Object.freeze({
  project: 256,
  projectId: 64,
  version: 40,
  sentAt: 40,
  ts: 40,
  kind: 64,
  ctx: 64, // engine, genre, lane, stage
  source: 64,
  category: 64,
  severity: 16,
  fingerprint: 128,
  observation: 4096,
  suggestion: 4096,
});
export const ROW_ARRAYS = Object.freeze(["telemetry", "insights", "costs", "runs", "decisions", "replies", "knowledge"]);

export class LimitError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// Reads `stream` to the end, throwing 413 once more than `max` bytes have arrived.
async function readCapped(stream, max) {
  const reader = stream.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new LimitError(413, "body-too-large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const bytesStream = (bytes) => new Response(bytes).body;

/** The parsed JSON body, within MAX_WIRE_BYTES on the wire and MAX_JSON_BYTES decompressed. */
export async function readLimitedBody(req, { wire = MAX_WIRE_BYTES, json = MAX_JSON_BYTES } = {}) {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > wire) throw new LimitError(413, "body-too-large");
  if (!req.body) throw new LimitError(400, "empty-body");
  const raw = await readCapped(req.body, wire);
  const gz = (req.headers.get("content-encoding") || "").includes("gzip");
  let bytes = raw;
  try {
    if (gz) bytes = await readCapped(bytesStream(raw).pipeThrough(new DecompressionStream("gzip")), json);
  } catch (e) {
    if (e instanceof LimitError) throw e;
    throw new LimitError(400, "bad-gzip");
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new LimitError(400, "bad-json");
  }
}

/** Shape + row cap: every row field is absent or an array, and all of them hold <= MAX_ROWS rows. */
export function checkShape(body, max = MAX_ROWS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new LimitError(400, "bad-body");
  let rows = 0;
  for (const k of ROW_ARRAYS) {
    if (body[k] === undefined) continue;
    if (!Array.isArray(body[k])) throw new LimitError(400, `bad-${k}`);
    rows += body[k].length;
  }
  if (rows > max) throw new LimitError(413, "too-many-rows");
  return rows;
}

/** A clipper that counts what it truncated: `s(v, field)` and `data(obj)`. */
export function makeClipper() {
  const c = { clipped: 0 };
  c.s = (v, field) => {
    if (typeof v !== "string") return "";
    const n = FIELD_MAX[field] ?? 256;
    if (v.length <= n) return v;
    c.clipped++;
    return v.slice(0, n);
  };
  c.data = (obj) => {
    const text = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes <= DATA_MAX_BYTES) return text;
    c.clipped++;
    return JSON.stringify({ _truncated: bytes });
  };
  return c;
}

export const objectsOf = (a) => (Array.isArray(a) ? a.filter((r) => r && typeof r === "object" && !Array.isArray(r)) : []);
