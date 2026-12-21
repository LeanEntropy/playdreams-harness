import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { safeSlug } from "./companion-page.mjs";
import { COMPANION_DIR } from "./paths.mjs";

// Archive state for the Companion. A single committed registry keyed by ENTRY ID
// (page slug, `round-<n>`, `session-<safeSlug>`) records which entries are archived
// and when. Chosen over a per-source `archived:true` flag because decision rounds
// share one decisions.events log and can't carry a per-file flag. The registry
// represents all three entry kinds without mutating any source.
//
// Archived entries leave the active inbox/feed/Recent and move to their author's
// "Archived" sidebar sub-folder. Delete is a SEPARATE, harder step: it only
// applies to an already-archived entry (a two-step safety gate), and it removes
// the underlying source(s) + generated html for real.

const ARCHIVE_FILE = "archive.json";
const DECISIONS_FILE = "decisions.events";

export function archivePath(dir = COMPANION_DIR) {
  return join(dir, ARCHIVE_FILE);
}

// Read the registry. Missing / malformed -> {} (archive state is non-critical).
export function readArchive(dir = COMPANION_DIR) {
  const p = archivePath(dir);
  if (!existsSync(p)) return {};
  try {
    const o = JSON.parse(readFileSync(p, "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

function writeArchive(dir, map) {
  const p = archivePath(dir);
  mkdirSync(dirname(p), { recursive: true });
  // tmp + atomic rename (as companion-registry.writeRegistry does) so a crash mid-write
  // can never leave a truncated archive index.
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n");
  renameSync(tmp, p);
}

export function isArchived(dir, id) {
  return Object.hasOwn(readArchive(dir), id);
}

// Mark an entry archived, stamping the time. Idempotent: re-archiving keeps the
// original timestamp. `now` is injectable for deterministic tests.
export function archive(dir, id, now = () => new Date().toISOString()) {
  const map = readArchive(dir);
  if (!map[id]) map[id] = now();
  writeArchive(dir, map);
  return map;
}

export function unarchive(dir, id) {
  const map = readArchive(dir);
  delete map[id];
  writeArchive(dir, map);
  return map;
}

function rm(p) {
  try {
    rmSync(p, { force: true });
  } catch {
    /* best effort */
  }
}

function deletePage(dir, slug) {
  rm(join(dir, "pages", `${slug}.page.json`));
  rm(join(dir, `${slug}.html`));
}

// The session entry id is `session-<safeSlug(s.id)>`, but safeSlug is lossy, so we
// can't reverse it to a filename. Scan sessions/ for the file whose computed id matches.
function deleteSession(dir, id) {
  const sdir = join(dir, "sessions");
  if (existsSync(sdir)) {
    for (const f of readdirSync(sdir)) {
      if (!f.endsWith(".session.json")) continue;
      let s;
      try {
        s = JSON.parse(readFileSync(join(sdir, f), "utf8"));
      } catch {
        continue;
      }
      if (`session-${safeSlug(s.id)}` === id) {
        rm(join(sdir, f));
        break;
      }
    }
  }
  rm(join(dir, `${id}.html`));
}

// Rounds share decisions.events; deleting one rewrites the log without that round's
// events (the only destructive rewrite in this module — gated behind archive-first).
function deleteRound(dir, id) {
  const n = id.slice("round-".length);
  const ev = join(dir, DECISIONS_FILE);
  if (existsSync(ev)) {
    const kept = readFileSync(ev, "utf8")
      .split("\n")
      .filter(Boolean)
      .filter((l) => {
        try {
          return String(JSON.parse(l).round) !== n;
        } catch {
          return true;
        }
      });
    // tmp + atomic rename so this destructive log rewrite is crash-safe.
    const tmp = `${ev}.tmp`;
    writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "");
    renameSync(tmp, ev);
  }
  rm(join(dir, `${id}.html`));
}

// Hard-delete an archived entry's source(s) + generated html, then drop it from the
// registry. Refuses (throws) unless the entry is currently archived. `kind` is
// supplied by the caller (the client knows each entry's kind) so we never infer it
// from the id string.
export function deleteEntry(dir, id, kind) {
  if (!isArchived(dir, id)) throw new Error(`refusing to delete a non-archived entry: ${id}`);
  if (kind === "page") deletePage(dir, id);
  else if (kind === "session") deleteSession(dir, id);
  else if (kind === "round") deleteRound(dir, id);
  else throw new Error(`unknown entry kind: ${kind}`);
  unarchive(dir, id);
}
