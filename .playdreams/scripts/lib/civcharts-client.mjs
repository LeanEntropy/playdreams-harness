// CivCharts client: optional read-only market data (daily Google Play / App Store charts, games,
// rank history, trends, publishers) from https://civcharts.com/api/v1/, shared by the
// civcharts.mjs CLI and the playdreams MCP `civcharts_get` tool. A resource, never a dependency:
// every failure is a CivchartsError whose message reads `civcharts unavailable: <code>: <why>`.
//
// The key is CIVCHARTS_API_KEY, resolved through lib/env-layers.mjs (project .env beats the
// publisher file beats the OS env). It is sent only to civcharts.com, only as a Bearer header; it is
// never logged, returned, put in a URL or written anywhere (lib/civcharts-http.mjs, -store.mjs).
// Responses are cached per raw page; `all` results are rebuilt from pages, never cached.
import nodeFs from "node:fs";
import {
  apiError,
  BASE,
  CivchartsError,
  send,
  sleepDefault,
  unavailable,
} from "./civcharts-http.mjs";
import { createStore } from "./civcharts-store.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";

export { CivchartsError };
export const ATTRIBUTION = "Data: CivCharts (civcharts.com)";
const API = "/api/v1/";
const MAX_PAGES = 10;
const GAME_ID = /^(android:[A-Za-z0-9._]+|ios:\d+)$/;

const enc = (id) => encodeURIComponent(String(id)).replaceAll("%3A", ":");

/** endpoint → { path(id), query keys, needsId, gameId, page: single|next|publisher }. */
export const ENDPOINTS = Object.freeze({
  status: { path: () => "", query: [], page: "single" },
  search: { path: () => "search", query: ["q", "store", "hq", "limit"], page: "next" },
  game: {
    path: (id) => `games/${enc(id)}`,
    query: [],
    needsId: true,
    gameId: true,
    page: "single",
  },
  history: {
    path: (id) => `games/${enc(id)}/history`,
    query: ["from", "to", "country", "chart"],
    needsId: true,
    gameId: true,
    page: "single",
  },
  charts: {
    path: () => "charts",
    query: ["store", "country", "chart", "category", "date", "limit"],
    page: "next",
  },
  trends: { path: () => "trends", query: [], page: "single" },
  trend: { path: (id) => `trends/${enc(id)}`, query: [], needsId: true, page: "single" },
  "trend-games": {
    path: (id) => `trends/${enc(id)}/games`,
    query: ["label", "offset", "limit"],
    needsId: true,
    page: "next",
  },
  publisher: {
    path: (id) => `publishers/${enc(id)}`,
    query: ["store", "offset", "limit"],
    needsId: true,
    page: "publisher",
  },
  "publishers-watch": {
    path: () => "publishers-watch",
    query: ["kind", "days", "offset", "limit"],
    page: "next",
  },
});

/** The input problem for a call, or null. Runs before any key lookup or network. */
export function checkInput(endpoint, params = {}, all = false) {
  const e = ENDPOINTS[endpoint];
  if (!e) return `unknown endpoint "${endpoint}" (one of ${Object.keys(ENDPOINTS).join(", ")})`;
  if (e.needsId && !params.id) return `${endpoint} needs an id`;
  if (e.gameId && !GAME_ID.test(String(params.id)))
    return "a game id looks like android:<package> or ios:<number>";
  if (endpoint === "search" && !params.q) return "search needs q";
  const extra = Object.keys(params).filter(
    (k) => k !== "id" && params[k] !== undefined && !e.query.includes(k),
  );
  if (extra.length) return `${endpoint} does not take ${extra.join(", ")}`;
  if (all && e.page === "single") return `${endpoint} is a single object; all is not supported`;
  return null;
}

/** { key, layer, layerPath } or { key: null, reason }. Never throws, never returns a path value. */
export function civchartsKey({ root = ".", osEnv = process.env, fs = nodeFs } = {}) {
  let r;
  try {
    r = resolveEnv({ root, osEnv, fs, warn: () => {} });
  } catch (e) {
    if (e instanceof EnvConfigError) return { key: null, reason: `env config error: ${e.code}` };
    return { key: null, reason: "env config error" };
  }
  const key = r.env.CIVCHARTS_API_KEY;
  if (!key || !String(key).trim()) return { key: null, reason: "no key" };
  const layer = r.sources.CIVCHARTS_API_KEY;
  const layerPath = r.layers.find((l) => l.name === layer)?.path ?? null;
  return { key: String(key).trim(), layer, layerPath };
}

// The key source's identity (env file + mtime + size) — nothing derived from the key itself.
function fingerprintOf({ layer, layerPath }, fs) {
  if (!layerPath) return `${layer}`;
  try {
    const st = fs.statSync(layerPath);
    return `${layer}|${layerPath}|${st.mtimeMs}|${st.size}`;
  } catch {
    return `${layer}|${layerPath}`;
  }
}

/** A continuation link (absolute or relative) as a URL on civcharts.com/api/v1/, else null. */
export function safeLink(link) {
  if (typeof link !== "string" || !link) return null;
  try {
    const u = new URL(link, BASE);
    return u.origin === BASE && u.pathname.startsWith(API) ? u.href : null;
  } catch {
    return null;
  }
}

function firstUrl(endpoint, params) {
  const e = ENDPOINTS[endpoint];
  const u = new URL(`${API}${e.path(params.id)}`, BASE);
  for (const k of e.query)
    if (params[k] !== undefined && params[k] !== null && params[k] !== "")
      u.searchParams.set(k, String(params[k]));
  return u.href;
}

function costNote(endpoint, params, nowMs) {
  if (endpoint !== "history" || !params.from) return null;
  const from = Date.parse(params.from);
  const to = params.to ? Date.parse(params.to) : nowMs;
  const days = (to - from) / 86_400_000;
  if (!Number.isFinite(days)) return null;
  if (days > 92) return "this history range costs 3 request units";
  if (days > 31) return "this history range costs 2 request units";
  return null;
}

const num = (h, name) => {
  const v = Number.parseFloat(h?.get?.(name) ?? "");
  return Number.isFinite(v) ? v : null;
};

/**
 * civchartsGet({ root, endpoint, params, all, fresh, fetchImpl, now, sleep, osEnv, fs, store })
 * → { data, next, asOf, notes, meta }. Throws CivchartsError (kind "unavailable" | "api").
 */
export async function civchartsGet({
  root = ".",
  endpoint,
  params = {},
  all = false,
  fresh = false,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = sleepDefault,
  osEnv = process.env,
  fs = nodeFs,
  store,
} = {}) {
  const bad = checkInput(endpoint, params, all);
  if (bad) throw apiError("badInput", bad);
  const k = civchartsKey({ root, osEnv, fs });
  if (!k.key) throw unavailable(k.reason === "no key" ? "noKey" : "envConfig", k.reason);
  const st = store ?? createStore({ root, now });
  const fingerprint = fingerprintOf(k, fs);
  const ctx = {
    key: k.key,
    fingerprint,
    fpKey: `${root}|${fingerprint}`,
    store: st,
    fetchImpl,
    now,
    sleep,
  };
  const meta = { pages: 0, cachedPages: 0 };
  const cacheable = endpoint !== "status";

  const page = async (url) => {
    meta.pages += 1;
    if (cacheable && !fresh) {
      const hit = st.readPage(url);
      if (hit) {
        meta.cachedPages += 1;
        return hit;
      }
    }
    const r = await send(url, ctx);
    meta.cost = num(r.headers, "x-request-cost");
    meta.remaining = num(r.headers, "ratelimit-remaining");
    meta.dayRemaining = num(r.headers, "x-ratelimit-day-remaining");
    if (cacheable) {
      const code = st.writePage(url, r.body);
      if (code) meta.cache = `off: ${code}`;
    }
    return r.body;
  };

  const first = await page(firstUrl(endpoint, params));
  const note = costNote(endpoint, params, now());
  if (note) meta.costNote = note;
  const out = {
    data: first.data,
    next: first.next ?? null,
    asOf: first.asOf,
    notes: first.notes,
    meta,
  };
  if (!all) return out;

  // Follow continuation links; a later-page failure keeps what was merged.
  const follow = async (start, take) => {
    let link = start;
    while (link) {
      if (meta.pages >= MAX_PAGES) {
        meta.truncated = true;
        return;
      }
      const url = safeLink(link);
      if (!url) {
        meta.nextRefused = true;
        return;
      }
      let body;
      try {
        body = await page(url);
      } catch (e) {
        meta.incomplete = e instanceof CivchartsError ? e.message : "error";
        return;
      }
      link = take(body);
      if (link === false) return;
    }
  };

  const mode = ENDPOINTS[endpoint].page;
  if (mode === "next") {
    if (!Array.isArray(out.data)) {
      meta.incomplete = "unexpected shape";
      return out;
    }
    out.data = [...out.data];
    await follow(first.next, (b) => {
      if (!Array.isArray(b?.data)) {
        meta.incomplete = "unexpected shape";
        return false;
      }
      out.data.push(...b.data);
      return b.next ?? null;
    });
    out.next = null;
    return out;
  }
  // publisher: games per store; without `store`, the rest of each store sits behind moreGames.
  const data = { ...(out.data ?? {}) };
  const games = { ...(data.games ?? {}) };
  const rowsOf = (b, s) => {
    const g = b?.data?.games;
    if (Array.isArray(g?.[s])) return g[s];
    if (Array.isArray(g)) return g;
    return null;
  };
  const stores = params.store ? [params.store] : Object.keys(data.moreGames ?? {});
  for (const s of stores) {
    games[s] = [...(games[s] ?? [])];
    const start = params.store ? first.next : data.moreGames?.[s];
    await follow(start, (b) => {
      const rows = rowsOf(b, s);
      if (!rows) {
        meta.incomplete = "unexpected shape";
        return false;
      }
      games[s].push(...rows);
      return b.next ?? b.data?.moreGames?.[s] ?? null;
    });
  }
  data.games = games;
  delete data.moreGames;
  out.data = data;
  out.next = null;
  return out;
}
