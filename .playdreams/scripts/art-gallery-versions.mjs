// Versions in the unified gallery (plan 2026-11-18 §5, §8, §12): list decoration, the asset route,
// and the per-request view the version/preview/targets routes (art-gallery-version-routes) use.
// Every input is the home (primary tree): the stored project index, list.json and the census of
// each checkout — never the launching checkout, so any host answers byte-identically.
// A path absent from the index has exactly one version: the primary tree's bytes.
// Branch, folder and HEAD appear ONLY in `detail` fields; labels come from art-checkout-labels.
import * as nodeFs from "node:fs";
import { basename } from "node:path";
import { assetDeps, presentationRev } from "./art-asset-deps.mjs";
import { checkoutsDir, readJson } from "./art-checkout-git-io.mjs";
import { checkoutLabel } from "./art-checkout-labels.mjs";
import { loadScan, scanCachePath } from "./art-checkout-scan.mjs";
import { versionDate } from "./art-gallery-dates.mjs";
import { fact, setFact } from "./art-gallery-list-facts.mjs";
import { memberFiles } from "./art-gallery-query.mjs";
import { pathIdOf } from "./art-index.mjs";
import { readList } from "./art-index-inputs.mjs";
import { pathKey } from "./art-registry.mjs";
import { MEDIA_EXT } from "./art-registry-media.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { execFileSync } from "./lib/env-child.mjs";

export const PATH_ID_RE = /^p-[0-9a-f]{24}$/;
const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
};
const isDir = (fsLike, p) => {
  try {
    return fsLike.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const syncGit = (args, { cwd } = {}) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 3000,
    windowsHide: true,
  });

const views = new Map(); // home → { sig, view }

/** The per-home view: index, existing checkouts, their census, pathId map. Reloaded on change. */
export function versionsView(home, { fsLike = nodeFs, runGit = syncGit } = {}) {
  const git = projectIdentity(home, { fs: fsLike }).git;
  const dir = checkoutsDir(home);
  const listed = git ? readList(home, { fsLike })?.checkouts : null;
  const primary = { id: "w-main", root: home, adminName: null, head: null, primary: true };
  const checkouts = (listed ?? [primary]).filter((c) => isDir(fsLike, c.root));
  const scanSig = (c) => (git ? statSig(fsLike, scanCachePath(home, c.id)) : "-");
  const sig = [git, statSig(fsLike, `${dir}/index.json`), statSig(fsLike, `${dir}/graph.json`)]
    .concat(checkouts.map((c) => `${c.id}=${c.root}=${scanSig(c)}`))
    .join("|");
  const memo = views.get(home);
  if (memo?.sig === sig) return { ...memo.view, runGit, labels: new Map() };
  const raw = git ? readJson(`${dir}/index.json`, fsLike) : null;
  const index = raw?.v === 1 && raw.assets ? raw : null;
  const scans = new Map();
  for (const c of checkouts) if (git) scans.set(c.id, loadScan(home, c.id, { fsLike }));
  const byPathId = new Map();
  for (const [key, a] of Object.entries(index?.assets ?? {}))
    byPathId.set(a.pathId, { key, rel: a.path });
  const main = checkouts.find((c) => c.primary);
  for (const [key, f] of scans.get(main?.id)?.files ?? [])
    if (!byPathId.has(pathIdOf(key))) byPathId.set(pathIdOf(key), { key, rel: f.rel });
  const graph = git ? readJson(`${dir}/graph.json`, fsLike) : null;
  const view = { home, git, fsLike, index, checkouts, scans, byPathId, graph, main };
  views.set(home, { sig, view });
  return { ...view, runGit, labels: new Map() };
}

const regMemo = new WeakMap();
/** Registry facts keyed by path: current keys, artIds and the pathId → rel map. */
export function regOf(registry) {
  const recs = registry?.records ?? new Map();
  let m = regMemo.get(recs);
  if (m) return m;
  m = { current: new Map(), byPathId: new Map() };
  for (const rec of recs.values()) {
    if (rec.supersededBy) continue;
    const paths = [rec.file?.path, ...memberFiles(rec).map((f) => f.path)].filter(Boolean);
    for (const p of paths) {
      const key = pathKey(p);
      if (!m.current.has(key)) m.current.set(key, rec);
      m.byPathId.set(pathIdOf(key), { key, rel: p });
    }
  }
  regMemo.set(recs, m);
  return m;
}

/** pathId → { key, rel } or null. */
export const pathOf = (v, registry, pathId) =>
  v.byPathId.get(pathId) ?? regOf(registry).byPathId.get(pathId) ?? null;

/** Checkouts whose census holds `key` at `sha`, in index order (primary, then root path). */
export const holdersOf = (v, key, sha) =>
  v.checkouts.filter((c) => v.scans.get(c.id)?.files.get(key)?.sha256 === sha);

/** The serving copy's checkout: the primary when it holds the version, else the first holder. */
export function servingOf(v, key, sha) {
  const a = v.index?.assets?.[key];
  const held = holdersOf(v, key, sha);
  if (held[0]?.primary) return held[0];
  const first = a?.versions?.find((x) => x.sha256 === sha)?.checkouts?.[0];
  return v.checkouts.find((c) => c.id === first) ?? held[0] ?? v.main ?? null;
}

/** Live presentation revision of one version at its serving copy (§5). */
export function revOf(v, checkout, rel, sha) {
  if (!sha) return null;
  try {
    return presentationRev(
      sha,
      checkout ? assetDeps(checkout.root, rel, { fsLike: v.fsLike }) : [],
    );
  } catch {
    return presentationRev(sha, []);
  }
}

const revKey = (checkout, rel, sha) => `rev\0${checkout?.root ?? ""}\0${rel}\0${sha}`;

/** revOf memoised across requests (art-gallery-list-facts.mjs) on the real fs, for DISPLAY only:
 *  the list's cards read it with no sidecar stat per request, so it may trail a dependency edit. */
export function memoRevOf(v, checkout, rel, sha) {
  if (!sha || v.fsLike !== nodeFs) return revOf(v, checkout, rel, sha);
  return fact(revKey(checkout, rel, sha), () => revOf(v, checkout, rel, sha));
}

/** The live revision, for a route that VALIDATES one (preview): computed now, never from the memo,
 *  and recorded into it so the next list shows the same answer. */
export function currentRevOf(v, checkout, rel, sha) {
  const rev = revOf(v, checkout, rel, sha);
  if (sha && v.fsLike === nodeFs) setFact(revKey(checkout, rel, sha), rev);
  return rev;
}

export const pendingBlock = (a) => {
  if (!a || (!a.versions.length && !a.deletedIn.length)) return null;
  const kinds = new Set(a.versions.map((x) => x.kind));
  if (a.deletedIn.length) kinds.add("deleted");
  return { versions: a.versions.length, kinds: [...kinds].sort() };
};

/** `pending` over every member of a record (a set is in progress when any member is). */
export function pendingOf(v, rec) {
  const files = rec.worktreeOnly ? [rec.file] : memberFiles(rec);
  let out = null;
  for (const f of files) {
    const p = pendingBlock(v.index?.assets?.[pathKey(f.path)]);
    if (!p) continue;
    out = out ?? { versions: 0, kinds: [] };
    out.versions += p.versions;
    out.kinds = [...new Set([...out.kinds, ...p.kinds])].sort();
  }
  return out;
}

/** The list decorator art-gallery-query.mjs calls for `versions=1` (§12, GET gallery). */
export function listVersions(v, registry) {
  const reg = regOf(registry);
  const extOf = (p) => String(p).split(".").pop().toLowerCase();
  return {
    pendingOf: (rec) => pendingOf(v, rec),
    worktreeOnly: () =>
      Object.entries(v.index?.assets ?? {})
        .filter(([key, a]) => !a.current && a.versions.length && !reg.current.has(key))
        .map(([, a]) => {
          const d = a.versions.find((x) => x.sha256 === a.default) ?? a.versions[0];
          const meta = MEDIA_EXT[extOf(a.path)] ?? { kind: null, mediaType: null };
          const at = Number.isFinite(d.oldestMtimeMs) ? new Date(d.oldestMtimeMs) : null;
          const file = { path: a.path, sha256: a.default, ...meta, w: null, h: null };
          const createdAt = at?.toISOString() ?? null;
          const dated = versionDate(registry, a.path, d); // changedAt, dateBasis (§6.8)
          return { artId: null, worktreeOnly: true, file, origin: "unknown", createdAt, ...dated };
        }),
    decorate: (rec, cached) => {
      const first = rec.worktreeOnly ? rec.file : memberFiles(rec)[0];
      if (!first?.path) return { pathId: null, sha256: null, rev: null, versionCount: 0 };
      const key = pathKey(first.path);
      const a = v.index?.assets?.[key];
      const sha =
        a?.default ??
        v.scans.get(v.main?.id)?.files.get(key)?.sha256 ??
        cached(first.path)?.sha256 ??
        first.sha256 ??
        null;
      const versionCount = a ? (a.current ? 1 : 0) + a.versions.length : 1;
      const rev = memoRevOf(v, servingOf(v, key, sha) ?? v.main, first.path, sha);
      const pending = pendingOf(v, rec);
      const out = { pathId: pathIdOf(key), sha256: sha, rev, versionCount };
      // Only on a branch (no file anywhere): the card previews the git object (G7).
      const only = !sha ? a?.versions?.find((x) => x.branchOnly && x.gitId) : null;
      if (only) out.gitId = only.gitId;
      return pending ? { ...out, pending } : out;
    },
  };
}

export function labelOf(v, c) {
  if (v.labels.has(c.id)) return v.labels.get(c.id);
  const base = v.graph?.heads?.[c.head]?.bases?.[0];
  let out = { label: null, source: null };
  try {
    const opts = { runGit: v.runGit, fsLike: v.fsLike, base };
    out = checkoutLabel(v.home, c, { ...opts, canonicalHead: v.index?.canonicalHead ?? undefined });
  } catch {}
  v.labels.set(c.id, out);
  return out;
}
export const detailOf = (c) => ({
  branch: c.branch ?? null,
  folder: basename(c.root),
  head: c.head ?? null,
});
