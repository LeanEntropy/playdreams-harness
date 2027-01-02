// The video half of the upload surface: which content types a clip may declare, what its first
// bytes must be, and its byte cap. The streaming handler is sprite-studio-upload-receive.mjs's.
import { StoreError } from "./sprite-studio-ids.mjs";

const CLIP_TYPES_MAP = new Map([
  ["video/mp4", "mp4"],
  ["video/quicktime", "mp4"],
  ["video/webm", "webm"],
]);

export const CLIP_TYPES = [...CLIP_TYPES_MAP.keys()];
export const CLIP_EXT = Object.freeze({ mp4: ".mp4", webm: ".webm" });
export const CLIP_LIMITS = Object.freeze({ maxBytes: 200 * 1024 * 1024, maxPerHour: 60 });
const CEILING = 4 * 1024 * 1024 * 1024;

export function clipKindFor(header) {
  if (typeof header !== "string") return null;
  return CLIP_TYPES_MAP.get(header.split(";")[0].trim().toLowerCase()) ?? null;
}

/** MP4 and QuickTime carry an `ftyp` box at byte 4; WebM starts with the EBML magic. */
export function sniffClip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") return "mp4";
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  return null;
}

export function clipLimitsFromEnv(env = process.env) {
  const raw = env?.SPRITE_STUDIO_MAX_CLIP_BYTES;
  const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return {
    ...CLIP_LIMITS,
    maxBytes: Number.isSafeInteger(n) && n > 0 && n <= CEILING ? n : CLIP_LIMITS.maxBytes,
  };
}

// The gallery source a queued import names: { from: "gallery", artId, path }, nothing else.
export function parseLineage(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    throw new StoreError("USAGE", "--lineage needs a JSON object");
  }
  const str = (x, max) => typeof x === "string" && x.length > 0 && x.length <= max;
  if (v?.from !== "gallery" || !str(v.path, 512) || (v.artId != null && !str(v.artId, 100)))
    throw new StoreError("USAGE", '--lineage must be { "from": "gallery", "artId", "path" }');
  return { from: "gallery", artId: v.artId ?? null, path: v.path };
}
