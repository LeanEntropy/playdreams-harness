// tool-versions — in-house version parsing, ordering, tracks and ranges for every external tool the
// harness tracks (tool-registry.mjs names a parser per tool). Zero dependencies on purpose: hook code
// stays dependency-free, so there is no `semver` package. Pure; no I/O.
//
// Parsers:
//   semver  — npm packages: 1.2.3, 1.2.3-beta.1 (prerelease ordering per SemVer 2.0 §11)
//   godot   — 4.7.2.stable, 4.7.stable, 4.8-beta1, 4.7.2-stable (GitHub tag); dev < beta < rc < stable
//   unity   — 6000.0.41f1; channels a < b < f < p; track = the stream (6000.0)
//   dotted  — Android revisions, JDK, Blender, fastlane: 34.0.0, 17.0.11, 2.226.0 (an -rcN suffix
//             is a prerelease)

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const GODOT =
  /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[.\-_](stable|beta|rc|dev|alpha)(\d*))?(?:[.\-_].*)?$/i;
const UNITY = /^(\d+)\.(\d+)\.(\d+)([abfp])(\d+)$/;
const DOTTED = /^v?(\d+(?:\.\d+)*)(?:[-_ ]?(rc|beta|alpha)(\d*))?(?:\+.*)?$/i;
const GODOT_STATUS = { dev: 0, alpha: 1, beta: 2, rc: 3, stable: 4 };
const UNITY_CHANNEL = { a: 0, b: 1, f: 2, p: 3 };

const n = Number;

/** Parse `raw` with `parser`; null when it does not parse (never throws). */
export function parseVersion(parser, raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (parser === "semver") {
    const m = SEMVER.exec(s);
    if (!m) return null;
    return { raw: s, nums: [n(m[1]), n(m[2]), n(m[3])], pre: m[4] ? m[4].split(".") : null };
  }
  if (parser === "godot") {
    const m = GODOT.exec(s);
    if (!m) return null;
    const status = (m[4] || "stable").toLowerCase();
    return {
      raw: s,
      nums: [n(m[1]), n(m[2]), n(m[3] ?? 0)],
      status,
      statusN: m[5] ? n(m[5]) : 0,
      pre: status === "stable" ? null : [status, m[5] || "0"],
    };
  }
  if (parser === "unity") {
    const m = UNITY.exec(s);
    if (!m) return null;
    const pre = m[4] === "a" || m[4] === "b" ? [m[4], m[5]] : null;
    return { raw: s, nums: [n(m[1]), n(m[2]), n(m[3])], channel: m[4], build: n(m[5]), pre };
  }
  if (parser === "dotted") {
    const m = DOTTED.exec(s);
    if (!m) return null;
    return {
      raw: s,
      nums: m[1].split(".").map(n),
      pre: m[2] ? [m[2].toLowerCase(), m[3] || "0"] : null,
    };
  }
  return null;
}

function cmpNums(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// SemVer §11: a version with a prerelease sorts below the same version without one; identifiers
// compare numerically when both are numeric, numeric < alphanumeric, else ASCII; shorter list first.
function cmpPre(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) {
      if (n(a[i]) !== n(b[i])) return n(a[i]) < n(b[i]) ? -1 : 1;
    } else if (an !== bn) return an ? -1 : 1;
    else if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** -1 / 0 / 1 for two PARSED versions of the same parser. */
export function compareParsed(parser, a, b) {
  const c = cmpNums(a.nums, b.nums);
  if (c) return c;
  if (parser === "godot") {
    const s = GODOT_STATUS[a.status] - GODOT_STATUS[b.status];
    if (s) return s < 0 ? -1 : 1;
    return a.statusN === b.statusN ? 0 : a.statusN < b.statusN ? -1 : 1;
  }
  if (parser === "unity") {
    const ch = UNITY_CHANNEL[a.channel] - UNITY_CHANNEL[b.channel];
    if (ch) return ch < 0 ? -1 : 1;
    return a.build === b.build ? 0 : a.build < b.build ? -1 : 1;
  }
  return cmpPre(a.pre, b.pre);
}

/** -1 / 0 / 1 for two raw strings; null when either does not parse. */
export function compareVersions(parser, a, b) {
  const pa = parseVersion(parser, a);
  const pb = parseVersion(parser, b);
  return pa && pb ? compareParsed(parser, pa, pb) : null;
}

export const isPrerelease = (parsed) => Boolean(parsed?.pre);

/**
 * The track key a version belongs to under `rule`:
 *   stable      — one track for every release (npm tools may cross a major)
 *   major       — same major only
 *   major-minor — same major.minor (Godot: patch releases within the project's minor)
 *   stream      — Unity's stream (6000.0)
 */
export function trackKey(rule, parsed) {
  if (!parsed) return null;
  if (rule === "major") return String(parsed.nums[0]);
  if (rule === "major-minor" || rule === "stream") return `${parsed.nums[0]}.${parsed.nums[1]}`;
  return "*";
}

/** "major" | "minor" | "patch" | null — how far `to` is past `from` (both parsed). */
export function bumpKind(from, to) {
  if (!from || !to) return null;
  if (to.nums[0] !== from.nums[0]) return "major";
  if ((to.nums[1] ?? 0) !== (from.nums[1] ?? 0)) return "minor";
  return "patch";
}

// A range is comparator sets joined by `||`; a set is space-separated `<op><version>` with
// op one of >= > <= < = (none means =). "*" matches everything.
const COMPARATOR = /^(>=|<=|>|<|=)?(.+)$/;

/** Does raw version `v` satisfy `range`? false when anything fails to parse (never throws). */
export function satisfies(parser, v, range) {
  const pv = parseVersion(parser, v);
  if (!pv || typeof range !== "string") return false;
  if (range.trim() === "*") return true;
  return range.split("||").some((set) => {
    const parts = set.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return false;
    return parts.every((part) => {
      const m = COMPARATOR.exec(part);
      const pb = m && parseVersion(parser, m[2]);
      if (!pb) return false;
      const c = compareParsed(parser, pv, pb);
      const op = m[1] || "=";
      if (op === ">=") return c >= 0;
      if (op === ">") return c > 0;
      if (op === "<=") return c <= 0;
      if (op === "<") return c < 0;
      return c === 0;
    });
  });
}

/** A declared npm range's floor ("^4.2.0" → "4.2.0", "~1.2" → null when it is not a version). */
export function rangeFloor(spec) {
  const m = /^\s*(?:\^|~|>=|=)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(
    String(spec ?? ""),
  );
  return m ? m[1] : null;
}
