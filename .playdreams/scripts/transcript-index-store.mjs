// THE INDEX STORE: path identity, the source-file fingerprint, and the on-disk index — where
// it lives, how it is committed, and how a reader tells a committed index from the wreckage of a
// build that never finished. Split out of transcript-index.mjs (300-line ceiling), which
// re-exports these so existing importers keep working.
//
// THE COMMIT RULE. Each build writes a NEW, uniquely-named rows file and renames the MANIFEST
// last. The manifest is therefore the commit point: it names its rows file and carries that
// file's fingerprint, a reader ignores any rows file the manifest does not vouch for, and a
// crash between the two renames leaves the previous manifest pointing at the previous rows file
// — the previous index stays fully readable rather than becoming half of two builds.
import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { TRANSCRIPT_INDEX_DIR } from "./paths.mjs";

export const ROWS_FILE = "rows.jsonl";
export const MANIFEST_FILE = "manifest.json";
export const ROWS_PREFIX = "rows-";
export const INDEX_VERSION = 2;
/** How much of each end of a source file the content fingerprint reads. */
export const FINGERPRINT_EDGE_BYTES = 4096;

/**
 * A cheap content fingerprint: sha1 of the first and last 4 KB plus the size. Reuse used to be
 * keyed on `mtimeMs + size` alone, so a transcript REPLACED with same-size content — or restored
 * with its mtime preserved, or written twice inside one coarse mtime tick — kept serving its old
 * rows forever. Two `readSync`s, never the whole file: these transcripts reach tens of megabytes
 * and the point of the incremental path is not to read them.
 */
export function fileFingerprint(path, size, { edge = FINGERPRINT_EDGE_BYTES } = {}) {
  let fd;
  try {
    fd = openSync(path, "r");
    const h = createHash("sha1").update(String(size));
    const buf = Buffer.allocUnsafe(edge);
    const head = readSync(fd, buf, 0, Math.min(edge, size), 0);
    h.update(buf.subarray(0, head));
    if (size > edge) {
      const tail = readSync(fd, buf, 0, Math.min(edge, size), Math.max(0, size - edge));
      h.update(buf.subarray(0, tail));
    }
    return h.digest("hex");
  } catch {
    // Unreadable: return a value that can never equal a recorded one, so the file is re-read
    // rather than silently reused.
    return `unreadable-${Math.random().toString(36).slice(2)}`;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The rows file's own fingerprint — what the manifest records to vouch for it. */
export const rowsFingerprint = (text) => createHash("sha1").update(text).digest("hex");

/** `C:\A\B` and `c:/a/b/` compare equal: one separator, one drive-letter case, no trailing slash. */
export function normPath(p) {
  const s = String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/\/+$/, "");
  return /^[a-zA-Z]:/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

/**
 * Path IDENTITY for containment checks. Case-INSENSITIVE only where the filesystem is:
 * `/home/Game` and `/home/game` are two different projects on Linux, and folding them together
 * made one project's transcripts eligible for the other's index. Windows and macOS fold; every
 * other platform compares exactly. The platform is a parameter so both branches are testable on
 * one machine.
 */
export function caseFold(p, platform = process.platform) {
  const n = normPath(p);
  return platform === "win32" || platform === "darwin" ? n.toLowerCase() : n;
}

export function indexPaths(root = process.cwd()) {
  const dir = join(root, TRANSCRIPT_INDEX_DIR);
  return { dir, rows: join(dir, ROWS_FILE), manifest: join(dir, MANIFEST_FILE) };
}

/**
 * The rows file the CURRENT manifest commits to, or null when there is no readable, matching
 * pair. Each build writes a NEW uniquely-named rows file and renames the manifest last, so the
 * manifest is the commit point: a crash between the two renames leaves the previous manifest
 * pointing at the previous rows file, and the previous index stays fully readable.
 */
export function resolveRows(root = process.cwd(), manifest = null) {
  const p = indexPaths(root);
  let m = manifest;
  if (!m) {
    if (!existsSync(p.manifest)) return null;
    try {
      m = JSON.parse(readFileSync(p.manifest, "utf8"));
    } catch {
      return null;
    }
  }
  const rows = m?.rows;
  const file = join(p.dir, rows?.file ?? ROWS_FILE);
  if (!existsSync(file)) return null;
  // The fingerprint is what makes "the manifest committed this file" checkable: rows written by
  // a build that never committed are ignored rather than half-read.
  if (rows?.sha1) {
    const body = readFileSync(file, "utf8");
    if (body.length !== rows.bytes || rowsFingerprint(body) !== rows.sha1) return null;
  }
  return file;
}

/** Load the previous build: the manifest plus its rows, grouped by the file that produced them. */
export async function loadIndex(root = process.cwd()) {
  const p = indexPaths(root);
  const empty = { manifest: null, rowsByPath: new Map() };
  if (!existsSync(p.manifest)) return empty;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(p.manifest, "utf8"));
  } catch {
    return empty;
  }
  const rowsFile = resolveRows(root, manifest);
  if (!rowsFile) return empty;
  const rowsByPath = new Map();
  const stream = createReadStream(rowsFile, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!rowsByPath.has(row.p)) rowsByPath.set(row.p, []);
      rowsByPath.get(row.p).push(row);
    } catch {
      /* a torn index line is simply rebuilt from source */
    }
  }
  return { manifest, rowsByPath };
}

// A UNIQUE temp per writer: two concurrent builds sharing one `<path>.tmp` were writing over
// each other's half-written file and then renaming whatever was there.
export function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

/** Superseded rows files, and any temp left by a crashed writer. Only ever AFTER the commit. */
export function pruneRows(dir, keep) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const stale =
      (n.startsWith(ROWS_PREFIX) && n !== keep) || n === ROWS_FILE || n.includes(".tmp-");
    if (!stale) continue;
    try {
      rmSync(join(dir, n), { force: true });
    } catch {
      /* a rows file another process is reading is removed by the next build */
    }
  }
}
