// Reference images that travel with the project (plan 2026-11-20 §6.9). A ref's exact bytes live in
// the COMMITTED, content-addressed `.playdreams/var/art/refs/<sha256>.<ext>` of the record's own
// checkout (outside every game dir, so refs never ship) and, as before, in the registry's ignored
// `blobs/` cache. Readers resolve by sha256: the checkout's refs/, its blobs/, then the home's refs/
// and blobs/ (harvested copies). A ref above `artStudio.refMaxCommitMB` (default 20) stays in
// blobs/ only. The migration copies blobs/ → refs/ and never deletes or moves anything; the home's
// blobs/ cache is filled from a linked checkout, never the home's committed refs/.
// A ref that IS a committed project file is a pointer instead of a copy (art-ref-pointer.mjs): it
// resolves from its path, then the caches, then `git cat-file` by blob id (cached in blobs/).
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { catBlob, committedBlobId, isProjectRel, pointerOf, runGit } from "./art-ref-pointer.mjs";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const REFS_REL = ".playdreams/var/art/refs";
export const DEFAULT_REF_MAX_MB = 20;
const SHA_RE = /^[0-9a-f]{64}$/;
const EXT_RE = /^[a-z0-9]{1,8}$/;
const BLOB_RE = /^blobs\/([0-9a-f]{64})\.([a-z0-9]{1,8})$/;
const MB = 1024 * 1024;

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);

/** The committed path of one ref in `root`. */
export const refPath = (root, sha, ext) => join(root, REFS_REL, `${sha}.${ext}`);

/** The commit cap in bytes: `artStudio.refMaxCommitMB` from the project config, default 20 MB. */
export function refCapBytes(root, { fsLike = nodeFs } = {}) {
  try {
    const cfg = JSON.parse(fsLike.readFileSync(join(root, ".playdreams/config.json"), "utf8"));
    const mb = cfg?.artStudio?.refMaxCommitMB;
    if (typeof mb === "number" && Number.isFinite(mb) && mb >= 0) return Math.floor(mb * MB);
  } catch {}
  return DEFAULT_REF_MAX_MB * MB;
}

function writeOnce(abs, buf, fsLike) {
  if (fsLike.existsSync(abs)) return false;
  fsLike.mkdirSync(dirname(abs), { recursive: true });
  try {
    fsLike.writeFileSync(abs, buf, { flag: "wx" });
  } catch (e) {
    if (e?.code !== "EEXIST") throw e; // a concurrent writer landed the same content first
    return false;
  }
  return true;
}

/** Write a ref into `root`'s committed refs/ unless it is above the cap. → { committed }. */
export function writeRef(root, buf, digest, ext, { fsLike = nodeFs, capBytes } = {}) {
  const cap = capBytes ?? refCapBytes(root, { fsLike });
  if (buf.length > cap) return { committed: false };
  writeOnce(refPath(root, digest, ext), buf, fsLike);
  return { committed: true };
}

/**
 * The bytes of `dir/name` when it is a regular file inside `root` with no link or junction on the
 * way (the dir itself is not a link and the file's realpath stays under root's). → Buffer | null.
 */
function safeRead(root, dir, name, fsLike) {
  try {
    const abs = join(dir, name);
    if (fsLike.lstatSync(dir).isSymbolicLink()) return null;
    const st = fsLike.lstatSync(abs);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const real = (p) => (fsLike.realpathSync.native ?? fsLike.realpathSync)(p);
    const rel = relative(fold(real(root)), fold(real(abs)));
    if (!rel || escapesDir(rel)) return null;
    return fsLike.readFileSync(abs);
  } catch {
    return null;
  }
}

/** A pointer for `buf` when it is the committed project file `rel` of `root`. → { path, gitId } | null */
export function projectPointer(root, rel, buf, { fsLike = nodeFs, git = runGit } = {}) {
  if (!isProjectRel(rel)) return null;
  const bytes = safeRead(root, dirname(join(root, rel)), basename(rel), fsLike);
  if (!bytes?.equals(buf)) return null;
  const gitId = committedBlobId(root, rel, buf, { git });
  return gitId ? { path: rel, gitId } : null;
}

const stubName = (sha, ext) => `${sha}.${ext}.ptr`;

/** The migration's pointer stub for a ref: refs/<sha>.<ext>.ptr → { path, gitId } | null. */
export function readStub(root, sha, ext, { fsLike = nodeFs } = {}) {
  const raw = safeRead(root, join(root, REFS_REL), stubName(sha, ext), fsLike);
  try {
    return raw ? pointerOf(JSON.parse(raw.toString("utf8"))) : null;
  } catch {
    return null;
  }
}

/**
 * Find a ref's bytes by sha256. A pointer ref (`pointer` = the recorded ref, or the migration's
 * stub) first tries its project path; then `root`'s refs/ and blobs/, `home`'s refs/ and blobs/;
 * then, for a pointer, `git cat-file blob <gitId>`, cached in the home's ignored blobs/ so git runs
 * once per ref. Any copy that does not hash to the sha is skipped.
 * → { abs, bytes, where } | null (nowhere on this machine).
 */
export function resolveRef(root, sha, ext, { home, fsLike = nodeFs, pointer, git = runGit } = {}) {
  if (!SHA_RE.test(String(sha)) || !EXT_RE.test(String(ext))) return null;
  const name = `${sha}.${ext}`;
  const ptr = pointerOf(pointer?.project ? pointer : null) ?? readStub(root, sha, ext, { fsLike });
  if (ptr) {
    const abs = join(root, ptr.path);
    const bytes = safeRead(root, dirname(abs), basename(abs), fsLike);
    if (bytes && sha256(bytes) === sha) return { abs, bytes, where: "project" };
  }
  const places = [
    ["refs", root, join(root, REFS_REL)],
    ["blobs", root, registryPaths(root).blobs],
  ];
  if (home && fold(home) !== fold(root))
    places.push(
      ["home-refs", home, join(home, REFS_REL)],
      ["home-blobs", home, registryPaths(home).blobs],
    );
  for (const [where, base, dir] of places) {
    const bytes = safeRead(base, dir, name, fsLike);
    if (bytes && sha256(bytes) === sha) return { abs: join(dir, name), bytes, where };
  }
  const bytes = ptr ? catBlob(root, ptr.gitId, { git }) : null;
  if (!bytes || sha256(bytes) !== sha) return null;
  const abs = join(registryPaths(home ?? root).blobs, name);
  try {
    writeOnce(abs, bytes, fsLike);
  } catch {} // an unwritable cache still serves the bytes
  return { abs, bytes, where: "git" };
}

/**
 * Bring every ref a registry record names into refs/, hash-checked against its name. A pointer
 * ref (a committed project file) is never copied. A ref whose recorded path is now a committed
 * project file with the same bytes gets a pointer stub (refs/<sha>.<ext>.ptr) instead of a copy,
 * and a verified refs/ copy that duplicates it is then removed: the only deletion. Never touches
 * blobs/; skips files above the cap; a second run changes nothing. `deadline` (ms, against `now`)
 * stops between refs and marks the answer `incomplete`: the next run carries on.
 * → { copied, present, missing, corrupt, overCap, pointed, deduped, incomplete? } (distinct refs).
 */
export function migrateRefs(
  root,
  { fsLike = nodeFs, capBytes, git = runGit, deadline, now = Date.now } = {},
) {
  const cap = capBytes ?? refCapBytes(root, { fsLike });
  const out = { copied: 0, present: 0, missing: 0, corrupt: 0, overCap: 0, pointed: 0, deduped: 0 };
  const refsDir = join(root, REFS_REL);
  const seen = new Set();
  for (const rec of loadIndex(root, { fsLike }).records.values())
    for (const r of Array.isArray(rec?.refs) ? rec.refs : []) {
      if (deadline !== undefined && now() > deadline) return { ...out, incomplete: true };
      const m = BLOB_RE.exec(String(r?.blob ?? ""));
      if (!m || m[1] !== r.sha256 || seen.has(r.blob)) continue;
      seen.add(r.blob);
      if (pointerOf(r.project ? r : null)) {
        out.pointed++;
        continue;
      }
      const [, sha, ext] = m;
      const name = `${sha}.${ext}`;
      const copy = refPath(root, sha, ext);
      const inRefs = safeRead(root, refsDir, name, fsLike);
      const good = inRefs && sha256(inRefs) === sha ? inRefs : null;
      const bytes = good ?? safeRead(root, registryPaths(root).blobs, name, fsLike);
      let ptr = readStub(root, sha, ext, { fsLike });
      if (!ptr && bytes && sha256(bytes) === sha && typeof r.path === "string")
        ptr = projectPointer(root, r.path, bytes, { fsLike, git });
      if (ptr) {
        writeOnce(
          join(refsDir, stubName(sha, ext)),
          Buffer.from(`${JSON.stringify(ptr)}
`),
          fsLike,
        );
        if (good) {
          fsLike.unlinkSync(copy);
          out.deduped++;
        } else out.pointed++;
        continue;
      }
      if (fsLike.existsSync(copy)) out.present++;
      else if (!bytes) out.missing++;
      else if (sha256(bytes) !== sha) out.corrupt++;
      else if (bytes.length > cap) out.overCap++;
      else if (writeOnce(copy, bytes, fsLike)) out.copied++;
      else out.present++;
    }
  return out;
}

/**
 * The refs kept out of the commit because they are above the cap (recorded `committed: false`):
 * [{ sha256, blob, records: artId[] }], one row per distinct ref.
 */
export function overCapRefs(root, { fsLike = nodeFs } = {}) {
  const rows = new Map();
  for (const [artId, rec] of loadIndex(root, { fsLike }).records)
    for (const r of Array.isArray(rec?.refs) ? rec.refs : []) {
      if (r?.committed !== false || !SHA_RE.test(String(r.sha256))) continue;
      const row = rows.get(r.sha256) ?? { sha256: r.sha256, blob: r.blob ?? null, records: [] };
      if (!row.records.includes(artId)) row.records.push(artId);
      rows.set(r.sha256, row);
    }
  return [...rows.values()];
}

/**
 * Harvest: copy the ref `name` (`blobs/<sha>.<ext>`) of the checkout at `fromRoot` — from its
 * blobs/, else its refs/ — into the HOME's ignored blobs/ cache, never into the home's committed
 * refs/. Refuses a bad name, a link or junction on the way, and bytes that do not hash to the
 * name. → true when the home has the bytes.
 */
export function cacheRefInHome(fromRoot, home, name, { fsLike = nodeFs } = {}) {
  try {
    const m = BLOB_RE.exec(String(name));
    if (!m) return false;
    const dest = join(registryPaths(home).dir, name);
    if (fsLike.existsSync(dest)) return true;
    const file = `${m[1]}.${m[2]}`;
    const regDir = registryPaths(fromRoot).dir;
    const regLinked = fsLike.existsSync(regDir) && fsLike.lstatSync(regDir).isSymbolicLink();
    for (const dir of [join(regDir, "blobs"), join(fromRoot, REFS_REL)]) {
      if (regLinked && dir.startsWith(regDir)) continue; // a link or junction on the way
      const bytes = safeRead(fromRoot, dir, file, fsLike);
      if (!bytes || sha256(bytes) !== m[1]) continue;
      writeOnce(dest, bytes, fsLike);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
