// The declared limits of the upload surface, the magic-byte sniffer, and the per-character
// rate limiter. Split out of sprite-studio-upload.mjs so the handler itself stays readable and
// so a route can import the caps without pulling in the streaming machinery.
import { StoreError } from "./sprite-studio-ids.mjs";

export const UPLOAD_LIMITS = {
  maxBytes: 8 * 1024 * 1024,
  maxDim: 4096,
  maxPixels: 16_777_216,
  maxPerHour: 60,
  maxPerCharacter: 200,
};

// Not part of UPLOAD_LIMITS (whose shape is a contract other code deep-compares) but just as
// load-bearing: without them a slow-loris holds a socket, a timer and a staging file forever.
export const UPLOAD_TIMEOUTS = { idleMs: 15_000, totalMs: 120_000 };

// An operator-set env var is more trusted than a request header, but "more trusted" is not
// "unchecked": a typo must fall back to the documented default rather than silently widen a
// cap. Decimal digits only — Number() would happily read "0x400", "1e9" and " 10 ", and a
// ceiling stops a fat-fingered zero from turning the byte cap into an OOM.
const CEILINGS = { maxBytes: 1024 * 1024 * 1024, maxPerHour: 100_000 };

function override(raw, fallback, ceiling) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0 || n > ceiling) return fallback;
  return n;
}

export function limitsFromEnv(env = process.env) {
  const e = env ?? {};
  return {
    ...UPLOAD_LIMITS,
    maxBytes: override(e.SPRITE_STUDIO_MAX_UPLOAD_BYTES, UPLOAD_LIMITS.maxBytes, CEILINGS.maxBytes),
    maxPerHour: override(
      e.SPRITE_STUDIO_MAX_UPLOADS_PER_HOUR,
      UPLOAD_LIMITS.maxPerHour,
      CEILINGS.maxPerHour,
    ),
  };
}

export const MAGIC = {
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
};

/** Bytes needed before a sniff is conclusive — the longest signature above. */
export const MAGIC_PEEK = 8;

// Content-Type is attacker-supplied; this is what the bytes actually are. The two must agree
// and this one wins.
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.length >= 8 && buf.subarray(0, 8).equals(MAGIC.png)) return "png";
  if (buf.length >= 3 && buf.subarray(0, 3).equals(MAGIC.jpeg)) return "jpeg";
  return null;
}

// A Map, not an object literal: `ACCEPTED["constructor"]` on a plain object is a truthy
// function inherited from Object.prototype, so a request declaring Content-Type: constructor
// would pass an `if (ACCEPTED[type])` gate. Map has no prototype chain to walk.
const ACCEPTED_TYPES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
]);

/** The image kind a Content-Type header claims, or null if it is not one we accept. */
export function acceptedType(header) {
  if (typeof header !== "string") return null;
  return ACCEPTED_TYPES.get(header.split(";")[0].trim().toLowerCase()) ?? null;
}

const WINDOW_MS = 3_600_000;

/**
 * Per-character upload throttle over a rolling hour. Time is a parameter, never read from the
 * clock inside, so the window boundary is testable.
 *
 * The sweep is what keeps this from being its own exhaustion vector: without it the map grows
 * one permanent entry per character id ever seen. It is O(tracked characters) per check, which
 * is bounded in practice by how many characters can be uploaded to within an hour.
 */
export function rateLimiter(limits = limitsFromEnv()) {
  const seen = new Map();
  const sweep = (now) => {
    for (const [id, stamps] of seen) {
      const live = stamps.filter((t) => now - t < WINDOW_MS);
      if (live.length === 0) seen.delete(id);
      else seen.set(id, live);
    }
  };
  return {
    check(characterId, now = Date.now()) {
      sweep(now);
      const window = seen.get(characterId) ?? [];
      // The message names the limit and the env var that raises it, and nothing else: not the
      // character, not a count, not a retry time an enumerator could use as an oracle.
      if (window.length >= limits.maxPerHour)
        throw new StoreError(
          "RATE_LIMITED",
          `at most ${limits.maxPerHour} uploads per hour (SPRITE_STUDIO_MAX_UPLOADS_PER_HOUR)`,
        );
      window.push(now);
      seen.set(characterId, window);
    },
    /** Characters currently tracked — exists so the sweep above can be pinned by a test. */
    size: () => seen.size,
  };
}
