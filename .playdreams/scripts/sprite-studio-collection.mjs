// The image collection's public operations. Images have TAKE semantics exactly as reference
// revisions did: immutable bytes, allocated by the store, never overwritten. What is new is that
// they can be DELETED — deliberately, by a confirmed user act (Task 39) — which is a different
// thing from being discarded, and the two must not be conflated.
//
// INVARIANT 1, unchanged and now stronger: the store allocates; a failed request BURNS its id;
// nothing ever reuses one; the numeric part of a stored id equals its allocation ordinal.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { findImage, mutateImages, readImages } from "./sprite-studio-collection-core.mjs";
import { writeFileAtomic } from "./sprite-studio-fs.mjs";
import { assertImageId, formatSeq, StoreError } from "./sprite-studio-ids.mjs";
import { newImageRecord } from "./sprite-studio-image-schema.mjs";
import { paths } from "./sprite-studio-paths.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// A batch is at most 8 items (sprite-studio-api-image-body.mjs) and nothing else allocates in
// bulk, so a caller asking for more than this is working from a contract this store does not
// implement. The cap is also what keeps `start + count` far from the integer-safety edge.
const MAX_ALLOCATE = 64;

/**
 * Sort by ALLOCATION ORDINAL, not by string collation. `localeCompare` puts `i-1000` before
 * `i-999` the moment the counter crosses 999, and its hyphen handling is locale-dependent on top
 * of that. Every id this module stores is canonical (assertImageId at the write), so the slice
 * is a decimal; a hand-edited record that is not falls back to a byte compare rather than
 * poisoning the whole sort with NaN.
 */
function byOrdinal(a, b) {
  const x = Number(a.imageId?.slice(2));
  const y = Number(b.imageId?.slice(2));
  if (Number.isInteger(x) && Number.isInteger(y) && x !== y) return x - y;
  return String(a.imageId) < String(b.imageId) ? -1 : String(a.imageId) > String(b.imageId) ? 1 : 0;
}

/**
 * Ids are allocated by the STORE, never supplied by a caller, and allocation happens INSIDE the
 * same lock hold that commits it, so a crash between the two cannot hand the same id out twice.
 * `allocate()` no longer needs a character at all — it takes images.lock and nothing else,
 * which removes the ifMatchRev interaction the per-character version had.
 */
export function allocateImageIds(root, count, { now } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_ALLOCATE)
    throw new StoreError(
      "BAD_FIELD",
      `count must be an integer in 1..${MAX_ALLOCATE} — got ${JSON.stringify(count)}`,
    );
  const out = mutateImages(
    root,
    (draft) => {
      const start = draft.imageCounter ?? 0;
      const ids = [];
      // formatSeq refuses a non-positive integer, so an unusable counter fails here — inside
      // the transaction, before anything is written — rather than minting a broken id.
      for (let i = 1; i <= count; i++) ids.push(formatSeq("i", start + i));
      draft.imageCounter = start + count;
      return ids;
    },
    { now },
  );
  return { rev: out.rev, imageIds: out.result };
}

/**
 * Commit bytes and their record under ONE lock hold: the counter is read, the id is judged
 * against it, the record is built and the PNG is written, all inside `mutateImages`'s `fn`, and
 * `images.json` lands before the lock drops. Nothing re-acquires.
 *
 * ORDER: the PNG lands BEFORE the record, and after every refusal. A crash between them leaves
 * an unreferenced file, which `reindexImages` sweeps; the other order leaves a record naming
 * bytes that are not there, which is a dangling pointer and the one state nothing in the store
 * handles. That is the same reasoning the delete cascade uses (mark, unbind, remove, unlink),
 * pointing the other way. Every validating call — assertImageId, the counter guard, the
 * duplicate guard, newImageRecord — runs BEFORE the write, so a refused put leaves no residue.
 */
export function putImage(root, opts) {
  const {
    imageId,
    pngBytes,
    slug,
    displayName,
    tags = [],
    source,
    generation = null,
    billing,
    operationId = null,
    jobId = null,
    alpha = null,
    origin = null,
    provenance = null,
    w,
    h,
    now = () => new Date().toISOString(),
  } = opts;
  if (!Buffer.isBuffer(pngBytes) || pngBytes.length === 0)
    throw new StoreError("BAD_FIELD", "pngBytes must be a non-empty Buffer of canonical PNG");
  const p = paths(root);
  const at = now();
  const digest = sha256(pngBytes);
  const out = mutateImages(
    root,
    (draft) => {
      // An id past the high-water mark was never reserved by anyone. putImage never writes
      // imageCounter, so the harm is not a jumped counter — it is SQUATTING: a caller stores
      // i-999 while the counter is at 2, and the store later mints i-999 legitimately and hits
      // ID_TAKEN on a record it allocated itself, with no way to tell whose it is. The store is
      // the only minter, so an id it never minted is refused. newImageRecord's assertImageId is
      // what makes `record.imageId.slice(2)` a canonical decimal here.
      const record = newImageRecord({
        imageId,
        slug,
        sha256: digest,
        w,
        h,
        displayName,
        tags,
        source,
        generation,
        billing,
        operationId,
        jobId,
        alpha,
        origin,
        provenance,
        now: at,
      });
      const n = Number(record.imageId.slice(2));
      if (n > (draft.imageCounter ?? 0))
        throw new StoreError(
          "BAD_FIELD",
          `${record.imageId} was never allocated (the counter is at ${draft.imageCounter ?? 0})`,
        );
      if (findImage(draft, record.imageId))
        throw new StoreError("ID_TAKEN", `image "${record.imageId}" already exists`);
      writeFileAtomic(p.imageFile(record.imageId, record.slug), pngBytes, p.tmp);
      draft.images.push(record);
      draft.images.sort(byOrdinal);
      return record;
    },
    { now: () => at },
  );
  return { rev: out.rev, image: out.result };
}

export function readImage(root, imageId) {
  // assertImageId is the ONLY id gate here — no local regex, and deliberately not the
  // unexported IMAGE_ID_RE, which disagrees with it on `i-0012`, `i-000` and `i-0000`.
  // findImage is then strict on `===`, so nothing but the canonical spelling can resolve.
  const rec = findImage(readImages(root), assertImageId(imageId));
  if (!rec) throw new StoreError("NOT_FOUND", `no image "${imageId}" in this collection`);
  return rec;
}

/**
 * A record mid-delete is excluded: it is on its way out and nothing new should attach to it.
 *
 * OBLIGATION FOR THE FIRST CONSUMER THAT SERVES THIS TO THE WIRE (Task 37's library routes, then
 * Task 39's delete cascade): THE RECORDS IN THIS ARRAY ARE NOT VALIDATED. readImages checks the
 * DOCUMENT's shape, not each record's, so a hand-edited record — say `imageId: "i-0012"`, which
 * `readImage` refuses as BAD_ID and `imageLeaf` refuses on the way out — is still returned here.
 * Validating per-record inside this function is deliberately NOT the answer: one bad record would
 * make the whole collection unlistable, which is an availability failure worse than the exposure
 * and unrecoverable through the product's own surface. Drop or flag PER ITEM at the boundary that
 * serialises items individually.
 */
export function listImages(root) {
  const doc = readImages(root);
  return {
    rev: doc.rev,
    imageCounter: doc.imageCounter,
    images: doc.images.filter((r) => !r.deleting),
  };
}

export function imageBytes(root, imageId) {
  const rec = readImage(root, imageId);
  // paths().imageFile re-asserts BOTH halves and re-checks containment after resolution, on a
  // value that came out of a stored record. That refusal is a BAD_ID/PATH_ESCAPE and must not
  // be swallowed as "missing on disk" — only the READ is allowed to mean that.
  const file = paths(root).imageFile(rec.imageId, rec.slug);
  try {
    return readFileSync(file);
  } catch (e) {
    // ENOENT is the only code that means "indexed but missing". EACCES, EISDIR and EIO are
    // different facts and reporting them as NOT_FOUND would send a caller looking for a record
    // that is perfectly healthy. Same collapse this module refused in readImages, one layer down.
    if (e.code === "ENOENT")
      throw new StoreError("NOT_FOUND", `image "${imageId}" is indexed but missing on disk`);
    throw new StoreError(
      "BAD_FIELD",
      `cannot read the bytes for image "${imageId}": ${e.code ?? e.message}`,
    );
  }
}

/**
 * A record marked `deleting` may not become a NEW binding or a NEW chain source. It is still
 * readable and still servable — the bytes have not gone anywhere yet — so this is a refusal to
 * ATTACH, not a refusal to exist, and NOT_FOUND is the honest code: to a caller trying to use
 * it, it is already gone.
 */
export function assertBindable(record) {
  if (record?.deleting)
    throw new StoreError("NOT_FOUND", `image "${record.imageId}" is being deleted`);
  return record;
}

// The REAPER lives in its own module (sprite-studio-collection-reap.mjs): it is a different
// concern from allocation and storage — it is the only thing here that DELETES — and this file
// reached the 300-line cap. Re-exported so the collection's documented surface is unchanged.
export { reindexImages } from "./sprite-studio-collection-reap.mjs";
