// Stored inputs of the project index (plan 2026-11-18 §5, §6): the checkout list, every census,
// the git-fact caches under `<home>/.playdreams/var/art/registry/checkouts/`, and the spawn-free
// input signature that says whether any of them moved since the last fold. Filesystem only. Keyed
// caches are read only under their CURRENT key (graph.json, changes.json): a slow writer that
// stored an older key's answer reads as "not fetched yet", never as an answer.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { SHEET_EXTS, SIDECAR_EXTS } from "./art-asset-deps.mjs";
import { changesKey, graphKey, MAX_CHANGE_COMMITS } from "./art-checkout-git.mjs";
import { ignoreSignature } from "./art-checkout-git-facts.mjs";
import { checkoutsDir, readJson } from "./art-checkout-git-io.mjs";
import { loadScan } from "./art-checkout-scan.mjs";
import { oldestOf, scopeDirsOf } from "./art-index.mjs";
import { pathKey, REGISTRY_REL } from "./art-registry.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
export const OWN_FILE = /^(w-main|w-[0-9a-f]{12})\.(scan|git)\.json$/;
// Files in checkouts/ that are outputs of the fold or its bookkeeping, never inputs.
const NOT_INPUT = new Set(["index.json", "census.json", "harvest.jsonl"]);

const statSig = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
};

/** list.json → { signature, checkouts } or null. */
export function readList(home, { fsLike = nodeFs } = {}) {
  const raw = readJson(join(checkoutsDir(home), "list.json"), fsLike);
  if (raw?.v !== 1 || !Array.isArray(raw.checkouts) || typeof raw.signature !== "string")
    return null;
  const checkouts = raw.checkouts.filter(
    (c) => c && typeof c.id === "string" && typeof c.root === "string",
  );
  return { signature: raw.signature, checkouts };
}

function readTree(home, commit, fsLike) {
  const raw = readJson(join(checkoutsDir(home), `tree-${commit}.json`), fsLike);
  if (raw?.v !== 1 || raw.commit !== commit || !raw.files) return null;
  return new Map(Object.entries(raw.files).map(([rel, id]) => [pathKey(rel), id]));
}

function readGraph(home, canonicalHead, heads, fsLike) {
  const raw = readJson(join(checkoutsDir(home), "graph.json"), fsLike);
  if (raw?.v !== 1 || raw.key !== graphKey(canonicalHead, heads)) return null;
  return new Map(
    Object.entries(raw.heads ?? {}).map(([h, v]) => [
      h,
      { bases: v.bases ?? [], after: new Set(v.after ?? []) },
    ]),
  );
}

/** undefined = not fetched yet; null = unknown (over the cap): judge by trees; else the Map. */
function readChanges(home, canonicalHead, graph, heads, scans, fsLike) {
  const owner = graph ? oldestOf(graph, heads) : null;
  if (!owner) return undefined;
  if (owner.base === canonicalHead) return new Map();
  if (owner.rangeSize > MAX_CHANGE_COMMITS) return null;
  const raw = readJson(join(checkoutsDir(home), "changes.json"), fsLike);
  if (raw?.v !== 1 || raw.key !== changesKey(canonicalHead, owner.base, scopeDirsOf(scans)))
    return undefined;
  return new Map(
    Object.entries(raw.paths ?? {}).map(([k, l]) => [
      k,
      l.map(([commit, gitId]) => ({ commit, gitId })),
    ]),
  );
}

function readFacts(home, checkout, fsLike) {
  const raw = readJson(join(checkoutsDir(home), `${checkout.id}.git.json`), fsLike);
  if (raw?.v !== 1 || raw.root !== checkout.root) return null;
  const answers = raw.ignore?.answers ?? {};
  const ignoreStale = raw.ignore?.sig !== ignoreSignature(checkout.root, fsLike);
  return { ids: raw.ids ?? {}, answers, ignoreStale };
}

/** Everything foldIndex needs, read from the stored files only. */
export function loadInputs(home, checkouts, { fsLike = nodeFs, artIds = new Map() } = {}) {
  const scans = new Map();
  for (const c of checkouts) scans.set(c.id, loadScan(home, c.id, { fsLike }));
  const primary = checkouts.find((c) => c.primary);
  const canonicalHead = COMMIT.test(primary?.head ?? "") ? primary.head : null;
  const heads = checkouts.filter((c) => !c.primary && c.head).map((c) => c.head);
  const graph = canonicalHead ? readGraph(home, canonicalHead, heads, fsLike) : null;
  const trees = new Map();
  const want = new Set([canonicalHead, ...heads]);
  for (const e of graph?.values() ?? []) for (const b of e.bases) want.add(b);
  for (const c of want) {
    const t = COMMIT.test(c ?? "") ? readTree(home, c, fsLike) : null;
    if (t) trees.set(c, t);
  }
  const ids = new Map();
  for (const c of checkouts) {
    const f = c.primary ? null : readFacts(home, c, fsLike);
    if (f) ids.set(c.id, f);
  }
  const changes = canonicalHead
    ? readChanges(home, canonicalHead, graph, heads, scans, fsLike)
    : undefined;
  return {
    canonicalHead,
    checkouts,
    scans,
    canonicalFiles: scans.get(primary?.id)?.files ?? new Map(),
    canonicalArtIds: artIds,
    gitFacts: { graph, trees, changes, ids },
  };
}

/** path → artId of the primary tree's registry records (set members included). */
export function artIdsOf(registryIndex) {
  const m = new Map();
  for (const [k, rec] of registryIndex?.byPath ?? []) if (!rec.supersededBy) m.set(k, rec.artId);
  for (const [k, mem] of registryIndex?.byMember ?? []) m.set(k, mem.artId);
  return m;
}

/** The files assetDeps would look at for one copy (members excluded: each is its own asset). */
function depCandidates(rel) {
  const slash = rel.lastIndexOf("/");
  const base = rel.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const stem = rel.slice(0, slash + 1) + (dot > 0 ? base.slice(0, dot) : base);
  return [...SIDECAR_EXTS.map((e) => rel + e), ...SHEET_EXTS.map((e) => stem + e)];
}

/** Serving copies of an index: the primary copy of `current`, the first holder of each version. */
export function servingCopies(index, primaryId = "w-main") {
  const out = [];
  for (const a of Object.values(index?.assets ?? {})) {
    if (a.current) out.push({ checkoutId: primaryId, rel: a.path });
    for (const v of a.versions ?? []) out.push({ checkoutId: v.checkouts[0], rel: a.path });
  }
  return out;
}

/** Stat signature of the dependency files of the given serving copies. */
export function depsSignature(copies, checkouts, { fsLike = nodeFs } = {}) {
  const roots = new Map(checkouts.map((c) => [c.id, c.root]));
  const parts = [];
  for (const { checkoutId, rel } of copies) {
    const root = roots.get(checkoutId);
    if (!root) continue;
    for (const d of depCandidates(rel))
      parts.push(`${checkoutId}:${d}=${statSig(fsLike, join(root, d))}`);
  }
  return sha256(parts.sort().join("\n"));
}

/** Spawn-free signature of every stored fold input except dependency files (see depsSignature). */
export function inputSignature(home, { fsLike = nodeFs } = {}) {
  const dir = checkoutsDir(home);
  let names = [];
  try {
    names = fsLike.readdirSync(dir).sort();
  } catch {}
  const parts = [`events=${statSig(fsLike, join(home, REGISTRY_REL, "events.jsonl"))}`];
  for (const n of names)
    if (!NOT_INPUT.has(n) && !n.endsWith(".tmp"))
      parts.push(`${n}=${statSig(fsLike, join(dir, n))}`);
  return sha256(parts.join("\n"));
}
