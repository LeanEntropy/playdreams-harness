// The details strip of one reference (plan 2026-11-20 §6.9, task P2), for
// GET gallery/ref/<sha256>/info (art-gallery-ref-route.mjs): bytes, dimensions, type, whether it is
// committed, and every record that used it with its role. Reads the home only; no path to a file
// on this machine ever leaves (`usedBy[].path` is the record's repo-relative file path).
//
// committed: a pointer ref is a committed project file; a copy counts when its bytes are in the
// committed `refs/` (a ref over the cap, recorded `committed: false`, lives in `blobs/` only).
// refAvailable is the drawer's cheap test (no hashing, no git): is there a copy to try at all?
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { pointerOf } from "./art-ref-pointer.mjs";
import { REFS_REL } from "./art-refs.mjs";
import { registryPaths } from "./art-registry.mjs";
import { MEDIA_EXT, probeMedia } from "./art-registry-media.mjs";

const extOf = (blob) =>
  String(blob)
    .slice(String(blob).lastIndexOf(".") + 1)
    .toLowerCase();
const exists = (fsLike, p) => {
  try {
    return fsLike.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Every record that names `sha` as a ref: [{ artId, path, role }], by path then artId. */
function usersOf(state, sha) {
  const out = [];
  for (const rec of state.index.records.values())
    for (const r of rec.refs ?? [])
      if (r?.sha256 === sha)
        out.push({
          artId: rec.artId,
          path: rec.file?.path ?? null,
          role: typeof r.role === "string" ? r.role : null,
        });
  const key = (u) => `${u.path ?? ""}\0${u.artId}`;
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** The info fields beyond where it lives. `hit` = resolveRef's answer (or null). */
export function refInfo(state, sha, ref, hit, { fsLike = nodeFs } = {}) {
  const ext = extOf(ref?.blob ?? "");
  let dims = { w: null, h: null };
  if (hit?.abs)
    try {
      const p = probeMedia(hit.abs, { fsLike });
      dims = { w: p.w ?? null, h: p.h ?? null };
    } catch {}
  const inRefs = exists(fsLike, join(state.repoRoot, REFS_REL, `${sha}.${ext}`));
  const pointer = Boolean(pointerOf(ref?.project ? ref : null));
  return {
    bytes: hit?.bytes ? hit.bytes.length : null,
    ...dims,
    type: MEDIA_EXT[ext]?.mediaType ?? null,
    committed: pointer || (ref?.committed !== false && inRefs),
    usedBy: usersOf(state, sha),
  };
}

/** Is there any copy of this ref to try on this machine? (pointer, refs/, blobs/; a git id). */
export function refAvailable(state, r, { fsLike = nodeFs } = {}) {
  if (!r?.exact || typeof r.sha256 !== "string" || typeof r.blob !== "string") return null;
  const name = `${r.sha256}.${extOf(r.blob)}`;
  const ptr = pointerOf(r.project ? r : null);
  if (ptr) return true; // a committed project file: its bytes or its blob id resolve
  const root = state.repoRoot;
  return (
    exists(fsLike, join(root, REFS_REL, name)) ||
    exists(fsLike, join(registryPaths(root).blobs, name)) ||
    exists(fsLike, join(root, REFS_REL, `${name}.ptr`))
  );
}
