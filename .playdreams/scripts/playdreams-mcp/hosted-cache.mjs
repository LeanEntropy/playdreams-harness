// The hosted forwarder's project-local cache (plan, Cache paths): `.playdreams/var/cache/hosted/
// <group>/tools.json` holds the last-good upstream list, replaced on refresh; `calls/<sha256>.json`
// holds results of allowlisted read-only calls, served only when the upstream is unreachable.
// Call entries expire 7 days after their fetch; past a 50 MB total the least recently used go
// first (a file's mtime is its last use). Every write is a temp file in the same dir plus a rename.
// Nothing here reads OS temp or the home dir, and nothing here ever holds a key.
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CACHE_DIR } from "../paths.mjs";

export const CALL_TTL_MS = 7 * 24 * 3600 * 1000;
export const CALL_CACHE_MAX_BYTES = 50 * 1024 * 1024;

export const hostedRoot = (root) => join(root, CACHE_DIR, "hosted");
export const hostedDir = (root, group) => join(hostedRoot(root), group);
const callsDir = (root, group) => join(hostedDir(root, group), "calls");

function atomicWrite(file, text, mtimeMs) {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text);
    if (mtimeMs !== undefined) utimesSync(tmp, mtimeMs / 1000, mtimeMs / 1000);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function readJson(file) {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** `{ fetchedAt, harnessVersion, tools }`, or null when absent or unreadable. */
export function readToolsCache(root, group) {
  const v = readJson(join(hostedDir(root, group), "tools.json"));
  return v && Array.isArray(v.tools) ? v : null;
}

export function writeToolsCache(root, group, { fetchedAt, harnessVersion = "", tools }) {
  const body = { fetchedAt, harnessVersion, tools };
  atomicWrite(join(hostedDir(root, group), "tools.json"), `${JSON.stringify(body)}\n`);
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** sha256 of the canonical `{ group, tool, args }`: argument key order never matters. */
export const callKey = (group, tool, args) =>
  createHash("sha256")
    .update(canonical({ group, tool, args: args ?? {} }))
    .digest("hex");

/** `{ fetchedAt, result }` for a live entry (its use touches it), else null; expired ones go. */
export function readCall(root, group, key, { now = Date.now(), ttlMs = CALL_TTL_MS } = {}) {
  const file = join(callsDir(root, group), `${key}.json`);
  const v = readJson(file);
  if (!v?.result || typeof v.fetchedAt !== "string") return null;
  if (now - Date.parse(v.fetchedAt) > ttlMs) {
    rmSync(file, { force: true });
    return null;
  }
  try {
    utimesSync(file, now / 1000, now / 1000);
  } catch {}
  return { fetchedAt: v.fetchedAt, result: v.result };
}

export function writeCall(
  root,
  group,
  key,
  result,
  { now = Date.now(), ttlMs = CALL_TTL_MS, maxBytes = CALL_CACHE_MAX_BYTES } = {},
) {
  const body = JSON.stringify({ fetchedAt: new Date(now).toISOString(), result });
  atomicWrite(join(callsDir(root, group), `${key}.json`), body, now);
  sweepCalls(root, { now, ttlMs, maxBytes });
}

/** Drop entries unused for the TTL, then the least recently used until the total fits. */
export function sweepCalls(
  root,
  { now = Date.now(), ttlMs = CALL_TTL_MS, maxBytes = CALL_CACHE_MAX_BYTES } = {},
) {
  const entries = [];
  let groups = [];
  try {
    groups = readdirSync(hostedRoot(root));
  } catch {
    return;
  }
  for (const g of groups) {
    let names = [];
    try {
      names = readdirSync(callsDir(root, g));
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const file = join(callsDir(root, g), n);
      try {
        const s = statSync(file);
        entries.push({ file, size: s.size, used: s.mtimeMs });
      } catch {}
    }
  }
  let total = 0;
  const live = [];
  for (const e of entries) {
    if (now - e.used > ttlMs) rmSync(e.file, { force: true });
    else {
      live.push(e);
      total += e.size;
    }
  }
  live.sort((a, b) => a.used - b.used);
  for (const e of live) {
    if (total <= maxBytes) break;
    rmSync(e.file, { force: true });
    total -= e.size;
  }
}
