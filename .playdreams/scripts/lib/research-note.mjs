// RESEARCH NOTE HEADER — a research deliverable is a note file, not a lesson:
// `.playdreams/var/<role>/research/<slug>.md`, a fixed header then free text. This module reads the
// header and computes the note's review-by date; it never reads the body. Pure.
//
//   question: <one line>
//   summary: <one line, <= 300 chars>
//   class: market|engine|design
//   accessed: YYYY-MM-DD
//   engineVersion: <scope-state engine.engineVersion; engine class only>
//   sources:
//   - <URL> | <title> | <YYYY-MM-DD>
//   finding: <optional; one project-free claim> [src=<n>[,<n>...]]
//
// The header ends at the first blank line (an optional `---` fence around it is allowed). Review-by:
// market 6 months, engine 12 months or as soon as the project's engine version differs, design never.
import { CLAIM_MAX } from "./field-knowledge-nomination.mjs";
import { FINDING_CLASSES, reviewByDate } from "./research-finding.mjs";

export const SUMMARY_MAX = 300;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = ["question", "summary", "class", "accessed", "engineVersion", "finding"];
const SRC_RE = /^(.*?)\s*\[src=(\d+(?:\s*,\s*\d+)*)\]\s*$/;

/** The header lines of a note (fence and leading blank lines skipped). */
function headerLines(text) {
  const lines = String(text ?? "")
    .replace(/^﻿/, "")
    .split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const fenced = lines[i]?.trim() === "---";
  if (fenced) i++;
  const out = [];
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (fenced ? l.trim() === "---" : !l.trim()) break;
    out.push(l);
  }
  return out;
}

/**
 * `{ header, errors }`. header = { question, summary, class, accessed, engineVersion, sources:
 * [{ url, title, accessed }], finding: { claim, src: [n…] } | null }. Never throws.
 */
export function parseNote(text) {
  const h = { sources: [], finding: null };
  const errors = [];
  let inSources = false;
  let findingText = null;
  for (const raw of headerLines(text)) {
    const line = raw.trim();
    if (inSources && line.startsWith("- ")) {
      const [url = "", title = "", accessed = ""] = line
        .slice(2)
        .split("|")
        .map((s) => s.trim());
      if (!/^\S+:\/\/\S+$/.test(url)) errors.push(`source ${h.sources.length + 1} has no URL`);
      if (!DATE_RE.test(accessed)) errors.push(`source ${h.sources.length + 1} has no date`);
      h.sources.push({ url, title, accessed });
      continue;
    }
    inSources = false;
    const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] === "sources") {
      inSources = true;
      continue;
    }
    if (!KEYS.includes(m[1])) continue;
    if (m[1] === "finding") findingText = m[2];
    else h[m[1]] = m[2];
  }
  for (const k of ["question", "summary", "class", "accessed"])
    if (!h[k]) errors.push(`missing ${k}`);
  if (h.summary && h.summary.length > SUMMARY_MAX)
    errors.push(`summary is longer than ${SUMMARY_MAX} characters`);
  if (h.class && !FINDING_CLASSES.includes(h.class))
    errors.push(`class must be one of ${FINDING_CLASSES.join("|")}`);
  if (h.accessed && !DATE_RE.test(h.accessed)) errors.push("accessed must be YYYY-MM-DD");
  if (!h.sources.length) errors.push("no source");
  if (findingText !== null) {
    const f = SRC_RE.exec(findingText);
    if (!f) errors.push("a finding: line names its sources with [src=<n>]");
    else {
      const src = [...new Set(f[2].split(",").map((n) => Number(n.trim())))];
      const claim = f[1].trim();
      if (src.some((n) => n < 1 || n > h.sources.length))
        errors.push(`finding cites a source the note does not list (1..${h.sources.length})`);
      if (!claim) errors.push("the finding has no claim");
      if (claim.length > CLAIM_MAX)
        errors.push(`the finding is longer than ${CLAIM_MAX} characters`);
      h.finding = { claim, src };
    }
  }
  return { header: h, errors };
}

/**
 * `{ reviewBy, stale }` for a parsed header: market +6 months, engine +12 months (stale at once when
 * the project's engine version differs from the header's), design `null` and never stale.
 */
export function reviewBy(header, projectEngineVersion, today) {
  const date = reviewByDate(header?.class, header?.accessed);
  const day = String(today ?? "").slice(0, 10);
  if (header?.class === "design" || !date) return { reviewBy: null, stale: false };
  const moved =
    header.class === "engine" &&
    Boolean(header.engineVersion) &&
    Boolean(projectEngineVersion) &&
    String(header.engineVersion) !== String(projectEngineVersion);
  return { reviewBy: date, stale: moved || day > date };
}
