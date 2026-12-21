// WHAT to ask the generator for, and what it will cost — the request-shaping half of the image
// lifecycle. Nothing here writes anything or spends anything: sprite-studio-images.mjs owns the
// reservation and sprite-studio-image-item.mjs the job record and the money; both call into this.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_BACKEND, DEFAULT_MODEL, estimateBatchUsd } from "./sprite-studio-backends.mjs";
import { assertBindable, readImage } from "./sprite-studio-collection.mjs";
import { paths } from "./sprite-studio-paths.mjs";

export const ART_DIRECTION_PATH = ".playdreams/var/jen/art-direction.json";

// READ-ONLY. Jen stays the single writer of art-direction.json. Absent, generation still works
// and the UI says the reference is unstyled — this is not a gate.
export function readArtDirection(repoRoot) {
  const path = join(repoRoot, ART_DIRECTION_PATH);
  try {
    const raw = readFileSync(path);
    statSync(path);
    return { path, fingerprint: createHash("sha256").update(raw).digest("hex").slice(0, 8) };
  } catch {
    return { path: null, fingerprint: null };
  }
}

const ASSET_TYPE_FOR = { character: "character", prop: "item", effect: "vfx" };

/**
 * WHAT to ask the generator for. It takes composition INPUTS, not a document: an image can be
 * generated with no subject at all, and a function that needs a sprite set to build a prompt
 * would make that impossible. When a subject IS named, its descriptor/styleNotes/kind are read
 * off it by the caller and passed in here — the same values, resolved one layer up.
 */
export function planFor(root, opts, imageId) {
  const p = paths(root);
  const refs = [];
  if (opts.fromImageId != null) {
    // Resolved HERE, before anything is spent: a source that is absent, or marked deleting and
    // therefore on its way out, must refuse the request rather than fail mid-call.
    const src = assertBindable(readImage(root, opts.fromImageId));
    refs.push({
      role: opts.fromImageRole ?? "character",
      imageId: src.imageId,
      // An approved stored plan hands the snapshot blob of the source, never the live file.
      path: opts.fromImagePath ?? p.imageFile(src.imageId, src.slug),
    });
  }
  // An art-gen job's own refs (--ref, a --character baseline): live paths, sha-checked against
  // the stored plan, with the repo-relative path and digest kept for the image record.
  for (const r of opts.extraRefs ?? []) refs.push(r);
  return {
    prompt: opts.prompt,
    descriptor: opts.descriptor ?? "",
    styleNotes: opts.styleNotes ?? "",
    outPath: join(p.tmp, `${randomUUID()}.png`),
    backend: opts.backend ?? DEFAULT_BACKEND,
    model: opts.model ?? DEFAULT_MODEL,
    size: opts.size,
    quality: opts.quality,
    assetType: opts.assetType ?? ASSET_TYPE_FOR[opts.kind] ?? "character",
    background: opts.background ?? "transparent",
    artDirectionPath: opts.artDirectionPath,
    // The generator's own label for the run. With no subject the left half is the literal
    // "image" rather than an invented character id.
    label: opts.cliLabel ?? `${opts.characterId ?? "image"}:${imageId}`,
    refs,
    seed: opts.seed ?? null,
    dryRun: false,
    // jen-generate-cli flags an art-gen job carries through (character, painted text, taste, probe).
    ...(opts.passthrough ? { passthrough: opts.passthrough } : {}),
  };
}

export function estimateImageRequest(_root, opts) {
  return {
    count: opts.count,
    ...estimateBatchUsd({
      backend: opts.backend ?? DEFAULT_BACKEND,
      model: opts.model ?? DEFAULT_MODEL,
      size: opts.size,
      quality: opts.quality,
      count: opts.count,
      cfg: opts.cfg,
    }),
  };
}
