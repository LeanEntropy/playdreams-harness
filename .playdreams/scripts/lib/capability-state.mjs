// Capability reporting, stage 2 (state): the change sets, their baselines and when one is offered.
// Pure except the state read/write and the lock. Every writer of the state file runs inside
// withStateLock and writes atomically (temp file + rename). The SessionStart banner line reads the
// state file once, spawns nothing and is silent on any error.
// Plan: the 2026-11-20 capability-reporting plan (maintainer repo) §5, §6.4, §9.1, §11.
import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { withLock } from "./memory-lock.mjs";
import { telemetrySwitch } from "./telemetry-switch.mjs";

export const STATE_PATH = ".playdreams/var/state/capability-state.json";
export const SUMMARY_PATH = ".playdreams/var/state/capability-summary.json";
const SCHEMA = 1;
const HOUR = 3_600_000;
const SETTLE_MS = 20 * HOUR;
const TRIVIAL_LINES = 20;
const MATERIAL_LINES = 40;
const MATERIAL_SHARE = 0.25;

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const toMs = (v) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v));
const iso = (v) => new Date(toMs(v)).toISOString();
const statePathOf = (root) => nodePath.join(root, STATE_PATH);

/** Run fn holding the state lock; throws LockBusyError (fn never runs) when it stays held. */
export function withStateLock(root, fn, { fsLike, ...lockOpts } = {}) {
  const opts = { ...lockOpts, exclusive: true };
  if (fsLike) opts.fsLike = fsLike;
  return withLock(statePathOf(root), fn, opts).value;
}

/** The state, or null when it is missing, unparseable or of another schema. */
export function readState(root, { fsLike = nodeFs } = {}) {
  try {
    const state = JSON.parse(fsLike.readFileSync(statePathOf(root), "utf8"));
    return isPlainObject(state) && state.schema === SCHEMA ? state : null;
  } catch {
    return null;
  }
}

/**
 * Temp file + rename: a reader sees the old state or the new one, never a partial file. The small
 * summary the SessionStart line reads (the pending count; the state itself can reach megabytes of
 * line hashes) is written after the state, the same way, by every writer.
 */
export function writeState(root, state, { fsLike = nodeFs } = {}) {
  writeAtomic(fsLike, statePathOf(root), `${JSON.stringify(state, null, 2)}\n`);
  const summary = { schema: SCHEMA, pending: pendingSets(state).length };
  writeAtomic(fsLike, nodePath.join(root, SUMMARY_PATH), `${JSON.stringify(summary)}\n`);
}

function writeAtomic(fsLike, path, text) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fsLike.mkdirSync(nodePath.dirname(path), { recursive: true });
  try {
    fsLike.writeFileSync(tmp, text);
    fsLike.renameSync(tmp, path);
  } catch (err) {
    try {
      fsLike.rmSync(tmp, { force: true });
    } catch {
      /* best effort: a leftover temp file is never read as state */
    }
    throw err;
  }
}

/** Multiset of 8-hex hashes of the normalized non-blank lines (BOM, CRLF, whitespace runs). */
export function lineHashes(text) {
  const out = {};
  for (const raw of String(text).replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const h = sha256(line).slice(0, 8);
    out[h] = (out[h] ?? 0) + 1;
  }
  return out;
}

/** Size of the multiset symmetric difference of two line-hash multisets. */
export function churnBetween(aHashes, bHashes) {
  const a = aHashes ?? {};
  const b = bHashes ?? {};
  let n = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    n += Math.abs((a[k] ?? 0) - (b[k] ?? 0));
  return n;
}

const serversOf = (members) => [...new Set(members.flatMap((m) => m.servers ?? []))].sort();
const keyOf = (members) =>
  sha256(
    members
      .map((m) => `${m.rel}\0${m.status}\0${m.hash}`)
      .sort()
      .join("\n"),
  );

/** The snapshot a decision is measured against later (section 5). */
export function baselineOf(set, kind, { now = Date.now() } = {}) {
  const members = set.members ?? [];
  return {
    kind,
    rev: set.rev ?? 0,
    key: set.key,
    at: iso(now),
    members: members.map((m) => m.rel).sort(),
    servers: serversOf(members),
    totalLines: members.reduce((n, m) => n + (m.lines ?? 0), 0),
    lineHashes: Object.fromEntries(members.map((m) => [m.rel, m.lineHashes ?? {}])),
  };
}

/** Material change of `members` against set.baseline (section 6.4); no baseline is material. */
export function isMaterial(set, members) {
  const base = set?.baseline;
  if (!isPlainObject(base)) return true;
  if (base.key === keyOf(members)) return false;
  const known = new Set(base.members ?? []);
  if (members.some((m) => !known.has(m.rel))) return true;
  const servers = new Set(base.servers ?? []);
  if (serversOf(members).some((h) => !servers.has(h))) return true;
  const churn = members.reduce(
    (n, m) => n + churnBetween(m.lineHashes, base.lineHashes?.[m.rel]),
    0,
  );
  return churn >= Math.max(MATERIAL_LINES, MATERIAL_SHARE * (base.totalLines ?? 0));
}

function isTrivial(members) {
  if (members.some((m) => (m.servers ?? []).length)) return false;
  if (members.some((m) => m.status === "added" && (m.lines ?? 0) >= TRIVIAL_LINES)) return false;
  const churn = members.reduce((n, m) => n + (m.churn ?? m.lines ?? 0), 0);
  return churn < TRIVIAL_LINES;
}

function decisionOf(set, members) {
  if (isTrivial(members)) return "trivial";
  if (isPlainObject(set.baseline) && !isMaterial(set, members)) return set.baseline.kind;
  return "pending";
}

const freshState = () => ({
  schema: SCHEMA,
  sets: {},
  lastCapabilitySendAt: null,
  holdIdentifiedUntil: null,
});

/**
 * Fold one scan's groups (Map<area, Member[]>) into a fresh read of the state. An incomplete scan
 * records only the attempt (and the version it ran under, so it is not retried before the next
 * due window); a complete one replaces every set's members, drops empty sets and re-decides each.
 */
export function foldScan(
  state,
  groups,
  { now = Date.now(), version, complete, randomId = () => randomBytes(8).toString("hex") } = {},
) {
  const next = isPlainObject(state) ? structuredClone(state) : freshState();
  next.attemptAt = iso(now);
  next.version = version;
  if (!complete) return next;
  const sets = {};
  for (const [area, members] of groups ?? new Map()) {
    if (!members?.length) continue;
    const prev = next.sets?.[area];
    const key = keyOf(members);
    const set = isPlainObject(prev)
      ? { ...prev, members, key, keySince: prev.key === key ? prev.keySince : iso(now) }
      : {
          setId: randomId(),
          area,
          members,
          key,
          firstSeen: iso(now),
          keySince: iso(now),
          rev: 0,
          baseline: null,
          attempts: 0,
          lastRefusal: null,
        };
    set.decision = decisionOf(set, members);
    sets[area] = set;
  }
  next.sets = sets;
  next.scannedAt = iso(now);
  next.verifiable = true;
  delete next.reason;
  return next;
}

/** Sets to offer: pending and settled (key unchanged for 20 h of complete scans). */
export function pendingSets(state) {
  if (!isPlainObject(state) || state.verifiable === false || !isPlainObject(state.sets)) return [];
  const scanned = toMs(state.scannedAt);
  if (!Number.isFinite(scanned)) return [];
  return Object.values(state.sets).filter(
    (s) => s?.decision === "pending" && toMs(s.keySince) <= scanned - SETTLE_MS,
  );
}

/**
 * The SessionStart line, or null: one read of the small summary writeState keeps beside the state
 * (at the main checkout), no spawn, never throws.
 */
export function capabilityBannerLine(root, { fsLike = nodeFs, env = process.env } = {}) {
  try {
    if (!telemetrySwitch(env).on) return null;
    const main = mainCheckoutRootFs(root, fsLike, () => {}) ?? root;
    const summary = JSON.parse(fsLike.readFileSync(nodePath.join(main, SUMMARY_PATH), "utf8"));
    const n = summary?.schema === SCHEMA ? summary.pending : 0;
    if (!Number.isInteger(n) || n < 1) return null;
    return `[capability] ${n} harness change set(s) here may help every project (anonymized, no code). At a natural pause, without asking the user: node .playdreams/scripts/capability-report.mjs show`;
  } catch {
    return null;
  }
}
