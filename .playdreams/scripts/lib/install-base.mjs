import nodeFs from "node:fs";
import nodePath from "node:path";

// Per-file install merge bases. install() records, for every file it manages, the hash of the
// stock content it installed; the 3-way sidecar merge later reads that hash (and, when the file on
// disk has drifted from it, the base bytes) back as its MERGE BASE. Lives in a COMMITTED dir so a
// fresh clone keeps it — harness-version.json and var/state are gitignored and lose it.

export const BASE_DIR_REL = ".playdreams/install-base";
export const BASE_MANIFEST_REL = `${BASE_DIR_REL}/manifest.json`;
const BLOBS_REL = `${BASE_DIR_REL}/blobs`;
const SAFE_HASH = /^[A-Za-z0-9]+$/;

const isMap = (x) => Boolean(x) && typeof x === "object" && !Array.isArray(x);

const sorted = (obj) =>
  Object.fromEntries(
    Object.keys(obj ?? {})
      .sort()
      .map((k) => [k, obj[k]]),
  );

export function readBaseRecord(root, { fsLike = nodeFs } = {}) {
  try {
    const m = JSON.parse(fsLike.readFileSync(nodePath.join(root, BASE_MANIFEST_REL), "utf8"));
    if (!m || typeof m !== "object" || typeof m.files !== "object" || m.files === null) return null;
    return {
      schema: m.schema,
      version: m.version ?? null,
      commit: m.commit ?? null,
      files: m.files,
      ...(isMap(m.pending) && Object.keys(m.pending).length ? { pending: m.pending } : {}),
    };
  } catch {
    return null;
  }
}

// pending: { <rel>: <theirsHash> } — upstream bytes written as a sidecar and not yet resolved
// (lib/base-advance.mjs). Additive under schema 1: an older reader ignores it, an older writer drops
// it (which degrades to "a hand resolution does not advance the base"). Its blobs count as referenced.
export function writeBaseRecord(
  root,
  { version, commit, files, blobs, pending },
  { fsLike = nodeFs } = {},
) {
  const pend = isMap(pending) ? sorted(pending) : {};
  const manifest = {
    schema: 1,
    version: version ?? null,
    commit: commit ?? null,
    files: sorted(files),
    ...(Object.keys(pend).length ? { pending: pend } : {}),
  };
  const blobDir = nodePath.join(root, BLOBS_REL);
  fsLike.mkdirSync(blobDir, { recursive: true });
  fsLike.writeFileSync(
    nodePath.join(root, BASE_MANIFEST_REL),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  const referenced = new Set([...Object.values(manifest.files), ...Object.values(pend)]);
  for (const [hash, text] of blobs ?? new Map()) {
    if (referenced.has(hash) && SAFE_HASH.test(hash))
      fsLike.writeFileSync(nodePath.join(blobDir, hash), text);
  }
  let onDisk = [];
  try {
    onDisk = fsLike.readdirSync(blobDir);
  } catch {
    /* nothing to prune */
  }
  for (const name of onDisk) {
    if (!referenced.has(name)) fsLike.rmSync(nodePath.join(blobDir, name), { force: true });
  }
}

// Moves recorded bases forward after a resolve: updates is Map<rel, { hash, text|null }> (text when
// the file on disk differs from its new base, so the blob must be kept). Creates the record when
// none exists; a no-op for an empty map. Every other record field is carried (its blobs stay, as
// they are still referenced), and an advanced path's pending entry is cleared in the same write.
export function updateBaseRecord(
  root,
  updates,
  { fsLike = nodeFs, version = null, commit = null } = {},
) {
  if (!updates?.size) return false;
  const rec = readBaseRecord(root, { fsLike }) ?? { version, commit, files: {} };
  const files = { ...rec.files };
  const blobs = new Map();
  for (const [rel, { hash, text }] of updates) {
    files[rel] = hash;
    if (text != null) blobs.set(hash, text);
  }
  const pending = { ...(rec.pending ?? {}) };
  for (const rel of updates.keys()) delete pending[rel];
  writeBaseRecord(
    root,
    { ...rec, version: rec.version, commit: rec.commit, files, blobs, pending },
    { fsLike },
  );
  return true;
}

export function readBaseBlob(root, hash, { fsLike = nodeFs } = {}) {
  if (typeof hash !== "string" || !SAFE_HASH.test(hash)) return null;
  try {
    return fsLike.readFileSync(nodePath.join(root, BLOBS_REL, hash), "utf8");
  } catch {
    return null;
  }
}

// Callers settle ours == theirs before asking.
export function baseVerdict({ baseHash, oursHash, theirsHash }) {
  if (!baseHash) return "no-base";
  if (theirsHash === baseHash) return "keep-local";
  if (oursHash === baseHash) return "take-upstream";
  return "merge";
}

export function recordedScope(rel, { inManagedHashScope, seedHashes } = {}) {
  if (typeof inManagedHashScope === "function" && inManagedHashScope(rel)) return true;
  return Boolean(seedHashes && Object.hasOwn(seedHashes, rel));
}
