// update-lock — the ONE project-wide lock for anything that changes the project's tools: the
// mcp-external migration, update-harness.mjs, and (Stage 3) tool-currency apply / recover.
// Atomically linked file. A lock whose holder is dead, or that is older than the stale timeout, is
// broken once. RE-ENTRANT per process: update-harness takes it, and the migration it runs (inside
// the fetched installer) takes it again without deadlocking.
import { randomUUID } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";

export const TOOL_CURRENCY_DIR = ".playdreams/var/tool-currency";
export const UPDATE_LOCK = `${TOOL_CURRENCY_DIR}/update.lock`;
export const LOCK_STALE_MS = 30 * 60 * 1000;

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM"; // exists, owned by someone else
  }
}

function readHolder(fs, p) {
  try {
    const h = JSON.parse(fs.readFileSync(p, "utf8"));
    return Number.isInteger(h?.pid) && h.pid > 0 ? h : null;
  } catch {
    return null;
  }
}

// A later contender must respect a publisher paused even BEFORE linkSync. The
// temp name reserves that window. Never remove another publisher's temp file.
function pendingPublisher(fs, dir, own, now, staleMs) {
  for (const name of fs.readdirSync(dir)) {
    if (!/^update\.lock\.[a-f0-9-]{36}\.tmp$/.test(name)) continue;
    const path = nodePath.join(dir, name);
    if (path === own) continue;
    const stat = fs.statSync(path, { throwIfNoEntry: false });
    if (!stat || now - stat.mtimeMs > staleMs) continue;
    const h = readHolder(fs, path);
    if (!h || alive(h.pid)) return { held: true, path, holder: h ?? {} };
  }
  return null;
}

/**
 * Take the update lock for `holder` (a short label). Returns { release, reentrant, path } or
 * { held: true, path, holder } for a live or incomplete lock. `release` is a no-op on a
 * re-entrant acquire (the outer holder releases).
 */
export function acquireUpdateLock(
  root,
  {
    holder = "unknown",
    now = Date.now(),
    staleMs = LOCK_STALE_MS,
    fs = nodeFs,
    pid = process.pid,
  } = {},
) {
  const p = nodePath.join(root, UPDATE_LOCK);
  const dir = nodePath.dirname(p);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${p}.${randomUUID()}.tmp`;
  // Check before creating our own reservation. Simultaneous arrivals that see
  // no reservation race on the exclusive link, so exactly one can publish.
  const pending = pendingPublisher(fs, dir, tmp, now, staleMs);
  if (pending && !fs.existsSync(p)) return pending;
  const fd = fs.openSync(tmp, "wx");
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid, holder, at: new Date(now).toISOString() }));
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.linkSync(tmp, p);
        return {
          path: p,
          reentrant: false,
          release: () => {
            if (readHolder(fs, p)?.pid === pid) fs.rmSync(p, { force: true });
          },
        };
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
        const stat = fs.statSync(p, { throwIfNoEntry: false });
        if (!stat) continue;
        const h = readHolder(fs, p);
        if (h?.pid === pid) return { path: p, reentrant: true, release: () => {} };
        if (now - stat.mtimeMs <= staleMs && (!h || alive(h.pid)))
          return { held: true, path: p, holder: h ?? {} };
        // Do not unlink a replacement published by a concurrent stale-lock breaker.
        if (attempt || pendingPublisher(fs, dir, tmp, now, staleMs)) break;
        const current = fs.statSync(p, { throwIfNoEntry: false });
        if (!current || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs) continue;
        fs.rmSync(p, { force: true }); // stale or orphaned: break it once
      }
    }
    return { held: true, path: p, holder: readHolder(fs, p) ?? {} };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
