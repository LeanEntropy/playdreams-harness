// Record an image the harness cut from another one (crop, background removal, defringe): origin
// "derived", the input's record as its parent, so the Gallery's lineage and art_lineage show parent
// -> child and the image never lands in "No source recorded". The parent is found by the input's
// path, else by its bytes (sha256). An input with no record still records the derivation, with the
// input path in generator.params. Never throws: a failed record must not fail the image work.
//   recordDerived(root, { file, from, tool, op, params? }) -> { artId, parent }
import { isAbsolute, resolve } from "node:path";
import { loadIndex, pathKey } from "./art-registry.mjs";
import { probeMedia, toRepoRel } from "./art-registry-media.mjs";
import { recordArt } from "./art-registry-record.mjs";

function parentOf(root, from) {
  const index = loadIndex(root);
  const abs = isAbsolute(from) ? from : resolve(root, from);
  let rel = null;
  try {
    rel = toRepoRel(root, abs);
  } catch {}
  const byPath = rel ? index.byPath.get(pathKey(rel)) : null;
  if (byPath && !byPath.deleted) return { artId: byPath.artId, rel };
  try {
    const sha = probeMedia(abs).sha256;
    const hits = (index.bySha.get(sha) ?? []).filter((r) => !r.supersededBy && !r.deleted);
    if (hits.length) return { artId: hits[0].artId, rel };
  } catch {}
  return { artId: null, rel };
}

export function recordDerived(root, { file, from, tool, op, params = {} } = {}) {
  if (!root || !file || !from) return { artId: null, parent: null };
  try {
    const { artId: parent, rel } = parentOf(root, from);
    const r = recordArt(root, {
      files: [file],
      origin: "derived",
      parents: parent ? [parent] : [],
      generator: { tool, provider: null, model: null, op, params: { ...params, input: rel } },
      cost: { estUsd: 0, actualUsd: 0, basis: "free" },
    });
    return { artId: r.artId ?? null, parent };
  } catch {
    return { artId: null, parent: null };
  }
}
