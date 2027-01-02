// ui-digest — the Jen-class file set of a game and its content digest. Shared by jen-verdict.mjs
// (stamps `uiDigest` onto the `art` record), ui-baseline.mjs (the per-feature baseline) and the
// turn-end art gate (hooks/art-verdict-gate.mjs), so all three hash the SAME set the SAME way.
//
// ONE ENUMERATION POLICY (UI_POLICY), whatever the box has. The set is a filesystem walk of
// config.gameDir — git is never consulted, so a repo, a shallow clone, a fresh `git init` and no git
// at all enumerate the SAME tree. Kept: every file ownership.mjs `classifyPath` assigns to "jen"
// (scenes/ui, scripts/ui, themes, *.theme.tres, art/, assets/, art-direction.json). The partition is
// NOT re-implemented here. Git-IGNORED files are deliberately INCLUDED: the engine loads an ignored
// asset exactly like a tracked one. Excluded, always: harness paths (.playdreams/ and the like), engine
// and tool caches (SKIP_DIRS), and import/identity SIDECARS (*.import, *.uid, *.meta) the engine
// rewrites on every reimport — import churn must never read as a UI change.
//
// THE DIGEST. sha256 over the sorted lines `<path>\0<sha256(content)>\n`; root-relative paths with
// forward slashes. Text is CRLF-INSENSITIVE (no NUL byte in the first 8000 bytes => CRLF folded to
// LF), so an autocrlf checkout is not a UI change; binaries hash as raw bytes.
//
// THE HASH CACHE (.playdreams/var/state/ui-hash-cache.json). The Stop hook runs this every done-turn,
// so a file whose size and mtime match its cache entry reuses the cached hash. Racy-git rule: an
// entry is trusted only when the file's mtime is >2s older than the moment the entry was hashed, so a
// same-second edit is always re-hashed. The cache is a SPEED HINT ONLY: a content change that keeps
// both size and an old mtime would fool it, so every decision that can PASS or BIND (the gate's pass
// path, a baseline stamp, a Jen verdict) passes `trustCache:false` and re-hashes every file. Git blob ids are deliberately NOT used for
// clean tracked files: they would make the per-file hash depend on whether git is present (the
// cross-source drift this policy exists to remove), and the cache already removes the re-hash cost.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { classifyPath } from "./ownership.mjs";
import { readJsonSafe, STATE_DIR } from "./paths.mjs";

export const UI_POLICY = "jen-fs-walk-v1";
export const UI_HASH_CACHE = `${STATE_DIR}/ui-hash-cache.json`;
const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  ".import",
  ".playdreams",
  ".claude",
  "node_modules",
  "Library",
  "Temp",
  "Logs",
  "obj",
  "UserSettings",
  ".vs",
]);
const SKIP_FILE = /\.(?:import|uid|meta)$|^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
const RACY_MS = 2000;

const norm = (p) => String(p).replaceAll("\\", "/").replace(/^\.\//, "");
const gdOf = (root, gameDir) => norm(gameDir ?? gameDirRel(readConfig(root)) ?? ".") || ".";

/** The Jen-class files under gameDir, sorted root-relative paths (see UI_POLICY above). */
export function uiFiles(root, { gameDir } = {}) {
  const gd = gdOf(root, gameDir);
  const out = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel === "." ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(r);
      } else if (e.isFile() && !SKIP_FILE.test(e.name)) {
        if (classifyPath(r, gd) === "jen") out.push(r);
      }
    }
  };
  walk(gd);
  return out.sort();
}

function contentHash(abs) {
  let buf;
  try {
    buf = readFileSync(abs);
  } catch {
    return "missing";
  }
  const binary = buf.subarray(0, 8000).includes(0);
  const bytes = binary
    ? buf
    : Buffer.from(buf.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
  return createHash("sha256").update(bytes).digest("hex");
}

function writeCache(root, entries) {
  const target = join(root, UI_HASH_CACHE);
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify({ policy: UI_POLICY, entries })}\n`);
    renameSync(tmp, target); // last writer wins: entries are re-validated by stat on every read
  } catch {
    /* a cache that cannot be written only costs a re-hash next time */
  }
}

/**
 * Snapshot the Jen-class set: { policy, uiDigest, files: {path: sha256}, count, hashed }.
 * `hashed` counts files actually read (cache misses) — the cache's observable effect.
 */
export function uiSnapshot(
  root,
  { gameDir, cache = true, trustCache = true, now = Date.now } = {},
) {
  const paths = uiFiles(root, { gameDir });
  const prev = cache ? readJsonSafe(join(root, UI_HASH_CACHE), null) : null;
  const old = trustCache && prev?.policy === UI_POLICY ? (prev.entries ?? {}) : {};
  const entries = {};
  const files = {};
  let hashed = 0;
  let dirty = Object.keys(old).length !== paths.length;
  for (const rel of paths) {
    const abs = join(root, rel);
    let st = null;
    try {
      st = statSync(abs);
    } catch {}
    const e = old[rel];
    const hit =
      st && e && e.size === st.size && e.mtimeMs === st.mtimeMs && st.mtimeMs < e.at - RACY_MS;
    if (hit) entries[rel] = e;
    else {
      hashed += 1;
      dirty = true;
      entries[rel] = {
        size: st?.size ?? -1,
        mtimeMs: st?.mtimeMs ?? -1,
        at: now(),
        hash: contentHash(abs),
      };
    }
    files[rel] = entries[rel].hash;
  }
  if (cache && dirty) writeCache(root, entries);
  const h = createHash("sha256");
  for (const rel of paths) h.update(`${rel}\0${files[rel]}\n`);
  return { policy: UI_POLICY, uiDigest: h.digest("hex"), files, count: paths.length, hashed };
}

/** { uiDigest, uiFiles: count, policy } — the shape the art record carries. */
export function uiDigest(root, opts = {}) {
  const s = uiSnapshot(root, opts);
  return { uiDigest: s.uiDigest, uiFiles: s.count, policy: s.policy };
}

/** What changed between two {path: hash} maps: { added, removed, changed } (sorted). */
export function diffUiFiles(before = {}, after = {}) {
  const added = Object.keys(after).filter((p) => !(p in before));
  const removed = Object.keys(before).filter((p) => !(p in after));
  const changed = Object.keys(after).filter((p) => p in before && before[p] !== after[p]);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}
