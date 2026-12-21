// The Images page's read routes over the store-level image collection:
//   GET images                  -> { total, offset, items: [summary], facets }  (filtered, paged)
//   GET images/<id>             -> { image: summary + record }
//   GET images/<id>/lineage     -> { imageId, parents: [{ imageId, role }], children: [...] }
// It answers ONLY those three shapes on GET/HEAD and declines everything else under `images` to
// sprite-studio-api-images.mjs (which owns backends, estimate, generate, job and cost) — returning
// false with nothing written, so the dispatcher's order is the whole partition. Routing reads the
// RAW path and declines a path whose raw and parsed forms differ, exactly as the image API does.
// The token gate (checkRequest) runs before any read. Records in the collection are not validated
// per item by the store, so each is checked here and a malformed one is dropped, never served.
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { safeMessage, sendError, sendJson } from "./sprite-studio-api-http.mjs";
import { checkRequest } from "./sprite-studio-auth.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { isImageId, StoreError } from "./sprite-studio-ids.mjs";
import { MEDIA_PREFIX } from "./sprite-studio-media-resolve.mjs";

export const FACETS = Object.freeze(["subject", "tag", "op", "approved", "model", "text"]);
const APPROVED = ["", "yes", "no"];
export const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 60;
const MAX_FACET = 200;
const ID_SEG = "(i-\\d{3,6})";
const DETAIL_RE = new RegExp(`^images/${ID_SEG}$`);
const LINEAGE_RE = new RegExp(`^images/${ID_SEG}/lineage$`);

const bad = (m) => {
  throw new StoreError("BAD_FIELD", m);
};

/** How an image was made, for records that predate the `op` field. */
function opOf(rec) {
  if (typeof rec.op === "string") return rec.op;
  if (rec.source === "uploaded") return "upload";
  const g = rec.generation ?? {};
  return g.derivedFrom || g.op === "edits" ? "edit" : "generate";
}

const subjectOf = (rec) => rec.subject ?? rec.generation?.subject ?? null;

/** The wire summary of one record: what a tile, a filter and the stage need, never a path. */
export function imageSummary(rec) {
  const usd = rec.billing?.usd;
  return {
    imageId: rec.imageId,
    displayName: rec.displayName ?? rec.imageId,
    subject: subjectOf(rec),
    tags: Array.isArray(rec.tags) ? rec.tags : [],
    op: opOf(rec ?? {}),
    approved: Boolean(rec.approval),
    model: rec.generation?.model ?? null,
    backend: rec.generation?.backend ?? null,
    w: rec.w,
    h: rec.h,
    usd: Number.isFinite(usd) ? usd : null,
    source: rec.source ?? null,
    createdAt: rec.createdAt ?? null,
    url: `${MEDIA_PREFIX}image/${rec.imageId}.png`,
    // What it must read as in play (an art-gen batch item's intent); only when one was given.
    ...(typeof rec.generation?.intent === "string" ? { intent: rec.generation.intent } : {}),
  };
}

/** The record's parents: its own `parents`, else the chained source and refs it was made from. */
function parentsOf(rec) {
  if (Array.isArray(rec.parents)) return rec.parents.filter((p) => isImageId(p?.imageId));
  const g = rec.generation ?? {};
  const out = [];
  if (isImageId(g.derivedFrom)) out.push({ imageId: g.derivedFrom, role: "source" });
  for (const r of Array.isArray(g.refs) ? g.refs : [])
    if (isImageId(r?.imageId) && !out.some((p) => p.imageId === r.imageId))
      out.push({ imageId: r.imageId, role: typeof r.role === "string" ? r.role : "ref" });
  return out;
}

// A record the store returned but whose identity is malformed is dropped per item (the store's
// own warning on listImages): one bad record must not make the collection unlistable.
const usable = (rec) => rec && isImageId(rec.imageId) && typeof rec.slug === "string";

function parseQuery(raw) {
  const q = new URLSearchParams(raw);
  const f = {};
  for (const k of q.keys())
    if (!FACETS.includes(k) && k !== "offset" && k !== "limit")
      bad(`unknown query field "${k.slice(0, 40)}"`);
  for (const k of FACETS) {
    const v = q.get(k) ?? "";
    if (v.length > MAX_FACET) bad(`${k} is longer than ${MAX_FACET} characters`);
    f[k] = v;
  }
  if (!APPROVED.includes(f.approved)) bad("approved must be yes, no or empty");
  const int = (k, min, max, fallback) => {
    const v = q.get(k);
    if (v === null) return fallback;
    if (!/^\d{1,6}$/.test(v) || Number(v) < min || Number(v) > max)
      bad(`${k} must be an integer between ${min} and ${max}`);
    return Number(v);
  };
  return {
    f,
    offset: int("offset", 0, 999999, 0),
    limit: int("limit", 1, MAX_LIMIT, DEFAULT_LIMIT),
  };
}

function matches(s, f) {
  if (f.subject && s.subject !== f.subject) return false;
  if (f.tag && !s.tags.includes(f.tag)) return false;
  if (f.op && s.op !== f.op) return false;
  if (f.model && s.model !== f.model) return false;
  if (f.approved && s.approved !== (f.approved === "yes")) return false;
  if (!f.text) return true;
  const needle = f.text.toLowerCase();
  return [s.imageId, s.displayName, s.subject, s.model, ...s.tags].some((x) =>
    String(x ?? "")
      .toLowerCase()
      .includes(needle),
  );
}

function facetCounts(summaries) {
  const out = { subject: {}, tag: {}, op: {}, model: {} };
  const bump = (k, v) => {
    if (v) out[k][v] = (out[k][v] ?? 0) + 1;
  };
  for (const s of summaries) {
    bump("subject", s.subject);
    bump("op", s.op);
    bump("model", s.model);
    for (const t of s.tags) bump("tag", t);
  }
  return out;
}

/** The Images page's list for a query string (also art-gen's `images`): one answer, two callers. */
export function queryImages(root, rawQuery = "") {
  const { f, offset, limit } = parseQuery(rawQuery);
  const all = listImages(root).images.filter(usable).map(imageSummary);
  const hits = all.filter((s) => matches(s, f));
  return {
    total: hits.length,
    offset,
    items: hits.slice(offset, offset + limit),
    facets: facetCounts(all),
  };
}

/** One image's record with its summary (the page's detail, art-gen's `image`). */
export function imageDetail(root, imageId) {
  const { file: _file, ...rec } = readImage(root, imageId);
  return { ...rec, ...imageSummary(rec) };
}

/** One image's parents and children, exactly as the drawer's lineage rows show them. */
export function imageLineage(root, imageId) {
  const rec = readImage(root, imageId);
  const children = [];
  for (const other of listImages(root).images.filter(usable))
    for (const p of parentsOf(other))
      if (p.imageId === imageId) children.push({ imageId: other.imageId, role: p.role });
  return { imageId, parents: parentsOf(rec), children };
}

const listRoute = (res, ctx, rawQuery) =>
  sendJson(res, 200, { ok: true, ...queryImages(ctx.root, rawQuery) });
const detailRoute = (res, ctx, imageId) =>
  sendJson(res, 200, { ok: true, image: imageDetail(ctx.root, imageId) });
const lineageRoute = (res, ctx, imageId) =>
  sendJson(res, 200, { ok: true, ...imageLineage(ctx.root, imageId) });

/** Route one request; true when answered, false (nothing written) when it is not this module's. */
export async function handleImageOpsApi(req, res, ctx) {
  const cfg = ctx ?? {};
  const url = typeof req?.url === "string" ? req.url : "";
  const [rawPath, rawQuery = ""] = url.split("#")[0].split("?");
  if (!rawPath.startsWith(API_PREFIX)) return false;
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  if (method !== "GET" && method !== "HEAD") return false;
  try {
    if (rawPath !== new URL(url, "http://127.0.0.1").pathname) return false;
  } catch {
    return false;
  }
  const rest = rawPath.slice(API_PREFIX.length);
  const detail = DETAIL_RE.exec(rest);
  const lineage = LINEAGE_RE.exec(rest);
  if (rest !== "images" && !detail && !lineage) return false;
  if ((detail && !isImageId(detail[1])) || (lineage && !isImageId(lineage[1]))) return false;

  const gate = checkRequest(req, { port: cfg.port, token: cfg.token });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, cfg),
    });
    return true;
  }
  try {
    if (detail) detailRoute(res, cfg, detail[1]);
    else if (lineage) lineageRoute(res, cfg, lineage[1]);
    else listRoute(res, cfg, rawQuery);
  } catch (e) {
    sendError(res, e, cfg);
  }
  return true;
}
