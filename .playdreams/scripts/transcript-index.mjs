// The transcript INDEX: which of Claude Code's own `*.jsonl` session transcripts belong to THIS
// project, and their conversation rows, redacted, on disk in a form a lexical search can scan.
//
// Claude Code owns the store (`~/.claude/projects/<sanitized cwd>/<sessionId>.jsonl`); this
// module never writes there. It REUSES the step-2 decoder rather than parsing transcripts a
// second way — `transcript-locate.mjs` for "which project directory is ours" and
// `transcript-extract.mjs` (`isConversationEntry` + `extractEntryText`) for "what did this entry
// actually say", so wrapper-stripping and tool-argument compaction are identical to what the
// PreCompact save records.
//
// TWO FAILURE MODES DRIVE THE DESIGN:
//   * indexing ANOTHER project's transcripts. The sanitized directory name is lossy (every
//     non-alphanumeric becomes `-`), so `/x/a-b` and `/x/a/b` collide. The directory match is
//     therefore only a PREFILTER; the authority is the `cwd` recorded inside the events, which
//     must resolve to this project root or one of its worktrees.
//   * serving STALE rows. A transcript can be rewritten in place (same path, fewer bytes), or
//     deleted. Every row is owned by its source file: a file whose mtime/size moved has all of
//     its rows rebuilt, and a file that vanished contributes none.
import { createReadStream, mkdirSync, readdirSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { extractEntryText, isConversationEntry } from "../hooks/transcript-extract.mjs";
import { matchProjectDirs } from "../hooks/transcript-locate.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { redactSecrets } from "./lib/redact-secrets.mjs";
import {
  caseFold,
  fileFingerprint,
  INDEX_VERSION,
  indexPaths,
  loadIndex,
  pruneRows,
  ROWS_PREFIX,
  rowsFingerprint,
  writeAtomic,
} from "./transcript-index-store.mjs";

// The store is a separate module (300-line ceiling) but the same public surface: every name a
// caller or test already imports from here still resolves here.
export * from "./transcript-index-store.mjs";

import { caseFold as lower, normPath } from "./transcript-index-store.mjs";

/** True when `cwd` is inside one of `roots` (or is one). Both sides normalized. */
export function withinRoots(cwd, roots, platform = process.platform) {
  const c = caseFold(cwd, platform);
  if (!c) return false;
  return roots.some((r) => {
    const n = caseFold(r, platform);
    return n && (c === n || c.startsWith(`${n}/`));
  });
}

const defaultGit = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/**
 * Every directory a session of THIS project can have run in: the root, every git worktree, and
 * any `.worktrees/` / `.claude/worktrees/` child (the harness's own warm-worktree layout, which
 * is on disk whether or not `git worktree list` can be reached from here).
 */
export function projectRoots(root, { gitFn = defaultGit, readdirFn = readdirSync } = {}) {
  const out = new Map();
  const add = (p) => {
    if (!p) return;
    const k = lower(p);
    if (k && !out.has(k)) out.set(k, resolve(p));
  };
  add(root);
  try {
    for (const line of gitFn(["worktree", "list", "--porcelain"], root).split("\n"))
      if (line.startsWith("worktree ")) add(line.slice(9).trim());
  } catch {
    // no git, not a repo, or a broken worktree list — the filesystem scan below still runs
  }
  for (const base of [...out.values()]) {
    for (const sub of [join(base, ".worktrees"), join(base, ".claude", "worktrees")]) {
      let entries = [];
      try {
        entries = readdirFn(sub, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory()) add(join(sub, e.name));
    }
  }
  return [...out.values()];
}

/** The `~/.claude/projects` store, resolved through HOME/USERPROFILE so a test can inject one. */
export const projectsStoreDir = () => join(homedir(), ".claude", "projects");

/** `…/<sessionId>.jsonl` -> the session id (the fallback when no event carries one). */
export const sessionIdFromPath = (p) => normPath(p).replace(/^.*\/|\.jsonl$/g, "");

/**
 * Candidate transcript files for `roots` — the DIRECTORY prefilter only. A file listed here is
 * not yet known to be ours; `readTranscriptRows` decides that from the events' own `cwd`.
 */
export async function candidateTranscripts(roots, storeDir = projectsStoreDir()) {
  let entries;
  try {
    entries = await readdir(storeDir);
  } catch {
    return [];
  }
  const dirs = new Set();
  for (const r of roots) for (const d of matchProjectDirs(entries, r)) dirs.add(d);
  const files = [];
  for (const d of dirs) {
    let names;
    try {
      names = await readdir(join(storeDir, d));
    } catch {
      continue;
    }
    for (const n of names) if (n.endsWith(".jsonl")) files.push(join(storeDir, d, n));
  }
  return files.sort();
}

/**
 * Stream ONE transcript into rows. Line-by-line on purpose: these files reach tens of megabytes
 * and reading the store whole would be gigabytes of resident string.
 *
 * Returns `{ cwd, sessionId, rows }`, or `skipped: true` when no row in the file was ever in
 * scope.
 *
 * SCOPE IS PER ROW, not per file. Only the FIRST non-empty `cwd` used to be checked, so a session
 * that started here and `cd`-ed into another project kept indexing that project's conversation
 * into ours. The latest `cwd` seen while streaming is the one in force; a row is kept only while
 * that one is in scope. Rows before any `cwd` is known are held and resolved by the first one.
 */
export async function readTranscriptRows(path, { roots = null, streamFn = createReadStream } = {}) {
  const rows = [];
  let pending = [];
  let cwd = "";
  let inScope = roots ? null : true;
  let everInScope = !roots;
  let sessionId = sessionIdFromPath(path);
  let fromEvent = false;
  let lineNo = 0;
  const rl = createInterface({ input: streamFn(path, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      lineNo++;
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // a partial row (the file is being appended to right now) is not evidence
      }
      if (typeof entry.cwd === "string" && entry.cwd) {
        inScope = roots ? withinRoots(entry.cwd, roots) : true;
        if (inScope) {
          everInScope = true;
          // The manifest records the first IN-SCOPE cwd: it is what the incremental reuse path
          // re-checks, so recording an out-of-scope one would drop a file that is partly ours.
          if (!cwd) cwd = entry.cwd;
          rows.push(...pending);
        }
        pending = [];
      }
      if (!fromEvent && typeof entry.sessionId === "string" && entry.sessionId) {
        sessionId = entry.sessionId;
        fromEvent = true;
      }
      if (!isConversationEntry(entry)) continue;
      // Redaction happens HERE, before anything is held: a secret that never enters a row can
      // never leave through a query, a --json dump or a grep of the index.
      const text = redactSecrets(extractEntryText(entry));
      if (!text.trim()) continue;
      const row = {
        t: typeof entry.timestamp === "string" ? entry.timestamp : "",
        r: entry.type === "user" ? "user" : "assistant",
        x: text,
        l: lineNo,
      };
      if (inScope === null) pending.push(row);
      else if (inScope) rows.push(row);
    }
  } finally {
    rl.close();
  }
  // A transcript with no attributable `cwd` is refused for the same reason findLatestTranscript
  // returns null rather than guessing: a wrong transcript is worse than none.
  if (!everInScope) return { cwd, sessionId, rows: [], skipped: true };
  for (const row of rows) row.s = sessionId;
  return { cwd, sessionId, rows };
}

/**
 * (Re)build the index. INCREMENTAL: a source file whose `mtimeMs` AND `size` both match the
 * manifest is not re-read and its rows are carried over verbatim. Everything else — changed,
 * shrunk in place, new — is re-read from source, and a file that is no longer a candidate
 * contributes nothing, which is how deletion and in-place replacement are one code path.
 */
export async function buildIndex({
  root = process.cwd(),
  storeDir = null,
  gitFn = defaultGit,
  readRows = readTranscriptRows,
} = {}) {
  const started = Date.now();
  const roots = projectRoots(root, { gitFn });
  const files = await candidateTranscripts(roots, storeDir ?? projectsStoreDir());
  const prev = await loadIndex(root);
  const prevFiles = prev.manifest?.files ?? {};

  const manifestFiles = {};
  const out = [];
  const stats = { candidates: files.length, reused: 0, read: 0, bytesRead: 0 };
  let tokenTotal = 0;
  for (const file of files) {
    let st;
    try {
      st = statSync(file);
    } catch {
      continue; // raced away between listing and stat
    }
    const key = normPath(file);
    const old = prevFiles[key];
    let rows;
    let cwd;
    let sessionId;
    const fp = fileFingerprint(file, st.size);
    if (
      old &&
      old.mtimeMs === st.mtimeMs &&
      old.size === st.size &&
      old.fp === fp &&
      prev.rowsByPath.has(key)
    ) {
      if (!withinRoots(old.cwd, roots)) continue;
      rows = prev.rowsByPath.get(key);
      cwd = old.cwd;
      sessionId = old.sessionId;
      stats.reused++;
    } else {
      const r = await readRows(file, { roots });
      stats.read++;
      stats.bytesRead += st.size;
      if (r.skipped) continue;
      rows = r.rows.map((row) => ({ ...row, p: key }));
      cwd = r.cwd;
      sessionId = r.sessionId;
    }
    if (!rows.length) continue;
    manifestFiles[key] = {
      sessionId,
      cwd,
      mtimeMs: st.mtimeMs,
      size: st.size,
      fp,
      rows: rows.length,
    };
    for (const row of rows) {
      out.push(row);
      tokenTotal += Math.max(1, Math.round(row.x.length / 6));
    }
  }

  const p = indexPaths(root);
  mkdirSync(p.dir, { recursive: true });
  // ROWS FIRST, under a name nothing points at yet; the MANIFEST last, and only then is this
  // build the index. A crash in between leaves the previous manifest and its rows file intact.
  const body = out.map((r) => JSON.stringify(r)).join("\n") + (out.length ? "\n" : "");
  const rowsName = `${ROWS_PREFIX}${rowsFingerprint(body).slice(0, 16)}.jsonl`;
  const rowsPath = join(p.dir, rowsName);
  writeAtomic(rowsPath, body);
  const manifest = {
    version: INDEX_VERSION,
    builtAt: new Date().toISOString(),
    roots,
    rowCount: out.length,
    rows: { file: rowsName, bytes: body.length, sha1: rowsFingerprint(body) },
    // BM25 needs an average document length; storing it beats recomputing it over the whole
    // corpus on every query, and a character/6 estimate is within noise of a real token count.
    avgTokens: out.length ? tokenTotal / out.length : 1,
    files: manifestFiles,
  };
  writeAtomic(p.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  pruneRows(p.dir, rowsName);
  stats.indexed = Object.keys(manifestFiles).length;
  stats.rows = out.length;
  stats.indexBytes = statSync(rowsPath).size + statSync(p.manifest).size;
  stats.ms = Date.now() - started;
  return { manifest, stats };
}
