// The version resolver for cross-worktree reads (plan 2026-11-18 §9.4, §11): one logical asset
// (a pathId or a project-relative path) at one version (a sha256), read from whichever checkout's
// copy holds those bytes. Read-only: every copy goes through resolveSafe in its own checkout root
// (media extension, no link or junction, a regular file) and is used only when its bytes hash to
// the requested sha256. With a `rev` (the presentation revision that was inspected) only a copy
// whose dependency manifest re-hashes to that rev is used, so an image and its sidecars always
// come from ONE copy and a dependency edited since inspection answers 409 CHANGED.
// Used by generation refs ({ pathId, sha256 }), the art_show / art_lineage selectors and import.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { assetDeps, presentationRev } from "./art-asset-deps.mjs";
import { resolveSafe } from "./art-gallery-safe.mjs";
import { holdersOf, PATH_ID_RE, pathOf, servingOf, versionsView } from "./art-gallery-versions.mjs";
import { pathIdOf } from "./art-index.mjs";
import { foldEvents, loadIndex, pathKey, readEvents } from "./art-registry.mjs";
import { mediaKindOf } from "./art-registry-media.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const SHA_RE = /^[0-9a-f]{64}$/;
const STATUS = {
  BAD_ARGS: 400,
  BAD_DEST: 400,
  NOT_FOUND: 404,
  CHANGED: 409,
  OVERWRITE_NEEDS_CONFIRM: 409,
  FOREIGN_PATH: 409,
};

/** A StoreError (every studio route answers it) with its status and extra fields (files, rev). */
export class VersionError extends StoreError {
  constructor(code, message, extra = {}) {
    super(code, message);
    this.name = "VersionError";
    this.status = STATUS[code] ?? 400;
    Object.assign(this, extra);
  }
}
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** A forward-slash project-relative path with no `..`, drive or leading slash; else null. */
export function cleanRel(p) {
  if (typeof p !== "string" || !p || p.includes("\0")) return null;
  const r = p.replaceAll("\\", "/");
  if (/^[a-zA-Z]:/.test(r) || r.startsWith("/")) return null;
  const parts = r.split("/").filter((x) => x !== "" && x !== ".");
  return parts.length && !parts.includes("..") ? parts.join("/") : null;
}

/** "" when exactly one of artId / pathId / path is given, else the problem. */
export function selectorProblem({ artId, pathId, path } = {}) {
  const n = [artId, pathId, path].filter((x) => x !== undefined).length;
  return n === 1 ? "" : "pass exactly one of artId, pathId or path";
}

/** The studio home and its versions view + registry (the same inputs the gallery reads). */
export function homeView(root, { fsLike = nodeFs } = {}) {
  const home = projectIdentity(root, { fs: fsLike }).home;
  return { home, view: versionsView(home, { fsLike }), registry: loadIndex(home) };
}

/** { key, rel, pathId } of `{ pathId }` or `{ path }`, from the index, else null. */
export function assetOf(v, registry, { pathId, path }) {
  if (pathId !== undefined) {
    const p = PATH_ID_RE.test(String(pathId)) ? pathOf(v, registry, pathId) : null;
    return p ? { key: p.key, rel: v.index?.assets?.[p.key]?.path ?? p.rel, pathId } : null;
  }
  const rel = cleanRel(path);
  if (!rel) return null;
  const key = pathKey(rel);
  return { key, rel: v.index?.assets?.[key]?.path ?? rel, pathId: pathIdOf(key) };
}

/** Checkouts to try: the serving copy, every census holder, then every other checkout. */
function copiesOf(v, key, sha) {
  const serving = servingOf(v, key, sha);
  const held = holdersOf(v, key, sha);
  const out = serving && held.some((c) => c.id === serving.id) ? [serving] : [];
  for (const c of [...held, ...v.checkouts]) if (!out.includes(c)) out.push(c);
  return { out, census: new Set(held.map((c) => c.id)) };
}

/**
 * readVersion(home, { pathId | path, sha256, rev? }, { view, registry }) →
 * { key, rel, pathId, sha256, checkout, abs, bytes, deps, rev } | throws VersionError
 * (BAD_ARGS, NOT_FOUND, CHANGED with the copy's current `rev`).
 */
export function readVersion(home, sel, opts = {}) {
  if (!SHA_RE.test(String(sel?.sha256))) throw new VersionError("BAD_ARGS", "sha256: 64 hex");
  if (sel.rev !== undefined && !SHA_RE.test(String(sel.rev)))
    throw new VersionError("BAD_ARGS", "rev: 64 hex");
  const h = opts.view ? null : homeView(home);
  const v = opts.view ?? h.view;
  const a = assetOf(v, opts.registry ?? h.registry, sel);
  if (!a) throw new VersionError("NOT_FOUND", "no such asset");
  // Checked before any byte is read: a model is never read whole here (plan 2026-12-09 §6.1).
  if (mediaKindOf(a.rel) === "model")
    throw new VersionError("BAD_ARGS", "3D models cannot be imported as a version");
  const { out, census } = copiesOf(v, a.key, sel.sha256);
  let changed = null;
  for (const c of out) {
    const r = resolveSafe(c.root, a.rel);
    if (r.err) continue;
    const bytes = nodeFs.readFileSync(r.abs);
    if (sha256(bytes) !== sel.sha256) {
      if (census.has(c.id)) changed ??= "";
      continue;
    }
    let deps;
    try {
      deps = assetDeps(c.root, a.rel);
    } catch {
      continue;
    }
    const rev = presentationRev(sel.sha256, deps);
    if (sel.rev !== undefined && rev !== sel.rev) {
      changed = rev;
      continue;
    }
    return { ...a, sha256: sel.sha256, checkout: c, abs: r.abs, bytes, deps, rev };
  }
  if (changed !== null)
    throw new VersionError(
      "CHANGED",
      "the version changed since it was inspected: inspect it again",
      changed ? { rev: changed, changed: true } : { changed: true },
    );
  throw new VersionError("NOT_FOUND", "no working copy holds that version");
}

/**
 * A generation ref `{ role, pathId, sha256 }` resolved from any checkout of `workRoot`'s project:
 * `{ role, path: <the holding copy, read-only>, version: { rel, id: { pathId, sha256 } } }`. The
 * plan pins its bytes as a store blob, so nothing in the target ever points at that copy.
 */
export function versionRef(workRoot, r, tag = "ref") {
  if (r.path !== undefined || r.pathId === undefined || r.sha256 === undefined)
    throw new VersionError("BAD_FIELD", `${tag}: a ref is a path, or a pathId with its sha256`);
  const src = readVersion(workRoot, { pathId: r.pathId, sha256: r.sha256 });
  const id = { pathId: src.pathId, sha256: src.sha256 };
  return { role: r.role, path: src.abs, version: { rel: src.rel, id } };
}

/**
 * The registry record in `root` that holds `key` at `sha` (newest), read-only (a fold of its
 * events.jsonl: loadIndex would write that checkout's index cache), with every record of that
 * registry: { record, records } | null.
 */
export function recordIn(root, key, sha) {
  let records;
  try {
    records = foldEvents(readEvents(root).events);
  } catch {
    return null;
  }
  let best = null;
  for (const r of records.values()) {
    const files = r.file?.members?.length ? r.file.members : [r.file];
    const hit = files.some((f) => f?.path && pathKey(f.path) === key && f.sha256 === sha);
    if (hit && (!best || String(r.createdAt ?? "") >= String(best.createdAt ?? ""))) best = r;
  }
  return best ? { record: best, records } : null;
}

/** The provenance of one version: its holding checkout's record, else the home's. */
export const provenanceOf = (home, src) =>
  recordIn(src.checkout.root, src.key, src.sha256) ??
  (src.checkout.primary ? null : recordIn(home, src.key, src.sha256));
