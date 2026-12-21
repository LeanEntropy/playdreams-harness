// The registry fold: events → records. Pure, no I/O. Split out of art-registry.mjs (300-line cap)
// when the fold gained its second pass (plan 2026-11-18 §9.5.5): `events.jsonl` is union-merged by
// git, so a `relinked` or `enriched` line can precede the birth it refers to, and a successor can
// precede its predecessor. Births apply in file order (an artId is born once; a duplicate birth is
// ignored); a non-birth whose record is not born yet is retried after every line; `supersededBy`
// is derived last, so the same lines fold to the same records in either order.

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function deepMerge(base, patch) {
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) ? deepMerge(out[k], v) : v;
  return out;
}

function blankRecord(ev) {
  return {
    artId: ev.artId,
    v: 1,
    createdAt: ev.at ?? null,
    updatedAt: ev.at ?? null,
    file: null,
    origin: "unknown",
    provenance: "unknown",
    confidence: "none",
    actor: { type: "unknown", name: null, via: "scan", sessionId: null },
    generator: null,
    prompt: null,
    refs: [],
    cost: null,
    parents: [],
    supersedes: null,
    supersededBy: null,
    label: null,
    assetKey: null,
    character: null,
    artDirectionFingerprint: null,
    source: null,
  };
}

/** Apply one event. → false when it is a non-birth whose record does not exist (yet). */
function apply(m, ev) {
  const prev = m.get(ev.artId);
  const { type, at, v: _v, ...fields } = ev;
  if (type === "created" || type === "observed") {
    if (prev) return true; // an artId is born once; a duplicate birth is ignored
    const rec = deepMerge(blankRecord(ev), fields);
    rec.supersededBy = null; // derived below, never taken from a line
    if (type === "created" && ev.provenance === undefined) rec.provenance = "recorded";
    m.set(ev.artId, rec);
    return true;
  }
  if (!prev) return false;
  // A delete marks the record (never erases it); a restore of the same trash entry clears the mark.
  if (type === "deleted")
    prev.deleted = { at: at ?? null, trashId: ev.trashId, actor: ev.actor ?? null, path: ev.path };
  else if (type === "restored") {
    if (!prev.deleted || prev.deleted.trashId === ev.trashId) prev.deleted = null;
  } else if (type === "relinked") prev.file = deepMerge(prev.file, ev.file);
  else Object.assign(prev, deepMerge(prev, ev.fields));
  prev.updatedAt = at ?? prev.updatedAt;
  return true;
}

const later = (a, b) =>
  String(a.createdAt ?? "") > String(b.createdAt ?? "") ||
  (String(a.createdAt ?? "") === String(b.createdAt ?? "") && a.artId > b.artId);

export function foldEvents(events, base = new Map()) {
  const m = new Map();
  for (const [id, rec] of base) m.set(id, structuredClone(rec));
  const touched = new Set();
  const deferred = [];
  for (const ev of events) {
    touched.add(ev.artId);
    if (!apply(m, ev)) deferred.push(ev);
  }
  // Second pass: a non-birth that preceded its birth applies now, in file order. A non-birth of a
  // record that never appears is dropped, as before.
  for (const ev of deferred) apply(m, ev);
  // supersededBy: the latest successor (createdAt, then artId) of each record, whatever the order.
  for (const rec of m.values()) {
    if (!touched.has(rec.artId) || !rec.supersedes) continue;
    const old = m.get(rec.supersedes);
    if (!old) continue;
    const cur = old.supersededBy ? m.get(old.supersededBy) : null;
    if (!cur || cur.artId === rec.artId || later(rec, cur)) old.supersededBy = rec.artId;
  }
  return m;
}
