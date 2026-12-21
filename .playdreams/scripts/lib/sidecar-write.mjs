import nodeFs from "node:fs";
import nodePath from "node:path";

// The ONE writer of an install's <file>.harness-new sidecars. Beside the write it registers the
// UPSTREAM bytes (`theirs`) as pending for `destRel` in the base record (lib/base-advance.mjs): once
// the project resolves the file by hand and deletes the sidecar, the next run moves the merge base
// to exactly those bytes. `data` is what lands in the sidecar (it may be a merged candidate);
// `theirs` is never a merged candidate — the base must be upstream's text, or the next 3-way merge
// would read the project's own edits as stock. sidecar-write.test.mjs pins that install-into.mjs and
// lib/install-held-group.mjs write sidecars through here only.
export const SIDECAR_SUFFIX = ".harness-new";

export function writeSidecar({ fsLike = nodeFs, dst, data, destRel, theirs, register }) {
  const side = `${dst}${SIDECAR_SUFFIX}`;
  fsLike.mkdirSync(nodePath.dirname(side), { recursive: true });
  fsLike.writeFileSync(side, data);
  if (typeof register === "function" && destRel && theirs != null)
    register(String(destRel).replaceAll("\\", "/"), String(theirs));
  return side;
}
