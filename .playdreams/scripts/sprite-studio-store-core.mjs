// THE single mutation authority. The HTTP API calls it in-process; the CLI calls it
// in-process; Jen calls the CLI. Nobody edits the JSON by hand. Ownership prose does not
// prevent corruption — a lock and a revision do.
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readJson, withLock, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { assertStoreIgnored, paths } from "./sprite-studio-paths.mjs";
import {
  assertSpriteSetVersion,
  libraryEntry,
  newLibrary,
  newSpriteSet,
} from "./sprite-studio-schema.mjs";

const clone = (v) => JSON.parse(JSON.stringify(v));

// A SYMBOL, not a string key: a mutator's ordinary result object can never carry one by accident,
// and JSON.parse output never holds one, so a draft read back off disk can never claim "unchanged".
const NO_CHANGE = Symbol("sprite-set unchanged");

/**
 * Wrap a `mutateCharacter` mutator's result to say THIS TRANSACTION CHANGED NOTHING. The document
 * is not rewritten, the library is not reindexed and `rev` does not move; the wrapped value is
 * still returned to the caller as `result`. Any edits the mutator made to its draft are discarded,
 * so it is a declaration, not a rollback — do not use it after a partial mutation.
 */
export const noChange = (result) => ({ [NO_CHANGE]: true, result });

export function initStore(root, deps = {}) {
  assertStoreIgnored(root, deps);
  // paths()/assertContained() realpath the root, so it must exist on disk BEFORE any path
  // beneath it is derived or containment-checked — deriving p = paths(root) first throws
  // PATH_ESCAPE ("store root does not exist") on a fresh box.
  mkdirSync(root, { recursive: true });
  const p = paths(root);
  mkdirSync(p.tmp, { recursive: true });
  mkdirSync(join(p.ledgerDir, "idem"), { recursive: true });
  // The two STORE-LEVEL directories. The image collection and the job records live beside the
  // characters rather than under one, because their id space is now store-wide.
  mkdirSync(p.imagesDir, { recursive: true });
  mkdirSync(p.jobsDir, { recursive: true });
  let created = false;
  try {
    readJson(p.library);
  } catch {
    writeJsonAtomic(p.library, newLibrary(), p.tmp);
    created = true;
  }
  return { root, created };
}

export const readLibrary = (root) => readJson(paths(root).library, newLibrary());

export function readCharacter(root, id) {
  const doc = readJson(paths(root).spriteSet(id), null);
  // ABSENT and WRONG-VERSION are two facts, and they get two codes: no document at all is
  // NOT_FOUND, a document this build cannot read is BAD_FIELD. Reading a version-2 shape as if
  // it were version 3 would hand every caller `identity.referenceImageId === undefined` — a
  // subject that silently looks unbound — which is exactly the collapse this gate exists to stop.
  if (!doc) throw new StoreError("NOT_FOUND", `no character "${id}" in this library`);
  return assertSpriteSetVersion(doc, id);
}

function characterIdsOnDisk(root) {
  const p = paths(root);
  let names = [];
  try {
    names = readdirSync(p.root, { withFileTypes: true })
      // Load-bearing, not tidiness: without "images" and "jobs" here they are scanned as
      // candidate characters on every reindex, and a future directory of theirs holding a
      // sprite-set.json would be indexed as one.
      .filter((d) => d.isDirectory() && !["tmp", "ledger", "images", "jobs"].includes(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
  return names.filter((n) => {
    try {
      return statSync(join(p.root, n, "sprite-set.json")).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * ONE unreadable subject is not an unusable STORE. `readCharacter` asserts the sprite-set version
 * — correctly, because a caller asking for THAT subject must never receive a shape this build
 * misreads — but `rebuildIndex` runs over EVERY subject on disk inside every `createCharacter` and
 * every `mutateCharacter`. Letting that assertion escape here would make one bad document block
 * work on every healthy one, which collapses two facts into one value: "this subject is
 * unreadable" and "this store is unusable".
 *
 * The bad subject is LISTED, never skipped. Dropping it would collapse the same pair the other
 * way — "unreadable" into "does not exist" — and an operator would watch a subject silently
 * vanish from the library instead of being told it needs repair.
 *
 * `reason` is NOT always the original code. `readCharacter` reads through `readJson(path, null)`,
 * which turns a missing file, unparseable JSON and an unopenable file (EACCES/EBUSY) alike into
 * `null` → NOT_FOUND. Here that NOT_FOUND cannot mean absent — `characterIdsOnDisk` just stat'd
 * the file — so it is reported as UNREADABLE_FILE with a message that does not claim absence.
 * What stays distinct: BAD_FIELD (a version this build cannot read) vs UNREADABLE_FILE (bytes this
 * process could not open or parse). What stays MERGED, below this function: corrupt vs EACCES.
 */
function indexEntry(root, id) {
  try {
    return libraryEntry(readCharacter(root, id));
  } catch (e) {
    const onDiskButUnread = e?.code === "NOT_FOUND";
    return {
      id,
      displayName: id,
      kind: null,
      createdAt: null,
      updatedAt: null,
      unreadable: true,
      reason: onDiskButUnread ? "UNREADABLE_FILE" : (e?.code ?? "READ_FAILED"),
      message: onDiskButUnread
        ? `sprite-set.json for "${id}" exists but could not be read or parsed`
        : (e?.message ?? String(e)),
      referenceCount: 0,
      actionCount: 0,
      exportableCount: 0,
      spendUsd: 0,
      thumbRef: null,
    };
  }
}

function rebuildIndex(root) {
  const p = paths(root);
  const entries = characterIdsOnDisk(root)
    .sort()
    .map((id) => indexEntry(root, id));
  const prev = readLibrary(root);
  const lib = { version: 1, rev: (prev.rev ?? 0) + 1, entries };
  writeJsonAtomic(p.library, lib, p.tmp);
  return lib;
}

export const reindex = (root) => rebuildIndex(root);

export function createCharacter(root, { id, displayName, kind }, opts = {}) {
  const { now = () => new Date().toISOString(), listExistingIds = characterIdsOnDisk } = opts;
  assertId(id, "characterId");
  const taken = listExistingIds(root).find((n) => n.toLowerCase() === id.toLowerCase());
  if (taken)
    throw new StoreError("ID_TAKEN", `"${taken}" already exists (ids collide case-insensitively)`);
  const p = paths(root);
  return withLock(p.storeLockFor(id), () => {
    // Re-check ON DISK inside the lock: the scan above is a fast-fail hint, not the source of
    // truth. It cannot by itself rule out a second writer that created this id between that
    // scan and this lock's acquisition (a browser tab and the CLI racing the same id).
    if (existsSync(p.spriteSet(id))) throw new StoreError("ID_TAKEN", `"${id}" already exists`);
    const doc = newSpriteSet({ id, displayName, kind, now: now() });
    // references/ and requests/ are gone: both were per-character shapes the store-level image
    // collection replaced, and their path builders no longer exist.
    mkdirSync(p.actionsDir(id), { recursive: true });
    writeJsonAtomic(p.spriteSet(id), doc, p.tmp);
    rebuildIndex(root);
    return doc;
  });
}

export function mutateCharacter(root, id, fn, opts = {}) {
  const { ifMatchRev, now = () => new Date().toISOString() } = opts;
  const p = paths(root);
  return withLock(p.storeLockFor(id), () => {
    const current = readCharacter(root, id);
    if (ifMatchRev != null && Number(ifMatchRev) !== current.rev) {
      const e = new StoreError(
        "REVISION_CONFLICT",
        `character "${id}" is at rev ${current.rev}, not ${ifMatchRev}; reload and re-apply`,
      );
      e.currentRev = current.rev;
      throw e;
    }
    const draft = clone(current);
    const raw = fn(draft);
    // A transaction that DECIDED NOTHING CHANGED writes nothing: no document, no reindex, no
    // revision bump. Without this, "nothing happened" and "something happened" are the same value
    // at `rev`, which is exactly what a concurrent client compares with ifMatchRev — so an
    // idempotent no-op (a re-run delete cascade re-unbinding subjects it already finished) would
    // break every open client's ifMatchRev on each pass. The decision is still made INSIDE the
    // lock, on the real current document, so it cannot be raced by the check that skips it.
    if (raw !== null && typeof raw === "object" && raw[NO_CHANGE] === true)
      return { spriteSet: current, rev: current.rev, result: raw.result };
    draft.rev = current.rev + 1;
    draft.updatedAt = now();
    writeJsonAtomic(p.spriteSet(id), draft, p.tmp);
    rebuildIndex(root);
    return { spriteSet: draft, rev: draft.rev, result: raw };
  });
}
