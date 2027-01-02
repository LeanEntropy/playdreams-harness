// Silent sign-in candidates left by an older client (its retired gh / SSH sign-in; this one never
// makes them: sign-in is website-only): one record per attempt, `<keyFile>.silent-<hash16>`
// (owner-only, via writeKeyFile; the name keeps the pd-key.json prefix the secret-read guard keys on),
// keyed by the candidate key's hash. They are still settled here, so a key pd-auth issued is never lost
// or left live, and the connect flow reuses settleByCancel.
// A later step settles a left-over candidate with a pinned whoami (judge): 200 installs it; a
// retired key (rotated, revoked) drops it; an "unknown" answer older than UNKNOWN_TTL_MS asks pd-auth
// for the terminal outcome (POST /v1/issuance/cancel, settleByCancel): "cancelled" drops it for good,
// "issued" installs it while this attempt still owns the record (else it is revoked), no answer keeps
// it. Anything else (suspended, 403, 5xx, no answer) keeps it. No local clock or newer local key ever
// drops one: local order says nothing about pd-auth's commit order. Each record carries the key
// file's signout_gen; an install goes ahead only while the record exists and the generation is the
// same (installGuard). A tombstone (a record from before a sign-out, marked signed_out by logout or
// with an older gen, or one superseded by a newer sign-in) never installs and never blocks: it is
// settled by revoke or cancel only, and kept for a later try while neither answers. A candidate
// kept for STUCK_MS past the 15-minute mark stops blocking; the next sign-in supersedes it.
// Round 2's single pending record (pd-key.json.pending, flow "silent") is moved to its per-key path
// under the lock (migrateLegacyPending) before any connect reserves .pending, then settled the same
// way; a retired device-code record there is dropped.
import { readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { authRequest, cancelIssuance, revokeSelf } from "./pd-auth-client.mjs";
import {
  isPdKey,
  keyHash,
  pendingPath,
  readKeyFile,
  signoutGen,
  withKeyFileLock,
  writeKeyFile,
} from "./pd-key-file.mjs";

// An unsettled candidate blocks a new sign-in until settled. After 15 min (far beyond any in-flight
// issuance; connect grants expire in 10) an "unknown" one is cancelled with pd-auth, never deleted.
// If no terminal answer comes for STUCK_MS more, it stops blocking (and is still tried later).
export const UNKNOWN_TTL_MS = 15 * 60 * 1000;
export const STUCK_MS = 60 * 60 * 1000;
export const RETIRED = new Set(["rotated", "revoked"]);
const BOUND_MIN = Math.round((UNKNOWN_TTL_MS + STUCK_MS) / 60000);
export const UNSETTLED = `[pd-key] note: pd-auth has not confirmed the last sign-in; its key is kept and checked on the next try (a new sign-in can start once it settles, or ${BOUND_MIN} min after that sign-in began)`;

export const candidatePath = (keyFile, newKey) =>
  `${keyFile}.silent-${keyHash(newKey).slice(0, 16)}`;
const valid = (p) => p?.flow === "silent" && isPdKey(p.new_key);
const mtime = (path) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/** Every unsettled candidate, oldest first: [{ method, new_key, created, path, install_id, tomb }]. */
export function listCandidates(keyFile) {
  const gen = signoutGen(readKeyFile(keyFile));
  const dir = dirname(keyFile);
  const prefix = `${basename(keyFile)}.silent-`;
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /^[0-9a-f]{16}$/.test(n.slice(prefix.length)));
    names = names.filter((n) => n.startsWith(prefix));
  } catch {
    /* no directory: no candidates */
  }
  const paths = names.map((n) => join(dir, n));
  const out = [];
  for (const path of [...paths, pendingPath(keyFile)]) {
    const p = readKeyFile(path);
    if (!valid(p)) continue;
    const own = basename(path) === basename(candidatePath(keyFile, p.new_key));
    if (!own && path !== pendingPath(keyFile)) continue;
    const created = Date.parse(p.created_at ?? "") || mtime(path);
    const tomb = p.signed_out === true || p.superseded === true || (p.gen ?? 0) !== gen;
    out.push({
      method: p.method,
      new_key: p.new_key,
      created,
      path,
      install_id: p.install_id,
      tomb,
    });
  }
  return out.sort((a, b) => a.created - b.created);
}

/** The newest unsettled candidate, or null. */
export const readSilent = (keyFile) => listCandidates(keyFile).at(-1) ?? null;

/** Stuck: kept STUCK_MS past the 15-minute mark (cancel never answered); it no longer blocks. */
export const isStuck = (c, now = Date.now()) => now - c.created > UNKNOWN_TTL_MS + STUCK_MS;

// A retired GitHub device-code record (the old `login --github-device`): a verifier, no key. Its
// poll route is retired, so it can never yield a key.
const isDeviceCode = (p) =>
  p && p.flow === undefined && typeof p.login_id === "string" && typeof p.verifier === "string";

/**
 * Under the lock (sync): clears `<keyFile>.pending` of an older client's records BEFORE the connect
 * flow reserves that slot. A silent record moves to its per-key candidate path with its age kept
 * (created_at, else the file's mtime) and its tombstone marks merged, so neither the record nor its
 * key is ever overwritten; a retired device-code record is dropped. → "moved" | "dropped" | null.
 */
export function migrateLegacyPending(keyFile, run) {
  const path = pendingPath(keyFile);
  const p = readKeyFile(path);
  if (isDeviceCode(p)) {
    rmSync(path, { force: true });
    return "dropped";
  }
  if (!valid(p)) return null;
  const dest = candidatePath(keyFile, p.new_key);
  const there = readKeyFile(dest);
  const created_at = p.created_at ?? new Date(mtime(path) || Date.now()).toISOString();
  const rec = { ...p, created_at };
  if (there?.new_key === p.new_key) {
    for (const k of ["signed_out", "superseded"]) if (there[k] === true) rec[k] = true;
  }
  writeKeyFile(dest, rec, run ? { run } : {});
  rmSync(path, { force: true });
  return "moved";
}

// Rewrites a record with `extra` merged in (sync, under the lock): it becomes a tombstone.
function mark(path, extra, run) {
  const rec = readKeyFile(path);
  if (valid(rec)) writeKeyFile(path, { ...rec, ...extra }, run ? { run } : {});
}

/**
 * Before a new sign-in starts: every live candidate left (only stuck ones get this far: a blocking
 * one stops the step first) is superseded, a tombstone (revoke or cancel only, never installed over
 * the new key).
 */
export const supersedeCandidates = (keyFile, run) =>
  withKeyFileLock(keyFile, () => {
    migrateLegacyPending(keyFile, run);
    for (const c of listCandidates(keyFile)) if (!c.tomb) mark(c.path, { superseded: true }, run);
  });

/**
 * Under the lock, before a silent install: "already" (the key is in: another completion installed
 * it), "owned" (the record at `recPath` still holds it and no sign-out came since), or null (cancelled).
 */
export function installGuard(keyFile, newKey, recPath = candidatePath(keyFile, newKey)) {
  const f = readKeyFile(keyFile) ?? {};
  if (f.key === newKey) return "already";
  const rec = readKeyFile(recPath);
  if (rec?.new_key !== newKey || (rec.gen ?? 0) !== signoutGen(f)) return null;
  return rec.signed_out === true || rec.superseded === true ? null : "owned";
}

/**
 * At logout (sync, under the lock): every silent record becomes a signed-out tombstone, kept so a
 * later step can still revoke or cancel its key; a connect or device grant (.pending) goes.
 */
export function markSignedOut(keyFile, run) {
  migrateLegacyPending(keyFile, run);
  for (const c of listCandidates(keyFile)) mark(c.path, { signed_out: true }, run);
  if (!valid(readKeyFile(pendingPath(keyFile)))) rmSync(pendingPath(keyFile), { force: true });
}

/** Removes this attempt's own record (sync; call it under the lock). */
export function removeCandidate(keyFile, newKey) {
  if (!isPdKey(newKey)) return;
  rmSync(candidatePath(keyFile, newKey), { force: true });
  if (readKeyFile(pendingPath(keyFile))?.new_key === newKey)
    rmSync(pendingPath(keyFile), { force: true });
}
export const dropCandidate = (keyFile, newKey) =>
  withKeyFileLock(keyFile, () => removeCandidate(keyFile, newKey));

/** One candidate's fate from whoami's answer `w` and the key file: install | drop | cancel | keep. */
export function judge(c, w, file = {}, now = Date.now()) {
  if (w.status === 200) return "install";
  if (file.key === c.new_key) return "drop"; // installed already (by another process)
  const reason = w.body?.reason;
  if (w.status === 401 && RETIRED.has(reason)) return "drop";
  if (w.status === 401 && reason === "unknown" && now - c.created > UNKNOWN_TTL_MS) return "cancel";
  return "keep";
}

/**
 * The terminal outcome of an uncertain key (no install_id: no answer). → { fate: "drop" } (cancelled
 * for good, or issued and retired since) | { fate: "install", body } (issued: whoami's body when it
 * answers, else just its key_id) | { fate: "keep", reason } (no terminal answer).
 */
export async function settleByCancel(newKey, installId, { env, ...net } = {}) {
  const c = installId ? await cancelIssuance(keyHash(newKey), installId, { env, ...net }) : null;
  if (!c) return { fate: "keep", reason: "unreachable" };
  if (c.outcome === "cancelled") return { fate: "drop" };
  const w = await authRequest("/v1/whoami", { key: newKey, env, ...net });
  if (w.status === 200) return { fate: "install", body: w.body ?? {} };
  if (w.status === 401 && RETIRED.has(w.body?.reason)) return { fate: "drop" };
  return { fate: "keep", reason: "unconfirmed" }; // issued, identity unconfirmed: whoami next step
}

/** A tombstone's key: revoked if issued, cancelled if not. → true once settled (drop the record). */
export async function settleTombstone(c, installId, net = {}) {
  const revoke = () => revokeSelf(c.new_key, net).catch(() => false);
  if (await revoke()) return true;
  const x = installId ? await cancelIssuance(keyHash(c.new_key), installId, net) : null;
  if (x?.outcome === "cancelled") return true;
  if (x?.outcome !== "issued") return false;
  if (await revoke()) return true;
  const w = await authRequest("/v1/whoami", { key: c.new_key, ...net });
  return w.status === 401 && RETIRED.has(w.body?.reason);
}

/** Settles every tombstone it can (best effort; network outside the lock). → how many are left. */
export async function settleTombstones(keyFile, net = {}) {
  let left = 0;
  for (const c of listCandidates(keyFile).filter((x) => x.tomb)) {
    const id = c.install_id ?? readKeyFile(keyFile)?.install_id;
    if (await settleTombstone(c, id, net)) await dropCandidate(keyFile, c.new_key);
    else left++;
  }
  return left;
}

const reasonOf = (w) =>
  w.status === 0 || w.status >= 500
    ? "unreachable"
    : w.body?.reason === "suspended"
      ? "suspended"
      : "unsettled";

/**
 * Settles every left-over candidate, newest first; tombstones first, by revoke or cancel only.
 * `install(c, body)` installs a confirmed one (guarded) and returns the step's Result; a cancelled
 * install ({ reason: "cancelled" }) moves on. → that Result, an unsettled Result ({ ok: false,
 * reason, recovering: true, notes }) while a blocking candidate is kept, or null (none blocks).
 */
export async function recoverCandidates(keyFile, { env, net = {}, install, now = Date.now }) {
  await withKeyFileLock(keyFile, () => migrateLegacyPending(keyFile));
  await settleTombstones(keyFile, { env, ...net });
  let kept = null;
  for (const c of listCandidates(keyFile).reverse()) {
    if (c.tomb) continue;
    let w = await authRequest("/v1/whoami", { key: c.new_key, env, ...net });
    let v = await withKeyFileLock(keyFile, () => {
      const file = readKeyFile(keyFile) ?? {};
      const verdict = judge(c, w, file, now());
      if (verdict === "drop") removeCandidate(keyFile, c.new_key);
      c.install_id ??= file.install_id;
      return verdict;
    });
    if (v === "cancel") {
      const s = await settleByCancel(c.new_key, c.install_id, { env, ...net });
      if (s.fate === "drop") await dropCandidate(keyFile, c.new_key);
      const why = s.reason === "unconfirmed" ? { status: 401 } : { status: 0 };
      [v, w] = s.fate === "install" ? ["install", { body: s.body }] : [s.fate, why];
    }
    if (v === "install") {
      const r = await install(c, w.body ?? {});
      if (r?.reason !== "cancelled") return r;
    }
    if (v === "keep" && !isStuck(c, now())) kept ??= w;
  }
  if (!kept) return null;
  return { ok: false, reason: reasonOf(kept), recovering: true, notes: [UNSETTLED] };
}

/** Drops a cancelled completion's key: revoked with pd-auth (best effort), never installed. */
export const discardKey = (newKey, net) => revokeSelf(newKey, net).catch(() => false);
