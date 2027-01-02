// gallery/ref routes (art-gallery-api.mjs dispatches here):
//   GET gallery/ref/<sha256>       -> a registered ref's bytes, resolved by sha256 (art-refs.mjs):
//                                     its project file, refs/, blobs/, then git by blob id
//   GET gallery/ref/<sha256>/info  -> { ok, sha256, role, lives, path?, label, available, from,
//                                       bytes, w, h, type, committed, usedBy } (art-gallery-ref-info)
// `lives` is "project" (a pointer to a committed project file) or "stored" (a refs/ copy).
// refsLocated adds the same label to an item's refs for the details view.

import { refAvailable, refInfo } from "./art-gallery-ref-info.mjs";
import { notFound, reply, sendBytes } from "./art-gallery-safe.mjs";
import { refLabel } from "./art-ref-pointer.mjs";
import { readStub, resolveRef } from "./art-refs.mjs";
import { isMediaPath, mediaKindOf } from "./art-registry-media.mjs";

// A reference blob is an image or a clip: never a 3D model, whatever MEDIA_EXT grows to hold.
const isRefMedia = (blob) => isMediaPath(blob) && mediaKindOf(blob) !== "model";

const BLOB_RE = /^blobs\/[0-9a-f]{64}\.[a-z0-9]{1,8}$/;
const extOf = (blob) => blob.slice(blob.lastIndexOf(".") + 1);

/** sha256 → the recorded ref (a pointer ref wins over a copy of the same bytes), per index load. */
function refMap(state) {
  if (!state.refs) {
    state.refs = new Map();
    for (const rec of state.index.records.values())
      for (const r of rec.refs ?? [])
        if (r?.sha256 && typeof r.blob === "string" && (!state.refs.has(r.sha256) || r.project))
          state.refs.set(r.sha256, r);
  }
  return state.refs;
}

export function routeRef(res, method, state, sha, sub) {
  if (sub !== undefined && sub !== "info") return notFound(res, method);
  const ref = refMap(state).get(sha);
  const blob = ref?.blob;
  if (!blob || !BLOB_RE.test(blob) || !blob.startsWith(`blobs/${sha}.`) || !isRefMedia(blob))
    return notFound(res, method);
  // A copy that no longer hashes to its sha is never served.
  const hit = resolveRef(state.repoRoot, sha, extOf(blob), { pointer: ref });
  if (sub === "info") {
    const where = refLabel(ref, readStub(state.repoRoot, sha, extOf(blob)));
    const role = typeof ref.role === "string" ? ref.role : null;
    const body = { ok: true, sha256: sha, role, ...where, available: !!hit };
    const more = refInfo(state, sha, ref, hit); // bytes, w, h, type, committed, usedBy (P2)
    return reply(res, method, 200, { ...body, from: hit?.where ?? null, ...more });
  }
  if (!hit) return notFound(res, method);
  sendBytes(res, method, blob, hit.bytes);
}

/** An item's refs, each with `lives`: "project file: <path>" | "stored copy" | the remote note. */
export function refsLocated(state, refs) {
  if (!Array.isArray(refs)) return refs;
  return refs.map((r) => {
    if (!r || typeof r !== "object") return r;
    const ok = typeof r.blob === "string" && BLOB_RE.test(r.blob) && r.sha256;
    const stub = ok ? readStub(state.repoRoot, r.sha256, extOf(r.blob)) : null;
    const available = refAvailable(state, r); // false: the drawer's "not on this machine" (P2)
    return { ...r, lives: refLabel(r, stub).label, ...(available === null ? {} : { available }) };
  });
}
