// Refs that ARE project files (plan 2026-11-20 §6.9): a ref whose bytes equal a file committed at
// HEAD in the record's checkout is recorded as a pointer { path, sha256, gitId } instead of a
// refs/ copy. `gitId` is the file's blob id at HEAD, so the bytes stay recoverable through
// `git cat-file blob <gitId>` after the file is edited or deleted. A file under .playdreams/var/,
// outside the checkout, or not committed with exactly these bytes is no pointer (it is copied).
// A pointer the migration makes for an older refs/ copy lives in refs/<sha>.<ext>.ptr (records
// are never rewritten).
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { execFileSync } from "./lib/env-child.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

const GIT_ID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const GIT_TIMEOUT_MS = 30_000;
const MAX_BLOB = 1024 * 1024 * 1024;
export const isGitId = (s) => typeof s === "string" && GIT_ID_RE.test(s);

/** Run git in `root` → stdout (Buffer when `binary`), throwing on failure. Only via env-child. */
export function runGit(root, args, { binary = false } = {}) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: binary ? "buffer" : "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: MAX_BLOB,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
}

/** A repo-relative path a pointer may name: inside the checkout and not under .playdreams/var. */
export function isProjectRel(rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\\") || isAbsolute(rel)) return false;
  if (rel.split("/").some((s) => s === "" || s === "." || s === "..")) return false;
  if (escapesDir(rel) || /^\.git(\/|$)/i.test(rel)) return false;
  return !/^\.playdreams\/var(\/|$)/i.test(rel);
}

/** The git blob id of `buf` (sha1, or sha256 for a 64-char object format). */
export const gitBlobId = (buf, idLength = 40) =>
  createHash(idLength === 64 ? "sha256" : "sha1")
    .update(`blob ${buf.length}\0`)
    .update(buf)
    .digest("hex");

/** The blob id of `rel` at HEAD of `root` when it holds exactly `buf`, else null. */
export function committedBlobId(root, rel, buf, { git = runGit } = {}) {
  try {
    const id = String(git(root, ["rev-parse", "--verify", "-q", `HEAD:./${rel}`])).trim();
    return isGitId(id) && gitBlobId(buf, id.length) === id ? id : null;
  } catch {
    return null; // no repo, no HEAD, untracked: not committed
  }
}

/** The bytes of blob `id`, or null. */
export function catBlob(root, id, { git = runGit } = {}) {
  if (!isGitId(id)) return null;
  try {
    return Buffer.from(git(root, ["cat-file", "blob", id], { binary: true }));
  } catch {
    return null;
  }
}

/** A pointer object when `p` carries a valid project path and blob id, else null. */
export function pointerOf(p) {
  return p && isProjectRel(p.path) && isGitId(p.gitId) ? { path: p.path, gitId: p.gitId } : null;
}

/** Where a recorded ref lives, as the details show it. */
export function refLabel(ref, stub) {
  const ptr = pointerOf(ref?.project ? ref : null) ?? pointerOf(stub);
  if (ptr) return { lives: "project", path: ptr.path, label: `project file: ${ptr.path}` };
  if (ref?.exact) return { lives: "stored", label: "stored copy" };
  return { lives: "remote", label: "remote ref, bytes not kept" };
}
