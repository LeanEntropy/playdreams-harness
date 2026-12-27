/**
 * Writes generated files without destroying hand edits. A lock file remembers the hash of what was
 * last generated; a target that no longer matches it (or was never ours) is a conflict, and nothing
 * at all is written unless the caller forces it, which backs the old files up first.
 */

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readJson } from "../paths.mjs";

export class HandEditError extends Error {
  constructor(paths) {
    super(`edited since the last export (or not created by it):\n  ${paths.join("\n  ")}`);
    this.paths = paths;
  }
}

const TEXT = /\.(tscn|cs|json)$/i;
/** Line endings are not an edit: git may convert them. */
function hashOf(path, data) {
  const body = TEXT.test(path) ? data.toString("utf8").replace(/\r\n/g, "\n") : data;
  return createHash("sha256").update(body).digest("hex");
}

/**
 * @param {{ root: string, lockPath: string, files: Array<{ path: string, data: string|Buffer }>,
 *   mode?: "safe" | "force" | "beside", stamp?: string }} job Absolute paths under root.
 *   beside: a conflicting file is written as `<name>.figma-new`, the edited one stays.
 * @returns {{ written: string[], backups: string[], beside: string[] }} root-relative paths
 */
export function safeWrite({ root, lockPath, files, mode = "safe", stamp }) {
  const lock = existsSync(lockPath) ? readJson(lockPath) : { files: {} };
  const rel = (p) => relative(root, p).replaceAll("\\", "/");
  const jobs = files.map(({ path, data }) => {
    const next = hashOf(path, Buffer.from(data));
    const now = existsSync(path) ? hashOf(path, readFileSync(path)) : null;
    const conflict = now !== null && now !== next && now !== lock.files[rel(path)];
    return { path, data, next, now, conflict };
  });
  const conflicts = jobs.filter((j) => j.conflict);
  if (conflicts.length && mode === "safe")
    throw new HandEditError(conflicts.map((j) => rel(j.path)));

  const done = { written: [], backups: [], beside: [] };
  const when = stamp ?? new Date().toISOString().replace(/[:.]/g, "-");
  for (const job of jobs) {
    mkdirSync(dirname(job.path), { recursive: true });
    if (job.conflict && mode === "beside") {
      writeFileSync(`${job.path}.figma-new`, job.data);
      done.beside.push(`${rel(job.path)}.figma-new`);
      continue;
    }
    if (job.conflict) {
      const backup = join(dirname(lockPath), "backups", when, rel(job.path));
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(job.path, backup);
      done.backups.push(rel(backup));
    }
    if (job.now !== job.next) {
      writeFileSync(job.path, job.data);
      done.written.push(rel(job.path));
    }
    lock.files[rel(job.path)] = job.next;
  }
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  return done;
}

export const lockName = (canonicalPath) =>
  join(dirname(canonicalPath), basename(canonicalPath).replace(".canonical.json", ".lock.json"));
