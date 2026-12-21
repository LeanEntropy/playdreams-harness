// Provenance adoption rules (plan 2026-11-18 §9.5.4), pure — no I/O. The harvest
// (art-provenance-harvest.mjs) holds `{ kind: "event", checkout, at, event }` births of records
// made in linked checkouts and `{ kind: "claim", path, actor, at, checkout, sha256? }` authoring
// claims. When the canonical scan meets a new or changed file it asks matchHarvest:
//   same path AND sha256 as a harvested event → that record, original artId and at;
//   same sha256 at another path                → a new record, `source: { kind: "copy-of" }`;
//   a claim on the path                        → created, hand-authored, that actor;
//   otherwise                                  → observed, as before.
// A canonical `observed` record whose match turns up later gets one `enriched` event.
import { pathKey } from "./art-registry.mjs";

export const HARVEST_FIELDS = Object.freeze([
  "origin",
  "provenance",
  "confidence",
  "actor",
  "generator",
  "prompt",
  "refs",
  "cost",
  "parents",
  "label",
  "assetKey",
  "character",
  "artDirectionFingerprint",
  "source",
]);
const SHA_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^w-(?:main|[0-9a-f]{12})$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.length > 0;

/** A folded record → the birth event the harvest keeps, or null (no file, or nothing to carry). */
export function recordToBirth(rec) {
  if (!isObj(rec) || !str(rec.artId) || !str(rec.file?.path) || !SHA_RE.test(rec.file.sha256 ?? ""))
    return null;
  if (rec.provenance === "unknown" && rec.origin === "unknown") return null; // a scan sighting
  const ev = { type: "created", artId: rec.artId, at: rec.createdAt ?? null, file: rec.file };
  for (const k of HARVEST_FIELDS) if (rec[k] !== undefined && rec[k] !== null) ev[k] = rec[k];
  ev.origin ??= "unknown";
  return ev;
}

/** Whether a parsed harvest line has the shape its kind needs (malformed lines are skipped). */
export function validEntry(e) {
  if (!isObj(e) || !ID_RE.test(String(e.checkout ?? ""))) return false;
  if (e.kind === "claim")
    return (
      str(e.path) &&
      str(e.actor) &&
      str(e.at) &&
      (e.sha256 === undefined || SHA_RE.test(String(e.sha256)))
    );
  const ev = e.event;
  return (
    e.kind === "event" &&
    isObj(ev) &&
    str(ev.artId) &&
    str(ev.file?.path) &&
    SHA_RE.test(String(ev.file?.sha256 ?? ""))
  );
}

export const entryKey = (e, platform = process.platform) =>
  e.kind === "claim"
    ? `c|${e.checkout}|${pathKey(e.path, platform)}|${e.at}`
    : `e|${e.checkout}|${e.event.artId}|${e.event.file.sha256}`;

/** Canonical artIds plus every artId a canonical record names as its source: those are adopted. */
export function adoptedIds(records) {
  const out = new Set();
  for (const rec of records.values()) {
    out.add(rec.artId);
    if (str(rec.source?.artId)) out.add(rec.source.artId);
  }
  return out;
}

/** Entries keyed by path and by sha256, so a scan of many files matches each in O(1). */
export function harvestIndex(entries, platform = process.platform) {
  const byKey = new Map();
  const bySha = new Map();
  const add = (m, k, e) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  for (const e of entries)
    if (e.kind === "claim") add(byKey, pathKey(e.path, platform), e);
    else {
      add(byKey, pathKey(e.event.file.path, platform), e);
      add(bySha, e.event.file.sha256, e);
    }
  return { entries, byKey, bySha };
}

const earliest = (a, b) =>
  String(a.event.at ?? "") < String(b.event.at ?? "") ||
  (String(a.event.at ?? "") === String(b.event.at ?? "") && a.event.artId < b.event.artId);

/**
 * The harvest entry for a canonical file → { event, match, key, checkout } | null. Path match wins
 * over a sha-only match; among equals the earliest record wins. A claim carrying a census sha256
 * must match it; one without (its checkout was never censused) matches on path unless `strict`.
 */
export function matchHarvest(harvest, { key, sha256 }, { strict = false, platform } = {}) {
  const hx = Array.isArray(harvest) ? harvestIndex(harvest, platform) : harvest;
  let bySha = null;
  let byPath = null;
  let claim = null;
  for (const e of new Set([...(hx.byKey.get(key) ?? []), ...(hx.bySha.get(sha256) ?? [])])) {
    if (e.kind === "claim") {
      if (pathKey(e.path, platform) !== key) continue;
      if (e.sha256 ? e.sha256 !== sha256 : strict) continue;
      if (!claim || (e.sha256 && !claim.sha256) || (!claim.sha256 === !e.sha256 && e.at > claim.at))
        claim = e;
      continue;
    }
    if (e.event.file.sha256 !== sha256) continue;
    if (pathKey(e.event.file.path, platform) === key) {
      if (!byPath || earliest(e, byPath)) byPath = e;
    } else if (!bySha || earliest(e, bySha)) bySha = e;
  }
  const hit = byPath ?? bySha ?? claim;
  if (!hit) return null;
  const match = hit === byPath ? "path+sha" : hit === bySha ? "sha" : "claim";
  const event = hit.kind === "claim" ? hit : hit.event;
  return { event, match, key: entryKey(hit, platform), checkout: hit.checkout };
}

const fieldsOf = (ev) =>
  Object.fromEntries(HARVEST_FIELDS.filter((k) => ev[k] !== undefined).map((k) => [k, ev[k]]));

/** The event the scan appends for `file` (re-probed in canonical) given a match. */
export function adoptionEvent(m, file, rec, taken = new Set()) {
  const sup = rec ? { supersedes: rec.artId } : {};
  if (m.match === "claim")
    return { type: "created", file, origin: "hand-authored", actor: m.event.actor, ...sup };
  const base = { ...fieldsOf(m.event), type: "created", file, ...sup };
  if (m.match === "path+sha" && !taken.has(m.event.artId))
    return { ...base, artId: m.event.artId, ...(str(m.event.at) ? { at: m.event.at } : {}) };
  return { ...base, source: { kind: "copy-of", artId: m.event.artId } };
}

/**
 * One `enriched` event per live canonical `observed` record (origin and provenance unknown) whose
 * harvest match has turned up since. → { events, keys } (keys = the harvest entries used).
 */
export function upgradeEvents(records, entries, { skip = new Set(), platform } = {}) {
  const events = [];
  const keys = new Set();
  const hx = Array.isArray(entries) ? harvestIndex(entries, platform) : entries;
  if (!hx.entries.length) return { events, keys };
  for (const rec of records.values()) {
    if (rec.supersededBy || rec.origin !== "unknown" || rec.provenance !== "unknown") continue;
    if (!str(rec.file?.path) || !SHA_RE.test(rec.file.sha256 ?? "")) continue;
    const key = pathKey(rec.file.path, platform);
    if (skip.has(key)) continue;
    const m = matchHarvest(hx, { key, sha256: rec.file.sha256 }, { strict: true, platform });
    if (!m) continue;
    const fields =
      m.match === "claim"
        ? { origin: "hand-authored", provenance: "recorded", actor: m.event.actor }
        : {
            ...fieldsOf(m.event),
            source: { kind: m.match === "sha" ? "copy-of" : "harvested", artId: m.event.artId },
          };
    events.push({ type: "enriched", artId: rec.artId, fields });
    keys.add(m.key);
  }
  return { events, keys };
}

/** A lineage node: a parent known only to a worktree reads "not in the project" (§9.5.7). */
export function parentNode(records, artId) {
  const rec = records.get(artId);
  return rec
    ? { artId, path: rec.file?.path ?? null }
    : { artId, path: null, status: "not in the project" };
}
