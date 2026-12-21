// The project index of the worktree-aware Art Studio (plan 2026-11-18 §5, §7, §8, §12): a PURE
// fold, no I/O. Input = the stored census of every checkout plus the cached git facts; output = one
// entry per logical asset (path) that has something beyond the primary tree's copy: work versions
// in linked checkouts, deletions, moves. A path absent from `assets` is canonical-only: its default
// is the primary tree's bytes and it has exactly one version. Nothing here depends on the launching
// checkout; the same inputs always fold to the same bytes.
//
// Unknown is not absent: a git fact the caller has not fetched yet is `undefined` (the fold reports
// it in `needs` and leaves the path unclassified), while `null` means git said "not there".
import { createHash } from "node:crypto";
import { presentationRev } from "./art-asset-deps.mjs";
import { foldBranches } from "./art-index-branches.mjs";

export const INDEX_V = 1;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const pathIdOf = (key) => `p-${sha256(key).slice(0, 24)}`;
export const depsKey = (checkoutId, rel) => `${checkoutId}\0${rel}`;

/**
 * §7 for one path in one linked checkout → { result, committed?, missing? }. `b` may be one id or
 * an array (several merge-bases: any match). `after` = { ids: Set, deleted } or undefined. `hasBase`
 * false = no merge-base (final); undefined = the graph is not known yet.
 */
export function classifyDetail({ C = null, V = null, g, h, b, after, ignored, hasBase }) {
  if ((C ?? null) === (V ?? null)) return { result: "same" };
  const gg = V === null ? null : g;
  let differs;
  if (gg !== undefined && h !== undefined) differs = gg !== h;
  else if (V !== null && h === null) differs = true; // a working file vs no file in HEAD
  if (differs === true) {
    if (h === null && V !== null && ignored !== false) {
      if (ignored === true) return { result: "dropped" };
      return { result: "unclassified", missing: ["ignored"] };
    }
    return { result: "work", committed: false };
  }
  const missing = [];
  if (gg === undefined) missing.push("g");
  if (h === undefined) missing.push("h");
  if (hasBase === undefined) missing.push("base");
  if (differs === undefined || hasBase === false || hasBase === undefined)
    return { result: "unclassified", missing };
  if (b === undefined) return { result: "unclassified", missing: ["b"] };
  if ((Array.isArray(b) ? b : [b]).some((x) => (x ?? null) === h)) return { result: "behind" };
  if (!after) return { result: "unclassified", missing: ["after"] };
  const took = h !== null ? after.ids.has(h) : after.deleted === true;
  return took ? { result: "behind" } : { result: "work", committed: true };
}

/** "same" | "work" | "behind" | "unclassified" | "dropped" */
export const classify = (facts) => classifyDetail(facts).result;

/** §8: the primary tree's bytes; else the version whose oldest copy is oldest; ties by sha256. */
export function defaultVersion({ current, versions }) {
  if (current?.sha256) return current.sha256;
  let best = null;
  for (const v of versions ?? [])
    if (
      !best ||
      v.oldestMtimeMs < best.oldestMtimeMs ||
      (v.oldestMtimeMs === best.oldestMtimeMs && v.sha256 < best.sha256)
    )
      best = v;
  return best?.sha256 ?? null;
}

/** Pathspecs for canonicalChanges: the top-level entry of every censused path, sorted. */
export function scopeDirsOf(scans) {
  const dirs = new Set();
  for (const s of scans.values()) for (const f of s.files.values()) dirs.add(f.rel.split("/")[0]);
  return [...dirs].sort(byStr);
}

/** The linked head whose `base..canonical` range is longest: its range covers the most heads. */
export function oldestOf(graph, heads) {
  let best = null;
  for (const head of new Set(heads)) {
    const e = graph?.get(head);
    if (!e?.bases.length) continue;
    const base = [...e.bases].sort(byStr)[0];
    const n = e.after.size;
    if (!best || n > best.rangeSize || (n === best.rangeSize && base < best.base))
      best = { head, base, rangeSize: n };
  }
  return best;
}

const subset = (a, b) => [...a].every((x) => b.has(x));

/** What canonical recorded for `k` after this checkout's base, or undefined while unknown. */
function afterFor(k, ge, ctx) {
  const { changes, ownerAfter, canonTree } = ctx;
  if (changes instanceof Map && ownerAfter && subset(ge.after, ownerAfter)) {
    const list = (changes.get(k) ?? []).filter((x) => ge.after.has(x.commit));
    const ids = new Set(list.filter((x) => x.gitId).map((x) => x.gitId));
    return { ids, deleted: list.some((x) => x.gitId === null) };
  }
  if (changes === undefined && ownerAfter && subset(ge.after, ownerAfter)) {
    ctx.needChanges();
    return undefined;
  }
  const t = canonTree(); // null changes (unknown, over cap) or a head the range misses: trees alone
  if (!t) return undefined;
  const hc = t.get(k) ?? null;
  return { ids: new Set(hc ? [hc] : []), deleted: hc === null };
}

export function foldIndexDetailed(input) {
  const {
    canonicalArtIds = new Map(),
    checkouts = [],
    scans = new Map(),
    deps = new Map(),
  } = input;
  const canonicalHead = input.canonicalHead ?? null;
  const gf = input.gitFacts ?? {};
  const graph = gf.graph ?? null;
  const trees = gf.trees ?? new Map();
  const primary = checkouts.find((c) => c.primary) ?? null;
  const canon = input.canonicalFiles ?? scans.get(primary?.id)?.files ?? new Map();
  const canonComplete = scans.get(primary?.id)?.complete === true;
  const linkedHeads = checkouts.filter((c) => !c.primary && c.head).map((c) => c.head);
  const owner = graph ? oldestOf(graph, linkedHeads) : null;
  const scopeDirs = scopeDirsOf(scans);
  const needs = { graph: null, trees: new Set(), changes: null, ids: [], ignore: [], deps: [] };
  const assets = new Map();
  const out = {};
  let unclassified = 0;
  let outstanding = !canonComplete;
  const treeOf = (commit) => {
    const t = trees.get(commit);
    if (!t) needs.trees.add(commit);
    return t;
  };
  const assetOf = (k, rel) => {
    if (!assets.has(k))
      assets.set(k, { rel, versions: new Map(), deletedIn: [], to: new Map(), from: new Map() });
    return assets.get(k);
  };
  const link = (m, rel, id) => m.set(rel, [...(m.get(rel) ?? []), id]);

  for (const c of checkouts) {
    const s = scans.get(c.id) ?? { complete: false, files: new Map() };
    const entry = { censusComplete: s.complete === true, head: c.head ?? null, classified: true };
    out[c.id] = c.primary ? { ...entry, primary: true } : entry;
    if (!s.complete) outstanding = true;
    if (c.primary) continue;
    const ge = graph?.get(c.head);
    const hasBase = !c.head || !canonicalHead ? false : ge ? ge.bases.length > 0 : undefined;
    if (hasBase === undefined) needs.graph = { canonicalHead, heads: linkedHeads };
    const facts = gf.ids?.get(c.id) ?? { ids: {}, answers: {}, ignoreStale: false };
    const keys = new Set(s.files.keys());
    if (s.complete) for (const k of canon.keys()) keys.add(k);
    const ctx = {
      changes: gf.changes,
      ownerAfter: owner ? graph.get(owner.head).after : null,
      canonTree: () => (canonicalHead ? treeOf(canonicalHead) : undefined),
      needChanges: () => {
        needs.changes = { canonicalHead, oldestBase: owner.base, rangeSize: owner.rangeSize };
        needs.changes.scopeDirs = scopeDirs;
      },
    };
    const needIds = [];
    const untracked = [];
    let ignoreMissing = false;
    const added = [];
    const deleted = [];
    for (const k of [...keys].sort(byStr)) {
      const vf = s.files.get(k);
      const cf = canon.get(k);
      const V = vf?.sha256 ?? null;
      const C = cf?.sha256 ?? null;
      if (V === C) continue;
      if (C === null && !canonComplete) {
        entry.classified = false;
        continue;
      }
      let g = V === null ? null : undefined;
      const hit = vf ? facts.ids?.[vf.rel] : null;
      if (vf && Array.isArray(hit) && hit[0] === vf.size && hit[1] === vf.mtimeMs) g = hit[2];
      else if (vf) needIds.push(vf.rel);
      const hTree = c.head ? treeOf(c.head) : undefined;
      const h = hTree ? (hTree.get(k) ?? null) : undefined;
      const bTrees = ge?.bases.length ? ge.bases.map(treeOf) : [];
      const b = bTrees.length && bTrees.every(Boolean) ? bTrees.map((t) => t.get(k) ?? null) : [];
      const answers = facts.answers ?? {};
      const ignored = vf && Object.hasOwn(answers, vf.rel) ? answers[vf.rel] === true : undefined;
      if (vf && h === null) untracked.push(vf.rel);
      const base = {
        C,
        V,
        g,
        h,
        b: ge?.bases.length && b.length ? b : undefined,
        ignored,
        hasBase,
      };
      let d = classifyDetail(base);
      if (d.missing?.includes("after"))
        d = classifyDetail({ ...base, after: afterFor(k, ge, ctx) });
      if (d.missing?.includes("ignored")) ignoreMissing = true;
      if (d.result === "unclassified") {
        unclassified++;
        if (d.missing?.length) {
          outstanding = true;
          entry.classified = false;
        }
        continue;
      }
      if (d.result !== "work") continue;
      const a = assetOf(k, cf?.rel ?? vf.rel);
      if (V === null) {
        a.deletedIn.push(c.id);
        deleted.push({ k, rel: cf.rel, ids: [h, ...(base.b ?? [])].filter(Boolean) });
        continue;
      }
      const v = a.versions.get(V) ?? { kind: C ? "modified" : "added", holders: [], all: true };
      v.holders.push(c.id);
      v.all = v.all && d.committed === true;
      v.bytes ??= vf.size;
      a.versions.set(V, v);
      if (C === null) added.push({ k, rel: vf.rel, g });
    }
    if (needIds.length) needs.ids.push({ id: c.id, root: c.root, rels: needIds });
    if (untracked.length)
      needs.ignore.push({
        id: c.id,
        root: c.root,
        rels: untracked,
        missing: ignoreMissing || facts.ignoreStale === true,
      });
    for (const ad of added)
      for (const de of deleted)
        if (ad.g && de.ids.includes(ad.g)) {
          link(assets.get(de.k).to, ad.rel, c.id);
          link(assets.get(ad.k).from, de.rel, c.id);
        }
  }

  const moves = (m) =>
    m.size
      ? [...m].sort(([a], [b]) => byStr(a, b)).map(([path, ids]) => ({ path, checkouts: ids }))
      : null;
  const revOf = (id, rel, sha) => {
    const d = deps.get(depsKey(id, rel));
    if (!d) needs.deps.push({ checkoutId: id, rel });
    return d ? presentationRev(sha, d) : null;
  };
  const index = { v: INDEX_V, canonicalHead, complete: false, unclassified, counts: null };
  index.checkouts = out;
  index.assets = {};
  for (const k of [...assets.keys()].sort(byStr)) {
    const a = assets.get(k);
    const cf = canon.get(k);
    const versions = [...a.versions].map(([sha, v]) => {
      let oldest = Infinity;
      for (const c of checkouts) {
        const f = scans.get(c.id)?.files.get(k);
        if (f?.sha256 === sha && f.mtimeMs < oldest) oldest = f.mtimeMs;
      }
      return {
        sha256: sha,
        kind: v.kind,
        committed: v.all,
        rev: revOf(v.holders[0], a.rel, sha),
        bytes: v.bytes,
        oldestMtimeMs: oldest,
        checkouts: v.holders,
      };
    });
    versions.sort((x, y) => x.oldestMtimeMs - y.oldestMtimeMs || byStr(x.sha256, y.sha256));
    const current = cf
      ? { sha256: cf.sha256, artId: canonicalArtIds.get(k) ?? null, rev: null }
      : null;
    if (current) current.rev = revOf(primary.id, a.rel, cf.sha256);
    index.assets[k] = {
      pathId: pathIdOf(k),
      path: a.rel,
      current,
      default: defaultVersion({ current, versions }),
      versions,
      deletedIn: a.deletedIn,
      movedTo: moves(a.to),
      movedFrom: moves(a.from),
    };
  }
  index.complete = !outstanding;
  foldBranches(index, input, { needs, canon, primary, revOf, scopeDirs }); // sets counts
  return { index, needs: { ...needs, trees: [...needs.trees].sort(byStr) } };
}

/** The pure fold (§12). See foldIndexDetailed for the facts the caller still has to fetch. */
export const foldIndex = (input) => foldIndexDetailed(input).index;
