// Where an image came from, on the registry's own provenance model: `origin` (ORIGINS), `parents`
// (lineage artIds), `source` ({ kind, artId?, note? }) and `provenance`. Generated and derived art
// records it automatically; for the rest the artist (page or chat) sets it, as one `enriched`
// event with `provenance: "user-set"`. A scan never overwrites it: the scan only writes births and
// relinks, and the enrichers (art-provenance-adopt.mjs, art-registry-backfill.mjs) skip any record
// whose provenance is not unknown / is user-set. A file edited in place gets a new record that
// supersedes the old one; it shows the old record's user-set source as `inherited` until set anew.
//
//   SOURCE_KINDS                 the kinds the artist can set (small; add a row to extend)
//   sourceOf(rec, records)       -> { kind, label, artId?, note?, by?, inherited? } | null
//   hasSource(rec, records)      -> boolean (false = "No source recorded")
//   resolveArt(records, ref)     -> rec by artId, path, or a unique file name
//   setSource(home, input, opts) -> { artId, source }  (appends one enriched event)
import { appendEvent, loadIndex, pathKey } from "./art-registry.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** kind -> { origin, label, parent: needs a parent image, note: needs a note }. */
export const SOURCE_KINDS = Object.freeze({
  generated: { origin: "generated", label: "Generated" },
  screenshot: { origin: "rendered", label: "Screenshot from a build" },
  derived: { origin: "derived", label: "Cut out or cropped from", parent: true },
  imported: { origin: "imported", label: "Imported file" },
  "hand-authored": { origin: "hand-authored", label: "Hand-made" },
  other: { origin: "unknown", label: "Other", note: true },
});
export const KIND_NAMES = Object.freeze(Object.keys(SOURCE_KINDS));
const ORIGIN_LABEL = {
  generated: "Generated",
  rendered: "Rendered",
  derived: "Derived from",
  imported: "Imported file",
  "hand-authored": "Hand-made",
};
const SOURCE_KEYS = ["url", "license", "attribution", "author", "title", "pack", "id", "sha256"];
const MAX_NOTE = 300;
const MAX_CHAIN = 64;
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A record's own source (no inheritance), or null. */
function ownSource(rec) {
  const s = rec?.source ?? {};
  if (rec?.provenance === "user-set" && SOURCE_KINDS[s.kind]) {
    const out = { kind: s.kind, label: SOURCE_KINDS[s.kind].label };
    if (str(s.artId)) out.artId = s.artId;
    if (str(s.note)) out.note = s.note;
    if (str(s.by)) out.by = s.by;
    return out;
  }
  const origin = rec?.origin;
  if (origin && origin !== "unknown") {
    const kind = origin === "rendered" ? "rendered" : origin;
    const out = { kind, label: ORIGIN_LABEL[origin] ?? origin };
    const parent = str(s.artId) ?? (Array.isArray(rec.parents) ? str(rec.parents[0]) : null);
    if (origin === "derived" && parent) out.artId = parent;
    if (rec.generator?.model) out.model = rec.generator.model;
    return out;
  }
  if (str(s.kind))
    return { kind: s.kind, label: s.kind, ...(str(s.artId) ? { artId: s.artId } : {}) };
  return null;
}

export function sourceOf(rec, records) {
  const own = ownSource(rec);
  if (own) return own;
  const seen = new Set([rec?.artId]);
  let id = rec?.supersedes;
  while (typeof id === "string" && !seen.has(id) && seen.size < MAX_CHAIN) {
    seen.add(id);
    const prev = records?.get?.(id);
    if (!prev) break;
    if (prev.provenance === "user-set") return { ...ownSource(prev), inherited: true };
    id = prev.supersedes;
  }
  return null;
}

export const hasSource = (rec, records) => sourceOf(rec, records) !== null;

/** A record by artId, project path, or a file name that only one live record has. */
export function resolveArt(records, ref, { byPath } = {}) {
  const r = str(ref);
  if (!r) return null;
  if (records.has(r)) return records.get(r);
  const key = pathKey(r);
  const hit = byPath?.get?.(key);
  if (hit) return hit;
  const live = [...records.values()].filter((x) => !x.supersededBy && !x.deleted && x.file?.path);
  const exact = live.filter((x) => pathKey(x.file.path) === key);
  if (exact.length === 1) return exact[0];
  const named = live.filter((x) => pathKey(x.file.path).split("/").pop() === key);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw fail(
      409,
      "AMBIGUOUS",
      `${named.length} images are named ${r}: pass the path or artId (${named
        .slice(0, 5)
        .map((x) => x.file.path)
        .join(", ")})`,
    );
  return null;
}

/** Would making `parentId` a parent of `childId` close a loop? */
function makesLoop(records, childId, parentId) {
  const stack = [parentId];
  const seen = new Set();
  while (stack.length && seen.size < 1000) {
    const id = stack.pop();
    if (id === childId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of records.get(id)?.parents ?? []) stack.push(p);
  }
  return false;
}

/** The enriched fields for `input` on `rec`. input = { kind, parent?, note?, by? }. */
export function sourceFields(rec, input, records, { byPath } = {}) {
  const def = SOURCE_KINDS[input?.kind];
  if (!def) throw fail(400, "BAD_ARGS", `kind: one of ${KIND_NAMES.join(", ")}`);
  const note = input.note == null ? null : String(input.note).trim().slice(0, MAX_NOTE) || null;
  if (def.note && !note)
    throw fail(400, "BAD_ARGS", "kind other needs a note saying where it came from");
  const source = { kind: input.kind, artId: null, note, by: str(input.by) };
  for (const k of SOURCE_KEYS) if (rec.source?.[k] != null) source[k] = null;
  const fields = { origin: def.origin, provenance: "user-set", source };
  const prevParent =
    rec.provenance === "user-set" && rec.source?.kind === "derived" ? rec.source.artId : null;
  let parents = Array.isArray(rec.parents) ? rec.parents.filter((p) => p !== prevParent) : [];
  if (def.parent) {
    const parent = resolveArt(records, input.parent, { byPath });
    if (!parent)
      throw fail(
        404,
        "PARENT_NOT_FOUND",
        "derived needs the image it was cut from: an artId, path or file name",
      );
    if (parent.artId === rec.artId)
      throw fail(400, "BAD_ARGS", "an image cannot be cut from itself");
    if (makesLoop(records, rec.artId, parent.artId))
      throw fail(400, "BAD_ARGS", "that image is already cut from this one");
    source.artId = parent.artId;
    parents = [parent.artId, ...parents.filter((p) => p !== parent.artId)];
  }
  const same =
    parents.length === (rec.parents ?? []).length && parents.every((p, i) => p === rec.parents[i]);
  if (!same) fields.parents = parents;
  return fields;
}

/** Set the source of one record in the home's registry. opts = { index?, by?, now? }. */
export function setSource(home, input, { index = loadIndex(home), now } = {}) {
  const rec = resolveArt(index.records, input?.artId ?? input?.path, { byPath: index.byPath });
  if (!rec) throw fail(404, "NOT_FOUND", "no such art: pass an artId, path or file name");
  const fields = sourceFields(rec, input, index.records, { byPath: index.byPath });
  appendEvent(home, { type: "enriched", artId: rec.artId, fields }, now ? { now } : {});
  const after = { ...rec, ...fields, source: { ...rec.source, ...fields.source } };
  return { artId: rec.artId, path: rec.file?.path ?? null, source: ownSource(after) };
}

/** The gallery query's view: { missing(rec) } is true for a registered record with no source. */
export function sourceContext(records) {
  const memo = new Map();
  const missing = (rec) => {
    if (!rec?.artId) return false; // a worktree-only item has no record to set a source on
    if (!memo.has(rec.artId)) memo.set(rec.artId, !hasSource(rec, records));
    return memo.get(rec.artId);
  };
  return { missing };
}
