import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { templatesToken } from "./lib/pd-key-resolve.mjs";
import { PD_TEMPLATES_ORIGIN, pdOriginOf } from "./lib/pd-origins.mjs";
import { loadState, STATE_PATH, saveState, stampTemplateScan } from "./scope-state.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// Matches a free-text game idea (and/or an explicit genre id) against the code-
// template catalog so the harness builds ON a proven template instead of
// reinventing one. Score the hosted, cached or bundled catalog locally.
// Only --record-none requests a ledger write and fails if the scan cannot prove it.

const HERE = dirname(fileURLToPath(import.meta.url));
export const FALLBACK_PATH = join(HERE, "..", "templates-index.fallback.json");
export const CACHE_DIR = join(HERE, "..", ".cache");
const CACHE_FILE = "template-index.json";

// A "strong" match the orchestrator can confidently default to (see history:
// the bare "mahjong" thin-input case — keyword 8 + name-token 2).
export const STRONG_SCORE = 10;

export function loadFallbackIndexSync(path = FALLBACK_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// --- hosted index fetch with offline degradation: hosted -> cache -> fallback ---
function writeCache(cacheDir, index, when) {
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, CACHE_FILE), JSON.stringify({ fetchedAt: when, index }));
}
function readCache(cacheDir) {
  const p = join(cacheDir, CACHE_FILE);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export async function fetchIndex({
  url = process.env.PLAYDREAMS_TEMPLATES_URL,
  token = templatesToken(),
  cacheDir = CACHE_DIR,
  fallbackPath = FALLBACK_PATH,
  doFetch = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  if (!url) return { index: loadFallbackIndexSync(fallbackPath), source: "fallback" };
  const indexUrl = `${url.replace(/\/$/, "")}/index.json`;
  const trusted = pdOriginOf(indexUrl) === PD_TEMPLATES_ORIGIN;
  if (!trusted) {
    console.warn(
      `[templates] WARNING: fetching the catalog without a PlayDreams key. Only ${PD_TEMPLATES_ORIGIN} receives it.`,
    );
  }
  try {
    const res = await doFetch(indexUrl, {
      headers: trusted && token ? { authorization: `Bearer ${token}` } : {},
      redirect: "error",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const index = await res.json();
    if (cacheDir) writeCache(cacheDir, index, now());
    return { index, source: "hosted" };
  } catch (err) {
    if (cacheDir) {
      const cached = readCache(cacheDir);
      if (cached?.index) return { index: cached.index, source: "cache" };
    }
    const error = String(err?.message || err);
    // No key, or a refused one: say so (signIn), never a silent fallback.
    const signIn = trusted && (!token || /^HTTP 40[13]\b/.test(error));
    return { index: loadFallbackIndexSync(fallbackPath), source: "fallback", error, signIn };
  }
}

/** The one stderr line explaining a sign-in fallback, or null. */
export const signInNote = ({ source, signIn }) =>
  source === "fallback" && signIn
    ? `[templates] not signed in to PlayDreams: using the bundled catalog, which may be out of date. ${fixLine("missing")}`
    : null;

// Collapse non-alphanumerics to single spaces so "tile-matching",
// "tile_matching" and "tile matching" all compare equal.
function norm(s) {
  return ` ${String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}
function tokens(s) {
  return new Set(norm(s).trim().split(/\s+/).filter(Boolean));
}

export function scoreTemplate(tmpl, query, { genreId } = {}) {
  const q = norm(query);
  const qTokens = tokens(query);
  let score = 0;
  const matchedKeywords = [];
  const matchedGenres = [];

  for (const kw of tmpl.keywords ?? []) {
    if (q.includes(norm(kw))) {
      const words = norm(kw).trim().split(/\s+/).length;
      score += 8 + 4 * (words - 1);
      matchedKeywords.push(kw);
    }
  }
  if (genreId) {
    const wantSegs = genreId.split("/").filter(Boolean);
    for (const g of tmpl.genreIds ?? []) {
      if (g === genreId) {
        score += 50;
        matchedGenres.push(g);
      } else {
        const overlap = g.split("/").filter((seg) => wantSegs.includes(seg)).length;
        if (overlap) {
          score += 6 * overlap;
          matchedGenres.push(g);
        }
      }
    }
  }
  for (const g of tmpl.genreIds ?? []) {
    for (const seg of g.split("/")) {
      if (seg.length > 3 && qTokens.has(seg)) score += 3;
    }
  }
  for (const f of tmpl.features ?? []) {
    for (const w of f.split("-")) {
      if (w.length > 3 && qTokens.has(w)) {
        score += 1;
        break;
      }
    }
  }
  for (const w of tokens(`${tmpl.name} ${tmpl.id}`)) {
    if (w.length > 3 && qTokens.has(w)) score += 2;
  }

  return {
    id: tmpl.id,
    name: tmpl.name,
    engine: tmpl.engine,
    dimension: tmpl.dimension,
    version: tmpl.version,
    summary: tmpl.summary,
    score,
    matchedKeywords,
    matchedGenres,
  };
}

// Pure + sync. engine filter is FAIL-CLOSED: when an engine is given, a template
// without that exact engine never matches (no cross-engine fallback).
export function scoreTemplates(query, opts = {}, index = loadFallbackIndexSync()) {
  const { engine } = opts;
  const pool = engine
    ? (index.templates ?? []).filter((t) => t.engine === engine)
    : (index.templates ?? []);
  const ranked = pool
    .map((t) => scoreTemplate(t, query, opts))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => ({ ...r, applyCmd: `node .playdreams/scripts/apply-template.mjs ${r.id}` }));
  if (ranked.length) ranked[0].strong = ranked[0].score >= STRONG_SCORE;
  return ranked;
}

function stampScan(scan, root) {
  const path = join(root, STATE_PATH);
  const state = loadState(path);
  if (!state) throw new Error("No readable scope-state.json. Run /new-game first.");
  saveState(stampTemplateScan(state, scan), path);
}

export function recordNone(opts) {
  const { ranked, engine, query = "", genreId, root = process.cwd(), stamp = stampScan } = opts;
  if (engine === "web") return { ok: false, reason: "web" };
  if (ranked.length > 0) return { ok: false, reason: "matches" };
  let notes = `query: ${JSON.stringify(query)}`;
  if (genreId) notes += `, genre: ${JSON.stringify(genreId)}`;
  stamp({ status: "none", notes }, root);
  return { ok: true };
}

export function renderHuman(query, { genreId, engine, source }, ranked) {
  const ctx = `${genreId ? ` (genre ${genreId})` : ""}${engine ? ` [engine ${engine}]` : ""}`;
  if (!ranked.length) {
    // The web track keeps no ledger and has no template gate: nothing to stamp there.
    if (engine === "web")
      return `No code template matches "${query}"${ctx} [catalog: ${source}]. Build it fresh.`;
    return [
      `No code template matches "${query}"${ctx} [catalog: ${source}].`,
      "Repeat the same search with --record-none before building fresh.",
      '  node .playdreams/scripts/match-template.mjs "<title / core mechanic>" --record-none',
    ].join("\n");
  }
  const top = ranked[0];
  const lines = [`Template matches for "${query}"${ctx} [catalog: ${source}]:`, ""];
  for (const r of ranked.slice(0, 5)) {
    const flag = r.strong ? "  <- strong match" : "";
    lines.push(`  [${String(r.score).padStart(3)}] ${r.id} (${r.engine}/${r.dimension})${flag}`);
    lines.push(`        ${r.summary}`);
    if (r.matchedKeywords.length)
      lines.push(`        matched: ${r.matchedKeywords.slice(0, 6).join(", ")}`);
  }
  lines.push("");
  lines.push(
    "Build on the top match (downloads + verifies + extracts the template, then stamps the scan):",
  );
  lines.push(`  ${top.applyCmd}`);
  lines.push(
    engine === "web"
      ? "Or, if none truly fits, build fresh."
      : "If none truly fits, STOP and ask the user: building fresh (`skipped-by-user`) is theirs to record: Art Studio Settings > Owner controls, PLAYDREAMS_TEMPLATE_SCAN=skip in .env, or the `!` prefix.",
  );
  return lines.join("\n");
}

// Drop a flag's value only when the flag exists. Otherwise -1 + 1 drops the first query token.
export function parseCliArgs(argv) {
  const gi = argv.indexOf("--genre");
  const ei = argv.indexOf("--engine");
  const drop = new Set();
  if (gi !== -1) drop.add(gi).add(gi + 1);
  if (ei !== -1) drop.add(ei).add(ei + 1);
  return {
    asJson: argv.includes("--json"),
    recordNone: argv.includes("--record-none"),
    genreId: gi !== -1 ? argv[gi + 1] : undefined,
    engineFlag: ei !== -1 ? argv[ei + 1] : undefined,
    query: argv
      .filter((a, i) => a !== "--json" && a !== "--record-none" && !drop.has(i))
      .join(" ")
      .trim(),
  };
}

if (isEntrypoint(import.meta.url)) {
  loadEnvOrExit(process.cwd());
  const refuse = (reason) => report("templates", verdict({ status: "fail", reason }));
  const {
    asJson,
    genreId,
    engineFlag,
    query,
    recordNone: record,
  } = parseCliArgs(process.argv.slice(2));
  // Discovery may explore another engine. A ledger write must use the project's catalog.
  const projectEngine = record || !engineFlag ? loadState()?.engine?.engine : undefined;
  const engine = engineFlag || projectEngine;
  if (record && !query && (!genreId?.trim() || genreId.startsWith("--"))) {
    process.exit(refuse("--record-none needs a title, mechanic or genre."));
  }
  if (record && projectEngine && engine !== projectEngine) {
    process.exit(refuse("Omit --engine to record a scan for the project's engine."));
  }
  const fetched = await fetchIndex();
  const { index, source } = fetched;
  const note = signInNote(fetched);
  if (note) console.error(note); // stderr: --json stdout stays parseable
  const ranked = scoreTemplates(
    query,
    { ...(genreId ? { genreId } : {}), ...(engine ? { engine } : {}) },
    index,
  );
  if (record) {
    try {
      const result = recordNone({ ranked, engine, query, genreId });
      if (!result.ok) {
        process.exitCode = refuse(
          result.reason === "web"
            ? "Web projects have no template scan ledger."
            : "Matches found. STOP and ask the user before skipping them.",
        );
      }
    } catch (e) {
      process.exit(report("templates", unverifiable(e.message, { unit: "ledger entries" })));
    }
  }
  if (asJson) {
    console.log(
      JSON.stringify(
        { query, genreId: genreId ?? null, engine: engine ?? null, source, matches: ranked },
        null,
        2,
      ),
    );
  } else if (record && !process.exitCode) {
    console.log("Recorded template scan: none. Build fresh.");
  } else {
    console.log(renderHuman(query, { genreId, engine, source }, ranked));
  }
}
