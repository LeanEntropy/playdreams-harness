// The image collection: ONE document, ONE lock, authoritative.
//
// It is deliberately NOT shaped like library.json. That file is DERIVED and rebuilt from disk
// with no store-wide lock, which is open carry R17 — concurrent writes to different characters
// race its rewrite. A single document under a single lock has no index to go stale, so the same
// bug is unrepresentable here rather than merely avoided. Volume makes that affordable: a batch
// is at most 8 items and they run sequentially.
//
// Records live in an ARRAY sorted by id, not an object keyed by id. An id-keyed object is where
// the prototype-pollution question comes from; an array has none, and it matches the shape
// identity.references[] already uses.
import { readFileSync } from "node:fs";
import { withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

export const IMAGES_VERSION = 1;

export const newImages = () => ({
  version: IMAGES_VERSION,
  rev: 0,
  // The ALLOCATION high-water mark. It only ever grows: a failed request burns its id and
  // nothing reuses it, so the numeric part of a stored id is its allocation ordinal exactly.
  imageCounter: 0,
  images: [],
});

/**
 * A document read off disk is UNTRUSTED — the store is gitignored, so a hand edit, a truncated
 * write or a hostile file are all reachable.
 *
 * ABSENT and UNPARSEABLE ARE DIFFERENT FACTS AND MUST NOT COLLAPSE INTO ONE VALUE. This does not
 * use `readJson`, because that function collapses them in BOTH of its modes: with a fallback it
 * returns the fallback for a `SyntaxError` as well as for ENOENT, and with no fallback it throws
 * NOT_FOUND for ENOENT as well as for a `SyntaxError`. Either way a torn write reads as a
 * brand-new empty collection or an absent one refuses — and the first of those is catastrophic
 * for THIS document: the counter resets to 0, `allocateImageIds` reissues ids that are already
 * in use, and the next `putImage` overwrites a live image's bytes at the same leaf. That breaks
 * the one invariant the whole arc's identity model rests on. `library.json` may be rebuilt from
 * disk; this document is AUTHORITATIVE, so an unreadable one has exactly one honest answer:
 * refuse, loudly, and leave the bytes alone for a human to look at.
 *
 * The version check alone does not make the shape safe either: a `version: 1` document whose
 * `images` is an object, a string or absent would make `findImage`'s `.find` throw a TypeError,
 * which no error-code boundary classifies, and would make `mutateImages` write that shape
 * straight back. The structural checks below are the reason every later consumer can treat
 * `doc.images` as an array without re-asking.
 */
export function readImages(root) {
  const file = paths(root).imagesIndex;
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    // ENOENT is the ONLY error that means "there is no collection yet". A directory that is not
    // there yet reports the same code, which is why the absent case covers both. Anything else
    // (EACCES, EISDIR, EIO) is a real failure and must not be read as an empty collection.
    if (e.code === "ENOENT") return newImages();
    // PRESENT BUT UNREADABLE is not ABSENT, and it is the catastrophic half to get wrong: reading
    // it as an empty collection resets the counter, reissues ids already in use and overwrites
    // live bytes. EACCES (another process holds it open — routine on Windows), EISDIR and EIO all
    // land here. BAD_FIELD, not NOT_FOUND: the file is right there, so "not found" is the wrong
    // fact, and it is the code imageBytes and reindexImages already use for this exact class.
    throw new StoreError(
      "BAD_FIELD",
      `cannot read the image collection at ${file}: ${e.code ?? e.message}. It is present but unreadable, which is NOT the same as absent, so it is refused rather than read as empty.`,
    );
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    // The BOM gets named explicitly: the guidance below tells a human to move the file aside and
    // put it back, and the obvious way to do that on Windows (PowerShell redirection) WRITES a
    // BOM — so without this they bounce off the same refusal with no idea why.
    const bom =
      raw.charCodeAt(0) === 0xfeff
        ? " It begins with a UTF-8 BOM, which JSON.parse rejects — rewrite it as BOM-less UTF-8."
        : "";
    throw new StoreError(
      "BAD_FIELD",
      `the image collection at ${file} is not valid JSON (${e.message}).${bom} It is AUTHORITATIVE and cannot be rebuilt from disk, so it is refused rather than read as empty. Move it aside and inspect it, or delete the store directory and start again.`,
    );
  }
  // `null` PARSES. Without this it would reach the checks below as a typeof "object" and throw a
  // TypeError on `doc.version` — the same collapse one layer down.
  if (doc === null || typeof doc !== "object" || Array.isArray(doc))
    throw new StoreError("BAD_FIELD", `the image collection at ${file} is not a JSON object`);
  if (doc.version !== IMAGES_VERSION)
    throw new StoreError(
      "BAD_FIELD",
      `the image collection is version ${doc.version}; this build reads version ${IMAGES_VERSION}. Delete the store directory and start again.`,
    );
  if (!Array.isArray(doc.images))
    throw new StoreError("BAD_FIELD", "the image collection's `images` must be an array");
  if (!Number.isInteger(doc.rev) || doc.rev < 0)
    throw new StoreError(
      "BAD_FIELD",
      "the image collection's `rev` must be a non-negative integer",
    );
  if (!Number.isInteger(doc.imageCounter) || doc.imageCounter < 0)
    throw new StoreError(
      "BAD_FIELD",
      "the image collection's `imageCounter` must be a non-negative integer",
    );
  return doc;
}

/**
 * STRICT `===` on the id, never `==` and never a property lookup.
 *
 * R19's lesson at the reference boundary: safety was IMPLICIT because a hostile revision failed
 * a strict lookup, and loosening it — or a JSON round trip delivering a number where an id
 * belongs — silently reopened it. Doing this as `doc.images[id]` would additionally make
 * `__proto__` resolve to something. A find over an array cannot.
 */
export function findImage(doc, imageId) {
  if (typeof imageId !== "string") return null;
  return doc.images.find((r) => r.imageId === imageId) ?? null;
}

/**
 * The ONE mutation primitive for the collection: lock -> read -> clone -> mutate -> atomic write
 * -> bump rev. A throw inside `fn` writes nothing, and `withLock` releases the lock either way.
 *
 * DECISION, ALLOCATION and COMMIT all happen inside this single hold. `fn` is where a caller
 * reads the counter, decides, and stages its record; the write happens before the lock is
 * dropped. There is no second acquisition anywhere on the path, so no window exists in which
 * another writer could observe a decision that has not yet been committed.
 *
 * There is no `ifMatchRev` here on purpose. Every write through this primitive is either an
 * allocation (monotonic, cannot conflict) or a write addressed to ONE record; a collection-wide
 * precondition would make every image's edit conflict with every other image's. The per-record
 * `rev` carries the precondition instead (Task 38).
 */
export function mutateImages(root, fn, { now = () => new Date().toISOString() } = {}) {
  const p = paths(root);
  return withLock(p.imagesLock, () => {
    const current = readImages(root);
    const draft = JSON.parse(JSON.stringify(current));
    const result = fn(draft);
    draft.rev = (current.rev ?? 0) + 1;
    draft.updatedAt = now();
    writeJsonAtomic(p.imagesIndex, draft, p.tmp);
    return { rev: draft.rev, result, images: draft };
  });
}
