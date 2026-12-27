// Append-only art provenance registry: `events.jsonl` (appended under the lock) is the truth;
// `index.json` is a lock-free fold of a byte prefix of it (tmp + rename, last writer wins, readers
// fold the remaining tail). In-process only — never spawns, never touches the network.
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { foldEvents } from "./art-registry-fold.mjs";
import { withLock } from "./sprite-studio-lock.mjs";

export { foldEvents };

export const REGISTRY_REL = ".playdreams/var/art/registry";
export const FALLBACK_FAILURES_REL = ".playdreams/var/art-registry-failures.jsonl";
export const EVENT_TYPES = ["created", "observed", "relinked", "enriched", "deleted", "restored"];
export const ORIGINS = ["generated", "rendered", "derived", "imported", "hand-authored", "unknown"];
export const COST_BASES = [
  "table",
  "flat",
  "provisional",
  "declared",
  "estimated",
  "measured",
  "free",
  "unknown",
];
export const INDEX_VERSION = 1;
const HEAD_BYTES = 4096;
const SHA_RE = /^[0-9a-f]{64}$/;
// Keys that would carry a credential into a committed record. Checked on keys only, never values.
const SECRET_KEY_RE = /^(api[-_]?key|authorization|auth|secret|password|bearer|access[-_]?token)$/i;

export class ArtRegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ArtRegistryError";
    this.code = code;
  }
}

export function registryPaths(repoRoot) {
  const dir = join(repoRoot, REGISTRY_REL);
  return {
    dir,
    events: join(dir, "events.jsonl"),
    index: join(dir, "index.json"),
    lock: join(dir, "events.lock"),
    blobs: join(dir, "blobs"),
    scanCache: join(dir, "scan-cache.json"),
    pendingAuthored: join(dir, "pending-authored.jsonl"),
    failures: join(dir, "failures.jsonl"),
    fallbackFailures: join(repoRoot, FALLBACK_FAILURES_REL),
  };
}

export const newArtId = (now = Date.now(), rand = () => randomBytes(3).toString("hex")) =>
  `a-${Number(now).toString(36)}-${rand()}`;

/** The lookup key for a repo-relative path: forward slashes, lower-cased on win32. */
export const pathKey = (p, platform = process.platform) => {
  const k = String(p).replaceAll("\\", "/");
  return platform === "win32" ? k.toLowerCase() : k;
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (code, msg) => {
  throw new ArtRegistryError(code, msg);
};

function noSecrets(v, where) {
  if (Array.isArray(v)) for (const x of v) noSecrets(x, where);
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY_RE.test(k)) bad("BAD_FIELD", `${where}: credential-like key "${k}"`);
      noSecrets(x, where);
    }
}

function checkFields(f, where) {
  if (f.origin !== undefined && !ORIGINS.includes(f.origin))
    bad("BAD_FIELD", `${where}: origin "${f.origin}" not in ORIGINS`);
  if (f.cost !== undefined && f.cost !== null) {
    if (!isObj(f.cost)) bad("BAD_FIELD", `${where}: cost must be an object`);
    if (f.cost.basis !== undefined && !COST_BASES.includes(f.cost.basis))
      bad("BAD_FIELD", `${where}: cost.basis "${f.cost.basis}" not in COST_BASES`);
  }
  if (f.file !== undefined && !isObj(f.file)) bad("BAD_FIELD", `${where}: file must be an object`);
  if (f.file?.sha256 !== undefined && !SHA_RE.test(f.file.sha256))
    bad("BAD_FIELD", `${where}: file.sha256 must be 64 lower-case hex`);
}

export function validateEvent(ev) {
  if (!isObj(ev)) bad("BAD_EVENT", "event must be an object");
  if (!EVENT_TYPES.includes(ev.type)) bad("BAD_EVENT", `unknown event type "${ev.type}"`);
  if (typeof ev.artId !== "string" || !ev.artId) bad("BAD_FIELD", `${ev.type}: artId required`);
  const where = `${ev.type} ${ev.artId}`;
  checkFields(ev, where);
  if (ev.type === "created" || ev.type === "observed") {
    if (typeof ev.file?.path !== "string" || !ev.file.path)
      bad("BAD_FIELD", `${where}: file.path required`);
    if (typeof ev.file.sha256 !== "string") bad("BAD_FIELD", `${where}: file.sha256 required`);
  }
  if (ev.type === "created" && ev.origin === undefined)
    bad("BAD_FIELD", `${where}: origin required`);
  if (ev.supersedes != null && typeof ev.supersedes !== "string")
    bad("BAD_FIELD", `${where}: supersedes must be an artId`);
  if (ev.type === "relinked" && !isObj(ev.file)) bad("BAD_FIELD", `${where}: file required`);
  if (ev.type === "deleted" || ev.type === "restored") {
    if (typeof ev.path !== "string" || !ev.path) bad("BAD_FIELD", `${where}: path required`);
    if (typeof ev.trashId !== "string" || !ev.trashId)
      bad("BAD_FIELD", `${where}: trashId required`);
  }
  if (ev.type === "enriched") {
    if (!isObj(ev.fields)) bad("BAD_FIELD", `${where}: fields object required`);
    if ("artId" in ev.fields) bad("BAD_FIELD", `${where}: fields may not change artId`);
    checkFields(ev.fields, `${where} fields`);
  }
  noSecrets(ev, where);
  return ev;
}

export function appendEvent(repoRoot, ev, { now = () => new Date(), fsLike = nodeFs } = {}) {
  const paths = registryPaths(repoRoot);
  const out = { v: 1, ...ev };
  if (!out.artId && (out.type === "created" || out.type === "observed")) out.artId = newArtId();
  if (out.type === "observed" && out.origin === undefined) out.origin = "unknown";
  out.at = new Date(now()).toISOString();
  validateEvent(out);
  const line = `${JSON.stringify(out)}\n`;
  fsLike.mkdirSync(paths.dir, { recursive: true });
  withLock(paths.lock, () => fsLike.appendFileSync(paths.events, line));
  return out;
}

// Reads only up to the last newline: a line a concurrent writer is still landing is left for the
// next read, so the returned offset always sits on a line boundary.
function readBuf(path, fsLike) {
  try {
    return fsLike.readFileSync(path);
  } catch (e) {
    // ENOTDIR: POSIX says that where Windows says ENOENT (a file sits where the directory belongs).
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return Buffer.alloc(0);
    throw e;
  }
}

function parseFrom(buf, fromOffset) {
  const end = buf.lastIndexOf(0x0a) + 1;
  const events = [];
  let skipped = 0;
  if (end > fromOffset)
    for (const line of buf.subarray(fromOffset, end).toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (isObj(ev) && EVENT_TYPES.includes(ev.type) && typeof ev.artId === "string")
          events.push(ev);
        else skipped++;
      } catch {
        skipped++;
      }
    }
  return { events, offset: Math.max(end, fromOffset), skipped };
}

export const readEvents = (repoRoot, { fromOffset = 0 } = {}) =>
  parseFrom(readBuf(registryPaths(repoRoot).events, nodeFs), fromOffset);

const headHash = (buf, len) => createHash("sha256").update(buf.subarray(0, len)).digest("hex");
// The 4 KB before the offset: a git merge that rewrites bytes the stored fold covered (a union
// merge inserting lines mid-file) changes them, so the stored records are not reused.
const tailHash = (buf, end) =>
  createHash("sha256")
    .update(buf.subarray(Math.max(0, end - HEAD_BYTES), end))
    .digest("hex");

function buildMaps(records, platform) {
  const byPath = new Map();
  const byMember = new Map();
  const bySha = new Map();
  // A superseded record never shadows its successor at the same path.
  const put = (key, rec) => {
    const cur = byPath.get(key);
    if (!cur || (cur.supersededBy && !rec.supersededBy)) byPath.set(key, rec);
  };
  for (const rec of records.values()) {
    if (!rec.file) continue;
    if (rec.file.path) put(pathKey(rec.file.path, platform), rec);
    if (rec.file.sha256) bySha.set(rec.file.sha256, [...(bySha.get(rec.file.sha256) ?? []), rec]);
    for (const mem of rec.file.members ?? []) {
      if (!mem?.path) continue;
      const k = pathKey(mem.path, platform);
      put(k, rec);
      const cur = byMember.get(k);
      if (!cur || (records.get(cur.artId)?.supersededBy && !rec.supersededBy))
        byMember.set(k, { artId: rec.artId, sha256: mem.sha256 ?? null });
    }
  }
  return { byPath, byMember, bySha };
}

function readStoredIndex(path, fsLike) {
  try {
    const raw = JSON.parse(fsLike.readFileSync(path, "utf8"));
    if (raw?.version !== INDEX_VERSION || !Array.isArray(raw.records)) return null;
    if (!Number.isInteger(raw.offset) || typeof raw.head !== "string") return null;
    return raw;
  } catch {
    return null; // absent, mid-replace or corrupt: rebuild from zero
  }
}

function publish(paths, body, fsLike) {
  const tmp = `${paths.index}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  try {
    fsLike.writeFileSync(tmp, body);
    fsLike.renameSync(tmp, paths.index);
    return true;
  } catch {
    try {
      fsLike.rmSync(tmp, { force: true });
    } catch {}
    return false; // a racing writer won or the target is busy: the in-memory fold still stands
  }
}

export function loadIndex(repoRoot, { fsLike = nodeFs, platform = process.platform } = {}) {
  const paths = registryPaths(repoRoot);
  const stored = readStoredIndex(paths.index, fsLike);
  const buf = readBuf(paths.events, fsLike);
  let base = new Map();
  let from = 0;
  if (stored && stored.offset <= buf.length) {
    const len = Math.min(stored.offset, HEAD_BYTES);
    if (headHash(buf, len) === stored.head && tailHash(buf, stored.offset) === stored.tail) {
      base = new Map(stored.records.map((r) => [r.artId, r]));
      from = stored.offset;
    }
  }
  const { events, offset, skipped } = parseFrom(buf, from);
  const records = foldEvents(events, base);
  const rebuilt = from === 0 && stored !== null && stored.offset !== 0;
  if (events.length > 0 || skipped > 0 || rebuilt || (!stored && offset > 0)) {
    const head = headHash(buf, Math.min(offset, HEAD_BYTES));
    const body = JSON.stringify({
      version: INDEX_VERSION,
      offset,
      head,
      tail: tailHash(buf, offset),
      records: [...records.values()],
    });
    publish(paths, body, fsLike);
  }
  return {
    records,
    ...buildMaps(records, platform),
    version: INDEX_VERSION,
    offset,
    folded: events.length,
    skipped,
  };
}
