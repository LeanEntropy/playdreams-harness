// #12a: the read-only audit of a Claude Code auto-memory index. It classifies every line, measures
// parse coverage, and computes the exact plan a #12b apply would perform: remove byte-exact
// duplicate lines (keep the first) and move the operator-selected lines (--archive <target.md,…>)
// to archive.md. The `base` digest covers every file the plan reads or writes AND the plan itself,
// so an apply against anything that moved since the audit is refused. Writes nothing.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { INDEX_NAME, measureIndex } from "./auto-memory.mjs";
import { ARCHIVE_NAME, lineKey, POINTER_LINE, parseArchive } from "./auto-memory-archive.mjs";
import { classifyLines, indexChecks, parseEntry } from "./auto-memory-index.mjs";

export const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function readOrNull(p, fsLike) {
  try {
    return fsLike.readFileSync(p);
  } catch {
    return null;
  }
}

export function planMoves(rows, archiveTargets, archived) {
  const plan = {
    removeDuplicates: [],
    move: [],
    addPointer: false,
    alreadyArchived: [],
    refused: [],
  };
  const want = new Set(archiveTargets);
  if (want.has(ARCHIVE_NAME))
    plan.refused.push(`${ARCHIVE_NAME} is the pointer to the archive and cannot be archived`);
  const entries = archived.ok ? archived.entries : [];
  const archivedTargets = new Set(entries.map((e) => parseEntry(e.body)?.target).filter(Boolean));
  const seen = new Set();
  const found = new Set();
  for (const r of rows) {
    if (r.kind !== "parsed") continue;
    if (seen.has(r.body)) {
      plan.removeDuplicates.push(r.n);
      continue;
    }
    seen.add(r.body);
    if (want.has(r.target) && r.target !== ARCHIVE_NAME) {
      plan.move.push({ n: r.n, target: r.target, key: lineKey(r.body), body: r.body });
      found.add(r.target);
    }
  }
  for (const t of want) {
    if (found.has(t) || t === ARCHIVE_NAME) continue;
    if (archivedTargets.has(t)) plan.alreadyArchived.push(t);
    else plan.refused.push(`${t} is not the target of any index line`);
  }
  plan.addPointer = plan.move.length > 0 && !rows.some((r) => r.body === POINTER_LINE);
  if (!archived.ok) plan.refused.push(`${ARCHIVE_NAME}: ${archived.reason}`);
  return plan;
}

export function buildAudit({ dir, limits, archive = [], fsLike = nodeFs }) {
  const indexBuf = readOrNull(nodePath.join(dir, INDEX_NAME), fsLike);
  if (!indexBuf) return { ok: false, reason: `no ${INDEX_NAME} in the resolved directory` };
  const archiveBuf = readOrNull(nodePath.join(dir, ARCHIVE_NAME), fsLike);
  const archived = parseArchive(archiveBuf ? archiveBuf.toString("utf8") : "");
  const rows = classifyLines(indexBuf);
  const checks = indexChecks(rows, dir, { fsLike, maxLineBytes: limits.maxLineBytes });
  const plan = planMoves(rows, archive, archived);
  const topics = [...new Set(plan.move.map((m) => m.target))].sort();
  const readSet = [
    { rel: INDEX_NAME, sha256: sha(indexBuf) },
    { rel: ARCHIVE_NAME, sha256: archiveBuf ? sha(archiveBuf) : null },
    ...topics.map((rel) => {
      const b = readOrNull(nodePath.join(dir, rel), fsLike);
      return { rel, sha256: b ? sha(b) : null };
    }),
  ];
  const digestOf = {
    readSet,
    dup: plan.removeDuplicates,
    move: plan.move.map((m) => m.key),
    pointer: plan.addPointer,
  };
  const base = sha(Buffer.from(JSON.stringify(digestOf))).slice(0, 16);
  const largest = rows
    .filter((r) => r.kind !== "blank")
    .sort((a, b) => b.bytes - a.bytes || a.n - b.n)
    .slice(0, 10);
  return {
    ok: true,
    metrics: measureIndex(indexBuf),
    rows,
    checks,
    largest,
    archived,
    plan,
    readSet,
    base,
    indexBuf,
    archiveBuf,
  };
}
