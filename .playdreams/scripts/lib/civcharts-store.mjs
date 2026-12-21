// CivCharts store: the on-disk side of lib/civcharts-client.mjs — a raw-page response cache, the
// 429/503 cooldown and the auth-probe state, all under <root>/.playdreams/var/cache/civcharts/.
// Nothing here touches the disk until a call needs it (lazy), and nothing here ever sees the key:
// pages hold parsed bodies, state files hold timestamps, codes and an env-file fingerprint.
//
// Fail-soft: page caching and cooldown persistence swallow every fs error (a cooldown falls back
// to process memory). Auth state is the exception — `acquireProbe`/`writeAuth` report failure, and
// the client then refuses to send an unverified key (fail safe, never open).
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { projectCacheDir } from "./project-tmp.mjs";

const PAGE_PREFIX = "p-";
const MAX_PAGES = 500;
const PRUNE_TO = 400;
const LOCK_STALE_MS = 20_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

// Process memory, per project root: the cooldown when it cannot be persisted.
const memCooldown = new Map();

/** The TTL rule (chart data updates daily, about 05:45-09:00 UTC) → absolute expiry in ms. */
export function expiryFor(asOf, nowMs) {
  const day = typeof asOf === "string" ? asOf.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return nowMs + 6 * HOUR;
  const now = new Date(nowMs);
  const today = now.toISOString().slice(0, 10);
  if (day >= today)
    return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 5, 45);
  return nowMs + (now.getUTCHours() < 9 ? 30 * MIN : 2 * HOUR);
}

/** The cache key of one request: its path plus its query, sorted. */
export function pageKey(url) {
  const u = new URL(url);
  const q = [...u.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const id = `${u.pathname}?${new URLSearchParams(q).toString()}`;
  return createHash("sha256").update(id).digest("hex");
}

const codeOf = (e) => e?.code ?? "error";

/**
 * createStore({ root, fs, now, cacheDir }) — `cacheDir()` returns the store dir (default
 * projectCacheDir("civcharts", { root })); it runs on first use only.
 */
export function createStore({
  root,
  fs = nodeFs,
  now = () => Date.now(),
  cacheDir = () => projectCacheDir("civcharts", { root }),
} = {}) {
  let dir;
  let off = null;
  const getDir = () => {
    if (dir === undefined) {
      try {
        dir = cacheDir();
      } catch (e) {
        dir = null;
        off = codeOf(e);
      }
    }
    return dir;
  };
  const readJson = (name) => {
    const d = getDir();
    if (!d) return null;
    try {
      return JSON.parse(fs.readFileSync(join(d, name), "utf8"));
    } catch {
      return null;
    }
  };
  // Atomic write; returns null on success, else the error code.
  const writeJson = (name, value) => {
    const d = getDir();
    if (!d) return off ?? "error";
    const tmp = join(d, `${name}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(value));
      fs.renameSync(tmp, join(d, name));
      return null;
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      return codeOf(e);
    }
  };
  const prune = (d) => {
    try {
      const pages = fs
        .readdirSync(d)
        .filter((n) => n.startsWith(PAGE_PREFIX) && n.endsWith(".json"));
      if (pages.length <= MAX_PAGES) return;
      const aged = pages
        .map((n) => ({ n, t: fs.statSync(join(d, n)).mtimeMs }))
        .sort((a, b) => a.t - b.t);
      for (const { n } of aged.slice(0, pages.length - PRUNE_TO))
        fs.rmSync(join(d, n), { force: true });
    } catch {}
  };

  return {
    /** Why the store is unusable (an fs error code), or null. */
    offReason: () => (getDir() ? null : off),
    readPage(url) {
      const e = readJson(`${PAGE_PREFIX}${pageKey(url)}.json`);
      return e && typeof e.expiresAt === "number" && e.expiresAt > now() ? e.body : null;
    },
    /** Cache one raw page; null on success, else the error code (never thrown). */
    writePage(url, body) {
      const t = now();
      const u = new URL(url);
      const code = writeJson(`${PAGE_PREFIX}${pageKey(url)}.json`, {
        path: u.pathname,
        query: u.search,
        fetchedAt: t,
        expiresAt: expiryFor(body?.asOf, t),
        body,
      });
      if (!code) prune(dir);
      return code;
    },
    cooldown() {
      const mem = memCooldown.get(root);
      const file = readJson("cooldown.json");
      const c = [mem, file]
        .filter((x) => x && x.until > now())
        .sort((a, b) => b.until - a.until)[0];
      return c ?? null;
    },
    setCooldown(ms, code) {
      const c = { until: now() + ms, code };
      memCooldown.set(root, c);
      writeJson("cooldown.json", c);
    },
    readAuth: () => readJson("auth.json"),
    /** Persist the auth state; null on success, else the error code. */
    writeAuth: (state, fingerprint, code) =>
      writeJson("auth.json", { state, fingerprint, at: now(), code: code ?? null }),
    /** Take the cross-process probe lock: true taken, false held elsewhere; throws when unwritable. */
    acquireProbe() {
      const d = getDir();
      if (!d) throw Object.assign(new Error("store unavailable"), { code: off ?? "error" });
      const p = join(d, "auth-probe.lock");
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const fd = fs.openSync(p, "wx");
          try {
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: now() }));
          } finally {
            fs.closeSync(fd);
          }
          return true;
        } catch (e) {
          if (e?.code !== "EEXIST") throw e;
          // A lock being written right now has no JSON yet: its mtime is the age then.
          let at = now();
          try {
            const j = JSON.parse(fs.readFileSync(p, "utf8"));
            if (typeof j?.at !== "number") throw new Error("no at");
            at = j.at;
          } catch {
            try {
              at = fs.statSync(p).mtimeMs;
            } catch {}
          }
          if (now() - at < LOCK_STALE_MS) return false;
          try {
            fs.rmSync(p, { force: true });
          } catch {}
        }
      }
      return false;
    },
    releaseProbe() {
      const d = getDir();
      if (!d) return;
      try {
        fs.rmSync(join(d, "auth-probe.lock"), { force: true });
      } catch {}
    },
  };
}
