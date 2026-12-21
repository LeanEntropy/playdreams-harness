// "Work on this": the ONE resolver from any studio selection to a collection image id (`i-NNN`),
// the id threads, lineage and `art-gen --from-image` key on. Reused by the page button and by
// agents (the studio_work_on action), so nothing else maps a registry identity to a collection one.
//
//   { imageId }  -> that record (it must exist).
//   { artId }    -> the registry record's file, then { path }.
//   { path }     -> a repo-relative PNG. A collection record for that file (matched by repo path
//                   AND sha256) is reused: either the record whose stored file IS that path, or a
//                   registry-import of that path whose source bytes hash the same. Otherwise the
//                   file is imported once as a new record (origin "registry-import", source
//                   "uploaded", the registry artId and path kept as provenance). Spends nothing.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, extname, relative } from "node:path";
import { resolveSafe } from "./art-gallery-api.mjs";
import { memberFiles } from "./art-gallery-query.mjs";
import { loadIndex, pathKey } from "./art-registry.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { allocateImageIds, listImages, putImage, readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { displayNameFrom, slugFrom } from "./sprite-studio-image-naming.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { MAX_DIM, MAX_PIXELS } from "./sprite-studio-store.mjs";

export const IMPORT_ORIGIN = "registry-import";
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const refuse = (code, message) => {
  throw new StoreError(code, message);
};

/** The registry record's single image file: { artId, path }. Sets and videos are refused. */
function registryFile(repoRoot, artId) {
  const rec = loadIndex(repoRoot).records.get(artId);
  if (!rec) refuse("NOT_FOUND", `no art "${artId}" in the registry`);
  const files = memberFiles(rec);
  if (rec.file?.kind === "model")
    refuse("BAD_FIELD", `art "${artId}" is a 3D model: it has no image edit mode`);
  if (files.length !== 1 || rec.file?.kind === "video")
    refuse("BAD_FIELD", `art "${artId}" is not a single image file`);
  return { artId, path: files[0].path };
}

/** The registry artId recorded for a repo path, when there is one (provenance only). */
function artIdForPath(repoRoot, rel) {
  try {
    return loadIndex(repoRoot).byPath.get(pathKey(rel))?.artId ?? null;
  } catch {
    return null;
  }
}

/** The collection record for a repo file, or null: its own stored file, else an earlier import. */
export function findCollectionRecord(root, repoRoot, rel, digest) {
  const key = pathKey(rel);
  const p = paths(root);
  for (const rec of listImages(root).images) {
    if (typeof rec?.imageId !== "string" || typeof rec.slug !== "string") continue;
    if (rec.origin === IMPORT_ORIGIN) {
      const prov = rec.provenance ?? {};
      if (typeof prov.path === "string" && pathKey(prov.path) === key && prov.sha256 === digest)
        return rec;
      continue;
    }
    let own;
    try {
      own = relative(repoRoot, p.imageFile(rec.imageId, rec.slug)).split("\\").join("/");
    } catch {
      continue;
    }
    if (pathKey(own) === key && rec.sha256 === digest) return rec;
  }
  return null;
}

function importFile(root, { rel, bytes, digest, artId }, now) {
  if (extname(rel).toLowerCase() !== ".png")
    refuse(
      "BAD_FIELD",
      `only PNG files can join the collection (got ${extname(rel) || "no extension"})`,
    );
  let img;
  try {
    img = decodePng(bytes);
  } catch {
    refuse("BAD_FIELD", `${rel} is not a readable PNG`);
  }
  if (img.width > MAX_DIM || img.height > MAX_DIM || img.width * img.height > MAX_PIXELS)
    refuse("BAD_FIELD", `${img.width}x${img.height} exceeds the image cap`);
  const label = basename(rel, extname(rel));
  const stamp = now ? { now } : {};
  const {
    imageIds: [imageId],
  } = allocateImageIds(root, 1, stamp);
  const { image } = putImage(root, {
    imageId,
    pngBytes: encodePng({ width: img.width, height: img.height, data: img.data }),
    slug: slugFrom({ label }),
    displayName: displayNameFrom({ label }),
    source: "uploaded",
    origin: IMPORT_ORIGIN,
    provenance: { artId, path: rel, sha256: digest },
    billing: { usd: 0 },
    w: img.width,
    h: img.height,
    ...stamp,
  });
  return image;
}

/**
 * resolveCollectionImage({ root, repoRoot }, { imageId | artId | path }, { now }) →
 * { imageId, imported }. Exactly one selector. Throws StoreError (NOT_FOUND, BAD_FIELD, BAD_ID).
 */
export function resolveCollectionImage(studio, sel = {}, { now } = {}) {
  const root = studio?.root;
  const repoRoot = studio?.repoRoot;
  if (typeof root !== "string" || !root) refuse("NOT_FOUND", "the studio store is not mounted");
  const given = ["imageId", "artId", "path"].filter((k) => sel[k] !== undefined && sel[k] !== null);
  if (given.length !== 1) refuse("BAD_FIELD", "name exactly one of imageId, artId or path");
  if (sel.imageId !== undefined)
    return { imageId: readImage(root, sel.imageId).imageId, imported: false };
  if (typeof repoRoot !== "string" || !repoRoot)
    refuse("NOT_FOUND", "the project registry is not mounted");
  const from =
    sel.artId !== undefined ? registryFile(repoRoot, sel.artId) : { artId: null, path: sel.path };
  const rel = String(from.path).split("\\").join("/");
  const safe = resolveSafe(repoRoot, rel);
  if (safe.err === "MISSING") refuse("NOT_FOUND", `${rel} is not on disk`);
  if (safe.err) refuse("BAD_FIELD", `${rel} is not a project media file`);
  const bytes = readFileSync(safe.abs);
  const digest = sha256(bytes);
  const found = findCollectionRecord(root, repoRoot, rel, digest);
  if (found) return { imageId: found.imageId, imported: false };
  const artId = from.artId ?? artIdForPath(repoRoot, rel);
  return { imageId: importFile(root, { rel, bytes, digest, artId }, now).imageId, imported: true };
}
