// Owned-process leases: cleanup never kills a process the harness did not start.
//
// A launcher records a LEASE for each long-lived child it starts — the pid plus the child's identity
// (lib/proc-identity.mjs) — in .playdreams/var/state/leases/<kind>/<id>.json. Cleanup from any later
// process kills only a lease whose live process still carries that identity:
//   owned        — identity matches: ours, killable
//   not-ours     — the pid now belongs to another process (reuse): never killed, lease dropped
//   unverifiable — an identity is unreadable on either side: reported, never killed, lease kept
//   gone         — the process exited: lease dropped
//
// CAPTURE. The identity is read while Node still holds the child; the lease is written only if the
// child's exit has not been observed by then. Until that exit is observed the pid cannot be reused
// (POSIX: libuv reaps the child and emits `exit` in one callback; Windows: Node holds the process
// handle), so the identity read belongs to our child. An observed exit writes no lease.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  pidAlive,
  posixSignalIfOurs,
  readIdentity,
  readIdentitySync,
  winKillIfOurs,
} from "./proc-identity.mjs";

export const LEASES_REL = ".playdreams/var/state/leases";
const SAFE = /^[A-Za-z0-9._-]{1,120}$/;
const safeName = (s) =>
  String(s)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .slice(0, 120) || "lease";

export const leaseDir = (root, kind) => join(root, LEASES_REL, safeName(kind));
export const leasePath = (root, kind, id) => join(leaseDir(root, kind), `${safeName(id)}.json`);

export function writeLease(root, lease) {
  const file = leasePath(root, lease.kind, lease.id);
  mkdirSync(leaseDir(root, lease.kind), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(lease, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

export function removeLease(root, kind, id) {
  try {
    rmSync(leasePath(root, kind, id), { force: true });
  } catch {
    /* already gone */
  }
}

const exitSeen = (child) => child.exitCode != null || child.signalCode != null;

/**
 * Record a lease for `child`. Resolves { written, reason?, lease? }. Never throws, never writes to
 * stdout. `group`: the child leads its own process group (a POSIX detached spawn).
 */
export async function captureLease(
  child,
  { root, kind, id, meta = {}, group = false, readIdentityFn = readIdentity, now = Date.now } = {},
) {
  const pid = child?.pid;
  if (!Number.isInteger(pid) || typeof child.once !== "function")
    return { written: false, reason: "no-pid" };
  let exited = exitSeen(child);
  let written = null;
  // Registered before any await, so it runs ahead of a caller's own exit handler (which may exit
  // the process): an exit seen before the write cancels it; one seen after spends the lease.
  child.once("exit", () => {
    exited = true;
    if (written) removeLease(root, written.kind, written.id);
  });
  if (exited) return { written: false, reason: "exited" };
  let identity = null;
  try {
    identity = await readIdentityFn(pid);
  } catch {
    identity = null;
  }
  // Synchronous from here to the write: nothing can observe an exit in between.
  if (exited || exitSeen(child)) return { written: false, reason: "exited" };
  const lease = {
    v: 1,
    kind: safeName(kind),
    id: safeName(id ?? pid),
    pid,
    identity,
    group: !!group,
    launcherPid: process.pid,
    startedAt: new Date(now()).toISOString(),
    meta,
  };
  try {
    writeLease(root, lease);
  } catch (e) {
    return { written: false, reason: `unwritable: ${e?.message ?? e}` };
  }
  written = lease;
  return { written: true, lease };
}

/** Every readable lease (optionally one kind). Corrupt or foreign files are skipped and named. */
export function readLeases(root, { kind } = {}) {
  const base = join(root, LEASES_REL);
  const leases = [];
  const skipped = [];
  if (!existsSync(base)) return { leases, skipped };
  const kinds = kind ? [safeName(kind)] : readdirSync(base).filter((k) => SAFE.test(k));
  for (const k of kinds) {
    const dir = join(base, k);
    let names = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".json"));
    } catch {
      continue;
    }
    for (const n of names) {
      try {
        const l = JSON.parse(readFileSync(join(dir, n), "utf8"));
        if (!Number.isInteger(l?.pid) || l.pid <= 0 || l.kind !== k || `${l.id}.json` !== n)
          throw new Error("not a lease");
        leases.push(l);
      } catch (e) {
        skipped.push({ file: join(dir, n), reason: e?.message ?? String(e) });
      }
    }
  }
  return { leases, skipped };
}

/** Non-killing verdict for one lease. */
export function checkLease(lease, { readSync = readIdentitySync, alive = pidAlive } = {}) {
  if (!alive(lease.pid)) return "gone";
  const now = readSync(lease.pid);
  if (now == null || !lease.identity) return alive(lease.pid) ? "unverifiable" : "gone";
  return now === lease.identity ? "owned" : "not-ours";
}

export function listLeases(root, opts = {}) {
  const { leases, skipped } = readLeases(root, opts);
  return {
    leases: leases.map((l) => ({ ...l, verdict: checkLease(l, opts.deps) })),
    skipped,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Kill one lease's process if (and only if) it is still ours. POSIX: SIGTERM through the checked
 * signal; SIGKILL only after a second checked signal once the grace period passes. Windows: one
 * compare-and-kill script. Resolves { verdict, killed }, plus `survivors: true` when only part of the
 * process tree could be ended.
 */
export async function closeLease(
  lease,
  {
    platform = process.platform,
    graceMs = 3_000,
    pollMs = 100,
    signalFn = (l, sig) => posixSignalIfOurs(l, sig, { platform }),
    winKillFn = (l) => winKillIfOurs(l),
    alive = pidAlive,
  } = {},
) {
  if (platform === "win32") {
    const r = winKillFn(lease);
    if (r === "survivors") return { verdict: "owned", killed: false, survivors: true };
    return { verdict: r === "signalled" ? "owned" : r, killed: r === "signalled" };
  }
  const first = signalFn(lease, "SIGTERM");
  if (first !== "signalled") return { verdict: first, killed: false };
  for (let waited = 0; waited < graceMs && alive(lease.pid); waited += pollMs) await sleep(pollMs);
  if (alive(lease.pid)) signalFn(lease, "SIGKILL"); // re-checked: a reused pid is never hit
  return { verdict: "owned", killed: true };
}

/**
 * Close every lease the harness still owns (optionally one kind). not-ours and gone leases are
 * dropped; unverifiable ones are kept and reported. Corrupt lease files are skipped.
 */
export async function closeOwned(root, { kind, ...deps } = {}) {
  const { leases, skipped } = readLeases(root, { kind });
  const results = [];
  for (const l of leases) {
    const r = await closeLease(l, deps);
    if (r.verdict !== "unverifiable") removeLease(root, l.kind, l.id);
    results.push({ kind: l.kind, id: l.id, pid: l.pid, ...r });
  }
  return { results, skipped };
}

/** The lease (any kind, or the given kinds) recorded for `pid`, or null. */
export function leaseForPid(root, pid, { kinds } = {}) {
  const all = kinds
    ? kinds.flatMap((k) => readLeases(root, { kind: k }).leases)
    : readLeases(root).leases;
  return all.find((l) => l.pid === pid) ?? null;
}
