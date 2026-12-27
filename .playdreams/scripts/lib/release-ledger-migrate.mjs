// release-ledger-migrate — the publish ledger moved from Dani's var dir (.playdreams/var/dani/) to the
// neutral release dir (.playdreams/var/release/), which the release tool single-writes. A project
// that still keeps its ledger in the old home has it MOVED, never shadowed: a fresh ledger at the new
// path would hide every push recorded before the upgrade.
//
//   ledger    — legacy only: renamed. Both present (a push already landed at the new home): the
//               result is every legacy row first, then each new row the legacy file lacks (by exact
//               line), published by temp file + rename; only then is the legacy file removed.
//   snapshots — each legacy snapshot dir moves unless the new home already holds that id (then the
//               legacy copy stays, reported, never overwritten).
// Rows keep their recorded snapshotDir as written (append-only audit); readers resolve snapshots by
// id. Idempotent and crash-safe to re-run. Run by migrations/release-ledger.mjs at update and by
// store-deploy before its first ledger write. The migration and every row append (appendLedgerRow)
// hold one exclusive lock (lib/memory-lock.mjs, <ledger>.lock), so neither can lose the other's rows.
import nodeFs from "node:fs";
import path from "node:path";
import { DANI_DIR } from "../paths.mjs";
import { withLock } from "./memory-lock.mjs";
import { RELEASE_DIR } from "./release-manifest.mjs";

export const LEDGER_NAME = "publish-ledger.jsonl";
export const SNAPSHOTS_NAME = "publish-snapshots";
export const LEGACY_LEDGER = `${DANI_DIR}/${LEDGER_NAME}`;
export const LEGACY_SNAPSHOTS = `${DANI_DIR}/${SNAPSHOTS_NAME}`;
export const RELEASE_LEDGER = `${RELEASE_DIR}/${LEDGER_NAME}`;
export const RELEASE_SNAPSHOTS = `${RELEASE_DIR}/${SNAPSHOTS_NAME}`;

const lines = (text) => String(text).replace(/\r\n/g, "\n").split("\n").filter(Boolean);

/** The one lock every ledger writer holds: the migration and each row append. */
const LOCK_OPTS = { exclusive: true, waitMs: 10_000 };
const lockedLedger = (root, fn) => withLock(path.join(root, RELEASE_LEDGER), fn, LOCK_OPTS).value;

/** Append one row to the release ledger under the shared lock (publish-ledger's only write path). */
export function appendLedgerRow(root, row) {
  const p = path.join(root, RELEASE_LEDGER);
  nodeFs.mkdirSync(path.dirname(p), { recursive: true });
  lockedLedger(root, () => nodeFs.appendFileSync(p, `${JSON.stringify(row)}\n`));
  return row;
}

const countFiles = (fs, p) =>
  fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).reduce((n, name) => n + countFiles(fs, path.join(p, name)), 0)
    : 1;

/** Move the legacy ledger + snapshots under var/release. → { moved, files, merged, kept }. Throws only on fs errors. */
export function migrateLegacyLedger(root, fs = nodeFs) {
  if (!legacyLedgerPresent(root, fs)) return { moved: [], files: 0, merged: false, kept: [] };
  fs.mkdirSync(path.join(root, RELEASE_DIR), { recursive: true });
  // Under the lock both files are (re)read, so a row appended or a migration finished by another
  // process since our existence check is seen, never overwritten.
  return lockedLedger(root, () => migrateLocked(root, fs));
}

function migrateLocked(root, fs) {
  const report = { moved: [], files: 0, merged: false, kept: [] };
  const oldLedger = path.join(root, LEGACY_LEDGER);
  const newLedger = path.join(root, RELEASE_LEDGER);
  if (fs.existsSync(oldLedger)) {
    if (!fs.existsSync(newLedger)) fs.renameSync(oldLedger, newLedger);
    else {
      const legacy = lines(fs.readFileSync(oldLedger, "utf8"));
      const seen = new Set(legacy);
      const extra = lines(fs.readFileSync(newLedger, "utf8")).filter((l) => !seen.has(l));
      const tmp = `${newLedger}.migrate-${process.pid}.tmp`;
      fs.writeFileSync(tmp, [...legacy, ...extra].map((l) => `${l}\n`).join(""));
      fs.renameSync(tmp, newLedger); // the legacy file goes only after the replace succeeded
      fs.rmSync(oldLedger);
      report.merged = true;
    }
    report.files++;
    report.moved.push(LEGACY_LEDGER);
  }
  const oldSnaps = path.join(root, LEGACY_SNAPSHOTS);
  if (fs.existsSync(oldSnaps)) {
    const newSnaps = path.join(root, RELEASE_SNAPSHOTS);
    fs.mkdirSync(newSnaps, { recursive: true });
    for (const id of fs.readdirSync(oldSnaps)) {
      const to = path.join(newSnaps, id);
      if (fs.existsSync(to)) report.kept.push(`${LEGACY_SNAPSHOTS}/${id}`);
      else {
        fs.renameSync(path.join(oldSnaps, id), to);
        report.files += countFiles(fs, to);
        report.moved.push(`${LEGACY_SNAPSHOTS}/${id}`);
      }
    }
    if (fs.readdirSync(oldSnaps).length === 0) fs.rmdirSync(oldSnaps);
  }
  return report;
}

/** True when a legacy ledger or snapshot dir is still in the old home. */
export const legacyLedgerPresent = (root, fs = nodeFs) =>
  fs.existsSync(path.join(root, LEGACY_LEDGER)) || fs.existsSync(path.join(root, LEGACY_SNAPSHOTS));
