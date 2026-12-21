// The art scan's tree rules: which directories are walked, what is another checkout, and the
// read-only `listMedia` census. Shared by the scan (art-registry-scan.mjs) and art-studio verify.
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { pathKey } from "./art-registry.mjs";
import {
  classifyLocation,
  isMediaPath,
  locationContext,
  STUDIO_PREFIX,
} from "./art-registry-media.mjs";

export const ROOT_DIR = ".";
export const joinRel = (dir, name) => (dir === ROOT_DIR ? name : `${dir}/${name}`);
// An ancestor of the studio store is walked (its files stay excluded) so the store is reachable.
export const isExcludedDir = (rel, ctx) =>
  rel !== ROOT_DIR &&
  !STUDIO_PREFIX.startsWith(`${rel}/`) &&
  classifyLocation(`${rel}/_`, ctx) === "excluded";
// A nested dir holding its own `.git` (file or dir) is another checkout: never this project's art.
export const isCheckout = (dir, entries) =>
  dir !== ROOT_DIR && entries.some((e) => e.name === ".git");
/** True when a strict ancestor dir of `rel` is a known nested checkout. */
export function inCheckout(rel, checkouts) {
  if (!checkouts.size) return false;
  const segs = rel.split("/");
  for (let i = 1; i < segs.length; i++) if (checkouts.has(segs.slice(0, i).join("/"))) return true;
  return false;
}
export const inTree = (d, top) => d === top || d.startsWith(`${top}/`);

/** Every media file on disk outside excluded dirs, repo-relative and sorted. Read-only. */
export function listMedia(repoRoot, { fsLike = nodeFs } = {}) {
  const ctx = locationContext(repoRoot);
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fsLike.readdirSync(join(repoRoot, dir), { withFileTypes: true });
    } catch {
      return;
    }
    if (isCheckout(dir, entries)) return;
    for (const e of entries) {
      const rel = joinRel(dir, e.name);
      if (e.isDirectory()) {
        if (!isExcludedDir(rel, ctx)) walk(rel);
      } else if (e.isFile() && isMediaPath(rel) && classifyLocation(rel, ctx) !== "excluded")
        out.push(rel);
    }
  };
  walk(ROOT_DIR);
  return out.sort();
}

/** The verify list: per file the NEWEST live record (set members by member; a superseded one only
 *  when nothing live holds the path) plus every cached file, minus paths now excluded or inside a
 *  nested checkout (kept in the log, never verified). */
export function verifyItems(index, cache, ctx) {
  const skip = (rel) =>
    classifyLocation(rel, ctx) === "excluded" || inCheckout(rel, cache.checkouts);
  const items = new Map();
  for (const old of [false, true])
    for (const rec of index.records.values()) {
      if (Boolean(rec.supersededBy) !== old || !rec.file) continue;
      const files = rec.file.members?.length ? rec.file.members : [rec.file];
      for (const { path: rel, sha256: expected } of files) {
        const key = typeof rel === "string" ? pathKey(rel) : null;
        const cur = key && items.get(key);
        if (!key || skip(rel) || (cur && (old || cur.rec.createdAt > rec.createdAt))) continue;
        items.set(key, { key, rel, rec, expected });
      }
    }
  for (const [key, f] of cache.files)
    if (!items.has(key) && !skip(f.rel))
      items.set(key, { key, rel: f.rel, rec: null, expected: null });
  return [...items.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
