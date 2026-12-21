// The REAPER for the image collection: the one thing in this subsystem that DELETES bytes.
//
// Split out of sprite-studio-collection.mjs at the 300-line cap along a real seam, not by shaving:
// that file allocates ids and stores images, this one removes bytes NOTHING references. The test
// files were already split the same way. sprite-studio-collection.mjs re-exports reindexImages, so
// the collection's documented surface is unchanged.
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { readImages } from "./sprite-studio-collection-core.mjs";
import { withLock } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { imageLeaf } from "./sprite-studio-image-naming.mjs";
import { paths } from "./sprite-studio-paths.mjs";

/**
 * SPLIT a leaf into its two halves and nothing more. It deliberately does NOT decide whether
 * either half is valid — `imageLeaf` does that, by ASSERTING both and rebuilding the name. That
 * round trip is the gate, so there is no second id vocabulary here to disagree with
 * `assertImageId` (the exact defect that deleted IMAGE_ID_RE's export, and before that
 * ASSET_TYPES and JOB_STATES). `\d` cannot match `-`, so the id half can never eat into a slug.
 */
const LEAF_SPLIT_RE = /^(i-\d+)(?:-(.+))?\.png$/;

/**
 * The canonical image id a leaf belongs to, or `null` when the leaf is not one this module could
 * have written. A leaf qualifies only when it is EXACTLY the name `imageLeaf` would produce for
 * the id and slug it appears to carry — a non-canonical id spelling, a slug shape `assertSlug`
 * refuses, or any other name is not ours and is never reaped.
 *
 * It returns the ID rather than a boolean because the sweep needs to know WHICH record a
 * candidate leaf belongs to, not merely that it is well-formed — see the last-copy rule below.
 */
function ourLeafId(leaf) {
  const m = LEAF_SPLIT_RE.exec(leaf);
  if (!m) return null;
  try {
    return imageLeaf(m[1], m[2] ?? "") === leaf ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * The REAPER. It is not an index rebuild and it never writes images.json: the collection is
 * authoritative, so there is nothing to reconstruct from disk. It removes PNGs that NO record
 * names — the residue of a crash between the byte write and the JSON commit (R31), and of a
 * delete whose final unlink was refused (Windows EPERM/EBUSY on an open handle, R38).
 *
 * The expected set is built from EVERY record, `deleting` ones included: a record mid-delete
 * still names its bytes and they are still servable, so reaping them would be the dangling
 * pointer this ordering exists to prevent.
 *
 * It only ever considers a leaf whose own name round-trips through `imageLeaf`, so nothing a
 * human or a future feature put in images/ is at risk.
 */
export function reindexImages(root, deps = {}) {
  // `stat` is injectable for the same reason initStore takes `exec` and assertContained takes
  // `realpath`: the NON-ENOENT arm below guards EACCES — a directory another process has locked
  // down, the realistic case — and that cannot be constructed on a test box without ACL surgery.
  // Without this seam the arm is untestable, an untestable guard is one no mutant can kill, and
  // this task has already shipped one of those. Production callers pass nothing.
  const { stat = statSync, readdir = readdirSync } = deps;
  const p = paths(root);
  // THE DIRECTORY IS DECIDED BEFORE THE LOCK, and that order is load-bearing.
  //
  // acquireLock does `mkdirSync(dirname(lockPath), {recursive:true})`, and the lock lives at
  // images/images.lock — so taking the lock FIRST would make this read-only sweep CREATE the
  // directory it sweeps, and would make every check below unreachable: the directory always
  // exists by the time readdir looks. It would also turn the one state that still reached the
  // old check — images/ existing but not being a directory — into a raw, un-coded EEXIST Error
  // thrown out of acquireLock, straight through this module's StoreError boundary.
  //
  // So: decide first, then lock. "There is nothing to sweep" and "I could not look" are
  // different facts (the same rule readImages enforces one layer up), and a sweep that could
  // not look must never report a clean sweep of zero orphans.
  let dir;
  try {
    dir = stat(p.imagesDir);
  } catch (e) {
    if (e.code === "ENOENT") return { reaped: [] };
    throw new StoreError(
      "BAD_FIELD",
      `cannot inspect the image directory ${p.imagesDir}: ${e.code ?? e.message}`,
    );
  }
  if (!dir.isDirectory())
    throw new StoreError(
      "BAD_FIELD",
      `${p.imagesDir} is not a directory, so the image collection cannot be swept`,
    );
  // THE REAPER TAKES THE LOCK. Without it this races an in-flight putImage: that transaction
  // writes its PNG before it commits its record, so between those two moments the bytes are
  // live but unreferenced and look exactly like crash residue. A lockless sweep deletes them,
  // and the committing transaction then stores a record naming bytes that are gone — the
  // dangling pointer the whole write ordering exists to prevent.
  //
  // Two properties the caller inherits from this lock, neither introduced here: on contention
  // it BLOCKS THE THREAD for up to LOCK_WAIT_MS (10s) before throwing LOCK_BUSY, so a scheduler
  // should treat LOCK_BUSY as "retry later", not as a sweep failure; and a holder running past
  // LOCK_EXPIRY_MS (30s) has its lock broken as stale, at which point this race is live again.
  //
  // It still never WRITES the document: this is not an index rebuild, because the collection is
  // authoritative and there is nothing to reconstruct from disk.
  return withLock(p.imagesLock, () => {
    const doc = readImages(root);
    // The directory is listed FIRST, because the last-copy rule below needs to know which
    // canonical leaves are actually present before it can decide what is safe to remove.
    // A catch that ALWAYS THROWS cannot collapse two facts — that is the whole reason this one is
    // safe to have when the previous one was not. The catch deleted last round had an EARLY
    // RETURN in it (a clean sweep of zero orphans), which is what made it able to report "there
    // was nothing there" for "I could not look"; this one only re-labels. It is also not
    // unreachable: search and list are different permission bits, so a POSIX `--x` directory (and
    // its Windows ACL equivalent — the harness is cross-platform) STATS fine and fails here.
    let leaves;
    try {
      leaves = readdir(p.imagesDir);
    } catch (e) {
      throw new StoreError(
        "BAD_FIELD",
        `cannot list the image directory ${p.imagesDir}: ${e.code ?? e.message}`,
      );
    }
    const present = new Set(leaves);
    const expected = new Set();
    // THE LAST-COPY RULE. Deciding "referenced" by leaf NAME collapses "no record names this
    // leaf" with "no record names it UNDER THIS NAME". When a live record's slug no longer
    // matches the leaf its bytes are stored under — a rename whose first half landed, a hand
    // edit, a partially written record — reaping by name deletes the record's ONLY copy and
    // leaves it pointing at nothing: the dangling pointer this module's whole write ordering
    // exists to prevent, produced by an irreversible unlink.
    //
    // So a record whose OWN canonical leaf is absent protects its ENTIRE id-prefix: any leaf
    // under that id might be its last copy, and we cannot tell which. Once its own leaf IS on
    // disk the rename is complete, and stale duplicates under that id are genuinely redundant
    // and swept as before. The exact bound on that protection — which corrupted records it does
    // and does not cover — is stated at the `lastCopyIds.add` below, next to the key it turns on.
    //
    // FORWARD OBLIGATION for whatever first renames an image (Tasks 37-39): WRITE THE NEW LEAF
    // BEFORE UPDATING THE SLUG. The rule above makes a record-first rename survivable, but only
    // by refusing to sweep; a bytes-first rename leaves nothing to protect in the first place,
    // and it is the same ordering putImage already uses for the same reason.
    const lastCopyIds = new Set();
    for (const r of doc.images) {
      let leaf = null;
      try {
        leaf = imageLeaf(r.imageId, r.slug);
      } catch {
        // A record whose leaf cannot even be BUILT is the sharpest case, and the reason the old
        // "skip it, it names nothing" comment was wrong: skipping made the sweep protect LESS,
        // because the record's real bytes lost their only protector and were reaped one loop
        // later. Such a record contributes its id as a protection key below.
      }
      if (leaf !== null) expected.add(leaf);
      if (leaf === null || !present.has(leaf)) {
        // WHAT THIS PROTECTION COVERS, AND WHAT IT DOES NOT.
        //
        // The key is validated under one arm of this merge and trusted under both. Reaching here
        // via `!present.has(leaf)` means imageLeaf SUCCEEDED, so `r.imageId` is canonical and the
        // key matches what `ourLeafId` returns. Reaching here via `leaf === null` means imageLeaf
        // THREW — and it throws for either half:
        //
        //   SLUG half bad ("NOT A VALID SLUG")  -> imageId is still canonical, the key matches
        //                                          every leaf under it, protection WORKS.
        //   ID half bad ("i-0001", "i-12")      -> the key is that non-canonical spelling, and
        //                                          `ourLeafId` only ever yields canonical ids, so
        //                                          it matches NO leaf. The record protects
        //                                          NOTHING and its last copy is still reaped.
        //
        // The second case is left standing deliberately rather than papered over. It is reachable
        // ONLY by hand-corrupting a stored record: no code path produces it, `imageId` is
        // immutable once allocated, and the filename tail is frozen at creation. And before this
        // sweep ever runs, such a record is ALREADY unaddressable through every API — readImage,
        // imageBytes and every path builder refuse a non-canonical id — so the bytes are lost to
        // the product at the moment the id is corrupted, not at the moment they are unlinked.
        // Canonicalising the key here would be a second id vocabulary in the one module that has
        // carefully avoided having one; repairing the record is the real remedy, and it is a
        // repair path nothing in this arc has yet.
        if (typeof r.imageId === "string") lastCopyIds.add(r.imageId);
      }
    }
    const reaped = [];
    for (const leaf of leaves) {
      if (expected.has(leaf)) continue;
      const id = ourLeafId(leaf);
      if (id === null) continue;
      // Never the last copy of something a live record still claims.
      if (lastCopyIds.has(id)) continue;
      try {
        unlinkSync(join(p.imagesDir, leaf));
        reaped.push(leaf);
      } catch {
        // Fail-soft, deliberately. An open handle on Windows refuses the unlink; the bytes stay
        // for the next sweep and nothing can address them, because no record names this leaf.
      }
    }
    return { reaped };
  });
}
