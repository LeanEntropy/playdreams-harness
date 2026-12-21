// The trash's durable primitives (plan 2026-11-20 §7): where an entry lives, its manifest (written
// whole to a temp file, fsynced, then renamed over, so a reader never sees half a manifest), its
// journal (one fsynced line per completed step) and the one file move (rename on one volume; across
// volumes copy, fsync, verify sha256, then unlink the source). Every fs call goes through `fsLike`
// so the crash suites can fail any step. Trash paths are under the studio home only.
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { projectIdentity } from "./lib/art-project.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const TRASH_REL = ".playdreams/var/art/trash";
export const DEFAULT_TRASH_WARN_GB = 2;
const GiB = 1024 ** 3;
const TRASH_ID_RE = /^t-[0-9a-z]+-[0-9a-f]{6}$/;
const STATUS = { IN_BUILD_CONFIRM_REQUIRED: 409, STALE: 409, NOT_IN_TARGET: 409, NOT_FOUND: 404 };

/** A StoreError (every studio route answers it) carrying a delete code and its HTTP status. */
export class DeleteError extends StoreError {
  constructor(code, message, extra = {}) {
    super(code, message);
    this.name = "DeleteError";
    this.status = STATUS[code] ?? 409;
    Object.assign(this, extra);
  }
}

export const sha256Of = (buf) => createHash("sha256").update(buf).digest("hex");

/** sha256 of a regular file, or null when it is absent or not a file. */
export function hashAt(fs, abs) {
  try {
    if (!fs.statSync(abs).isFile()) return null;
    return sha256Of(fs.readFileSync(abs));
  } catch {
    return null;
  }
}

/** A forward-slash relative path that stays inside its root, or null. */
export function cleanRel(rel) {
  if (typeof rel !== "string" || !rel) return null;
  const r = rel.replaceAll("\\", "/");
  if (/^[a-zA-Z]:/.test(r) || r.startsWith("/") || escapesDir(r)) return null;
  const parts = r.split("/").filter((p) => p !== "" && p !== ".");
  return parts.length && !parts.includes("..") ? parts.join("/") : null;
}

export const trashHome = (home) => projectIdentity(home).home;
export const trashBase = (home) => join(trashHome(home), TRASH_REL);
export const newTrashId = (now = Date.now()) =>
  `t-${Number(now).toString(36)}-${randomBytes(3).toString("hex")}`;
export const isTrashId = (id) => typeof id === "string" && TRASH_ID_RE.test(id);

/** { dir, manifest, journal, files, fileOf(rel) } of one entry. */
export function entryPaths(home, trashId) {
  if (!isTrashId(trashId)) throw new DeleteError("NOT_FOUND", `no trash entry ${trashId}`);
  const dir = join(trashBase(home), trashId);
  const files = join(dir, "files");
  return {
    dir,
    manifest: join(dir, "manifest.json"),
    journal: join(dir, "journal.jsonl"),
    files,
    fileOf: (rel) => {
      const r = cleanRel(rel);
      if (!r) throw new DeleteError("PATH_ESCAPE", `a trash path leaves the entry: ${rel}`);
      return join(files, ...r.split("/"));
    },
  };
}

/** Write `data` to `abs` and fsync it before returning. */
export function writeDurable(fs, abs, data, flag = "w") {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  const fd = fs.openSync(abs, flag); // write-root: trash entry or a resolveWritePath destination
  try {
    for (let off = 0; off < buf.length; ) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function writeManifest(fs, paths, manifest) {
  const tmp = `${paths.manifest}.tmp`;
  fs.mkdirSync(paths.dir, { recursive: true }); // write-root: entryPaths under the studio home
  writeDurable(fs, tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(tmp, paths.manifest); // write-root: entryPaths under the studio home
}

export function readManifest(fs, paths) {
  try {
    return JSON.parse(fs.readFileSync(paths.manifest, "utf8"));
  } catch {
    return null;
  }
}

export const appendJournal = (fs, paths, step) =>
  writeDurable(fs, paths.journal, `${JSON.stringify(step)}\n`, "a");

/** Move one file whose bytes must hash to `sha`; across volumes copy, fsync, verify, unlink. */
export function moveFile(fs, src, dst, sha) {
  fs.mkdirSync(dirname(dst), { recursive: true }); // write-root: callers pass routed paths
  try {
    fs.renameSync(src, dst); // write-root: callers pass routed paths
    return;
  } catch (e) {
    if (e?.code !== "EXDEV") throw e;
  }
  writeDurable(fs, dst, fs.readFileSync(src), "wx");
  if (hashAt(fs, dst) !== sha) {
    fs.rmSync(dst, { force: true }); // write-root: the copy this call just made
    throw new Error(`the copy of ${src} did not verify`);
  }
  fs.unlinkSync(src); // write-root: callers pass routed paths
}

/** Entry ids under the trash (directories named like a trash id), oldest first. */
export function entryIds(fs, home) {
  try {
    return fs
      .readdirSync(trashBase(home), { withFileTypes: true })
      .filter((d) => d.isDirectory() && isTrashId(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** `artStudio.trashWarnGB` of the home's config (default 2) in bytes. */
export function trashWarnBytes(home, fs = nodeFs) {
  try {
    const cfg = JSON.parse(
      fs.readFileSync(join(trashHome(home), ".playdreams/config.json"), "utf8"),
    );
    const gb = cfg?.artStudio?.trashWarnGB;
    if (typeof gb === "number" && Number.isFinite(gb) && gb >= 0) return Math.floor(gb * GiB);
  } catch {}
  return DEFAULT_TRASH_WARN_GB * GiB;
}
