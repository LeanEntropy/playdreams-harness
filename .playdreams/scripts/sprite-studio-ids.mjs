// Id syntax, reserved names and the UNCONDITIONAL path containment check. Every path the
// store touches goes through assertContained — building a path from a validated id is NOT
// on its own sufficient, because a symlink inside the root can still resolve outside it.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StoreError";
    this.code = code;
  }
}

export const ID_RE = /^[a-z][a-z0-9-]{0,62}$/;

export const RESERVED_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  ".",
  "..",
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

// A near-miss is an error, never a repair: silent lowercasing is how two ids collide on a
// case-insensitive filesystem.
export function assertId(id, what = "id") {
  if (typeof id !== "string" || !ID_RE.test(id))
    throw new StoreError(
      "BAD_ID",
      `${what} must match ${ID_RE.source} — got ${JSON.stringify(id)}`,
    );
  if (RESERVED_NAMES.has(id)) throw new StoreError("BAD_ID", `${what} "${id}" is a reserved name`);
  return id;
}

export function formatSeq(prefix, n) {
  if (!Number.isInteger(n) || n < 1)
    throw new StoreError("BAD_ID", `sequence must be a positive integer — got ${n}`);
  return `${prefix}-${String(n).padStart(3, "0")}`;
}

export function parseSeq(prefix, s) {
  const m = /^([a-z]+)-(\d+)$/.exec(String(s));
  if (!m || m[1] !== prefix) return null;
  return Number(m[2]);
}

// Resolve `target`, then realpath the nearest EXISTING ancestor (the leaf may not exist yet)
// and re-attach the missing tail, so a symlinked ancestor cannot smuggle the path out.
export function assertContained(root, target, deps = {}) {
  const { realpath = realpathSync } = deps;
  let rootReal;
  try {
    rootReal = realpath(resolve(root));
  } catch {
    throw new StoreError("PATH_ESCAPE", `store root does not exist: ${root}`);
  }
  const abs = resolve(target);
  const tail = [];
  let cur = abs;
  let curReal = null;
  for (;;) {
    try {
      curReal = realpath(cur);
      break;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) throw new StoreError("PATH_ESCAPE", `no existing ancestor for ${abs}`);
      tail.unshift(basename(cur));
      cur = parent;
    }
  }
  const real = tail.length ? join(curReal, ...tail) : curReal;
  if (real !== rootReal && !real.startsWith(rootReal + sep))
    throw new StoreError("PATH_ESCAPE", `${abs} resolves outside ${rootReal}`);
  return real;
}

// The DESCRIPTIVE half of an image's stored leaf. It is presentation only — nothing resolves,
// compares or routes on it — but it still becomes a filename, so it gets the same posture as an
// id: a strict shape, asserted, never sanitized at the point of use. The empty string is legal
// and means "this image's leaf is its bare id"; no text is ever invented to fill it.
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export function assertSlug(slug, what = "slug") {
  if (slug === "") return slug;
  if (typeof slug !== "string" || !SLUG_RE.test(slug))
    throw new StoreError(
      "BAD_ID",
      `${what} must match ${SLUG_RE.source} or be empty — got ${JSON.stringify(slug)}`,
    );
  // The full leaf begins "i-" and can never EQUAL a device name, so this guards a future path
  // shape rather than today's. Task 21 added RESERVED_NAMES at its parse boundary for exactly
  // this class; declining to reuse it here would make safety a property of the prefix.
  if (RESERVED_NAMES.has(slug))
    throw new StoreError("BAD_ID", `${what} "${slug}" is a reserved name`);
  return slug;
}

// An image id is CANONICAL, not merely well-shaped: formatSeq zero-pads to three digits, so
// `i-12` and `i-0012` are refused rather than silently accepted as aliases of `i-012`. One id,
// one spelling, one URL — the rule REV_LEAF already held for revisions.
//
// IMAGE_ID_RE is a SHAPE PRE-FILTER, not the gate: it bounds the digit run so the Number()
// below cannot lose precision, and nothing more. It DISAGREES with isImageId on `i-0012`,
// `i-000` and `i-0000`, so it is deliberately NOT EXPORTED — an exported vocabulary that
// looks authoritative gets consumed instead of the real gate (Task 16's ASSET_TYPES, Task
// 24's JOB_STATES). `isImageId`/`assertImageId` are the only public canonical tests; if
// something needs the pattern, it needs a function that round-trips, not this regex.
const IMAGE_ID_RE = /^i-\d{3,9}$/;

export function isImageId(v) {
  if (typeof v !== "string" || !IMAGE_ID_RE.test(v)) return false;
  const n = Number(v.slice(2));
  if (!Number.isInteger(n) || n < 1) return false;
  return formatSeq("i", n) === v;
}

export function assertImageId(id, what = "imageId") {
  if (!isImageId(id))
    throw new StoreError(
      "BAD_ID",
      `${what} must be a canonical i-NNN id — got ${JSON.stringify(id)}`,
    );
  return id;
}
