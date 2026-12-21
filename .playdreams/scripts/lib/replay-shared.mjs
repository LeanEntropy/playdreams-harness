// REPLAY PREFERS THE SHARED RECORD (general plan Wave R5). The return path's map
// (knowledge-return.mjs SHARED_MAP: `{ <L-id>: { state, recordId, category? } }`) decides, per
// lesson entry in the agent's own log (`Source: lesson <L-id>, …`):
//
//   admitted | admitted-edited | merged | superseded, and its record is selected for this dispatch
//       -> the log entry is dropped and that record renders FIRST in the field section, with room
//          reserved for it, so the owner's wording replaces the local wording (never both)
//   retired | withdrawn | moved  -> the log entry is dropped
//   rejected as not-general      -> the entry stays, plus one move note naming it
//   anything else (no map, unsent, sent, already-covered, record not selected) -> unchanged
//
// The log file is never edited: entries are skipped at replay only. Pure apart from `read`; with
// no map (or no affected entry) the inputs come back untouched, so the block is byte-identical.
import { FIELD_CEILING, renderFieldKnowledge } from "../field-knowledge.mjs";
import { normalizeNewlines, splitRecords } from "./memory-records.mjs";

// Mirrors knowledge-return.mjs SHARED_MAP / IN_KB (a test pins them equal; not imported, so the
// dispatch gate's import graph stays small).
export const SHARED_MAP = ".playdreams/var/lessons/shared/map.json";
export const REPLACED = ["admitted", "admitted-edited", "merged", "superseded"];
export const DROPPED = ["retired", "withdrawn", "moved"];
// The joins memory-replay adds around the field section and pinned memory ("\n\n" twice).
const JOIN_SLACK = 4;
const SOURCE_RE = /^Source: lesson (L-[A-Za-z0-9-]+),/m;

/** The one line a not-general rejection carries in the owning agent's dispatches. */
export const moveNote = (id) =>
  `[knowledge] Lesson ${id} was not taken into the shared KB (not general). Move the point into this project's own records (balancing sheet, art log, design or decision log), then write moved: ${id}.`;

function readMap(read) {
  try {
    const m = JSON.parse(read(SHARED_MAP) || "null");
    return m && typeof m === "object" && !Array.isArray(m) ? m : null;
  } catch {
    return null;
  }
}

/**
 * `{ logContent, field }` for this dispatch after the shared map is applied. `field.reserve` is the
 * room the leading (replacing) records need, which memory-replay keeps free. Never throws.
 */
export function sharedReplay({ logContent, field, read }) {
  try {
    const map = readMap(read);
    if (!map) return { logContent, field };
    const { preamble, records } = splitRecords(normalizeNewlines(logContent));
    const selected = Array.isArray(field?.selected) ? field.selected : [];
    const byId = new Map(selected.map((r) => [r.id, r]));
    const lead = [];
    const kept = [];
    let changed = false;
    for (const r of records) {
      const id = SOURCE_RE.exec(r.raw)?.[1];
      const e = id ? map[id] : null;
      if (e && REPLACED.includes(e.state) && byId.has(e.recordId)) {
        const rec = byId.get(e.recordId);
        if (!lead.includes(rec)) lead.push(rec);
        changed = true;
      } else if (e && DROPPED.includes(e.state)) changed = true;
      else if (e?.state === "rejected" && e.category === "not-general") {
        kept.push(`${r.raw.replace(/\s+$/, "")}\n${moveNote(id)}\n`);
        changed = true;
      } else kept.push(r.raw);
    }
    if (!changed) return { logContent, field };
    const text = [preamble, ...kept].join("\n");
    if (!lead.length) return { logContent: text, field };
    const rest = selected.filter((r) => !lead.includes(r));
    const reserve = renderFieldKnowledge(lead, FIELD_CEILING).text.length + JOIN_SLACK;
    return { logContent: text, field: { ...field, selected: [...lead, ...rest], reserve } };
  } catch {
    return { logContent, field };
  }
}
