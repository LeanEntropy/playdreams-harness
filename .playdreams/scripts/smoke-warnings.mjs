// The boot-smoke's WARNING consumer (I: "a runtime warning nobody reads is not a gate").
//
// Godot's `push_warning` / engine `WARNING:` output used to be scanned by nothing at all: the
// smoke gate scanned only ERROR lines, so a game emitting real runtime warnings (five flat or
// missing colour families, a missing resource that silently falls back) passed the gate GREEN
// and shipped visibly broken.
//
// The rule now: every warning line in the engine output must be EXPLICITLY tolerated by the
// allowlist, or the smoke fails. The allowlist is DATA, in two layers:
//   1. `.playdreams/scripts/smoke-warning-allowlist.json` — the shipped default. Deliberately
//      tiny: only warnings that are an artifact of the headless/import ENVIRONMENT, never of the
//      game. Harness-owned (managed hash scope), so a project's local edit survives an update.
//   2. `.playdreams/config.json` -> `smokeWarnings.allow` — the PROJECT's extension, appended to
//      the default. Project-owned (the installer never rewrites config.json).
// Growing the allowlist is the intended remedy for a benign warning; silencing the consumer is
// not. Err toward failing loudly.
//
// Verdict contract (`_verdict-contract.md`): pass / fail / unverifiable. An unreadable allowlist
// is an ABSENT INPUT — `unverifiable`, never a pass, and it fails the smoke rather than quietly
// tolerating every warning it could not judge.
import { readFileSync } from "node:fs";
import path from "node:path";
import { readJsonSafe, repoRoot as repoRootFrom } from "./paths.mjs";

export const HARNESS_ROOT = repoRootFrom(import.meta.url);
export const ALLOWLIST_FILE = ".playdreams/scripts/smoke-warning-allowlist.json";
export const PROJECT_CONFIG = ".playdreams/config.json";

// A trimmed output line that means "the engine warned about something at runtime".
// `USER WARNING:` is what push_warning() prints; `WARNING:` is the engine's own;
// `SCRIPT WARNING:` is the GDScript analyzer's.
const WARNING_RE = /^(SCRIPT WARNING:|USER WARNING:|WARNING:)/;

// Pure: the warning lines in combined process output.
export function scanForWarnings(output) {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => WARNING_RE.test(l));
}

// Pure: normalize one allowlist entry to { test(line), label }. An entry is
//   { "match": "<case-insensitive substring>", "reason": "<why it is benign>" }
// or
//   { "regex": "<JS regex source>", "flags": "i", "reason": "..." }.
// An entry that is neither is a DATA ERROR: it is reported, never silently dropped
// (a typo'd key would otherwise widen nothing while looking like it tolerates something).
export function compileEntry(entry) {
  if (!entry || typeof entry !== "object")
    return { error: `allowlist entry is not an object: ${JSON.stringify(entry)}` };
  const label = String(entry.reason ?? "").trim() || "(no reason given)";
  if (typeof entry.match === "string" && entry.match.length > 0) {
    const needle = entry.match.toLowerCase();
    return { test: (line) => line.toLowerCase().includes(needle), label, source: entry.match };
  }
  if (typeof entry.regex === "string" && entry.regex.length > 0) {
    try {
      const re = new RegExp(entry.regex, typeof entry.flags === "string" ? entry.flags : "");
      return { test: (line) => re.test(line), label, source: `re:${entry.regex}` };
    } catch (e) {
      return { error: `allowlist regex is invalid (${entry.regex}): ${e?.message ?? e}` };
    }
  }
  return { error: `allowlist entry has neither "match" nor "regex": ${JSON.stringify(entry)}` };
}

// Pure: compile a raw entry array. Returns { rules, errors } — errors are surfaced, not swallowed.
export function compileAllowlist(entries) {
  const rules = [];
  const errors = [];
  for (const e of entries ?? []) {
    const c = compileEntry(e);
    if (c.error) errors.push(c.error);
    else rules.push(c);
  }
  return { rules, errors };
}

// Load the two data layers from disk. Returns
//   { ok, rules, errors, sources }  — ok:false means the DEFAULT list could not be read at all
// (an absent input: the caller turns that into `unverifiable`).
export function loadWarningAllowlist(root = HARNESS_ROOT, { readFile = readFileSync } = {}) {
  const sources = [];
  const errors = [];
  let raw;
  try {
    raw = JSON.parse(String(readFile(path.join(root, ALLOWLIST_FILE), "utf8")));
  } catch (e) {
    return {
      ok: false,
      rules: [],
      sources,
      errors: [`could not read ${ALLOWLIST_FILE}: ${e?.message ?? e}`],
    };
  }
  if (!Array.isArray(raw?.allow))
    return {
      ok: false,
      rules: [],
      sources,
      errors: [`${ALLOWLIST_FILE} has no "allow" array — the default allowlist is unreadable.`],
    };
  sources.push(ALLOWLIST_FILE);
  const base = compileAllowlist(raw.allow);
  errors.push(...base.errors);
  const rules = [...base.rules];
  // Layer 2: the project's own extension. Absent is normal (most projects add nothing).
  const cfg = readJsonSafe(path.join(root, PROJECT_CONFIG), null);
  const projectEntries = cfg?.smokeWarnings?.allow;
  if (Array.isArray(projectEntries) && projectEntries.length > 0) {
    const ext = compileAllowlist(projectEntries);
    errors.push(...ext.errors.map((m) => `${PROJECT_CONFIG}: ${m}`));
    rules.push(...ext.rules);
    sources.push(`${PROJECT_CONFIG} (smokeWarnings.allow)`);
  }
  return { ok: true, rules, sources, errors };
}

// Cached default — smokeVerdict() is called per run, and the data does not change mid-process.
let _cached = null;
export function defaultWarningAllowlist(root = HARNESS_ROOT) {
  if (_cached === null) _cached = loadWarningAllowlist(root);
  return _cached;
}
export function resetWarningAllowlistCache() {
  _cached = null;
}

export const MAX_REPORTED_OFFENDERS = 10;

// Pure: the warning verdict for one run's output.
//   status "pass"          — every warning line (possibly zero) is explicitly allowlisted
//          "fail"          — at least one warning nobody has declared benign
//          "unverifiable"  — the allowlist itself could not be read: the warnings were NOT judged
// `checked` is the number of warning lines scanned (the denominator the verdict rests on).
// The `ok` field is what the smoke gate consumes — `unverifiable` is NEVER ok.
export function warningVerdict({ output, allowlist }) {
  const warnings = scanForWarnings(output);
  if (allowlist?.ok !== true) {
    return {
      status: "unverifiable",
      ok: false,
      checked: warnings.length,
      allowed: 0,
      offenders: warnings.slice(0, MAX_REPORTED_OFFENDERS),
      note:
        `boot-smoke could not judge ${warnings.length} engine warning line(s): the warning ` +
        `allowlist is unreadable (${(allowlist?.errors ?? ["no allowlist supplied"]).join("; ")}). ` +
        `An unjudged warning set is UNVERIFIABLE, never a pass — restore ${ALLOWLIST_FILE}.`,
    };
  }
  const offenders = [];
  let allowed = 0;
  for (const line of warnings) {
    if (allowlist.rules.some((r) => r.test(line))) allowed += 1;
    else offenders.push(line);
  }
  const v = {
    status: offenders.length === 0 ? "pass" : "fail",
    ok: offenders.length === 0,
    checked: warnings.length,
    allowed,
    offenders: offenders.slice(0, MAX_REPORTED_OFFENDERS),
  };
  if (allowlist.errors.length > 0) v.dataErrors = allowlist.errors; // a malformed entry is reported even on a pass
  if (offenders.length > 0)
    v.note =
      `boot-smoke saw ${offenders.length} engine warning(s) nobody has declared benign ` +
      `(${allowed} of ${warnings.length} were allowlisted). A runtime warning the gate ignores is ` +
      `how a visibly broken game ships green. FIX the warning; if it is genuinely benign, add an ` +
      `entry with a reason to ${PROJECT_CONFIG} -> smokeWarnings.allow. First offender: ` +
      `${offenders[0]}`;
  return v;
}
