// GET gallery/file/<artId> and the shared "is this still the recorded file" check, split out of
// art-gallery-api.mjs. A set verifies EVERY member and serves its FIRST member. A non-served
// member's current sha comes from the scan cache when size and mtime match, else it is hashed; the
// served member is always hashed from the very buffer that is sent, so a write between the check and
// the read can never be served.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { fileSha, fileShaAsync, knownSha } from "./art-file-sha.mjs";
import { isModelPath, streamOnly } from "./art-gallery-model-policy.mjs";
import { memberFiles } from "./art-gallery-query.mjs";
import {
  etagMatches,
  notFound,
  notModified,
  reply,
  resolveSafe,
  sendBytes,
} from "./art-gallery-safe.mjs";
import { pathKey } from "./art-registry.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function currentSha(state, rel, { abs, st }) {
  const c = state.cache.get(pathKey(rel));
  if (c?.sha256 && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.sha256;
  return fileSha(abs, st); // memoised by stat identity: a re-open never re-reads the clip
}

/** A model's current sha WITHOUT reading it on this thread: the scan cache, the memo, else null
 *  while one off-thread hash runs (the caller answers "verifying"). */
export function modelShaOrNull(state, rel, { abs, st }) {
  const c = state.cache.get(pathKey(rel));
  if (c?.sha256 && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.sha256;
  const hit = knownSha(abs, st);
  if (!hit) fileShaAsync(abs, st).catch(() => {});
  return hit;
}

export const changed = (res, method, rec) =>
  reply(res, method, 409, {
    ok: false,
    code: "CHANGED",
    error: "the file changed since it was registered",
    changed: true,
    supersededBy: rec?.supersededBy ?? null,
  });

export function routeFile(req, res, method, state, rec) {
  const files = memberFiles(rec);
  if (files.some((f) => isModelPath(f.path))) return streamOnly(res, method); // never read whole
  const resolved = files.map((f) => ({ ...f, r: resolveSafe(state.repoRoot, f.path) }));
  if (!resolved.length || resolved.some((x) => x.r.err)) return notFound(res, method);
  for (const x of resolved.slice(1))
    if (currentSha(state, x.path, x.r) !== x.sha256) return changed(res, method, rec);
  const [first] = resolved;
  const buf = fs.readFileSync(first.r.abs);
  if (sha256(buf) !== first.sha256) return changed(res, method, rec);
  const headers = { ETag: `"${first.sha256}"`, "Cache-Control": "private, no-cache" };
  if (etagMatches(req, headers.ETag)) return notModified(res, headers);
  sendBytes(res, method, first.path, buf, headers);
}
