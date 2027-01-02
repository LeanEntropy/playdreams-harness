import "./lib/script-run.mjs";
// gdk-cache — the local copy of the pd-gdk catalogue (genre ids, names, tags) that offline readers
// (economy-kb, skill-gap-catalogue) use.
//
//   node .playdreams/scripts/gdk-cache.mjs refresh|status|discovery [--since <iso>] [--json] [--root <dir>]
//
//   refresh    GET /v1/catalogue with the PD key and write .playdreams/.cache/pd-gdk/catalogue.json.
//              Exit 1 on a refusal or no answer (the stderr lines name the reason and the fix).
//   status     The cached version and its age; no request is made.
//   discovery  "discovery used pd-game-design-knowledge <version>" when an ok call to that server
//              (or any of its old names) is in the telemetry log since --since (default 14 days
//              ago), else "discovery ran WITHOUT pd-game-design-knowledge".
// The key is sent only to the pd-gdk origin from playdreams-mcp/hosted-upstreams.json, and only when
// that is a canonical PlayDreams origin (no env override; tests inject fetchFn); no output carries it.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pdGdkOrigin } from "./gdk-screen.mjs";
import { GDK_NEW } from "./lib/mcp-renamed.mjs";
import { tmpPathFor } from "./lib/pd-key-file.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { resolvePdKey } from "./lib/pd-key-resolve.mjs";
import { assertPdOrigin } from "./lib/pd-origins.mjs";
import { canonicalServer } from "./mcp-classes.mjs";
import { TELEMETRY_LOG } from "./paths.mjs";
import { readEvents } from "./telemetry.mjs";
import { EXIT } from "./verdict.mjs";

export const CATALOGUE_REL = ".playdreams/.cache/pd-gdk/catalogue.json";
export const MAX_AGE_MS = 86400000;
export const HEALTH_TIMEOUT_MS = 3000;
const CATALOGUE_TIMEOUT_MS = 15000;
const DISCOVERY_WINDOW_MS = 14 * MAX_AGE_MS;
const AUTH_REASONS = new Set(["missing", "unknown", "rotated", "revoked", "suspended"]);
const UNREACHABLE_FIX =
  "pd-gdk did not answer. Retry later: node .playdreams/scripts/gdk-cache.mjs refresh";

const isCatalogue = (d) =>
  d !== null &&
  typeof d === "object" &&
  typeof d.contentVersion === "string" &&
  Array.isArray(d.genres) &&
  Array.isArray(d.ids);

/** The cached catalogue, or null when absent, unreadable or the wrong shape. */
export function readCatalogue(root) {
  try {
    const d = JSON.parse(readFileSync(join(root, CATALOGUE_REL), "utf8"));
    return isCatalogue(d) && typeof d.fetchedAt === "string" ? d : null;
  } catch {
    return null;
  }
}

function writeCatalogue(root, data) {
  const out = join(root, CATALOGUE_REL);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = tmpPathFor(out);
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, out);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** fetchFn with a hard deadline: a fetch that ignores the abort signal still loses the race. */
async function timedFetch(fetchFn, url, init, ms) {
  const ctl = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([fetchFn(url, { ...init, signal: ctl.signal }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** GET /v1/catalogue with the resolved PD key; writes the cache atomically on success. */
export async function refreshCatalogue({
  root,
  env = process.env,
  fetchFn = fetch,
  now = Date.now,
  keyFile,
} = {}) {
  const { key } = resolvePdKey({ root, osEnv: env, ...(keyFile ? { keyFile } : {}) });
  if (!key) return { ok: false, reason: "missing" };
  const origin = pdGdkOrigin(root, env);
  if (!origin) return { ok: false, reason: "unreachable" };
  const url = `${origin}/v1/catalogue`;
  assertPdOrigin(url);
  let res;
  let body;
  try {
    res = await timedFetch(
      fetchFn,
      url,
      {
        redirect: "error",
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      },
      CATALOGUE_TIMEOUT_MS,
    );
    body = await res.json().catch(() => null);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (res.status === 401)
    return { ok: false, reason: AUTH_REASONS.has(body?.reason) ? body.reason : "unknown" };
  if (res.status !== 200 || !isCatalogue(body)) return { ok: false, reason: "unreachable" };
  const { contentVersion, genres, ids } = body;
  try {
    writeCatalogue(root, { contentVersion, fetchedAt: new Date(now()).toISOString(), genres, ids });
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  return { ok: true, contentVersion };
}

/** The published contentVersion from the open /health check, or null (offline, 3 s, not ok). */
async function healthVersion(root, env, fetchFn) {
  const origin = pdGdkOrigin(root, env);
  if (!origin) return null;
  try {
    const res = await timedFetch(
      fetchFn,
      `${origin}/health`,
      { redirect: "manual" },
      HEALTH_TIMEOUT_MS,
    );
    if (res.status !== 200) return null;
    const v = (await res.json())?.contentVersion;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/** The lazy refresh: fresh < 24 h; else /health, and a refresh only when the version moved. */
export async function ensureCatalogue({
  root,
  env = process.env,
  fetchFn = fetch,
  now = Date.now,
} = {}) {
  const cur = readCatalogue(root);
  const t = now();
  if (cur && t - Date.parse(cur.fetchedAt) < MAX_AGE_MS) return { state: "fresh", catalogue: cur };
  const fallback = (reason) =>
    cur
      ? { state: "stale", catalogue: cur, reason }
      : { state: "unavailable", catalogue: null, reason };
  const published = await healthVersion(root, env, fetchFn);
  if (published === null) return fallback("unreachable");
  if (cur && published === cur.contentVersion) {
    const bumped = { ...cur, fetchedAt: new Date(t).toISOString() };
    try {
      writeCatalogue(root, bumped);
    } catch {
      return { state: "fresh", catalogue: cur };
    }
    return { state: "fresh", catalogue: bumped };
  }
  const r = await refreshCatalogue({ root, env, fetchFn, now: () => t });
  if (!r.ok) return fallback(r.reason);
  return { state: "refreshed", catalogue: readCatalogue(root) };
}

/** One line: did discovery since `since` use the design-knowledge server (by any of its names)? */
export function discoveryLine({ events = [], catalogue = null, since } = {}) {
  const from = since === undefined ? Number.NEGATIVE_INFINITY : Date.parse(since);
  const used = events.some(
    (e) =>
      e?.kind === "mcp" &&
      e.ok === true &&
      canonicalServer(e.server) === GDK_NEW &&
      !(Date.parse(e.ts) < from),
  );
  if (!used) return `discovery ran WITHOUT ${GDK_NEW}`;
  return `discovery used ${GDK_NEW} ${catalogue?.contentVersion ?? "unknown version"}`;
}

const fixFor = (reason) => (reason === "unreachable" ? UNREACHABLE_FIX : fixLine(reason));

function parseArgs(argv) {
  const out = { cmd: null, since: null, json: false, root: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--since") out.since = argv[++i] ?? null;
    else if (a === "--root") out.root = argv[++i] ?? null;
    else if (!out.cmd) out.cmd = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!["refresh", "status", "discovery"].includes(out.cmd))
    throw new Error("usage: gdk-cache.mjs refresh|status|discovery [--since <iso>] [--json]");
  if (out.since !== null && Number.isNaN(Date.parse(out.since)))
    throw new Error(`--since needs an ISO date, got ${out.since}`);
  return out;
}

/** The CLI core; returns the exit code. */
export async function runCli({
  argv = process.argv.slice(2),
  root,
  env = process.env,
  fetchFn = fetch,
  now = Date.now,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let a;
  try {
    a = parseArgs(argv);
  } catch (e) {
    stderr.write(`[gdk-cache] ${e.message}\n`);
    return EXIT.unverifiable; // bad arguments: nothing was decided
  }
  const dir = resolve(a.root ?? root ?? process.cwd());
  const print = (obj, line) => stdout.write(a.json ? `${JSON.stringify(obj)}\n` : `${line}\n`);
  if (a.cmd === "refresh") {
    const r = await refreshCatalogue({ root: dir, env, fetchFn, now });
    if (!r.ok) {
      if (a.json) stdout.write(`${JSON.stringify({ ...r, fix: fixFor(r.reason) })}\n`);
      stderr.write(`[gdk-cache] ${r.reason}\nFix: ${fixFor(r.reason)}\n`);
      return EXIT.fail;
    }
    print(r, `[gdk-cache] ok: catalogue ${r.contentVersion}`);
    return EXIT.pass;
  }
  const catalogue = readCatalogue(dir);
  if (a.cmd === "status") {
    const ageMs = catalogue ? now() - Date.parse(catalogue.fetchedAt) : null;
    const stale = ageMs !== null && ageMs >= MAX_AGE_MS;
    const info = catalogue
      ? {
          contentVersion: catalogue.contentVersion,
          fetchedAt: catalogue.fetchedAt,
          ids: catalogue.ids.length,
        }
      : null;
    const line = catalogue
      ? `[gdk-cache] catalogue ${info.contentVersion}, fetched ${info.fetchedAt}${stale ? " (stale)" : ""}`
      : "[gdk-cache] no catalogue cached (run: node .playdreams/scripts/gdk-cache.mjs refresh)";
    print({ catalogue: info, stale }, line);
    return EXIT.pass;
  }
  const since = a.since ?? new Date(now() - DISCOVERY_WINDOW_MS).toISOString();
  const line = discoveryLine({ events: readEvents(join(dir, TELEMETRY_LOG)), catalogue, since });
  print({ line, since, used: line.startsWith("discovery used") }, line);
  return EXIT.pass;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  process.exitCode = await runCli({ root });
}
