// The pure text/log layer of the harness-insights lifecycle: fingerprinting, harvest merge,
// archive (the "reset" step) and the queue-staleness check. No fs, no CLI, no policy —
// harness-insights.mjs owns the schema, the CLI and the writes, and re-exports everything here.
// Split out of harness-insights.mjs to keep both files under the 300-line cap.

import { createHash } from "node:crypto";
import { fieldTags, promotedTag } from "./insights-schema.mjs";

// Most-recent-N retention for the processed archive (the one place a hard delete is allowed).
export const PROCESSED_CAP = 500;

// Normalize a category+observation pair to a canonical form for dedup: lowercase,
// strip punctuation to spaces, collapse whitespace, trim. Pure + deterministic.
export function normalizeInsightText(category, observation) {
  return `${category ?? ""} ${observation ?? ""}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Stable content fingerprint (sha1 hex of the normalized text). Same observation with
// different whitespace/case/punctuation collapses to the same fingerprint.
export function fingerprintInsight(category, observation) {
  return createHash("sha1").update(normalizeInsightText(category, observation)).digest("hex");
}

// Trimmed non-empty lines of a jsonl text. One definition for every consumer below.
export function normLines(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

// Per-line view of a jsonl log: the raw line, its fingerprint (stored, else computed) and
// its ts. An unparseable line is kept with fingerprint/ts null so nothing is ever dropped
// silently — callers decide what to do with it.
export function fingerprintedLines(text) {
  return normLines(text).map((line) => {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      return { line, fingerprint: null, ts: null };
    }
    return {
      line,
      fingerprint: rec.fingerprint || fingerprintInsight(rec.category, rec.observation),
      ts: rec.ts || null,
    };
  });
}

// Collect the fingerprints already present in a jsonl text.
export function fingerprintsFromText(text) {
  return new Set(fingerprintedLines(text).flatMap((e) => (e.fingerprint ? [e.fingerprint] : [])));
}

// Merge incoming jsonl lines into existing, skipping exact duplicates. Used by
// --export to harvest a project's insights into the harness's central log.
export function mergeInsightLines(existingText, incomingText) {
  const existing = normLines(existingText);
  const seen = new Set(existing);
  const added = normLines(incomingText).filter((l) => !seen.has(l));
  const all = [...existing, ...added];
  return { text: all.length ? all.join("\n") + "\n" : "", added: added.length };
}

// The source text for a local --export, compaction-safe: the union (deduped) of the
// ACTIVE and PROCESSED logs. Central sync compacts already-sent lines out of the active
// log into the processed archive, so harvesting the active log alone would miss them —
// reading both keeps a full local harvest correct after a sync.
export function exportSource(activeText, processedText) {
  return mergeInsightLines(activeText, processedText).text;
}

// Parse an --ids file into a fingerprint Set: one sha1 per line, '#' comments and blank
// lines skipped, trailing text after the hash ignored so a harvest can annotate each row.
export function parseIdList(text) {
  const set = new Set();
  for (const raw of normLines(text)) {
    if (raw.startsWith("#")) continue;
    const m = /^[0-9a-f]{40}/i.exec(raw);
    if (m) set.add(m[0].toLowerCase());
  }
  return set;
}

// Move PROCESSED lines out of the active log into a deduped archive — the "reset" step of
// the lifecycle. With `fingerprints` (a Set) ONLY those entries move and every other line
// STAYS ACTIVE, so a harvest can archive what it resolved without eating still-open work;
// an unparseable line never matches a fingerprint and is therefore kept. Without the set
// every line moves (the full reset). With `resolutions` (a Map fingerprint -> block, from
// insights-resolution.mjs) each moved row is re-serialised carrying that block as `resolution`
// — the harvest's verdict lands on the archived record, not in a sidecar that dies with the
// checkout. Pure: returns the two new texts.
export function archiveLines(
  activeText,
  existingArchiveText = "",
  { fingerprints = null, resolutions = null } = {},
) {
  const entries = fingerprintedLines(activeText);
  const hit = (e) =>
    fingerprints ? Boolean(e.fingerprint && fingerprints.has(e.fingerprint)) : true;
  const stamp = (e) => {
    const block = e.fingerprint && resolutions?.get(e.fingerprint);
    if (!block) return e.line;
    try {
      return JSON.stringify({ ...JSON.parse(e.line), resolution: block });
    } catch {
      return e.line;
    }
  };
  const moved = entries.filter(hit).map(stamp);
  const kept = entries.filter((e) => !hit(e)).map((e) => e.line);
  const existing = normLines(existingArchiveText);
  const seen = new Set(existing);
  const added = moved.filter((l) => !seen.has(l));
  const all = [...existing, ...added];
  return {
    archiveText: all.length ? all.join("\n") + "\n" : "",
    activeText: kept.length ? kept.join("\n") + "\n" : "",
    movedCount: moved.length,
    addedCount: added.length,
    keptCount: kept.length,
  };
}

// Factual one-line state of the two logs. Deliberately NOT a warning: an old entry in the
// active queue is the normal shape of open work, so age alone cannot mean "you forgot to
// archive". Keeping this line always-true is what makes it worth reading.
export function queueStatus(activeText, processedText, { now = () => new Date() } = {}) {
  const active = fingerprintedLines(activeText);
  const archived = fingerprintedLines(processedText).length;
  if (!active.length) return `queue: empty · archived: ${archived}`;
  const oldest = active.reduce((min, e) => (e.ts && (!min || e.ts < min) ? e.ts : min), null);
  const age = oldest ? `, ${Math.floor((now() - new Date(oldest)) / 86_400_000)}d old` : "";
  return `queue: ${active.length} active${oldest ? ` (oldest ${oldest.slice(0, 10)}${age})` : ""} · archived: ${archived}`;
}

// The sound "you forgot the reset" check: entries a recorded harvest already CLASSIFIED that
// are still sitting in the active queue. `idsText` is the harvest's own --ids file, so this
// has no false positives (unlike any age heuristic — legitimately-open work is often the
// oldest thing in the log) and self-clears the moment the archive runs.
export function classifiedStillActive(activeText, idsText) {
  const classified = parseIdList(idsText);
  if (!classified.size) return [];
  return fingerprintedLines(activeText)
    .filter((e) => e.fingerprint && classified.has(e.fingerprint))
    .map((e) => e.fingerprint);
}

// Compact the active insights log after a successful sync: MOVE the first `sentCount`
// (already-shipped) lines into the processed archive (deduped by exact string), KEEP the
// rest (lines appended mid-flight) as the new active log, and ring-buffer the archive to
// the most recent `cap` lines (the only hard delete). Pure: returns the two new texts.
// Guards: sentCount <= 0 moves nothing; sentCount >= active length moves everything.
export function compactInsights(
  activeText,
  processedText,
  sentCount,
  { cap = PROCESSED_CAP } = {},
) {
  const active = normLines(activeText);
  const n = Math.max(0, Math.min(Math.trunc(Number(sentCount) || 0), active.length));
  const sent = active.slice(0, n);
  const kept = active.slice(n);
  let processed = normLines(mergeInsightLines(processedText, sent.join("\n")).text);
  if (cap > 0 && processed.length > cap) processed = processed.slice(processed.length - cap);
  return {
    activeText: kept.length ? kept.join("\n") + "\n" : "",
    processedText: processed.length ? processed.join("\n") + "\n" : "",
  };
}

// ── cross-project recurrence (the harvest-side half of project→harness promotion) ──────────
// A `this-project` insight is one project's finding. The same finding arriving from a SECOND
// project is evidence the harness has a general gap, and that is decidable — so it is grouped
// here rather than left to a reader's memory. A single project cannot run this: it sees only its
// own queue. It runs in the HARNESS repo, after `--export` merges the projects' queues.
//
// Identity, not directory: entries are grouped by `projectIdentity` (project-identity.mjs) and
// only fall back to the directory-derived `project` when a line predates that field. A project
// reinstalled or cloned into a second directory therefore counts ONCE, which is exactly the
// false recurrence this rule would otherwise invent.
export const RECURRENCE_MIN_PROJECTS = 2;
// SAME-DAY DECORRELATION. Two identities whose entries for one fingerprint all land within a day
// of each other are far more likely one project seen twice (a clone or a reinstall that changed
// the name/remote) than two independent findings. So for the ≥2 rule, exactly two identities
// count as two only when their EARLIEST entries are more than this far apart; three or more
// identities count on their own (a same-day triple is not a clone pair).
export const RECURRENCE_DECORRELATION_MS = 24 * 3600 * 1000;

/** How many INDEPENDENT projects a group's identities amount to (see the constant above). */
export function independentProjects(firstSeen) {
  const ids = [...firstSeen.keys()];
  if (ids.length >= 3) return ids.length;
  if (ids.length < 2) return ids.length;
  const [a, b] = ids.map((k) => firstSeen.get(k));
  // A row with no parseable timestamp cannot prove separation — it counts as correlated.
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.abs(a - b) > RECURRENCE_DECORRELATION_MS ? 2 : 1;
}

export function promotionGroups(text, { min = RECURRENCE_MIN_PROJECTS } = {}) {
  const by = new Map();
  for (const line of normLines(text)) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.scope !== "this-project") continue;
    const fp = rec.fingerprint || fingerprintInsight(rec.category, rec.observation);
    if (!by.has(fp))
      by.set(fp, {
        fingerprint: fp,
        category: rec.category,
        observation: rec.observation,
        firstSeen: new Map(),
        count: 0,
      });
    const g = by.get(fp);
    g.count++;
    const id = String(rec.projectIdentity || rec.project || "");
    const t = Date.parse(rec.ts ?? "");
    const prev = g.firstSeen.get(id);
    if (prev === undefined || (Number.isFinite(t) && (!Number.isFinite(prev) || t < prev)))
      g.firstSeen.set(id, t);
  }
  return [...by.values()]
    .map(({ firstSeen, ...g }) => ({
      ...g,
      projects: [...firstSeen.keys()].sort(),
      independent: independentProjects(firstSeen),
    }))
    .filter((g) => g.independent >= min)
    .sort(
      (a, b) =>
        b.projects.length - a.projects.length ||
        String(a.observation).localeCompare(String(b.observation)),
    );
}

/** The `--promotions` view: what recurred, how often, and in which projects. */
export function renderPromotions(text, opts = {}) {
  const groups = promotionGroups(text, opts);
  if (!groups.length)
    return ["[insight] no cross-project recurrence — no this-project insight from 2+ projects"];
  const out = [
    `[insight] ${groups.length} promotion candidate(s) — a this-project insight seen from 2+ project identities`,
  ];
  for (const g of groups)
    out.push(
      `  [${g.category}] ${g.projects.length} projects (${g.projects.join(", ")}), ${g.count} entr${g.count === 1 ? "y" : "ies"}`,
      `    ${g.observation}`,
      `    fingerprint ${g.fingerprint}`,
    );
  return out;
}

// A blank line before each section head, kept out of the template so the source stays one line.
const BLANK = "\n";

// ── the --report rendering ─────────────────────────────────────────────────────────────────
// Text in, lines out: the CLI owns the files and the reminders, this owns what they read like.

/** Group jsonl lines by category for a quick report. */
export function reportInsights(text) {
  const by = {};
  for (const line of normLines(text)) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!by[rec.category]) by[rec.category] = [];
    by[rec.category].push(rec);
  }
  return by;
}

export function renderReport(activeText, processedText, { categories = [], reminders = [] } = {}) {
  // The reset step is the one humans forget, so the queue's state leads every report.
  const out = [`[insight] ${queueStatus(activeText, processedText)}`, ...reminders];
  const by = reportInsights(activeText);
  for (const cat of categories) {
    const items = by[cat] || [];
    if (!items.length) continue;
    out.push(`${BLANK}## ${cat} (${items.length})`);
    for (const r of items)
      out.push(
        `  [${r.severity}]${r.harnessVersion ? ` (v${r.harnessVersion})` : ""}${fieldTags(r)}${promotedTag(r)} ${r.observation}${r.suggestion ? ` -> ${r.suggestion}` : ""}`,
      );
  }
  // scope=this-project is accepted but not harness doctrine yet — listed apart as the promotion
  // candidates a human decides on; `--promotions` is the same field read across projects.
  const local = Object.values(by)
    .flat()
    .filter((r) => r.scope === "this-project");
  if (local.length) {
    out.push(`${BLANK}## this-project (${local.length}) — promotion candidates`);
    for (const r of local) out.push(`  [${r.category}]${fieldTags(r)} ${r.observation}`);
  }
  return out;
}
