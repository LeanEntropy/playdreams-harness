// The RESOLUTION half of a harvest: what a human decided about each insight, written where it
// survives. A harvest names its verdicts in the `.ids` file it feeds to `--archive --ids`, and
// until now that text was discarded on the way in (the fingerprint was all `parseIdList` kept),
// so "prose that nothing checks" could never be counted — the one class doctrine Non-negotiable
// #8 exists to shrink. This module gives the trailing text a grammar and stamps the parsed
// verdict onto the archived row as a `resolution` block:
//
//   <sha1> <verdict> [form=hook|test|validator|schema|prose] [check=<path>] [surface=harness|runtime] [note …]
//   verdict ∈ adopt | adapt | refuse | defer | shipped | undecidable
//
// The CLI enforces SHAPE (a known verdict, a check that exists where its form says); a human
// enforces meaning; `--report` tallies the archive so the share of unchecked prose is a number.
// Pure: no fs — `exists` is injected. Imports the lifecycle (never the reverse).
import { archiveLines, normLines } from "./insights-lifecycle.mjs";

export const VERDICTS = ["adopt", "adapt", "refuse", "defer", "shipped", "undecidable"];
export const FORMS = ["hook", "test", "validator", "schema", "prose"];
export const SURFACES = ["harness", "runtime"];
// A verdict that ADOPTS something in prose must name the check the prose points at.
const NEEDS_CHECK_WHEN_PROSE = new Set(["adopt", "adapt", "shipped"]);
// Where a check of each form lives. `prose` names the code its sentence points at, so any `.mjs`.
const FORM_LOCATION = {
  test: (p) => p.endsWith(".test.mjs"),
  hook: (p) => p.startsWith(".playdreams/hooks/") && p.endsWith(".mjs"),
  validator: (p) => p.startsWith(".playdreams/scripts/") && p.endsWith(".mjs"),
  schema: (p) => p.startsWith(".playdreams/scripts/") && p.endsWith(".mjs"),
  prose: (p) => p.endsWith(".mjs"),
};
const KEYS = ["form", "check", "surface"];

/**
 * One entry per fingerprint line: `{lineNo, fingerprint, verdict, form, check, surface, note}`.
 * A bare `<sha1>` line has `verdict: null`. A tail that does not parse carries `error`. Comments
 * (`#`) and blanks are skipped; a line without a leading sha1 is ignored (as parseIdList does).
 */
export function parseIdVerdicts(text) {
  const out = [];
  const raw = String(text).split(/\r?\n/);
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i].trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([0-9a-f]{40})(?:\s+(.*))?$/i.exec(line);
    if (!m) continue;
    const e = { lineNo: i + 1, fingerprint: m[1].toLowerCase(), verdict: null, note: "" };
    const tail = (m[2] ?? "").trim();
    if (!tail) {
      out.push(e);
      continue;
    }
    const tokens = tail.split(/\s+/);
    const first = tokens.shift();
    if (!VERDICTS.includes(first)) {
      e.error = `unknown verdict "${first}" (one of: ${VERDICTS.join(", ")})`;
      out.push(e);
      continue;
    }
    e.verdict = first;
    const note = [];
    for (const t of tokens) {
      const kv = /^([a-z]+)=(.+)$/.exec(t);
      if (kv && KEYS.includes(kv[1])) e[kv[1]] = kv[2].replaceAll("\\", "/");
      else note.push(t);
    }
    e.note = note.join(" ");
    out.push(e);
  }
  return out;
}

/** Every problem that makes the file unfit to archive, each naming its line. Empty = fine. */
export function validateResolutions(entries, { exists = () => false } = {}) {
  const problems = [];
  const annotated = entries.filter((e) => e.verdict || e.error);
  const at = (e, msg) => problems.push(`ids line ${e.lineNo}: ${msg}`);
  if (annotated.length)
    for (const e of entries.filter((x) => !x.verdict && !x.error))
      at(e, "bare fingerprint in an annotated file — give every line a verdict, or none");
  for (const e of entries) {
    if (e.error) {
      at(e, e.error);
      continue;
    }
    if (!e.verdict) continue;
    if (e.form !== undefined && !FORMS.includes(e.form))
      at(e, `unknown form "${e.form}" (one of: ${FORMS.join(", ")})`);
    if (e.surface !== undefined && !SURFACES.includes(e.surface))
      at(e, `unknown surface "${e.surface}" (one of: ${SURFACES.join(", ")})`);
    if (NEEDS_CHECK_WHEN_PROSE.has(e.verdict) && e.form === "prose" && !e.check)
      at(
        e,
        `${e.verdict} form=prose needs check=<path> — the code that fails when the prose is ignored; ` +
          "if nothing could, the verdict is undecidable",
      );
    if (e.check !== undefined) {
      if (!exists(e.check)) at(e, `check=${e.check} does not exist`);
      else if (e.form && FORM_LOCATION[e.form] && !FORM_LOCATION[e.form](e.check))
        at(e, `check=${e.check} is not where a ${e.form} lives`);
      else if (!e.form && !e.check.endsWith(".mjs")) at(e, `check=${e.check} is not code`);
    }
  }
  return problems;
}

/** The `resolution` block each annotated entry becomes. Bare entries are absent from the map. */
export function resolutionsFrom(entries, { at = "", harvest = "" } = {}) {
  const map = new Map();
  for (const e of entries) {
    if (!e.verdict) continue;
    const block = { verdict: e.verdict };
    for (const k of KEYS) if (e[k] !== undefined) block[k] = e[k];
    if (e.note) block.note = e.note;
    if (at) block.at = at;
    if (harvest) block.harvest = harvest;
    map.set(e.fingerprint, block);
  }
  return map;
}

/**
 * The whole `--archive --ids` step, minus the file I/O: parse, validate, then archive with the
 * verdicts stamped on. `{ problems }` when the file is unfit (nothing archived); `{ result }`
 * otherwise, in archiveLines' shape. A bare-only file archives exactly as before.
 */
export function archiveWithIds(
  idsText,
  activeText,
  archiveText,
  { exists, now = () => new Date().toISOString(), harvest = "" } = {},
) {
  const entries = parseIdVerdicts(idsText);
  if (!entries.length) return { problems: ["no fingerprints parsed from the ids file"] };
  const problems = validateResolutions(entries, { exists });
  if (problems.length) return { problems };
  const fingerprints = new Set(entries.map((e) => e.fingerprint));
  const resolutions = resolutionsFrom(entries, { at: now(), harvest });
  return {
    problems: [],
    result: archiveLines(activeText, archiveText, { fingerprints, resolutions }),
  };
}

/** `--report` lines over the processed archive: verdict × form counts, and what carries none. */
export function renderResolutionTally(processedText) {
  const rows = [];
  for (const line of normLines(processedText)) {
    try {
      rows.push(JSON.parse(line));
    } catch {
      rows.push(null);
    }
  }
  const resolved = rows.filter((r) => r?.resolution?.verdict);
  const head = `## resolutions (archived: ${rows.length}; resolved: ${resolved.length}; unresolved: ${rows.length - resolved.length})`;
  if (!resolved.length)
    return [head, "  none recorded — annotate the harvest .ids file (see _harness-insights.md)"];
  const counts = new Map();
  for (const r of resolved) {
    const key = r.resolution.form
      ? `${r.resolution.verdict}/${r.resolution.form}`
      : r.resolution.verdict;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${k} ${n}`);
  return [head, `  ${parts.join(" · ")}`];
}
