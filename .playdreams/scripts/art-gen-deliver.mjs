// An art-gen job's project-file writes (split out of art-gen-job.mjs at the 300-line cap): each
// stored image copied to its --out, and a layered scene's placement manifest, both IN THE CALL'S
// RESOLVED CHECKOUT ONLY (ctx.target, art-write-root.mjs; plan 2026-11-18 §9). The copy is taken
// under that asset's lock and registered in that checkout's own registry as derived from the
// stored image, so the record lives where the file does.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { resolveWritePath, withAssetLock } from "./art-write-root.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { paths } from "./sprite-studio-paths.mjs";

/** `r` with `out` written (or `out: null` + `error`); ctx = { target, repoRoot, actor }. */
export function deliver(ctx, studioRoot, r, out) {
  if (!r.ok || !out) return r;
  try {
    const rec = readImage(studioRoot, r.imageId);
    const dest = resolveWritePath(ctx.target, out);
    withAssetLock(ctx.repoRoot, ctx.target, pathKey(out), () => {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(paths(studioRoot).imageFile(rec.imageId, rec.slug), dest);
    });
    recordArt(ctx.target.root, {
      files: [dest],
      origin: "derived",
      generator: { tool: "art-gen", provider: null, model: null, op: "deliver" },
      cost: { estUsd: 0, actualUsd: 0, basis: "free" },
      parents: typeof rec.artId === "string" ? [rec.artId] : [],
      label: rec.label || null,
      ...(ctx.actor && typeof ctx.actor === "object" ? { actor: ctx.actor } : {}),
    });
    return { ...r, out };
  } catch (e) {
    return {
      ...r,
      out: null,
      error: `stored ${r.imageId} but could not write ${out}: ${e.message}`,
    };
  }
}

export const layerOf = (studioRoot, r) => {
  try {
    return r.ok ? (readImage(studioRoot, r.imageId).generation?.layer ?? null) : null;
  } catch {
    return null;
  }
};

/** Writes a layered scene's manifest at `rel` in the target; returns `rel`. */
export function writeManifest(target, rel, manifest) {
  const dest = resolveWritePath(target, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, `${JSON.stringify(manifest, null, 2)}\n`);
  return rel;
}
