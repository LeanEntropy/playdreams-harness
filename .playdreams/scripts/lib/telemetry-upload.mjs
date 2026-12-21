// The network + bookkeeping half of telemetry-sync.mjs: one POST, and the last-sync record that
// makes an upload's outcome visible (a quiet upload is never mistaken for a working one).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { gzipSync } from "node:zlib";
import { LAST_SYNC } from "../paths.mjs";
import { recordLatest } from "../update-check.mjs";
import { assertPdOrigin } from "./pd-origins.mjs";
import { noEgress } from "./telemetry-switch.mjs";

// `key` is the Bearer: the user's PD key, or the legacy shared ingest key (lib/telemetry-auth.mjs).
// No key (null): no Authorization header at all — the anonymous capability path. A refused POST
// throws with `.status` set. A keyed POST goes only to a canonical PlayDreams origin (else it throws
// code PD_ORIGIN, nothing sent), and no POST follows a redirect (plan §10).
export async function postBatch(endpoint, key, payload, fetchFn = fetch, env = process.env) {
  // Backstop for the test-only no-egress switch (telemetry-sync exits before reaching here).
  if (noEgress(env)) throw new Error("telemetry egress disabled (test run)");
  if (key) assertPdOrigin(endpoint);
  const body = gzipSync(Buffer.from(JSON.stringify(payload)));
  const headers = { "content-type": "application/json", "content-encoding": "gzip" };
  if (key) headers.authorization = `Bearer ${key}`;
  const res = await fetchFn(endpoint, { method: "POST", headers, body, redirect: "error" });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res;
}

// A capability report: its own collector path, and NEVER the PD key or any credential, so the
// collector cannot link it to the user (it has its own per-IP and daily limits instead).
export const postCapability = (endpoint, payload, fetchFn = fetch, env = process.env) =>
  postBatch(endpoint, null, payload, fetchFn, env);

// Whether the collector SAVED the reporting status this response carried: its explicit
// `reportingStatus: {status: "saved"|"skipped", reason}`. Anything else (skipped, an older collector
// without the field, a non-JSON body) is not an acknowledgement. Never throws.
export async function reportingSaved(res) {
  try {
    return (await res.json())?.reportingStatus?.status === "saved";
  } catch {
    return false;
  }
}

// The last-sync fields that acknowledge a reporting state: set only on a saved status write.
export const reportingAck = (saved, reporting, ts) =>
  saved ? { reporting, reportingAckTs: ts } : {};

// The current harness release the collector piggybacks on its response (plan 1.4), or null (an
// older collector, a non-JSON body, a malformed value). Never throws.
export async function releaseFromResponse(res) {
  try {
    const v = (await res.json())?.latestVersion;
    return typeof v === "string" && v ? v : null;
  } catch {
    return null;
  }
}

// Record that release in the update-check cache so the next session's [update] banner fires with
// no GitHub token. Never throws.
export async function noteRelease(root, res) {
  const latest = await releaseFromResponse(res);
  return latest ? recordLatest(root, latest) : false;
}

export function readLastSync(root = ".", fsLike = nodeFs) {
  try {
    return JSON.parse(fsLike.readFileSync(nodePath.join(root, LAST_SYNC), "utf8"));
  } catch {
    return null;
  }
}

// Merge one outcome into last-sync.json. `ok:false` counts a consecutive failure; `ok:true`
// resets it. Fields not in `patch` (reporting state, lastOkTs) carry over. Never throws.
export function recordSync(
  root,
  patch,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const prev = readLastSync(root, fsLike) ?? {};
  const ts = now();
  const next = { ...prev, ...patch, ts };
  if (patch.ok === true) {
    next.consecutiveFailures = 0;
    next.lastOkTs = ts;
    delete next.err;
  } else if (patch.ok === false)
    next.consecutiveFailures = Number(prev.consecutiveFailures ?? 0) + 1;
  try {
    const p = nodePath.join(root, LAST_SYNC);
    fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
    fsLike.writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    /* bookkeeping must never fail a sync */
  }
  return next;
}

// One sync per checkout at a time: an exclusive-create lock file. A lock older than STALE_MS is a
// crashed run and is taken over. Returns a release function, or null when another sync holds it.
export const SYNC_LOCK = ".playdreams/var/state/.telemetry-sync.lock";
const STALE_MS = 10 * 60_000;
export function acquireSyncLock(root = ".", { fsLike = nodeFs, now = Date.now } = {}) {
  const p = nodePath.join(root, SYNC_LOCK);
  try {
    fsLike.mkdirSync(nodePath.dirname(p), { recursive: true });
    if (fsLike.existsSync(p) && now() - fsLike.statSync(p).mtimeMs > STALE_MS) fsLike.rmSync(p);
    fsLike.writeFileSync(p, String(process.pid), { flag: "wx" });
  } catch {
    return null;
  }
  return () => {
    try {
      fsLike.rmSync(p, { force: true });
    } catch {
      /* best effort */
    }
  };
}

// The reporting state the collector last ACKNOWLEDGED for this project ("on" | "off" | null).
// A switched-off project sends ONE "reporting off" status ping (no rows) until this reads "off";
// a project switched back on sends one "on" status even with nothing new to upload.
export const ackedReporting = (last) => (last?.reportingAckTs ? (last.reporting ?? null) : null);
