// art_show / art_lineage by asset (plan 2026-11-18 §9.4, §12): an asset named by pathId or by its
// project-relative path is answered from the project index of the studio home, so one that exists
// only in a linked checkout can be shown. Without sha256: every version with its copies (the
// physical path in each checkout that holds it), its rev and whether it is the default. With
// sha256: that version's copies, rev, dependencies and the provenance its holding checkout
// recorded (read-only: that checkout's events.jsonl is folded, never re-indexed in place).
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { isModelPath } from "./art-gallery-model-policy.mjs";
import { resolveSafe } from "./art-gallery-safe.mjs";
import { holdersOf, labelOf, revOf, servingOf } from "./art-gallery-versions.mjs";
import {
  assetOf,
  homeView,
  provenanceOf,
  readVersion,
  VersionError,
} from "./art-version-source.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const labelFor = (v, c) => labelOf(v, c).label ?? (c.primary ? "Main project" : "Working copy");

function copiesOf(v, c, rel) {
  return {
    checkoutId: c.id,
    label: labelFor(v, c),
    primary: c.primary === true,
    path: join(c.root, rel),
  };
}

function pendingOf(ia) {
  if (!ia || (!ia.versions.length && !ia.deletedIn?.length)) return null;
  const kinds = new Set(ia.versions.map((x) => x.kind));
  if (ia.deletedIn?.length) kinds.add("deleted");
  return { versions: ia.versions.length, kinds: [...kinds].sort() };
}

/** Every version of the asset, default first. */
function versionsOf(h, a) {
  const { home, view: v, registry } = h;
  const ia = v.index?.assets?.[a.key] ?? null;
  let cur = ia
    ? (ia.current?.sha256 ?? null)
    : (v.scans.get(v.main?.id)?.files.get(a.key)?.sha256 ?? null);
  if (!ia && !cur) {
    const r = resolveSafe(home, a.rel);
    if (!r.err) cur = sha256(nodeFs.readFileSync(r.abs));
  }
  const list = cur ? [{ sha256: cur, kind: "current" }] : [];
  list.push(...(ia?.versions ?? []));
  const def = ia?.default ?? cur;
  list.sort((x, y) => (x.sha256 === def ? -1 : y.sha256 === def ? 1 : 0));
  const versions = list.map((x) => {
    const held = holdersOf(v, a.key, x.sha256);
    const copies = held.length || x.kind !== "current" || !v.main ? held : [v.main];
    return {
      sha256: x.sha256,
      rev: revOf(v, servingOf(v, a.key, x.sha256), a.rel, x.sha256),
      kind: x.kind,
      committed: x.kind === "current" ? null : x.committed === true,
      default: x.sha256 === def,
      copies: copies.map((c) => copiesOf(v, c, a.rel)),
    };
  });
  const artId = ia?.current?.artId ?? registry.byPath?.get(a.key)?.artId ?? null;
  const pending = pendingOf(ia);
  return {
    pathId: a.pathId,
    path: a.rel,
    current: cur ? { sha256: cur, artId } : null,
    default: def,
    versionCount: versions.length,
    ...(pending ? { pending } : {}),
    versions,
  };
}

const selOf = (a, sha) => ({ pathId: a.pathId, sha256: sha });

/** art_show by asset: { pathId, path, current, default, versionCount, pending?, versions } (+ version). */
export function inspectAsset(root, sel) {
  const h = homeView(root);
  const a = assetOf(h.view, h.registry, sel);
  if (!a) throw new VersionError("NOT_FOUND", "no such asset");
  const all = versionsOf(h, a);
  if (sel.sha256 === undefined) return all;
  const listed = all.versions.find((x) => x.sha256 === sel.sha256);
  const { versions: _v, ...rest } = all;
  // A 3D model is never read whole (plan 2026-12-09 §6.1): its version carries no deps or rev.
  if (isModelPath(a.rel)) {
    if (!listed) throw new VersionError("NOT_FOUND", "no such version");
    return { ...rest, version: { ...listed, rev: null, deps: null, provenance: null } };
  }
  const src = readVersion(h.home, selOf(a, sel.sha256), h);
  const version = {
    ...(listed ?? { sha256: sel.sha256, kind: "unknown", committed: null, default: false }),
    rev: src.rev,
    copies: listed?.copies ?? [copiesOf(h.view, src.checkout, a.rel)],
    deps: src.deps,
    provenance: provenanceOf(h.home, src)?.record ?? null,
  };
  return { ...rest, version };
}

/**
 * art_lineage by asset: the provenance record of the version (sha256, else the default) and the
 * records to walk — the home's plus the holding checkout's, so a worktree-only record has its
 * lineage too. → { artId, pathId, sha256, records } | throws NOT_FOUND.
 */
export function lineageSource(root, sel) {
  const h = homeView(root);
  const a = assetOf(h.view, h.registry, sel);
  if (!a) throw new VersionError("NOT_FOUND", "no such asset");
  const sha = sel.sha256 ?? versionsOf(h, a).default;
  if (!sha) throw new VersionError("NOT_FOUND", "the asset has no version on disk");
  const prov = provenanceOf(h.home, readVersion(h.home, selOf(a, sha), h));
  if (!prov) throw new VersionError("NOT_FOUND", "no record of that version in any registry");
  const records = new Map([...h.registry.records, ...prov.records]);
  return { artId: prov.record.artId, pathId: a.pathId, sha256: sha, records };
}
