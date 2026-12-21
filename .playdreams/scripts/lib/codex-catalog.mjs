// codex-catalog — ADVISORY discovery of the Codex models this account can use. The Codex CLI caches
// its account catalog at $CODEX_HOME/models_cache.json (default ~/.codex). The format is
// undocumented, so the parser is tolerant and keeps only: fetched_at, client_version, a one-way hash
// of `identity` (never the raw value), and per model the slug, display name, description, priority,
// visibility and reasoning levels. Nothing else from ~/.codex is read or printed.
//   states  fresh | stale (> 24 h) | empty | partial (some entries unparseable) | unreadable |
//           identity-changed (hash differs from the digest's baseline)
// The digest (.playdreams/var/state/codex-catalog.json) is what the banner reads. It is written by
// the `codex-catalog` refresh job (detached child) and by `models --refresh`; a refresh is ONE
// spawn of `codex debug models` (no model call, no tokens). The catalog never gates on its own.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodeOs from "node:os";
import nodePath from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { idOk } from "./codex-models.mjs";
import { execFileSyncCmd } from "./env-child.mjs";

export const DIGEST_FILE = `${STATE_DIR}/codex-catalog.json`;
export const CLI_CACHE_FILE = `${STATE_DIR}/tool-cli-versions.json`;
export const STALE_MS = 24 * 60 * 60 * 1000;
const CODEX_KEEP = ["OPENAI_API_KEY"];

const str = (v) => typeof v === "string" && v.trim() !== "";
// Control characters (C0 + DEL) become spaces: a description is printed into the session banner.
const printable = (v) =>
  [...v].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("");
const clean = (v, n) => (str(v) ? printable(v).replace(/s+/g, " ").trim().slice(0, n) : null);
const iso = (t) => new Date(t).toISOString();
export const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
function writeJson(fs, p, data) {
  fs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, p);
}

export const codexHome = (env = process.env) =>
  str(env.CODEX_HOME) ? env.CODEX_HOME : nodePath.join(nodeOs.homedir(), ".codex");
export const cachePath = (env = process.env) => nodePath.join(codexHome(env), "models_cache.json");
export const hashIdentity = (v) =>
  createHash("sha256").update(String(v)).digest("hex").slice(0, 16);

function parseModel(m) {
  if (!m || typeof m !== "object" || !idOk(m.slug)) return null;
  const levels = (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
    .map((l) => (typeof l === "string" ? l : l?.effort))
    .filter((l) => str(l) && /^[a-z]{1,16}$/.test(l));
  const visibility = clean(m.visibility, 16);
  return {
    slug: m.slug,
    displayName: clean(m.display_name, 64),
    description: clean(m.description, 160),
    priority: Number.isFinite(m.priority) ? m.priority : null,
    visibility,
    hidden: /^hid/i.test(visibility ?? ""),
    reasoningLevels: levels,
  };
}

/** The cache document -> the fields we keep. Never returns the raw identity. */
export function parseCatalog(doc) {
  const list = Array.isArray(doc?.models) ? doc.models : [];
  const models = list.map(parseModel).filter(Boolean);
  return {
    fetchedAt:
      str(doc?.fetched_at) && Number.isFinite(Date.parse(doc.fetched_at)) ? doc.fetched_at : null,
    clientVersion: clean(doc?.client_version, 32),
    identityHash: str(doc?.identity) ? hashIdentity(doc.identity) : null,
    models,
    skipped: list.length - models.length,
  };
}

/** Read and classify the account catalog. No spawn, no network. */
export function readCatalog({
  env = process.env,
  fs = nodeFs,
  now = Date.now(),
  priorIdentityHash = null,
} = {}) {
  const path = cachePath(env);
  const doc = readJson(fs, path);
  if (!doc || typeof doc !== "object")
    return {
      state: "unreadable",
      stale: true,
      partial: false,
      identityChanged: false,
      models: [],
      fetchedAt: null,
      clientVersion: null,
      identityHash: null,
      skipped: 0,
      path,
    };
  const c = parseCatalog(doc);
  const stale = !c.fetchedAt || now - Date.parse(c.fetchedAt) > STALE_MS;
  const partial = c.skipped > 0;
  const identityChanged = Boolean(priorIdentityHash && c.identityHash !== priorIdentityHash);
  const state = !c.models.length
    ? "empty"
    : identityChanged
      ? "identity-changed"
      : stale
        ? "stale"
        : partial
          ? "partial"
          : "fresh";
  return { ...c, state, stale, partial, identityChanged, path };
}

/**
 * Fold a catalog reading into the digest. The first digest, and the first after an identity
 * change, records a baseline with no "new" notices. A listed (non-hidden) model outside the
 * baseline gets ONE notice; an existing notice is never reset or removed, so one not yet displayed
 * survives any update (display is recorded in the tool-currency prefs, never here). An unreadable or empty reading keeps the last known models: it is never a removal.
 */
export function updateDigest(prev, cat, now = Date.now()) {
  const p = prev && typeof prev === "object" ? prev : {};
  const notices = { ...(p.notices ?? {}) };
  const out = { ...p, notices, state: cat.state, checkedAt: iso(now) };
  if (cat.state === "unreadable" || cat.state === "empty") return out;
  Object.assign(out, {
    models: cat.models,
    fetchedAt: cat.fetchedAt,
    clientVersion: cat.clientVersion,
    identityHash: cat.identityHash,
    partial: cat.partial,
  });
  const listed = cat.models.filter((m) => !m.hidden).map((m) => m.slug);
  if (!p.baseline || p.baseline.identityHash !== cat.identityHash) {
    out.baseline = { identityHash: cat.identityHash, at: iso(now), slugs: listed };
    return out;
  }
  const known = new Set(p.baseline.slugs ?? []);
  for (const m of cat.models)
    if (!m.hidden && !known.has(m.slug) && !notices[m.slug])
      notices[m.slug] = { at: iso(now), displayName: m.displayName, description: m.description };
  out.baseline = { ...p.baseline, slugs: [...new Set([...known, ...listed])] };
  return out;
}

export const readDigest = (root, { fs = nodeFs } = {}) =>
  readJson(fs, nodePath.join(root, DIGEST_FILE));
export const writeDigest = (root, d, { fs = nodeFs } = {}) =>
  writeJson(fs, nodePath.join(root, DIGEST_FILE), d);

/** The digest as the banner sees it: staleness recomputed from fetchedAt at `now`. */
export function digestView(d, now = Date.now()) {
  if (!d || typeof d !== "object") return null;
  const stale = !d.fetchedAt || now - Date.parse(d.fetchedAt) > STALE_MS;
  const state =
    d.state === "fresh" && stale ? "stale" : d.state === "partial" && stale ? "stale" : d.state;
  return { ...d, state, stale, models: Array.isArray(d.models) ? d.models : [] };
}

/** Is codex installed, per the cli-versions cache (a cache read; banner-safe)? */
export function codexInstalled(root, { fs = nodeFs } = {}) {
  return readJson(fs, nodePath.join(root, CLI_CACHE_FILE))?.tools?.codex?.found === true;
}
const cliCachePath = (root, fs) => {
  const p = readJson(fs, nodePath.join(root, CLI_CACHE_FILE))?.tools?.codex?.path;
  return str(p) ? p : null;
};

const defaultRun = (file, args) =>
  execFileSyncCmd(file, args, {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    keepEnv: CODEX_KEEP,
  });

/** One `codex debug models` spawn (refreshes the CLI's cache; no model call). Throws a short error. */
export function refreshCatalog(bin, { run = defaultRun } = {}) {
  try {
    run(bin, ["debug", "models"]);
  } catch (e) {
    throw new Error(`codex debug models failed (${e?.status ?? e?.code ?? "error"})`);
  }
}

/**
 * Re-read the catalog, refresh it once when stale/unreadable/empty and a codex binary is known,
 * and write the digest. Throws after writing when the refresh failed (the scheduler retries in 1 h).
 */
export function syncDigest(
  root,
  { env = process.env, fs = nodeFs, now = Date.now(), run, bin, insideRoot } = {},
) {
  const prev = readDigest(root, { fs });
  const prior = prev?.baseline?.identityHash ?? null;
  let cat = readCatalog({ env, fs, now, priorIdentityHash: prior });
  let failure = null;
  const b = bin ?? cliCachePath(root, fs);
  if (
    (cat.stale || cat.state === "unreadable" || cat.state === "empty") &&
    b &&
    !insideRoot?.(b, root)
  ) {
    try {
      refreshCatalog(b, { run });
      cat = readCatalog({ env, fs, now, priorIdentityHash: prior });
    } catch (e) {
      failure = e.message;
    }
  }
  const next = updateDigest(prev, cat, now);
  writeDigest(root, next, { fs });
  if (failure) throw new Error(`codex-catalog: ${failure}`);
  return { state: cat.state, models: cat.models.length, digest: next };
}

/** The scheduler job (detached child only). */
export async function codexCatalogJob(root, deps = {}) {
  const { insideRoot } = await import("../tool-refresh-jobs.mjs");
  const r = syncDigest(root, { insideRoot, ...deps });
  return { state: r.state, models: r.models };
}

/**
 * The version of the executable the wrapper actually runs: one `--version` spawn, cached in the
 * cli-versions cache under `resolved[<realpath>]`, keyed by installation identity (realpath, size,
 * mtime). A bare command name (no file to stat) is read every time.
 */
export function resolvedCliVersion(
  bin,
  { root, fs = nodeFs, run = defaultRun, now = Date.now() } = {},
) {
  let real = null;
  let identity = null;
  try {
    real = (fs.realpathSync.native ?? fs.realpathSync)(bin);
    const st = fs.statSync(real);
    identity = `${real}|${st.size}|${st.mtimeMs}`;
  } catch {
    /* a bare name: no identity, no cache */
  }
  const file = root ? nodePath.join(root, CLI_CACHE_FILE) : null;
  const cache = file ? (readJson(fs, file) ?? {}) : {};
  const hit = identity && cache.resolved?.[real];
  if (hit?.identity === identity) return hit.version ?? null;
  let version = null;
  try {
    version = /(\d+\.\d+\.\d+)/.exec(String(run(bin, ["--version"])))?.[1] ?? null;
  } catch {
    return null;
  }
  if (identity && file)
    writeJson(fs, file, {
      ...cache,
      resolved: { ...(cache.resolved ?? {}), [real]: { identity, version, checkedAt: iso(now) } },
    });
  return version;
}
