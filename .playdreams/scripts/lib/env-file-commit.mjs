// The Keys write primitives: a per-file lock, the opaque version token, the git-ignore check, an
// atomic replace (temp file, fsync, rename) and a no-clobber create (temp file, hard link). On
// Windows every staging temp is restricted to the current user while still EMPTY (the rename keeps
// its ACL); a failure refuses the save (ACL_FAILED). Every error is a fixed string with a code; no
// value, size or content ever appears in one.
import { createHmac, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { spawnSyncCmd } from "./env-child.mjs";
import { restrictFileAcl } from "./pd-key-file.mjs";

export const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/**
 * A version-token maker under a random key held only in this process's memory. `bind` names the
 * file (its id and resolved path), so the same bytes in another file give another token.
 */
export function createVersioner(key = randomBytes(32)) {
  return (bytes, bind = "") => {
    const h = createHmac("sha256", key).update(`${bind}\0`);
    if (bytes === null) h.update("absent");
    else h.update("present\0").update(bytes);
    return h.digest("base64url");
  };
}

/** The file's bytes, or null when it does not exist. */
export function readBytes(path, fs = nodeFs) {
  try {
    return fs.readFileSync(path);
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw fail(500, "FILE_UNREADABLE", "the file could not be read");
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const LOCK_STALE_MS = 30_000;

/** Run fn() holding `<target>.pd-lock` (created exclusively). Times out as LOCKED. */
export function withFileLock(target, fn, { fs = nodeFs, timeoutMs = 2000, now = Date.now } = {}) {
  const lock = `${target}.pd-lock`;
  const until = now() + timeoutMs;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", 0o600));
      break;
    } catch (e) {
      if (e?.code !== "EEXIST") throw fail(500, "LOCK_FAILED", "the file lock could not be taken");
      try {
        if (now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      } catch {}
      if (now() >= until) throw fail(423, "LOCKED", "another save is in progress: try again");
      sleep(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lock, { force: true });
    } catch {}
  }
}

/**
 * Refuse a write that git could commit: inside a work tree, every path must be ignored. Outside a
 * repo the check passes. One spawn (`git check-ignore`), which prints the IGNORED paths only.
 */
export function assertIgnored(dir, paths, { spawn = spawnSyncCmd } = {}) {
  const rels = paths.map((p) => nodePath.relative(dir, p).replaceAll("\\", "/"));
  const r = spawn("git", ["-C", dir, "check-ignore", "--", ...rels], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  if (r.error) throw fail(500, "GIT_CHECK_FAILED", "git could not check that the file is ignored");
  if (r.status === 128 && /not a git repository/i.test(String(r.stderr ?? ""))) return;
  if (r.status !== 0 && r.status !== 1)
    throw fail(500, "GIT_CHECK_FAILED", "git could not check that the file is ignored");
  const ignored = new Set(
    String(r.stdout ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim().replaceAll("\\", "/"))
      .filter(Boolean),
  );
  if (!rels.every((p) => ignored.has(p)))
    throw fail(
      409,
      "NOT_IGNORED",
      "git does not ignore this file here, so a save could be committed",
    );
}

const tempName = (target) =>
  nodePath.join(nodePath.dirname(target), `.env.pd-tmp-${randomBytes(6).toString("hex")}`);
export const tempPathFor = tempName;

const aclFailed = () =>
  fail(500, "ACL_FAILED", "the file could not be restricted to the current user: nothing saved");

// Create `path` exclusively; on Windows restrict it while it is still empty, then write `text`.
function writeExclusive(path, text, { fs, platform, acl }) {
  const fd = fs.openSync(path, "wx", 0o600);
  try {
    if (platform === "win32" && !acl(path)) throw aclFailed();
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function renameRetry(tmp, target, fs, platform) {
  const until = Date.now() + 1000;
  for (;;) {
    try {
      return fs.renameSync(tmp, target);
    } catch (e) {
      const busy = platform === "win32" && (e?.code === "EPERM" || e?.code === "EBUSY");
      if (!busy || Date.now() >= until) throw e;
      sleep(30);
    }
  }
}

/**
 * Atomically replace `target` with `text`, keeping its posix mode. `acl(path)` -> boolean is the
 * Windows restriction (default restrictFileAcl).
 */
export function replaceFile(
  target,
  text,
  { fs = nodeFs, platform = process.platform, tmp, acl = restrictFileAcl } = {},
) {
  const t = tmp ?? tempName(target);
  try {
    writeExclusive(t, text, { fs, platform, acl });
    if (platform !== "win32") fs.chmodSync(t, fs.statSync(target).mode & 0o777);
    renameRetry(t, target, fs, platform);
  } catch (e) {
    try {
      fs.rmSync(t, { force: true });
    } catch {}
    if (e?.code && e?.status) throw e;
    throw fail(500, "WRITE_FAILED", "the file could not be written");
  }
}

/**
 * Create `dest` with `text` (0600 on posix, current user only on Windows) only if it does not
 * exist: never overwrites, and never leaves a half-written destination behind.
 */
export function createNoClobber(
  dest,
  text,
  { fs = nodeFs, platform = process.platform, tmp, acl = restrictFileAcl } = {},
) {
  const t = tmp ?? tempName(dest);
  try {
    writeExclusive(t, text, { fs, platform, acl });
    try {
      fs.linkSync(t, dest);
    } catch (e) {
      if (e?.code === "EEXIST") throw fail(409, "FILE_EXISTS", "a file already exists there");
      // FAT/exFAT and some shares have no hard links: an exclusive create is the same promise.
      // A failure after the create removes what it made, so a retry does not meet FILE_EXISTS.
      let made = false;
      const opener = (...a) => {
        const fd = fs.openSync(...a);
        made = true;
        return fd;
      };
      try {
        writeExclusive(dest, text, { fs: { ...fs, openSync: opener }, platform, acl });
      } catch (err) {
        if (made)
          try {
            fs.rmSync(dest, { force: true });
          } catch {}
        throw err;
      }
    }
  } catch (e) {
    if (e?.code === "EEXIST") throw fail(409, "FILE_EXISTS", "a file already exists there");
    if (e?.status) throw e;
    throw fail(500, "WRITE_FAILED", "the file could not be written");
  } finally {
    try {
      fs.rmSync(t, { force: true });
    } catch {}
  }
}
