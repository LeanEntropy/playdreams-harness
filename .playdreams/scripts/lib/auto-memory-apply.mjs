// #12b: the minimal, opt-in compaction of a Claude Code auto-memory index. Two operations only —
// remove byte-exact duplicate lines (keep the first) and move operator-selected whole lines to
// archive.md — and only on a CONFIRMED directory whose every index byte parses. Transaction: the
// audit's base digest must match; files are backed up and the backup verified; the result is
// staged; a journal names each target's old and new hash; sources are re-hashed; then renames run
// archive first, index last. A journal left by a crash is reported with the backup to restore
// from — nothing is re-applied blindly. Guarantee, as proved: no source bytes are discarded (every
// removed or moved line is in archive.md or the backup). Meaning and discoverability are not claimed.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { INDEX_NAME } from "./auto-memory.mjs";
import { ARCHIVE_NAME, detectEol, POINTER_LINE, renderArchive } from "./auto-memory-archive.mjs";
import { buildAudit, sha } from "./auto-memory-audit.mjs";
import {
  BACKUP_DIR_NAME,
  backupRoot,
  KEEP_BACKUPS,
  listBackups,
  MANIFEST,
  verifyBackup,
  writeBackup,
} from "./auto-memory-backup.mjs";
import { insideDir } from "./auto-memory-index.mjs";
import { CONFIRMED_ENV, STATES } from "./auto-memory-resolve.mjs";

export const JOURNAL = ".harness-apply-journal.json";
export const STAGING = ".harness-staging";
export const OPERATIONAL_RULE =
  "[auto-memory] Run this with no active Claude Code session on this store: Claude writes these files at any time and there is no lock to share, so the hash checks narrow the race but cannot close it.";

function isLink(p, fsLike) {
  try {
    return fsLike.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function lstatOrNull(p, fsLike) {
  try {
    return fsLike.lstatSync(p);
  } catch {
    return null;
  }
}

/**
 * The operational paths apply writes (journal, staging, default backup root) must not be links —
 * a pre-planted junction would redirect a write or a cleanup outside the confirmed directory — and
 * staging must not already exist (it is created exclusively, fresh for every run).
 */
function operationalProblem(dir, fsLike) {
  for (const rel of [JOURNAL, STAGING, BACKUP_DIR_NAME])
    if (lstatOrNull(nodePath.join(dir, rel), fsLike)?.isSymbolicLink())
      return `${rel} is a symlink or junction`;
  if (lstatOrNull(nodePath.join(dir, JOURNAL), fsLike)) return journalRefusal(dir, fsLike);
  if (lstatOrNull(nodePath.join(dir, STAGING), fsLike))
    return `${STAGING} already exists (left by an earlier run) — check it and remove it`;
  return null;
}

export function preconditions({ state, dir, audit, base, fsLike = nodeFs }) {
  if (state !== STATES.confirmed)
    return `the directory is "${state}" — only a confirmed directory (${CONFIRMED_ENV}) authorises a write`;
  if (!audit.ok) return audit.reason;
  if (isLink(dir, fsLike)) return "the memory directory is a symlink or junction";
  let real;
  try {
    real = fsLike.realpathSync(dir);
  } catch {
    return "the memory directory cannot be resolved";
  }
  for (const rel of new Set([INDEX_NAME, ARCHIVE_NAME, ...audit.plan.move.map((m) => m.target)])) {
    const p = nodePath.join(dir, rel);
    try {
      fsLike.lstatSync(p);
    } catch {
      continue; // an absent archive.md or topic file is not a link
    }
    if (isLink(p, fsLike)) return `${rel} is a symlink or junction`;
    let rp;
    try {
      rp = fsLike.realpathSync(p);
    } catch {
      return `${rel} cannot be resolved`;
    }
    if (!insideDir(rp, real)) return `${rel} resolves outside the memory directory`;
  }
  if (audit.checks.coverage < 1)
    return `parse coverage is ${(audit.checks.coverage * 100).toFixed(1)}% — every index byte must be understood`;
  if (audit.plan.refused.length) return audit.plan.refused.join("; ");
  if (audit.base !== base)
    return "the files changed since the audit (base mismatch) — re-run --audit";
  return null;
}

export function computeResult(audit) {
  const indexText = audit.indexBuf.toString("utf8");
  const eol = detectEol(indexText);
  const drop = new Set([...audit.plan.removeDuplicates, ...audit.plan.move.map((m) => m.n)]);
  let index = audit.rows
    .filter((r) => !drop.has(r.n))
    .map((r) => r.full)
    .join("");
  if (drop.has(1) && audit.rows[0]?.full.startsWith("\uFEFF")) index = `\uFEFF${index}`;
  if (audit.plan.addPointer) {
    if (index !== "" && !index.endsWith("\n")) index += eol;
    index += `${POINTER_LINE}${eol}`;
  }
  const archiveText = audit.archiveBuf ? audit.archiveBuf.toString("utf8") : null;
  const have = new Set(audit.archived.entries.map((e) => e.key));
  const added = audit.plan.move
    .filter((m) => !have.has(m.key))
    .map(({ key, body }) => ({ key, body }));
  if (!added.length) return { index, archive: archiveText };
  const archive = renderArchive(
    { ...audit.archived, entries: [...audit.archived.entries, ...added] },
    archiveText === null ? eol : detectEol(archiveText),
    { fresh: archiveText === null },
  );
  return { index, archive };
}

export function budgetReport(audit, limits) {
  const { bytes, lines } = audit.metrics;
  const ok = bytes < limits.maxBytes * limits.warnAt && lines < limits.maxLines * limits.warnAt;
  const head = `[auto-memory] index now ${bytes} bytes, ${lines} lines`;
  if (ok) return [`${head} — below warnAt (${Math.round(limits.warnAt * 100)}%)`];
  return [
    `${head} — the chosen moves do not reach warnAt; largest remaining lines:`,
    ...audit.largest.slice(0, 5).map((r) => `  L${r.n} ${r.bytes}B ${r.target ?? r.kind}`),
  ];
}

function journalRefusal(dir, fsLike) {
  let j = {};
  try {
    j = JSON.parse(fsLike.readFileSync(nodePath.join(dir, JOURNAL), "utf8"));
  } catch {
    j = {};
  }
  return `an interrupted apply left ${JOURNAL}: restore the files listed in ${j.backup ?? "the newest backup"}/${MANIFEST}, then delete ${JOURNAL} and ${STAGING}. Nothing is re-applied automatically.`;
}

export function applyCompaction({
  state,
  dir,
  base,
  archive = [],
  limits,
  backupDir,
  fsLike = nodeFs,
  now = () => new Date(),
  log = () => {},
}) {
  const opWhy = operationalProblem(dir, fsLike);
  if (opWhy) return { status: "refused", reason: opWhy };
  const audit = buildAudit({ dir, limits, archive, fsLike });
  const why = preconditions({ state, dir, audit, base, fsLike });
  if (why) return { status: "refused", reason: why };

  const next = computeResult(audit);
  const writes = [];
  const oldArchive = audit.archiveBuf ? audit.archiveBuf.toString("utf8") : null;
  if (next.archive !== null && next.archive !== oldArchive)
    writes.push({ rel: ARCHIVE_NAME, old: audit.archiveBuf, text: next.archive });
  if (next.index !== audit.indexBuf.toString("utf8"))
    writes.push({ rel: INDEX_NAME, old: audit.indexBuf, text: next.index }); // index LAST
  if (!writes.length) return { status: "noop", audit };

  log(OPERATIONAL_RULE);
  const files = [INDEX_NAME, ARCHIVE_NAME];
  let bRoot;
  let backup;
  try {
    bRoot = backupRoot(dir, backupDir);
    backup = writeBackup({ dir, root: bRoot, base, files, fsLike, now });
  } catch (err) {
    return { status: "refused", reason: `backup failed: ${err.message}; nothing was changed` };
  }
  if (!verifyBackup(backup.path, { base, files }, fsLike))
    return { status: "refused", reason: "the backup did not verify; nothing was changed" };

  const stage = nodePath.join(dir, STAGING, base);
  fsLike.mkdirSync(nodePath.join(dir, STAGING)); // exclusive: never an existing or linked dir
  fsLike.mkdirSync(stage);
  const journal = { base, backup: backup.path, targets: [] };
  for (const w of writes) {
    const buf = Buffer.from(w.text, "utf8");
    fsLike.writeFileSync(nodePath.join(stage, w.rel), buf, { flag: "wx" });
    journal.targets.push({
      path: w.rel,
      oldSha256: w.old ? sha(w.old) : null,
      newSha256: sha(buf),
    });
  }
  fsLike.writeFileSync(nodePath.join(dir, JOURNAL), `${JSON.stringify(journal, null, 2)}\n`, {
    flag: "wx", // exclusive: never through a planted link
  });
  const cleanup = () => {
    fsLike.rmSync(nodePath.join(dir, JOURNAL), { force: true });
    fsLike.rmSync(nodePath.join(dir, STAGING), { recursive: true, force: true });
  };
  const again = buildAudit({ dir, limits, archive, fsLike });
  if (!again.ok || again.base !== base) {
    cleanup();
    return {
      status: "refused",
      reason: "a file changed during apply — nothing was renamed; re-run --audit",
    };
  }
  try {
    for (const w of writes)
      fsLike.renameSync(nodePath.join(stage, w.rel), nodePath.join(dir, w.rel));
  } catch (err) {
    return {
      status: "interrupted",
      reason: `${err.message} — ${journalRefusal(dir, fsLike)}`,
      backup: backup.path,
    };
  }
  cleanup();
  const after = buildAudit({ dir, limits, archive: [], fsLike });
  const budget = budgetReport(after, limits);
  const extra = listBackups(bRoot, fsLike).length - KEEP_BACKUPS;
  if (extra > 0)
    budget.push(
      `[auto-memory] ${extra} backup(s) beyond the newest ${KEEP_BACKUPS} — remove with --prune-backups`,
    );
  return { status: "applied", backup: backup.path, created: backup.created, audit: after, budget };
}
