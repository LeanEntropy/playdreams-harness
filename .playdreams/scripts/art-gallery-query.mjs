// Art gallery query: filter, sort and page registry records into GalleryItems. Pure — no fs, no
// clock. Location is computed at read time from the ctx's gameDir/gameDirMode, never stored.
//
// ctx = {
//   gameDir, gameDirMode,       // as locationContext(repoRoot) returns them
//   scanCache?,                 // the scan cache: { files: { rel: { size, mtimeMs, sha256 } } }
//                               // (raw JSON shape) or a Map<pathKey, { sha256 }>. Drives `changed`.
//   missing?,                   // Set<pathKey> or (rel) => boolean. Drives `missing`.
//   platform?,                  // pathKey platform (default process.platform)
//   versions?,                  // q.versions === "1" only (art-gallery-versions listVersions):
//                               // { pendingOf(rec), worktreeOnly(), decorate(rec, cached) }
//   categories?,                // art-gallery-categories categoryContext: { of(rec) }; absent →
//                               // game = location build, marketing = location marketing
//   stars?,                     // art-stars starContext: { has(rec) }. Drives item.starred and the
//                               // starred category (an overlay: starred art keeps its other ones)
//   sources?,                   // art-source sourceContext: { missing(rec) }. Drives item.noSource
//                               // and the nosource category ("No source recorded")
//   agentOutput?,               // (rec) => boolean (agentOutputOf): the agent category; such a
//                               // record is hidden from All and every category but nosource
// }
// `versions=1` adds the worktree-only items (artId null), the In Progress category, one item per
// path and each item's pathId/sha256/rev/versionCount/pending/categories. Without it nothing changes.
// q.category (plan 2026-11-20 §4): game | marketing | progress | starred | nosource | agent |
// screenshots (location "screenshot": only there, never All); progress needs versions=1 (inProgress=1).
// `changed` and `missing` are evaluated only for the returned page, so a predicate that stats the
// disk costs at most `limit` calls. A GalleryItem never carries prompt text.
import { dayBounds } from "./art-gallery-dates.mjs";
import { pathKey } from "./art-registry.mjs";
import { classifyLocation } from "./art-registry-media.mjs";

export const MAX_LIMIT = 200;
export const DEFAULT_LIMIT = 60;

const values = (records) =>
  records instanceof Map ? [...records.values()] : Array.isArray(records) ? records : [];

/** The files a record stands for: a set's members, else its own path. */
export function memberFiles(rec) {
  const f = rec?.file;
  if (!f) return [];
  if (Array.isArray(f.members) && f.members.length)
    return f.members.filter((m) => m?.path).map((m) => ({ path: m.path, sha256: m.sha256 }));
  return f.path ? [{ path: f.path, sha256: f.sha256 }] : [];
}

/** Read-time location: a set is placed by its first member, since its own path is a directory. */
export function locationOf(rec, ctx = {}) {
  const first = memberFiles(rec)[0]?.path ?? rec?.file?.path;
  return first ? classifyLocation(first, ctx) : "excluded";
}

export const actorString = (a) => {
  if (!a || typeof a !== "object") return "unknown";
  const type = a.type || "unknown";
  return a.name ? `${type}:${a.name}` : type;
};

const modelOf = (rec) => rec?.generator?.model ?? null;
const costOf = (rec) => rec?.cost?.actualUsd ?? rec?.cost?.estUsd ?? null;

function cacheLookup(scanCache, platform) {
  if (!scanCache) return () => null;
  if (scanCache instanceof Map) return (rel) => scanCache.get(pathKey(rel, platform)) ?? null;
  const m = new Map();
  for (const [rel, f] of Object.entries(scanCache.files ?? {})) m.set(pathKey(rel, platform), f);
  return (rel) => m.get(pathKey(rel, platform)) ?? null;
}

function missingCheck(missing, platform) {
  if (typeof missing === "function") return missing;
  if (missing instanceof Set) return (rel) => missing.has(pathKey(rel, platform));
  return () => false;
}

/** A hit's date (ms or null): ctx.dates (art-gallery-dates), else its own changedAt / createdAt. */
function dateFn(ctx) {
  return (rec) => {
    const d = ctx.dates?.of(rec)?.changedAt ?? rec.changedAt;
    if (typeof d === "number" && Number.isFinite(d)) return d;
    const t = Date.parse(rec.createdAt ?? "");
    return Number.isNaN(t) ? null : t;
  };
}

function matcher(q, dateOf) {
  const text = typeof q.text === "string" && q.text.trim() ? q.text.trim().toLowerCase() : null;
  const { from, to } = dayBounds(q.from, q.to, q.tz); // local days, `to` exclusive (§6.8)
  const inBuild = typeof q.inBuild === "boolean" ? q.inBuild : null;
  const allVersions = q.versions === "all";
  return (rec, loc) => {
    if (!allVersions && rec.supersededBy) return false;
    if (rec.deleted) return false; // in the trash (art-delete.mjs): art_show still returns it
    if (q.location ? loc !== q.location : loc === "excluded") return false; // excluded: never live art
    if (inBuild !== null && (loc === "build") !== inBuild) return false;
    if (q.kind && rec.file?.kind !== q.kind) return false;
    if (q.origin && rec.origin !== q.origin) return false;
    if (q.actor) {
      const a = actorString(rec.actor);
      if (a !== q.actor && (q.actor.includes(":") || rec.actor?.type !== q.actor)) return false;
    }
    if (q.model && modelOf(rec) !== q.model) return false;
    if (from !== null || to !== null) {
      const t = dateOf(rec);
      if (t === null || (from !== null && t < from) || (to !== null && t >= to)) return false;
    }
    if (text) {
      const hay = [rec.label, rec.file?.path, rec.prompt?.user]
        .filter((s) => typeof s === "string")
        .join("\n")
        .toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  };
}

const byPath = (a, b) => {
  const pa = a.rec.file?.path ?? "";
  const pb = b.rec.file?.path ?? "";
  return pa < pb ? -1 : pa > pb ? 1 : 0;
};
const tOf = (h) => h.t ?? Number.NEGATIVE_INFINITY;
const SORTS = {
  newest: (a, b) => tOf(b) - tOf(a) || byPath(a, b),
  oldest: (a, b) => tOf(a) - tOf(b) || byPath(a, b),
  path: byPath,
};

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
}

/** Build one GalleryItem. `cached` / `isMissing` come from the ctx (see the header). */
export function toItem(rec, loc, cached, isMissing) {
  const files = rec.worktreeOnly ? [] : memberFiles(rec); // not in the primary tree: never missing
  const changed = files.some((m) => {
    const c = cached(m.path);
    return c?.sha256 != null && m.sha256 != null && c.sha256 !== m.sha256;
  });
  return {
    artId: rec.artId,
    path: rec.file?.path ?? null,
    kind: rec.file?.kind ?? null,
    mediaType: rec.file?.mediaType ?? null,
    w: rec.file?.w ?? null,
    h: rec.file?.h ?? null,
    location: loc,
    inBuild: loc === "build",
    origin: rec.origin ?? "unknown",
    actor: actorString(rec.actor),
    model: modelOf(rec),
    createdAt: rec.createdAt ?? null,
    label: rec.label ?? null,
    costUsd: costOf(rec),
    missing: files.length > 0 && files.some((m) => isMissing(m.path)),
    changed,
    supersededBy: rec.supersededBy ?? null,
  };
}

/** Agent output (plan 2026-12-13 fix 4): the first file is untracked (git), the record has no
 *  source and no star, and it is in the primary tree. A failed git query answers "unknown": false. */
export const agentOutputOf = (git, sources, stars) => (rec) =>
  !rec?.worktreeOnly &&
  git?.ok === true &&
  git.statusOf(memberFiles(rec)[0]?.path ?? rec?.file?.path ?? "") === "untracked" &&
  Boolean(sources?.missing(rec)) &&
  !stars?.has(rec);

const ANY = "\0any"; // the facet's pass: every live record, agent output included

/** Is `rec` in `category`? Unknown / empty → true; progress without the versions view → true. */
function inCategory(category, rec, loc, ctx, vx) {
  if (category === ANY) return true;
  if (category === "screenshots") return loc === "screenshot"; // their chip only, never All
  if (loc === "screenshot") return false;
  const agent = Boolean(ctx.agentOutput?.(rec));
  if (category === "agent") return agent;
  if (category === "nosource") return Boolean(ctx.sources?.missing(rec));
  if (agent) return false;
  if (category === "starred") return Boolean(ctx.stars?.has(rec));
  if (category === "progress") return vx ? Boolean(vx.pendingOf(rec)) : true;
  if (category !== "game" && category !== "marketing") return true;
  if (!ctx.categories) return loc === (category === "game" ? "build" : "marketing");
  const c = ctx.categories.of(rec);
  return category === "game" ? c.inGame : c.marketing;
}

/** The matching hits (sorted unless opts.sort is false; one per path with versions=1). */
function collect(records, ctx, query, { sort = true } = {}) {
  const dateOf = dateFn(ctx);
  const match = matcher(query, dateOf);
  const category = query.category || (query.inProgress === "1" ? "progress" : "");
  const vx = query.versions === "1" ? (ctx.versions ?? null) : null;
  const pool = vx ? [...values(records), ...vx.worktreeOnly()] : values(records);
  const platform = ctx.platform ?? process.platform;
  let hits = [];
  for (const rec of pool) {
    if (!rec?.artId && !rec?.worktreeOnly) continue;
    const loc = locationOf(rec, ctx);
    if (!match(rec, loc) || !inCategory(category, rec, loc, ctx, vx)) continue;
    hits.push({ rec, loc, t: dateOf(rec) });
  }
  if (sort) hits.sort(SORTS[query.sort] ?? SORTS.newest);
  if (vx) {
    const seen = new Set(); // one item per path: the first in sort order
    hits = hits.filter(({ rec }) => {
      const k = pathKey(rec.file?.path ?? "", platform);
      return seen.has(k) ? false : seen.add(k);
    });
  }
  return { hits, vx, platform };
}

/** An item's date fields (versions=1): ms and the rule that gave it (§6.8). */
const dateFields = (ctx, rec, t) => ({
  changedAt: t,
  dateBasis: ctx.dates?.of(rec)?.dateBasis ?? rec.dateBasis ?? null,
});

export function queryGallery(records, ctx = {}, q = {}) {
  const query = q ?? {};
  const { hits, vx, platform } = collect(records, ctx, query);
  const offset = clampInt(query.offset ?? 0, 0, Number.MAX_SAFE_INTEGER, 0);
  const limit = clampInt(query.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const cached = cacheLookup(ctx.scanCache, platform);
  const isMissing = missingCheck(ctx.missing, platform);
  const items = hits.slice(offset, offset + limit).map(({ rec, loc, t }) => {
    const item = toItem(rec, loc, cached, isMissing);
    if (ctx.stars?.has(rec)) item.starred = true;
    if (ctx.sources?.missing(rec)) item.noSource = true;
    if (!vx) return item;
    const cats = ctx.categories ? { categories: ctx.categories.of(rec) } : {};
    return { ...item, ...vx.decorate(rec, cached), ...cats, ...dateFields(ctx, rec, t) };
  });
  return { total: hits.length, items };
}

const FACETS = {
  kind: (rec) => rec.file?.kind ?? null,
  origin: (rec) => rec.origin ?? "unknown",
  actor: (rec) => actorString(rec.actor),
  model: modelOf,
};

/** { all, game, marketing, progress, starred, nosource, agent, screenshots } over the list's items
 *  (versions=1: worktree-only too). `all` excludes agent output and screenshots, as All does. */
function categoryFacet(records, ctx, q) {
  const { hits, vx } = collect(
    records,
    ctx,
    { ...q, category: ANY, inProgress: "" },
    { sort: false },
  );
  const out = { all: 0, game: 0, marketing: 0, progress: 0, starred: 0, nosource: 0, agent: 0 };
  out.screenshots = 0;
  for (const { rec, loc } of hits) {
    if (loc === "screenshot" && ++out.screenshots) continue; // counted only under Screenshots
    if (inCategory("agent", rec, loc, ctx, vx)) out.agent++;
    else out.all++;
    if (inCategory("game", rec, loc, ctx, vx)) out.game++;
    if (inCategory("marketing", rec, loc, ctx, vx)) out.marketing++;
    if (vx && inCategory("progress", rec, loc, ctx, vx)) out.progress++;
    if (inCategory("starred", rec, loc, ctx, vx)) out.starred++;
    if (inCategory("nosource", rec, loc, ctx, vx)) out.nosource++;
  }
  return out;
}

/**
 * Facet counts. Without `q`: over CURRENT records (superseded ones are not counted), null values
 * skipped. With `q` (the list's query, plan 2026-11-20 §6.8): each facet — kind, origin, actor,
 * model and (with ctx.categories) category — counts the list's items matching every OTHER active
 * filter, so a count equals the total its option would list. `location` is always the raw count.
 */
export function galleryFacets(records, ctx = {}, q = null) {
  const out = { location: {}, kind: {}, origin: {}, actor: {}, model: {} };
  const bump = (facet, key) => {
    if (key == null) return;
    out[facet][key] = (out[facet][key] ?? 0) + 1;
  };
  for (const rec of values(records)) {
    if (!rec?.artId || rec.supersededBy || rec.deleted) continue;
    bump("location", locationOf(rec, ctx));
    if (!q) for (const [facet, of] of Object.entries(FACETS)) bump(facet, of(rec));
  }
  const versions = ctx.versions ? "1" : "current";
  if (q)
    for (const [facet, of] of Object.entries(FACETS)) {
      const { hits } = collect(records, ctx, { versions, ...q, [facet]: "" }, { sort: false });
      for (const { rec } of hits) bump(facet, of(rec));
    }
  if (ctx.categories) out.category = categoryFacet(records, ctx, { versions, ...(q ?? {}) });
  return out;
}
