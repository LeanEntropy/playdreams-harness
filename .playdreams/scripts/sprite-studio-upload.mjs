// The STORE half of the upload surface: refuse any staging path that is not one this handler
// wrote, apply the caps that are cheap, then hand the file to importImageFile — the single
// implementation of read -> header pre-check -> decode -> cap -> re-encode -> store -> bind. This module deliberately owns NO second copy of that sequence: it used to, and
// the duplicate carried the same IHDR-offset bypass as the original, so fixing one looked
// complete while leaving the other open. The wire half — streaming, byte caps, magic sniffing,
// timeouts — is sprite-studio-upload-receive.mjs.
//
// This file is the module a route imports: it re-exports the whole surface.
import { readFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { importImageFile } from "./sprite-studio-store.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { limitsFromEnv, sniffImage } from "./sprite-studio-upload-limits.mjs";
import { rmStaged, STAGED_EXT } from "./sprite-studio-upload-receive.mjs";

export {
  acceptedType,
  limitsFromEnv,
  MAGIC,
  MAGIC_PEEK,
  rateLimiter,
  sniffImage,
  UPLOAD_LIMITS,
  UPLOAD_TIMEOUTS,
} from "./sprite-studio-upload-limits.mjs";
export { receiveUpload, rmStaged, STAGED_EXT } from "./sprite-studio-upload-receive.mjs";

// Only a staging file this handler wrote can be promoted. Containment alone is not enough —
// a path inside the store still names sprite-set.json, a stored image or the session token —
// so the parent directory and the extension are both pinned, and a refused path is never
// unlinked (refusing to read a file is not a licence to delete it).
function assertStagedPath(root, tmpPath) {
  if (typeof tmpPath !== "string" || tmpPath.length === 0)
    throw new StoreError("BAD_UPLOAD_PATH", "a staging path is required");
  const tmpDir = paths(root).tmp;
  let real;
  try {
    real = assertContained(root, tmpPath);
  } catch {
    throw new StoreError("BAD_UPLOAD_PATH", "the staging path is not inside the store");
  }
  if (dirname(real) !== tmpDir || extname(real) !== STAGED_EXT)
    throw new StoreError(
      "BAD_UPLOAD_PATH",
      "only a staging file written by the upload handler can be promoted",
    );
  return real;
}

/**
 * Validate a staged upload and promote it into the store.
 *
 * `opts.characterId` is OPTIONAL: without it the upload lands in the collection bound to nothing.
 *
 * `deps` is the house injection idiom and is passed STRAIGHT THROUGH to importImageFile, so a
 * caller's test can pin the check ORDER (`{ decode }` that must never run) or the store calls
 * (`{ put }`, `{ bind }`) without this module owning a second copy of either.
 */
export function promoteUpload(root, opts = {}, deps = {}) {
  const {
    tmpPath,
    characterId = null,
    label = "",
    makePrimary = false,
    limits = limitsFromEnv(),
    ifMatchRev,
    now,
  } = opts;
  const { importImage = importImageFile, read = readFileSync } = deps;
  const staged = assertStagedPath(root, tmpPath);
  try {
    // The cheapest cap first: one JSON read, before any inflate or decode. A character already
    // at its reference cap used to pay a full decode on every further upload before being told
    // no — the only cap in this function that sat after the expensive work. This read-then-write
    // is not inside the store transaction, so two PROCESSES racing the cap can still overshoot
    // it by one; in-process it is exact, and a localhost companion server has one writer.
    // It counts the subject's BINDINGS, which is what the cap was always about, and it is skipped
    // with no subject: an unbound upload belongs to no subject and cannot exceed a per-subject cap.
    if (
      characterId != null &&
      readCharacter(root, characterId).identity.references.length >= limits.maxPerCharacter
    )
      throw new StoreError(
        "REFERENCE_LIMIT",
        `a character may hold at most ${limits.maxPerCharacter} references`,
      );
    // The wire accepts image/jpeg by design so the refusal can be honest rather than a silent
    // conversion; png-codec decodes PNG only. Naming that here keeps the refusal a sentence about
    // the upload instead of the decoder's internal "png: bad signature (not a PNG)" leaking into
    // an HTTP body. This is a magic-byte sniff, NOT a second copy of the cap/decode sequence —
    // that sequence lives once, in importImageFile.
    let bytes;
    try {
      bytes = read(staged);
    } catch {
      // The caught message names the file; this is reachable from an HTTP upload.
      throw new StoreError("BAD_IMAGE", "the staged upload could not be read");
    }
    if (sniffImage(bytes) !== "png")
      throw new StoreError("BAD_IMAGE", "only a PNG upload can be stored as a reference");
    // Only `staged` crosses this line, and importImageFile never lets a path reach the store: it
    // passes the re-encoded buffer to putImage and nothing else.
    return importImage(
      root,
      {
        imagePath: staged,
        characterId,
        label,
        makePrimary,
        maxDim: limits.maxDim,
        maxPixels: limits.maxPixels,
        ifMatchRev,
        now,
      },
      // The bytes are already in hand, so importImageFile is handed them rather than made to
      // read the same file a second time. An explicit `read` from the caller still wins.
      { read: () => bytes, ...deps },
    );
  } finally {
    // Success, refusal, decode failure or a REVISION_CONFLICT thrown out of the store: the
    // staging file is gone either way. putImage has already written the image bytes by then, so
    // nothing here can orphan a promoted image.
    rmStaged(staged);
  }
}
