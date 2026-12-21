// ARCHIVING DEAD PERSONA-LOG RECORDS — the pure planning core behind memory-archive.mjs. An
// expired, superseded or duplicate record moves out of the replayed log into a committed,
// append-only `archive/<log>.archive.md` beside it. The archive is never a replay source; it is
// kept for audit and so a `supersedes` target that was archived still lints. Pure — no fs.
import {
  isOrdinalId,
  isValidYmd,
  lintRecords,
  parseRecordMeta,
  splitRecords,
  stripMeta,
} from "./memory-records.mjs";

const ARCHIVED = /^<!--\s*archived:\s*(.*?)\s*-->\s*$/;

/** ".playdreams/var/civi/design-log.md" -> "design-log" (the id prefix records derive from). */
export const logBaseOf = (rel) =>
  String(rel).replace(/\\/g, "/").split("/").pop().replace(/\.md$/, "");

/** ".playdreams/var/civi/design-log.md" -> ".playdreams/var/civi/archive/design-log.archive.md" */
export function archivePathFor(logRel) {
  const p = String(logRel).replace(/\\/g, "/");
  const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "";
  return `${dir}archive/${logBaseOf(p)}.archive.md`;
}

const day = (iso) => String(iso ?? "").slice(0, 10);
const NUMBERED = /^##\s+(\d+)\.\s/;
const bodyKey = (r) => stripMeta(r.body).replace(/\s+/g, " ").trim();

// Why each record is dead at `now`, with the SAME semantics selectRecords (memory-replay.mjs)
// applies, so a moved record is exactly one replay already drops: a `supersedes` from ANY record
// hides its target, and a duplicate is a live record older than the newest live one with its body.
function deadReasons(recs, nowDay) {
  const superseded = new Set(recs.map((r) => r.supersedes).filter(Boolean));
  const expired = (r) => r.expires != null && isValidYmd(r.expires) && nowDay >= r.expires;
  const live = (r) => r.status === "approved" && !superseded.has(r.id) && !expired(r);
  const newestLive = new Map();
  for (const r of recs) if (live(r)) newestLive.set(bodyKey(r), r);
  return recs.map((r) => {
    if (r.status === "superseded" || superseded.has(r.id)) return "superseded";
    if (expired(r)) return "expired";
    if (live(r) && newestLive.get(bodyKey(r)) !== r) return "duplicate";
    return null;
  });
}

/**
 * PURE. Plan one archival pass over a persona log. Refuses (never moves) when the log fails its
 * lint; refuses a removal that would renumber an ordinal id after it, the numbered log's highest
 * entry (the next /learn entry would reuse its number), and a superseder whose target stays.
 */
export function planArchive({ logText, archiveText = "", logBase, logRel, numbered, now }) {
  const text = String(logText ?? "");
  const rel = logRel ?? `${logBase}.md`;
  const known = archiveIds(archiveText, logBase);
  const none = {
    keep: [],
    move: [],
    blocked: [],
    nextLog: text,
    archiveAppend: "",
    lintErrors: [],
  };
  const lint = lintRecords(text, logBase, { knownIds: known });
  if (!lint.ok) {
    const detail = lint.errors.map((e) => `${e.id}: ${e.msg}`).join("; ");
    return {
      ...none,
      blocked: [{ id: lint.errors[0].id, reason: "lint", detail }],
      lintErrors: lint.errors,
    };
  }
  const { records } = splitRecords(text);
  const recs = records.map((r) => ({ ...r, ...parseRecordMeta(r, logBase) }));
  const reasons = deadReasons(recs, day(now));
  const maxN = Math.max(0, ...recs.map((r) => Number(NUMBERED.exec(r.heading)?.[1] ?? 0)));
  const blocked = [];
  const moving = new Map();
  recs.forEach((r, i) => {
    if (!reasons[i]) return;
    const ordinalAfter = recs.slice(i + 1).find((x) => isOrdinalId(x.id, logBase));
    if (ordinalAfter)
      blocked.push({
        id: r.id,
        reason: "ordinal-follows",
        detail: `would renumber ${ordinalAfter.id}`,
      });
    else if (numbered && Number(NUMBERED.exec(r.heading)?.[1]) === maxN)
      blocked.push({
        id: r.id,
        reason: "max-numbered",
        detail: `the next entry would reuse #${maxN}`,
      });
    else moving.set(i, { record: r, reason: reasons[i] });
  });
  // A superseder may leave only with its target: a target left behind would replay again.
  // Decisions are keyed by record INDEX, never by id, so no id can make two records one.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [i, m] of moving) {
      const t = m.record.supersedes;
      if (t && recs.some((x, j) => x.id === t && !moving.has(j))) {
        moving.delete(i);
        blocked.push({
          id: m.record.id,
          reason: "supersedes-kept",
          detail: `its target ${t} stays in the log`,
        });
        changed = true;
      }
    }
  }
  const move = recs.flatMap((_, i) => (moving.has(i) ? [moving.get(i)] : []));
  const keep = recs.filter((_, i) => !moving.has(i));
  const lines = text.split("\n");
  const first = lines.findIndex((l) => /^## /.test(l));
  const head = first > 0 ? [lines.slice(0, first).join("\n")] : first < 0 ? [text] : [];
  const nextLog = [...head, ...keep.map((r) => r.raw)].join("\n");
  const knownSet = new Set(known);
  const entries = move
    .filter((m) => !knownSet.has(m.record.id))
    .map(
      (m) =>
        `${m.record.raw.replace(/\s+$/, "")}\n<!-- archived: id=${m.record.id} at=${day(now)} reason=${m.reason} from=${rel} -->\n`,
    );
  let archiveAppend = "";
  if (entries.length) {
    const prior = String(archiveText ?? "");
    const title = /^# (.+)$/m.exec(head[0] ?? "")?.[1]?.trim() ?? logBase;
    const lead = prior
      ? prior.endsWith("\n\n")
        ? ""
        : prior.endsWith("\n")
          ? "\n"
          : "\n\n"
      : `# ${title} — archive\n\nRecords moved out of ${rel}. Not replayed; kept for audit.\n\n`;
    archiveAppend = lead + entries.join("\n");
  }
  return { keep, move, blocked, nextLog, archiveAppend, lintErrors: [] };
}

// Each archived record carries its log id on its `archived:` line: a heading re-derived inside the
// archive would give an ordinal id relative to the ARCHIVE, not the log it came from.
export function archiveIds(archiveText, _logBase) {
  const ids = [];
  for (const l of String(archiveText ?? "").split("\n")) {
    const m = ARCHIVED.exec(l);
    const id = m?.[1].match(/(?:^|\s)id=(\S+)/)?.[1];
    if (id) ids.push(id);
  }
  return ids;
}
