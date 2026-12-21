// tool-compat — the POLICY half of tool currency and the verdict over one reading: load and sanitize
// the policy (the signed remote copy when it is accepted, else bundled .playdreams/tool-compat.json —
// lib/compat-policy.mjs decides), then for a tool's
// installed reading and its cached upstream versions compute
//   status       unsupported | outdated-major | outdated | current | unknown
//   recommended  the highest version in the track, never older than the installed one, at least
//                minReleaseAgeDays old (verified preferred on a tie) — min/knownBad never filter it
//   verified     whether the installed / recommended version has a verified record on this OS.
// An unseen newer version is UNVERIFIED — offered as such, never called supported. Pure; the only
// I/O is loadPolicy's file reads. Version maths: tool-versions.mjs.
import nodeFs from "node:fs";
import { effectivePolicyDoc } from "./lib/compat-policy.mjs";
import { belowFloor } from "./lib/tool-release.mjs";
import { TOOL_IDS, toolById } from "./tool-registry.mjs";
import {
  bumpKind,
  compareParsed,
  isPrerelease,
  parseVersion,
  satisfies,
  trackKey,
} from "./tool-versions.mjs";

export const POLICY_FILE = ".playdreams/tool-compat.json";
export const DEFAULT_MIN_RELEASE_AGE_DAYS = 7;
export const STATUSES = ["unsupported", "outdated-major", "outdated", "current", "unknown"];
const DAY_MS = 86_400_000;
export const TOOL_FIELDS = ["min", "minReleaseAgeDays", "verified", "knownBad", "pairs", "note"];
const PAIR_RULES = ["same-major", "same-minor"];

/** The OS name policy records use: linux | windows | macos. */
export const osName = (platform = process.platform) =>
  platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";

const str = (v) => typeof v === "string" && v.trim() !== "";

/**
 * Drop everything the client does not understand: unknown tool ids, unknown fields, malformed
 * entries. A policy can never inject a command — only data for registered ids survives.
 */
export function sanitizePolicy(doc) {
  const out = {
    serial: Number.isInteger(doc?.serial) ? doc.serial : 0,
    generatedAt: str(doc?.generatedAt) ? doc.generatedAt : null,
    defaults: {
      minReleaseAgeDays: ageOr(doc?.defaults?.minReleaseAgeDays, DEFAULT_MIN_RELEASE_AGE_DAYS),
    },
    tools: {},
  };
  const tools = doc?.tools && typeof doc.tools === "object" ? doc.tools : {};
  for (const id of Object.keys(tools)) {
    const tool = toolById(id);
    const t = tools[id];
    if (!tool || !t || typeof t !== "object") continue;
    const ok = (v) => str(v) && parseVersion(tool.parser, v);
    const e = {}; // built field by field from TOOL_FIELDS only: an injected field never survives
    if (ok(t.min)) e.min = t.min;
    if (Number.isFinite(t.minReleaseAgeDays) && t.minReleaseAgeDays >= 0)
      e.minReleaseAgeDays = t.minReleaseAgeDays;
    if (str(t.note)) e.note = t.note;
    e.verified = (Array.isArray(t.verified) ? t.verified : [])
      .filter((v) => ok(v?.version) && str(v?.os) && Array.isArray(v?.checks))
      .map(({ version, os, node, checks, at }) => ({ version, os, node, checks, at }));
    e.knownBad = (Array.isArray(t.knownBad) ? t.knownBad : [])
      .filter((k) => str(k?.range) && str(k?.os) && str(k?.capability) && str(k?.reason))
      .filter((k) => !openEnded(k.range)) // a range with no upper bound is a cap on every newer version
      .map(({ range, os, capability, reason, confirmedBy }) => ({
        range,
        os,
        capability,
        reason,
        confirmedBy,
      }));
    e.pairs = (Array.isArray(t.pairs) ? t.pairs : [])
      .filter((p) => TOOL_IDS.includes(p?.with) && PAIR_RULES.includes(p?.rule))
      .map(({ with: w, rule }) => ({ with: w, rule }));
    out.tools[id] = e;
  }
  return out;
}

const ageOr = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);

/**
 * Does `range` match every version above some point (no upper bound)? `*`, an empty set, and any
 * `||` alternative made only of `>` / `>=` comparators are open-ended; one with a `<`, `<=` or an
 * exact comparator is bounded. Open-ended knownBad ranges never survive sanitizePolicy.
 */
export function openEnded(range) {
  const r = String(range ?? "").trim();
  if (r === "" || r === "*" || /^x$/i.test(r)) return true;
  return r.split("||").some((set) => {
    const parts = set.trim().split(/\s+/).filter(Boolean);
    return !parts.length || parts.every((p) => /^>/.test(p) || p === "*");
  });
}

/** The effective policy (accepted signed remote, else bundled), sanitized. Fails open to empty. */
export function loadPolicy(root, { fs = nodeFs } = {}) {
  try {
    return sanitizePolicy(effectivePolicyDoc(root, { fs }).doc);
  } catch {
    return sanitizePolicy({});
  }
}

const policyFor = (policy, id) => policy?.tools?.[id] ?? { verified: [], knownBad: [], pairs: [] };

/** knownBad entries that match version `v` on `os` (an entry with os "*" matches every OS). */
export function matchingKnownBad(tool, entry, v, os) {
  return (entry.knownBad ?? []).filter(
    (k) => (k.os === "*" || k.os === os) && satisfies(tool.parser, v, k.range),
  );
}

const isVerified = (tool, entry, v, os) =>
  (entry.verified ?? []).some(
    (r) => r.os === os && compareParsed(tool.parser, parseVersion(tool.parser, r.version), v) === 0,
  );

/** Pair rules this reading breaks, given the other readings by tool id. */
export function brokenPairs(entry, parsed, readingsById = {}) {
  const out = [];
  for (const p of entry.pairs ?? []) {
    const other = readingsById[p.with];
    const otherTool = toolById(p.with);
    const ov = other?.version && parseVersion(otherTool?.parser, other.version);
    if (!ov || !parsed) continue; // the other side is unknown — nothing to judge
    const same =
      p.rule === "same-major"
        ? ov.nums[0] === parsed.nums[0]
        : ov.nums[0] === parsed.nums[0] && ov.nums[1] === parsed.nums[1];
    if (!same) out.push({ with: p.with, rule: p.rule, otherVersion: other.version });
  }
  return out;
}

/**
 * The recommended target from `candidates` ([{version, publishedAt}]), or null. Same track as
 * `installed` under the tool's track rule, never a prerelease, never OLDER than `installed` (an
 * offer is never a downgrade), at least the release age old. `min` and `knownBad` are info only and
 * never filter it. A version with no publish date cannot prove its age and is never chosen.
 */
export function recommendTarget(tool, entry, candidates, { installed, os, now, defaults } = {}) {
  const ageDays = ageOr(entry.minReleaseAgeDays, defaults?.minReleaseAgeDays ?? 7);
  const inst = installed ? parseVersion(tool.parser, installed) : null;
  const track = inst ? trackKey(tool.track, inst) : null;
  const pool = [];
  for (const c of candidates ?? []) {
    const p = parseVersion(tool.parser, c?.version);
    if (!p || isPrerelease(p)) continue;
    if (track && trackKey(tool.track, p) !== track) continue;
    if (inst && compareParsed(tool.parser, p, inst) < 0) continue;
    const t = Date.parse(c.publishedAt ?? "");
    if (!Number.isFinite(t) || now - t < ageDays * DAY_MS) continue;
    pool.push({ version: c.version, parsed: p, verified: isVerified(tool, entry, p, os) });
  }
  pool.sort((a, b) => compareParsed(tool.parser, b.parsed, a.parsed) || b.verified - a.verified);
  return pool[0] ?? null;
}

/**
 * What `tool-currency.mjs install` picks for a tool nothing provides yet: the newest stable version
 * (never a prerelease) at least `ageDays` old. `min` and `knownBad` never filter it — they are info.
 * A version with no publish date cannot prove its age and is skipped. There is no cap of any kind.
 * → the candidate ({version, publishedAt, integrity?}) or null.
 */
export function newestEligible(tool, candidates, { now = Date.now(), ageDays } = {}) {
  const age = ageOr(ageDays, DEFAULT_MIN_RELEASE_AGE_DAYS);
  let best = null;
  for (const c of candidates ?? []) {
    const p = parseVersion(tool?.parser, c?.version);
    if (!p || isPrerelease(p)) continue;
    const t = Date.parse(c.publishedAt ?? "");
    if (!Number.isFinite(t) || now - t < age * DAY_MS) continue;
    if (!best || compareParsed(tool.parser, p, best.parsed) > 0) best = { c, parsed: p };
  }
  return best ? best.c : null;
}

/**
 * The verdict for one reading. `reading` = {id, version, label}; `latest` = the cached upstream
 * [{version, publishedAt}] (null when never fetched). Never throws.
 */
export function assess(
  reading,
  { policy, latest = null, os = osName(), now = Date.now(), readingsById = {} } = {},
) {
  const tool = toolById(reading?.id);
  const base = { id: reading?.id, installed: reading?.version ?? null, reasons: [] };
  if (!tool) return { ...base, status: "unknown", reasons: ["unregistered tool"] };
  const entry = policyFor(policy, reading.id);
  const parsed = reading.version ? parseVersion(tool.parser, reading.version) : null;
  if (!parsed) return { ...base, status: "unknown", reasons: ["no readable installed version"] };

  // INFO only: each reason reads after "<tool> <version> is …"; nothing anywhere enforces one.
  const reasons = [];
  const min = entry.min && parseVersion(tool.parser, entry.min);
  if (min && compareParsed(tool.parser, parsed, min) < 0)
    reasons.push(`below the harness minimum ${entry.min}`);
  if (belowFloor(tool, reading.version))
    reasons.push(`below the security floor ${tool.security.floor} (${tool.security.advisory})`);
  for (const k of matchingKnownBad(tool, entry, reading.version, os))
    reasons.push(`in a known-bad range (${k.capability}): ${k.reason}`);
  for (const b of brokenPairs(entry, parsed, readingsById))
    reasons.push(
      `off the pair rule (${b.rule.replace("-", " ")} with ${b.with} ${b.otherVersion})`,
    );

  const rec = latest
    ? recommendTarget(tool, entry, latest, {
        installed: reading.version,
        os,
        now,
        defaults: policy?.defaults,
      })
    : null;
  const out = {
    ...base,
    reasons,
    installedVerified: isVerified(tool, entry, parsed, os),
    recommended: rec?.version ?? null,
    recommendedVerified: rec?.verified ?? false,
    bump: null,
    note: entry.note ?? null,
  };
  if (reasons.length) return { ...out, status: "unsupported" };
  if (!latest) return { ...out, status: "unknown", reasons: ["upstream versions not cached yet"] };
  if (rec && compareParsed(tool.parser, rec.parsed, parsed) > 0) {
    const bump = bumpKind(parsed, rec.parsed);
    return { ...out, bump, status: bump === "major" ? "outdated-major" : "outdated" };
  }
  return { ...out, status: "current" };
}

/** The newest stable version above the project's track (Godot: a new minor), or null. */
export function newerTrack(tool, latest, installed) {
  const inst = parseVersion(tool?.parser, installed);
  if (!inst || !Array.isArray(latest)) return null;
  const key = trackKey(tool.track, inst);
  let best = null;
  for (const c of latest) {
    const p = parseVersion(tool.parser, c?.version);
    if (!p || isPrerelease(p) || trackKey(tool.track, p) === key) continue;
    if (compareParsed(tool.parser, p, inst) <= 0) continue;
    if (!best || compareParsed(tool.parser, p, best.parsed) > 0)
      best = { version: c.version, parsed: p };
  }
  return best ? { version: best.version, track: trackKey(tool.track, best.parsed) } : null;
}
