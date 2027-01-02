// An update replaces every harness file outside the managed scopes (install-into.mjs
// MANAGED_HASH_SCOPES) with the shipped one. When the project had edited such a file, its bytes are
// copied here first, so an edit is never lost silently: vendored servers, _bmad/, the shared
// template helpers, harness data. A file no release shipped with these bytes counts as edited: one
// backup too many is better than a lost edit.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isHarnessHomed } from "./harness-home.mjs";

export const BACKUP_DIR = ".playdreams/var/update-backup";

// Replaced without a copy, like the legal texts (lib/harness-home.mjs): the records that describe
// the installed release itself.
const PLAIN = new Set([
  ".playdreams/template-manifest.json",
  ".playdreams/stock-hashes.json",
  ".playdreams/seed-hashes.json",
  // Merged line by line, never replaced.
  ".gitignore",
  ".gitleaks.toml",
]);

/** Whether an edited `rel` outside the managed scopes and the seeds gets a backup. */
export function inBackupScope(rel) {
  const p = String(rel).replaceAll("\\", "/");
  return !PLAIN.has(p) && !isHarnessHomed(p);
}

const bytes = (data) => (Buffer.isBuffer(data) ? data : Buffer.from(String(data)));

/**
 * Copy `data` to BACKUP_DIR/<version>/<rel>. An earlier, different backup of that path is never
 * overwritten: the next free `.<n>` is taken. -> { at } the project-relative path, or { error }.
 */
export function backUp({ fsLike = nodeFs, targetRoot, version, rel, data, dryRun = false }) {
  try {
    for (let n = 0; ; n++) {
      const at = `${BACKUP_DIR}/${version ?? "unknown"}/${rel}${n ? `.${n}` : ""}`;
      const abs = nodePath.join(targetRoot, at);
      const taken = fsLike.existsSync(abs);
      if (taken && !bytes(fsLike.readFileSync(abs)).equals(bytes(data))) continue;
      if (!taken && !dryRun) {
        fsLike.mkdirSync(nodePath.dirname(abs), { recursive: true });
        fsLike.writeFileSync(abs, data);
      }
      return { at };
    }
  } catch (e) {
    return { error: e?.message ?? String(e) };
  }
}

/** What install() prints: every replaced edit with its copy, every file kept for want of one. */
export function backupLines({ backedUp = [], backupFailed = [] }, { dryRun = false } = {}) {
  const out = [];
  if (backedUp.length)
    out.push(
      `[install] ${dryRun ? "would back up and replace" : "backed up and replaced"} ${backedUp.length} file(s) you had edited. Your version of each:`,
      ...backedUp.map((b) => `  ${b.backup}`),
    );
  if (backupFailed.length)
    out.push(
      `[install] NOT updated: ${backupFailed.length} file(s) you had edited could not be backed up, so your version stays:`,
      ...backupFailed.map((b) => `  ${b.file} (${b.error})`),
      `  Make ${BACKUP_DIR}/ writable, then run the update again with --force.`,
    );
  return out;
}
