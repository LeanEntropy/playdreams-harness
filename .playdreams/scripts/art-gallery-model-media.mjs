// 3D-model fields of the gallery's item and list routes (plan 2026-12-09 §5.2).
//
//   modelItemMedia(state, rec) -> { model: facts | { status: "pending" }, rev? }
//     The facts come from the model-meta cache, else one worker job starts (art-model-meta-jobs)
//     and the drawer polls. The job is started only for a primary copy whose census size/mtime
//     still match the recorded sha256; otherwise the answer stays pending until the scan catches up.
//   routeModelMeta(res, method, view, registry, pathId, sha)  GET gallery/model-meta/<pathId>/<sha>
//   withModelFields(state, items) -> items
//   modelShowBlock(home, artShowAsset) -> { facts: {sha: facts}, viewer: status } | null
//     Each model item gains `triangles` from the cache only (a list fact: no file I/O, no parse).
import { fact, setFact } from "./art-gallery-list-facts.mjs";
import { isModelPath } from "./art-gallery-model-policy.mjs";
import { reply, resolveSafe } from "./art-gallery-safe.mjs";
import { holdersOf, PATH_ID_RE, pathOf, revOf, servingOf } from "./art-gallery-versions.mjs";
import { cachedModelMeta } from "./art-model-meta.mjs";
import { modelMetaFor } from "./art-model-meta-jobs.mjs";
import { readThumb, thumbDeps, thumbKey } from "./art-model-thumbs.mjs";
import { pathKey } from "./art-registry.mjs";
import { BASE_GROUPS, viewerStatus } from "./viewer-runtime.mjs";

const PENDING = Object.freeze({ status: "pending" });
const trianglesKey = (home, rel, sha) => `triangles\0${home}\0${rel}\0${sha ?? ""}`;
/** The count a card shows: drawn in the default scene, else unique in the file. */
const trianglesIn = (m) => {
  const t = m?.triangles;
  const n = t?.drawn ?? t?.unique;
  return typeof n === "number" ? n : null;
};

export function modelItemMedia(state, rec) {
  const f = rec?.file;
  if (f?.kind !== "model" || typeof f.path !== "string" || !f.sha256) return {};
  const home = state.repoRoot;
  const r = resolveSafe(home, f.path);
  if (r.err) return {};
  const c = state.cache?.get(pathKey(f.path));
  const same = c?.sha256 === f.sha256 && c.size === r.st.size && c.mtimeMs === r.st.mtimeMs;
  const model = same
    ? modelMetaFor(home, r.abs, r.st, f.sha256)
    : (cachedModelMeta(home, f.sha256) ?? PENDING);
  if (model.status !== "pending") setFact(trianglesKey(home, f.path, f.sha256), trianglesIn(model));
  const deps = thumbDeps(home, f.path);
  const thumb = deps === null ? null : readThumb(home, thumbKey(f.sha256, deps))?.png;
  const out = { model, ...(thumb ? { thumb } : {}) };
  const view = state.view?.();
  if (view) {
    const serving = servingOf(view, pathKey(f.path), f.sha256) ?? view.main;
    out.rev = revOf(view, serving, f.path, f.sha256);
  }
  return out;
}

export function withModelFields(state, items) {
  if (!Array.isArray(items) || !items.some((it) => it?.kind === "model")) return items;
  const home = state.repoRoot;
  return items.map((it) => {
    if (it?.kind !== "model" || typeof it.path !== "string") return it;
    const sha = it.sha256 ?? state.cache?.get(pathKey(it.path))?.sha256;
    const triangles = fact(trianglesKey(home, it.path, it.sha256), () =>
      trianglesIn(cachedModelMeta(home, sha)),
    );
    const deps = sha ? thumbDeps(home, it.path) : null;
    const thumb = deps === null ? null : readThumb(home, thumbKey(sha, deps))?.png;
    return { ...it, ...(triangles != null ? { triangles } : {}), ...(thumb ? { thumb } : {}) };
  });
}

const SHA_RE = /^[0-9a-f]{64}$/;
/** GET gallery/model-meta/<pathId>/<sha256> — one version's facts (the viewer's preflight), or
 *  pending while its parse job runs. Only a copy whose census size/mtime match is parsed. */
export function routeModelMeta(res, method, v, registry, pathId, sha) {
  const p = PATH_ID_RE.test(pathId) && SHA_RE.test(sha) ? pathOf(v, registry, pathId) : null;
  const rel = p ? (v.index?.assets?.[p.key]?.path ?? p.rel) : null;
  if (!rel || !isModelPath(rel))
    return reply(res, method, 404, {
      ok: false,
      code: "NOT_FOUND",
      error: "no such model version",
    });
  const hit = cachedModelMeta(v.home, sha);
  if (hit) return reply(res, method, 200, { ok: true, model: hit });
  const serving = servingOf(v, p.key, sha);
  const copies = [serving, ...holdersOf(v, p.key, sha).filter((c) => c !== serving)].filter(
    Boolean,
  );
  for (const c of copies) {
    const r = resolveSafe(c.root, rel);
    const f = r.err ? null : v.scans.get(c.id)?.files.get(p.key);
    if (f?.sha256 === sha && f.size === r.st.size && f.mtimeMs === r.st.mtimeMs)
      return reply(res, method, 200, { ok: true, model: modelMetaFor(v.home, r.abs, r.st, sha) });
  }
  return reply(res, method, 200, { ok: true, model: PENDING });
}

/** art_show's model block for one asset (plan 2026-12-09 §6.6): each version's cached facts (or
 *  unread: the studio parses on view) and whether the 3D viewer runtime is on this machine. */
export function modelShowBlock(home, shown) {
  if (!isModelPath(shown?.path ?? "")) return null;
  const shas = shown.version ? [shown.version.sha256] : (shown.versions ?? []).map((x) => x.sha256);
  const facts = Object.fromEntries(
    shas.slice(0, 20).map((sha) => [sha, cachedModelMeta(home, sha) ?? { status: "unread" }]),
  );
  const decoders = new Set(Object.values(facts).flatMap((f) => f.extensions?.decoders ?? []));
  const groups = [...BASE_GROUPS, ...["draco", "ktx2"].filter((g) => decoders.has(g))];
  return { facts, viewer: viewerStatus(home, groups) };
}
