// The gallery's asset route (plan 2026-11-18 §12; split from art-gallery-versions.mjs for G7):
//   GET gallery/asset/<pathId> -> every version of one logical asset, the default first.
// A branch-only version (plan 2026-11-20 §4.3: no file on disk, only a git object on a branch with
// no worktree) carries { branchOnly: true, gitId, branches } and no sha256, rev or copies; its
// preview comes from GET gallery/branch-preview/<pathId>/<gitId> (art-gallery-version-routes.mjs).
import { createHash } from "node:crypto";
import { fileShaAsync, knownSha } from "./art-file-sha.mjs";
import { assetCategories } from "./art-gallery-categories.mjs";
import { actorString, memberFiles } from "./art-gallery-query.mjs";
import { reply, resolveSafe } from "./art-gallery-safe.mjs";
import {
  detailOf,
  holdersOf,
  labelOf,
  PATH_ID_RE,
  pathOf,
  pendingBlock,
  regOf,
  revOf,
  servingOf,
} from "./art-gallery-versions.mjs";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { classifyLocation, mediaKindOf, probeMedia } from "./art-registry-media.mjs";

const sha256File = (buf) => createHash("sha256").update(buf).digest("hex");

const compactRecord = (rec) =>
  rec
    ? {
        artId: rec.artId,
        origin: rec.origin ?? "unknown",
        actor: actorString(rec.actor),
        model: rec.generator?.model ?? null,
        createdAt: rec.createdAt ?? null,
        label: rec.label ?? null,
      }
    : null;

function recordFor(registry, key, sha) {
  const cands = [registry?.byPath?.get(key), ...(registry?.bySha?.get(sha) ?? [])];
  return (
    cands.find(
      (r) => r && memberFiles(r).some((f) => pathKey(f.path) === key && f.sha256 === sha),
    ) ?? null
  );
}

function branchEntry(x) {
  return {
    sha256: null,
    rev: null,
    kind: x.kind,
    committed: true,
    pending: true,
    branchOnly: true,
    gitId: x.gitId,
    branches: x.branches ?? [],
    w: null,
    h: null,
    bytes: null,
    mtimeMs: Number.isFinite(x.changedAt) ? x.changedAt : null,
    copies: 0,
    checkouts: [],
    label: null,
    labelSource: null,
    record: null,
    detail: [],
  };
}

function versionEntry(v, registry, key, rel, x) {
  if (x.branchOnly) return branchEntry(x);
  const census = holdersOf(v, key, x.sha256);
  const held = census.length || x.kind !== "current" || !v.main ? census : [v.main];
  const serving = servingOf(v, key, x.sha256);
  let dims = { w: null, h: null, bytes: x.bytes ?? null };
  const r = serving ? resolveSafe(serving.root, rel) : { err: "MISSING" };
  // A model is never read here (no dims anyway): its size is the census stat fact.
  if (!r.err && mediaKindOf(rel) === "model") dims = { ...dims, bytes: dims.bytes ?? r.st.size };
  else if (!r.err)
    try {
      const p = probeMedia(r.abs);
      dims = { w: p.w, h: p.h, bytes: dims.bytes ?? p.bytes };
    } catch {}
  const mtimes = held
    .map((c) => v.scans.get(c.id)?.files.get(key)?.mtimeMs)
    .filter(Number.isFinite);
  const owner =
    x.kind === "current" ? v.main : (v.checkouts.find((c) => c.id === x.checkouts?.[0]) ?? held[0]);
  const lab = owner ? labelOf(v, owner) : { label: null, source: null };
  return {
    sha256: x.sha256,
    rev: revOf(v, serving, rel, x.sha256),
    kind: x.kind,
    committed: x.kind === "current" ? null : x.committed === true,
    pending: x.kind !== "current",
    ...dims,
    mtimeMs: mtimes.length ? Math.max(...mtimes) : null,
    copies: held.length,
    checkouts: held.map((c) => c.id),
    label: lab.label,
    labelSource: lab.source,
    record: compactRecord(recordFor(registry, key, x.sha256)),
    detail: held.map(detailOf),
  };
}

/** GET gallery/asset/<pathId> */
export function routeAsset(res, method, v, registry, pathId, loc) {
  const p = PATH_ID_RE.test(pathId) ? pathOf(v, registry, pathId) : null;
  if (!p) return reply(res, method, 404, { ok: false, code: "NOT_FOUND", error: "no such asset" });
  const a = v.index?.assets?.[p.key] ?? null;
  const rel = a?.path ?? p.rel;
  let curSha = a
    ? (a.current?.sha256 ?? null)
    : (v.scans.get(v.main?.id)?.files.get(p.key)?.sha256 ?? null);
  if (!a && !curSha) {
    const r = resolveSafe(v.home, rel);
    // A model's cold sha is never computed on this thread: the memo, else an off-thread hash and
    // a "verifying" answer until it lands.
    if (!r.err && mediaKindOf(rel) === "model") {
      curSha = knownSha(r.abs, r.st);
      if (!curSha) fileShaAsync(r.abs, r.st).catch(() => {});
    } else if (!r.err) curSha = sha256File(v.fsLike.readFileSync(r.abs));
  }
  const reg = regOf(registry).current.get(p.key);
  const list = [];
  if (curSha) list.push({ sha256: curSha, kind: "current" });
  for (const x of a?.versions ?? []) list.push(x);
  const def = a?.default ?? curSha;
  list.sort((x, y) => (x.sha256 === def ? -1 : y.sha256 === def ? 1 : 0));
  const versions = list.map((x) => versionEntry(v, registry, p.key, rel, x));
  const artId = a?.current?.artId ?? reg?.artId ?? null;
  const rev = versions.find((x) => x.sha256 === curSha)?.rev ?? null;
  const current = curSha ? { sha256: curSha, artId, rev } : null;
  const byId = new Map(v.checkouts.map((c) => [c.id, c]));
  const deletedIn = (a?.deletedIn ?? [])
    .filter((id) => byId.has(id))
    .map((id) => {
      const { label, source: labelSource } = labelOf(v, byId.get(id));
      return { checkoutId: id, label, labelSource, detail: detailOf(byId.get(id)) };
    });
  const moved =
    a?.movedTo || a?.movedFrom ? { to: a.movedTo ?? [], from: a.movedFrom ?? [] } : null;
  const location = classifyLocation(rel, loc);
  const cats = assetCategories(v.home, rel, { loc, inProgress: Boolean(pendingBlock(a)) });
  const body = { ok: true, path: rel, pathId: pathIdOf(p.key), location, current, default: def };
  return reply(res, method, 200, { ...body, ...cats, versions, deletedIn, moved });
}
