// The record model behind per-agent memory replay: a log's droppable UNIT is a "## "-delimited
// entry (what lesson-routes.renderLogEntry writes), and each carries OPTIONAL id/status/supersedes/
// expires metadata. Absent metadata is grandfathered (approved, never-expires) — no log is migrated.
// Pure — node builtins only, no fs, no writes. "chars" everywhere = UTF-16 code units.
// Canonicalize EVERY Unicode line terminator (CRLF, bare CR, LS/PS, NEL) to "\n" so line-oriented
// steps (record split, AUTO split, defang, "> " quoting, budgeting) can never be bypassed by an exotic
// separator hiding an imperative past its quote or the AUTO_MARK past its detector. Pure.
const LINE_TERMINATORS = /\r\n|\r|\u2028|\u2029|\u0085/g;
export function normalizeNewlines(s) {
  return String(s ?? "").replace(LINE_TERMINATORS, "\n");
}

// Quote every line with "> " so source text (record bodies AND pinned lines) reads as DATA. Idempotent.
export function quoteAsData(s) {
  return String(s ?? "")
    .split("\n")
    .map((l) => (l.startsWith(">") ? l : `> ${l}`))
    .join("\n");
}

// Keep whole lines from the top of `s` until the next would exceed `room` chars (never mid-line).
export function keepLines(s, room) {
  if (room <= 0) return "";
  const out = [];
  let used = 0;
  for (const line of String(s).split("\n")) {
    const add = out.length ? line.length + 1 : line.length;
    if (used + add > room) break;
    out.push(line);
    used += add;
  }
  return out.join("\n");
}

// A real calendar date in strict YYYY-MM-DD (rejects "not-a-date" AND 2026-13-45).
export function isValidYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const [y, m, d] = String(s).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const HEADING = /^## .*/;
const META = /^<!--\s*meta:\s*(.*?)\s*-->\s*$/;
const NUMBERED = /^##\s+(\d+)\.\s/;
const PARENID = /\(([^)]+)\)\s*$/;

export function splitRecords(md) {
  const lines = String(md ?? "").split("\n");
  const firstHeading = lines.findIndex((l) => HEADING.test(l));
  const preamble =
    firstHeading < 0
      ? lines.join("\n").replace(/\s+$/, "")
      : lines.slice(0, firstHeading).join("\n").replace(/\s+$/, "");
  const records = [];
  let cur = null;
  const flush = () => {
    if (cur)
      records.push({
        heading: cur.heading,
        raw: cur.buf.join("\n"),
        body: cur.body.join("\n").trim(),
        index: records.length,
      });
  };
  for (let i = firstHeading < 0 ? lines.length : firstHeading; i < lines.length; i++) {
    const l = lines[i];
    if (HEADING.test(l)) {
      flush();
      cur = { heading: l, buf: [l], body: [] };
      continue;
    }
    if (cur) {
      cur.buf.push(l);
      cur.body.push(l);
    }
  }
  flush();
  return { preamble, records };
}

export function deriveId(record, logBase) {
  const n = NUMBERED.exec(record.heading);
  if (n) return `${logBase}#${n[1]}`;
  const p = PARENID.exec(record.heading);
  if (p) return p[1].trim();
  return `${logBase}#ord${(record.index ?? 0) + 1}`;
}

// The optional meta line, if present anywhere in the record body.
function metaLine(record) {
  return String(record.raw ?? "")
    .split("\n")
    .map((l) => META.exec(l))
    .find(Boolean);
}

export function parseRecordMeta(record, logBase) {
  const line = metaLine(record);
  const base = {
    id: deriveId(record, logBase),
    status: "approved",
    supersedes: null,
    expires: null,
    aliases: [],
  };
  if (!line) return base;
  const out = { ...base };
  for (const tok of line[1].split(/\s+/)) {
    const eq = tok.indexOf("=");
    if (eq < 0) continue;
    const k = tok.slice(0, eq);
    const v = tok.slice(eq + 1);
    if (k === "id" && v && v !== "-") out.id = v;
    else if (k === "status" && v) out.status = v;
    else if (k === "supersedes") out.supersedes = v === "-" ? null : v;
    else if (k === "expires") out.expires = v === "-" ? null : v;
    else if (k === "aliases")
      out.aliases =
        v === "-"
          ? []
          : v
              .split(",")
              .map((a) => a.trim().toLowerCase())
              .filter(Boolean);
  }
  return out;
}

// A retrieval alias: one word of letters, digits or "-", at most 24 chars.
export const ALIAS_RE = /^[\p{L}\p{N}-]{1,24}$/u;

// The record body without its meta comment line(s) — what replay quotes and dedups on.
export function stripMeta(body) {
  return String(body ?? "")
    .split("\n")
    .filter((l) => !META.test(l))
    .join("\n")
    .trim();
}

// A fallback positional id: removing any EARLIER record renumbers it.
export const isOrdinalId = (id, logBase) => String(id).startsWith(`${logBase}#ord`);

// `knownIds` (the archive's ids) also satisfy a `supersedes` target — the superseded record may be archived.
export function lintRecords(md, logBase, { knownIds = [] } = {}) {
  const { records } = splitRecords(md);
  const ids = new Set([...records.map((r) => parseRecordMeta(r, logBase).id), ...knownIds]);
  const errors = [];
  // An id names ONE record: supersession, dedup and archival all key on it.
  const seen = new Set();
  for (const r of records) {
    const id = parseRecordMeta(r, logBase).id;
    if (seen.has(id)) errors.push({ id, msg: `duplicate id "${id}"` });
    seen.add(id);
  }
  for (const r of records) {
    if (!metaLine(r)) continue; // absent metadata is always valid (grandfathered)
    const m = parseRecordMeta(r, logBase);
    if (!["approved", "superseded"].includes(m.status))
      errors.push({ id: m.id, msg: `status "${m.status}" not approved|superseded` });
    if (m.expires !== null && !isValidYmd(m.expires))
      errors.push({ id: m.id, msg: `expires "${m.expires}" not a real YYYY-MM-DD` });
    if (m.supersedes !== null && !ids.has(m.supersedes))
      errors.push({ id: m.id, msg: `supersedes "${m.supersedes}" not found in log` });
    for (const a of m.aliases)
      if (!ALIAS_RE.test(a))
        errors.push({ id: m.id, msg: `alias "${a}" not [letters/digits/-]{1,24}` });
  }
  return { ok: errors.length === 0, errors };
}
