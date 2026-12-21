// Backups for #12b. Before any rename, every file in the plan is copied to
// <memory dir>/.harness-backups/<base>/ with a manifest (path, bytes, SHA-256; an absent file is
// recorded as absent, so restoring means deleting it). Only ENOENT is "absent" — any other read
// error aborts the backup, so an unreadable file can never be recorded as nothing to restore.
// One backup per unique base: a re-run reuses it only when its manifest is EXACTLY this backup
// (kind, base, the requested file set, verified bytes) and still matches the live files; any other
// manifest is refused, never trusted or overwritten. The manifest is written LAST — a folder
// without one is incomplete and is rewritten. The backup root carries a marker file, and nothing
// here writes through or deletes via a symlink/junction. Apply never deletes a backup; only
// --prune-backups does, keeping the newest KEEP_BACKUPS, and only folders that validate as
// harness backups under a marked root — one outcome per folder, so a partial prune is explicit.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";

export const BACKUP_DIR_NAME = ".harness-backups";
export const KEEP_BACKUPS = 5;
export const MANIFEST = "manifest.json";
export const BACKUP_KIND = "playdreams-auto-memory-backup";
export const ROOT_MARKER = ".harness-backup-root";
export const BASE_RE = /^[0-9a-f]{16}$/;
const FILE_RE = /^[A-Za-z0-9._-]+\.md$/;
const SHA_RE = /^[0-9a-f]{64}$/;

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

export function backupRoot(dir, override) {
  if (!override) return nodePath.join(dir, BACKUP_DIR_NAME);
  if (!nodePath.isAbsolute(override)) throw new Error("--backup-dir must be an absolute path");
  return nodePath.resolve(override);
}

/** lstat, null when absent (ENOENT only); any other error propagates. */
function lstatOrNull(p, fsLike) {
  try {
    return fsLike.lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/** Refuse a path that is a link/junction; `kind` "dir" or "file" when it exists. */
function assertPlain(p, kind, fsLike) {
  const st = lstatOrNull(p, fsLike);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new Error(`${p} is a symlink or junction — refused`);
  if (kind === "dir" ? !st.isDirectory() : !st.isFile())
    throw new Error(`${p} is not a ${kind === "dir" ? "directory" : "regular file"} — refused`);
  return st;
}

/** Why `m` is not exactly the backup `base` of `files` (null when it is). */
export function manifestProblem(m, { base, files } = {}) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return "not an object";
  if (m.kind !== BACKUP_KIND) return "not a harness backup manifest";
  if (typeof m.base !== "string" || !BASE_RE.test(m.base)) return "bad base";
  if (base !== undefined && m.base !== base) return "base mismatch";
  if (typeof m.createdAt !== "string" || Number.isNaN(Date.parse(m.createdAt)))
    return "bad createdAt";
  if (!Array.isArray(m.files)) return "bad file list";
  const seen = new Set();
  for (const f of m.files) {
    if (!f || typeof f.path !== "string" || !FILE_RE.test(f.path) || seen.has(f.path))
      return "bad file entry";
    seen.add(f.path);
    const keys = Object.keys(f).sort().join(",");
    const present = keys === "bytes,path,sha256" && Number.isInteger(f.bytes) && f.bytes >= 0;
    if (!(present && SHA_RE.test(f.sha256)) && !(keys === "absent,path" && f.absent === true))
      return "bad file entry";
  }
  if (files && [...seen].sort().join("\0") !== [...files].sort().join("\0"))
    return "file set differs from the one requested";
  return null;
}

function readManifest(path, fsLike) {
  try {
    assertPlain(nodePath.join(path, MANIFEST), "file", fsLike);
    return JSON.parse(fsLike.readFileSync(nodePath.join(path, MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

/** The manifest's bytes are all present and exact, and no "absent" file is there. */
export function verifyBackup(
  path,
  { base = nodePath.basename(path), files } = {},
  fsLike = nodeFs,
) {
  try {
    assertPlain(path, "dir", fsLike);
    const m = readManifest(path, fsLike);
    if (manifestProblem(m, { base, files })) return false;
    return m.files.every((f) => {
      const p = nodePath.join(path, f.path);
      const st = assertPlain(p, "file", fsLike);
      if (f.absent) return !st;
      const buf = fsLike.readFileSync(p);
      return buf.length === f.bytes && sha(buf) === f.sha256;
    });
  } catch {
    return false;
  }
}

function isMarkedRoot(root, fsLike) {
  try {
    assertPlain(nodePath.join(root, ROOT_MARKER), "file", fsLike);
    return (
      JSON.parse(fsLike.readFileSync(nodePath.join(root, ROOT_MARKER), "utf8"))?.kind ===
      BACKUP_KIND
    );
  } catch {
    return false;
  }
}

/** A plain directory carrying the marker; created (and marked) if absent or empty. */
function ensureRoot(root, fsLike) {
  const st = assertPlain(root, "dir", fsLike);
  if (st && isMarkedRoot(root, fsLike)) return;
  if (st && fsLike.readdirSync(root).length)
    throw new Error(
      `${root} is not a harness backup root (no ${ROOT_MARKER}) and is not empty — refused`,
    );
  fsLike.mkdirSync(root, { recursive: true });
  const marker = `${JSON.stringify({ kind: BACKUP_KIND })}\n`;
  fsLike.writeFileSync(nodePath.join(root, ROOT_MARKER), marker, { flag: "wx" });
}

function readSource(dir, rel, fsLike) {
  const p = nodePath.join(dir, rel);
  try {
    if (lstatOrNull(p, fsLike)?.isSymbolicLink())
      throw new Error(`${rel} is a symlink or junction`);
    return fsLike.readFileSync(p);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err; // EPERM/EBUSY/…: never "absent"
  }
}

export function writeBackup({ dir, root, base, files, fsLike = nodeFs, now = () => new Date() }) {
  if (!BASE_RE.test(String(base))) throw new Error(`bad backup base ${JSON.stringify(base)}`);
  for (const rel of files) if (!FILE_RE.test(rel)) throw new Error(`bad backup file ${rel}`);
  const sources = files.map((rel) => ({ rel, buf: readSource(dir, rel, fsLike) }));
  ensureRoot(root, fsLike);
  const path = nodePath.join(root, base);
  const st = assertPlain(path, "dir", fsLike);
  if (st && lstatOrNull(nodePath.join(path, MANIFEST), fsLike)) {
    const existing = readManifest(path, fsLike);
    if (!verifyBackup(path, { base, files }, fsLike))
      throw new Error(`the existing backup ${path} is invalid — refused; inspect it`);
    const live = new Map(sources.map((s) => [s.rel, s.buf]));
    const same = existing.files.every((f) => {
      const b = live.get(f.path);
      return f.absent ? b === null : b !== null && sha(b) === f.sha256;
    });
    if (!same) throw new Error(`the existing backup ${path} does not match the files — refused`);
    return { path, created: false, manifest: existing };
  }
  if (!st) fsLike.mkdirSync(path);
  const entries = sources.map(({ rel, buf }) => {
    const p = nodePath.join(path, rel);
    const there = assertPlain(p, "file", fsLike);
    if (buf === null) {
      if (there) fsLike.rmSync(p); // left by an incomplete earlier run
      return { path: rel, absent: true };
    }
    fsLike.writeFileSync(p, buf);
    return { path: rel, bytes: buf.length, sha256: sha(buf) };
  });
  const manifest = { kind: BACKUP_KIND, base, createdAt: now().toISOString(), files: entries };
  fsLike.writeFileSync(nodePath.join(path, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return { path, created: true, manifest };
}

/** Validated backups under a marked root, newest first; anything else is invisible here. */
export function listBackups(root, fsLike = nodeFs) {
  let names = [];
  try {
    assertPlain(root, "dir", fsLike);
    if (!isMarkedRoot(root, fsLike)) return [];
    names = fsLike.readdirSync(root);
  } catch {
    return [];
  }
  return names
    .filter((base) => BASE_RE.test(base))
    .map((base) => ({ base, path: nodePath.join(root, base) }))
    .filter((b) => verifyBackup(b.path, { base: b.base }, fsLike))
    .map((b) => ({ ...b, createdAt: readManifest(b.path, fsLike).createdAt }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.base.localeCompare(a.base));
}

/**
 * Remove all but the newest `keep` validated backups. Throws BEFORE any delete when `root` is a
 * link or not a marked harness backup root. Each folder is emptied file by file (only the files its
 * manifest names) and then removed non-recursively, so a folder holding anything else stays.
 * Returns one `{ base, removed, error? }` per folder it tried.
 */
export function pruneBackups(root, { keep = KEEP_BACKUPS, fsLike = nodeFs } = {}) {
  if (!assertPlain(root, "dir", fsLike)) return [];
  if (!isMarkedRoot(root, fsLike))
    throw new Error(`${root} is not a harness backup root (no ${ROOT_MARKER}) — nothing deleted`);
  return listBackups(root, fsLike)
    .slice(keep)
    .map((b) => {
      try {
        const m = readManifest(b.path, fsLike);
        for (const f of m.files) if (!f.absent) fsLike.rmSync(nodePath.join(b.path, f.path));
        fsLike.rmSync(nodePath.join(b.path, MANIFEST));
        fsLike.rmdirSync(b.path);
        return { base: b.base, removed: true };
      } catch (err) {
        return { base: b.base, removed: false, error: `${err.code ?? ""} ${err.message}`.trim() };
      }
    });
}
