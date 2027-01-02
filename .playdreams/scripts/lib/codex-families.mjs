// Codex versions compared, and which rank a Codex model has in the reviewer floor.
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// A model's rank is that of its family, the last part of its name (owner, 2026-12-13): sol = opus,
// terra = sonnet, astra = fable. `gpt-7-sol-mini` is family `mini`, which is unknown on purpose.
const FAMILIES = { sol: "opus", terra: "sonnet", astra: "fable" };

/** { model, family, known, tier } for a model id, or null. An unknown family has no tier. */
export function familyTierOf(model) {
  if (typeof model !== "string" || !MODEL_ID.test(model)) return null;
  const family = model.split("-").pop();
  const known = Object.hasOwn(FAMILIES, family);
  return { model, family, known, tier: known ? FAMILIES[family] : null };
}

// ── SemVer ──────────────────────────────────────────────────────────────────────────────────────
const SEMVER = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;
/** { nums:[maj,min,patch], pre:string[] } from the first x.y.z in `v`; null when there is none. */
export function parseVersion(v) {
  const m = typeof v === "string" ? v.match(SEMVER) : null;
  if (!m) return null;
  return { nums: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split(".") : [] };
}
function cmpPre(a, b) {
  if (!a.length || !b.length) return b.length - a.length; // a release sorts above its prerelease
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined || b[i] === undefined) return a[i] === undefined ? -1 : 1;
    const [na, nb] = [/^\d+$/.test(a[i]), /^\d+$/.test(b[i])];
    if (na && nb && Number(a[i]) !== Number(b[i])) return Number(a[i]) - Number(b[i]);
    if (na !== nb) return na ? -1 : 1;
    if (!na && a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}
/** SemVer order: -1, 0, 1. null when either side is unparseable. */
export function compareVersions(x, y) {
  const [a, b] = [parseVersion(x), parseVersion(y)];
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] < b.nums[i] ? -1 : 1;
  return Math.sign(cmpPre(a.pre, b.pre));
}
/** `v` is below `min`. An unparseable side counts as below: it fails closed. */
export const versionBelow = (v, min) => (compareVersions(v, min) ?? -1) < 0;
