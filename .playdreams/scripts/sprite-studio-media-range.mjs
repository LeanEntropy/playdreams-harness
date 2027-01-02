// The whole of the HTTP Range decision for the clip kind, kept apart from the media handler so the
// 206/416 boundary can be pinned as a pure function and the handler stays small. `<video>` seeking
// depends on this: a byte offset past EOF must be 416, not a silently truncated 206.
import { open } from "node:fs/promises";

const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

/**
 * Turn a `Range` header into a decision against a known file size:
 *   - `null`               → no range, or one we do not honour (malformed, multi-range, backwards):
 *                            the caller sends the whole 200.
 *   - `{ unsatisfiable }`  → a syntactically valid range that starts at or past EOF: the caller
 *                            sends 416 with `Content-Range: bytes *\/<size>`.
 *   - `{ start, end }`     → an inclusive, in-bounds slice: the caller sends 206.
 * `end` is clamped to the last byte, so an over-reaching but in-range request is a partial hit,
 * never a refusal — only a start beyond the last byte is unsatisfiable.
 */
export function parseRange(header, size) {
  if (typeof header !== "string") return null;
  const m = RANGE_RE.exec(header.trim());
  if (!m) return null;
  const [, rawStart, rawEnd] = m;
  if (rawStart === "" && rawEnd === "") return null; // "bytes=-" carries no range
  if (rawStart === "") {
    // Suffix form: the last N bytes. N === 0, or an empty file, is unsatisfiable.
    const n = Number(rawEnd);
    if (!(n > 0) || size === 0) return { unsatisfiable: true };
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(rawStart);
  if (size === 0 || start >= size) return { unsatisfiable: true };
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (end < start) return null; // a backwards range is ignored, per RFC 7233
  return { start, end };
}

/**
 * Read exactly the inclusive [start, end] slice into a Buffer, opening the file for that read alone.
 * A clip is never decoded whole: only the requested window is pulled into memory, so a large file
 * costs one range's worth of bytes, not its full size.
 */
export async function readSlice(path, start, end) {
  const length = end - start + 1;
  const fh = await open(path, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buf, 0, length, start);
    return bytesRead === length ? buf : buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
