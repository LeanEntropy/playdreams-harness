// art-registry-gate — the SessionStart line for FAILED provenance writes (session-dispatch.mjs adds
// it to the banner). Never a block, never a Stop line, never a scan: finding new art is the readers'
// job (scripts/art-registry-refresh.mjs), and art with unknown origin is reviewed in the Gallery's
// origin filter, not in chat.
//
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (same class as art-record-guard.mjs). It surfaces
// provenance writes that failed; it proves nothing about origin.
//
// Both failure journals are read from the byte cursors kept in scan-cache.json
// (`failuresCursor: { primary, fallback }`, preserved by the scan), so each failure is reported
// once. When the cache is unwritable the cursors live in this process's memory instead. Two small
// file reads; never spawns.
import * as nodeFs from "node:fs";
import { registryPaths } from "../scripts/art-registry.mjs";
import { writeCacheBody } from "../scripts/art-registry-scan-cache.mjs";

export const MAX_NAMES = 5;
const memoryCursors = new Map(); // repoRoot -> { primary, fallback } when scan-cache is unwritable

export function capList(names, max = MAX_NAMES) {
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown} +${names.length - max} more` : shown;
}

function readCursors(paths, root, fsLike) {
  try {
    const c = JSON.parse(fsLike.readFileSync(paths.scanCache, "utf8"))?.failuresCursor;
    if (c)
      return { primary: c.primary ?? 0, fallback: c.fallback ?? 0, ...memoryCursors.get(root) };
  } catch {}
  return { primary: 0, fallback: 0, ...memoryCursors.get(root) };
}

function writeCursors(paths, root, cursors, fsLike) {
  memoryCursors.set(root, cursors);
  try {
    const cache = JSON.parse(fsLike.readFileSync(paths.scanCache, "utf8"));
    cache.failuresCursor = cursors;
    // persisted: the cache is the truth again
    if (writeCacheBody(paths.scanCache, JSON.stringify(cache), fsLike)) memoryCursors.delete(root);
  } catch {
    /* unwritable or absent: the in-memory cursor stands for this process */
  }
}

/** Complete lines appended after byte `from`. A journal that shrank is re-read from the start. */
function readSince(file, from, fsLike) {
  let buf;
  try {
    buf = fsLike.readFileSync(file);
  } catch {
    return { lines: [], end: from };
  }
  const start = from > buf.length ? 0 : from;
  const lastNl = buf.lastIndexOf(0x0a);
  if (lastNl < start) return { lines: [], end: start };
  const lines = [];
  for (const raw of buf
    .subarray(start, lastNl + 1)
    .toString("utf8")
    .split("\n")) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw));
    } catch {
      lines.push({ code: "UNPARSEABLE", files: [] });
    }
  }
  return { lines, end: lastNl + 1 };
}

const failureText = (f) => {
  const files = Array.isArray(f?.files) ? f.files.filter((x) => typeof x === "string") : [];
  return `${String(f?.code ?? "UNKNOWN").slice(0, 40)}${files.length ? ` (${capList(files, 2)})` : ""}`;
};

/** → one "[art] N provenance write(s) failed: …" line, or "" when nothing new failed. Never throws. */
export function failureNotice({ cwd = process.cwd(), fsLike = nodeFs } = {}) {
  try {
    const paths = registryPaths(cwd);
    const cur = readCursors(paths, cwd, fsLike);
    const primary = readSince(paths.failures, cur.primary, fsLike);
    const fallback = readSince(paths.fallbackFailures, cur.fallback, fsLike);
    const failures = [...primary.lines, ...fallback.lines];
    if (primary.end !== cur.primary || fallback.end !== cur.fallback)
      writeCursors(paths, cwd, { primary: primary.end, fallback: fallback.end }, fsLike);
    return failures.length
      ? `[art] ${failures.length} provenance write(s) failed: ${capList(failures.map(failureText))}.`
      : "";
  } catch {
    return "";
  }
}
