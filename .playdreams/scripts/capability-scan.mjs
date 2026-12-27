// Capability reporting, stage 1 (detect): which harness-owned files this project added or modified,
// grouped by harness area. Read-only and spawn-free: every read goes through the injected fsLike,
// every path is checked to stay inside the project. A size+mtime cache keeps repeat scans cheap;
// the weekly full rehash bounds what a restored mtime can hide. runScanIfDue commits a due scan.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §6.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { createRequire } from "node:module";
import nodePath from "node:path";
import {
  differsOnlyInFormatting,
  inManagedHashScope,
  MANAGED_HASH_FILES,
  MANAGED_HASH_SCOPES,
  STOCK_HASHES_PATH,
} from "./install-into.mjs";
import { isBinaryPath } from "./lib/binary-files.mjs";
import { areaOf, isNeverMember } from "./lib/capability-areas.mjs";
import { guardPath } from "./lib/capability-check.mjs";
import {
  churnBetween,
  foldScan,
  lineHashes,
  readState,
  withStateLock,
  writeState,
} from "./lib/capability-state.mjs";
import { readBaseBlob, readBaseRecord } from "./lib/install-base.mjs";
import { hashManaged } from "./lib/managed-hash.mjs";
import { readUserServers, USER_MCP_REL } from "./lib/mcp-user.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

const MANIFEST_REL = ".playdreams/template-manifest.json";
const CONFIG_REL = ".playdreams/config.json";
const DAY = 86_400_000;
const FULL_REHASH_MS = 7 * DAY;
const MTIME_SLACK_MS = 2000;

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const hash8 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const toMs = (v) => (typeof v === "number" ? v : Date.parse(v));

/** A path inside root, or null. Every read of this module goes through it. */
function inside(root, rel) {
  const abs = nodePath.resolve(root, rel);
  return escapesDir(nodePath.relative(nodePath.resolve(root), abs)) ? null : abs;
}

function readJson(fsLike, abs) {
  if (!fsLike.existsSync(abs)) return { missing: true };
  try {
    return { value: JSON.parse(fsLike.readFileSync(abs, "utf8")) };
  } catch {
    return { unparseable: true };
  }
}

/** Stock hashes, the shipped file list and the install base; unverifiable without the first two. */
export function loadScanInputs(root, { fsLike = nodeFs } = {}) {
  const stock = readJson(fsLike, inside(root, STOCK_HASHES_PATH));
  if (stock.missing) return { verifiable: false, reason: "stock-hashes.json missing" };
  if (!isPlainObject(stock.value))
    return { verifiable: false, reason: "stock-hashes.json unparseable" };
  const manifest = readJson(fsLike, inside(root, MANIFEST_REL));
  if (manifest.missing) return { verifiable: false, reason: "template-manifest.json missing" };
  const files = manifest.value?.managed?.files;
  if (!Array.isArray(files))
    return { verifiable: false, reason: "template-manifest.json unparseable" };
  const base = readBaseRecord(root, { fsLike });
  return { verifiable: true, stock: stock.value, shipped: new Set(files), base };
}

function walk(fsLike, root, relDir, out) {
  const abs = inside(root, relDir);
  if (!abs) return;
  let dirents;
  try {
    dirents = fsLike.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirents) {
    const rel = `${relDir}${d.name}`;
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) {
      if (!isNeverMember(`${rel}/`)) walk(fsLike, root, `${rel}/`, out);
    } else if (d.isFile()) out.push(rel);
  }
}

/** Every managed-scope file on disk, repo-relative with forward slashes, sorted. */
function managedFiles(fsLike, root) {
  const out = [];
  for (const scope of MANAGED_HASH_SCOPES) walk(fsLike, root, scope, out);
  for (const rel of MANAGED_HASH_FILES) {
    const abs = inside(root, rel);
    if (abs && fsLike.existsSync(abs)) out.push(rel);
  }
  return [...new Set(out)].filter((r) => inManagedHashScope(r) && !isNeverMember(r)).sort();
}

const memberOf = (rel, status, text, origin, churn) => {
  const hashes = lineHashes(text);
  const lines = Object.values(hashes).reduce((n, c) => n + c, 0);
  return {
    rel,
    status,
    hash: hashManaged(rel, text),
    lines,
    churn: churn ?? lines,
    origin,
    lineHashes: hashes,
  };
};

function classify(root, rel, hash, readText, inputs, fsLike) {
  const known = inputs.stock[rel];
  if (Array.isArray(known)) {
    if (known.includes(hash)) return null;
    const text = readText();
    const blob = readBaseBlob(root, inputs.base?.files?.[rel], { fsLike });
    if (blob !== null && differsOnlyInFormatting(text, blob, rel)) return null;
    const m = memberOf(rel, "modified", text, "managed", 0);
    m.churn = blob === null ? null : churnBetween(m.lineHashes, lineHashes(blob));
    return m;
  }
  if (inputs.shipped.has(rel)) return null;
  return memberOf(rel, "added", readText(), "managed");
}

function extensionMembers(root, fsLike) {
  const out = [];
  const userAbs = inside(root, USER_MCP_REL);
  try {
    const servers = readUserServers(root, { fsLike });
    const names = Object.keys(servers).sort();
    if (names.length) {
      const m = memberOf(USER_MCP_REL, "added", fsLike.readFileSync(userAbs, "utf8"), "extension");
      m.servers = names.map((n) => hash8(`${n}\0${servers[n]?.command ?? servers[n]?.url ?? ""}`));
      out.push(m);
    }
  } catch {
    /* absent or broken: not a member */
  }
  const cfg = readJson(fsLike, inside(root, CONFIG_REL)).value;
  if (typeof cfg?.artStudio?.projectAssets === "string" && cfg.artStudio.projectAssets.trim()) {
    try {
      const { projectAssetsModule } = createRequire(import.meta.url)(
        "./art-studio-project-assets.mjs",
      );
      const pa = projectAssetsModule(root);
      const abs = pa.rel ? inside(root, pa.rel) : null;
      if (abs) out.push(memberOf(pa.rel, "added", fsLike.readFileSync(abs, "utf8"), "extension"));
    } catch {
      /* unresolvable module: not a member */
    }
  }
  return out;
}

/** The point after which a cache entry must have been hashed to be trusted (null: no rehash due). */
function staleSince(cache, now) {
  if (!Number.isFinite(cache.fullAt)) return 0;
  return now - cache.fullAt >= FULL_REHASH_MS ? cache.fullAt + FULL_REHASH_MS : null;
}

/**
 * The project's members. Stops at `deadline` (compared against `clock()`), returning
 * complete: false and the cache entries hashed so far; fullAt moves only on a complete full pass.
 */
export function scanMembers(
  root,
  inputs,
  { fsLike = nodeFs, cache = null, deadline = Infinity, now = Date.now(), clock = Date.now } = {},
) {
  const prev = isPlainObject(cache) && isPlainObject(cache.entries) ? cache : { entries: {} };
  const since = staleSince(prev, now);
  const entries = {};
  const members = [];
  const files = managedFiles(fsLike, root);
  let complete = true;
  for (const rel of files) {
    if (clock() >= deadline) {
      complete = false;
      break;
    }
    const abs = inside(root, rel);
    let st;
    try {
      st = fsLike.statSync(abs);
    } catch {
      continue;
    }
    const old = prev.entries[rel];
    const trusted =
      !isBinaryPath(rel) && // a cached hash may predate the raw-byte one
      isPlainObject(old) &&
      old.size === st.size &&
      old.mtimeMs === st.mtimeMs &&
      st.mtimeMs <= old.at - MTIME_SLACK_MS &&
      (since === null || old.at >= since);
    const readText = () => fsLike.readFileSync(abs, "utf8");
    const hash = trusted ? old.hash : hashManaged(rel, fsLike.readFileSync(abs));
    entries[rel] = trusted ? old : { size: st.size, mtimeMs: st.mtimeMs, hash, at: now };
    const m = classify(root, rel, hash, readText, inputs, fsLike);
    if (m) members.push(m);
  }
  if (!complete) {
    return { complete, members, cache: { ...prev, entries: { ...prev.entries, ...entries } } };
  }
  members.push(...extensionMembers(root, fsLike));
  const fullAt = since === null ? prev.fullAt : now;
  return { complete, members, cache: { fullAt, entries } };
}

/** Members by area. A projectAssets module (an extension member without servers) is art-studio. */
export function groupSets(members) {
  const groups = new Map();
  for (const m of members) {
    const area = m.origin === "extension" && !m.servers ? "art-studio" : areaOf(m.rel);
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(m);
  }
  return groups;
}

/** Section 6.2: no state, an attempt 24 h old (complete or not), or a new harness version. */
export function scanDue(state, { now = Date.now(), version } = {}) {
  if (!isPlainObject(state)) return true;
  if (state.version !== version) return true;
  const at = toMs(state.attemptAt);
  return !Number.isFinite(at) || toMs(now) - at >= DAY;
}

export const SCAN_CACHE_PATH = ".playdreams/var/cache/capability-scan-cache.json";
const SCAN_BUDGET_MS = 5000;

function writeCache(root, cache, fsLike) {
  const path = inside(root, SCAN_CACHE_PATH);
  const tmp = `${path}.${process.pid}.tmp`;
  fsLike.mkdirSync(nodePath.dirname(path), { recursive: true });
  fsLike.writeFileSync(tmp, JSON.stringify(cache));
  fsLike.renameSync(tmp, path);
}

/**
 * Section 6.2: scan when due, within the 5 s budget, and commit under the state lock — the members
 * are computed outside it, then folded into a FRESH read of the state, so a fill that committed
 * while the scan ran is kept. A timed-out scan records its attempt and its partial cache; the next
 * due window resumes warm. A set that loses all members is dropped with its copy guard.
 */
export function runScanIfDue(
  root,
  {
    fsLike = nodeFs,
    now = Date.now(),
    version,
    clock = Date.now,
    budgetMs = SCAN_BUDGET_MS,
    onScanned = () => {},
  } = {},
) {
  if (!scanDue(readState(root, { fsLike }), { now, version }))
    return { ran: false, reason: "not due" };
  const inputs = loadScanInputs(root, { fsLike });
  let res = null;
  if (inputs.verifiable) {
    const cache = readJson(fsLike, inside(root, SCAN_CACHE_PATH)).value ?? null;
    res = scanMembers(root, inputs, { fsLike, cache, deadline: clock() + budgetMs, now, clock });
    writeCache(root, res.cache, fsLike);
  }
  onScanned();
  withStateLock(
    root,
    () => {
      const fresh = readState(root, { fsLike });
      if (!res) {
        const next = foldScan(fresh, new Map(), { now, version, complete: false });
        writeState(root, { ...next, verifiable: false, reason: inputs.reason }, { fsLike });
        return;
      }
      const next = foldScan(fresh, groupSets(res.members), {
        now,
        version,
        complete: res.complete,
      });
      for (const set of Object.values(fresh?.sets ?? {}))
        if (set?.setId && !Object.values(next.sets ?? {}).some((s) => s.setId === set.setId))
          fsLike.rmSync(guardPath(root, set.setId), { force: true });
      writeState(root, next, { fsLike });
    },
    { fsLike },
  );
  return res
    ? { ran: true, complete: res.complete }
    : { ran: true, complete: false, reason: inputs.reason };
}
