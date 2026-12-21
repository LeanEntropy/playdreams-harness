// The browser connect flow, client side (sign-in plan §7). connectStart makes the new device key on
// this machine and writes it to the pending file (pd-key.json.pending, owner-only) BEFORE any network
// call, binds the loopback listener (127.0.0.1, port 0) unless approve mode applies, and starts a
// grant. connectPoll claims it: at once when the listener got the proof, else at the grant's
// interval (approve mode, or a loopback grant switched to "Finish with the code instead"). Only the
// key's hash is ever sent. A lost claim response is recovered by repeating the same claim; after
// the grant expires, by checking the pending key with whoami. A switch revokes the old device key
// only after the new one is installed. Used by the CLI, the agent and the Studio alike. No result
// ever carries a key. Every read-check-replace of the pending record runs under the key-file lock;
// a poll is bound to its own grant (device code + key) and applies an answer only while that grant
// still owns the record and the key file's signout_gen is unchanged (else the poll ends "cancelled").
// A proof's first claim goes at once and is recorded (proof_sent): later polls keep the deadline.
import { rmSync } from "node:fs";
import { authRequest, revokeSelf } from "./pd-auth-client.mjs";
import { RETIRED, settleByCancel } from "./pd-key-candidates.mjs";
import {
  ensureInstallId,
  generatePdKey,
  isPdKey,
  keyHash,
  keyIdOf,
  pendingPath,
  readKeyFile,
  signoutGen,
  withKeyFileLock,
  writeKeyFile,
} from "./pd-key-file.mjs";
import { deviceLabel, pickMode, safeLabel } from "./pd-key-label.mjs";
import { afterKey, saveKey } from "./pd-key-login.mjs";
import { closeListener, heldListener, openListener } from "./pd-key-loopback.mjs";

export { deviceLabel, pickMode, safeLabel } from "./pd-key-label.mjs";

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OLD_KEY_NOTE =
  "[pd-key] note: could not revoke the previous device key; revoke it on the account page";
const fail = (reason, extra = {}) => ({ ok: false, reason, notes: [], lines: [], ...extra });
const seconds = (v, dflt) => (Number.isFinite(v) && v > 0 ? v : dflt);
const iso = (ms) => new Date(ms).toISOString();
const expired = (p) => Date.parse(p.expires_at) <= Date.now();

/** The connect sign-in in progress (pending file with a new device key), or null. */
export function readConnect(keyFile) {
  const p = readKeyFile(pendingPath(keyFile));
  return p?.flow === "connect" && isPdKey(p.new_key) ? p : null;
}
const writeConnect = (keyFile, p, run) => writeKeyFile(pendingPath(keyFile), p, { run });
/** The record while it is still this grant's (same key, and same device code once it has one). */
const owned = (keyFile, own) => {
  const c = readConnect(keyFile);
  if (!c || c.new_key !== own.new_key) return null;
  return own.device_code && c.device_code !== own.device_code ? null : c;
};
/** Drops the connect record (only `newKey`'s, when given). Sync: call it under the lock. */
export function dropConnect(keyFile, newKey) {
  const cur = readConnect(keyFile);
  if (newKey && cur?.new_key !== newKey) return;
  closeListener(keyFile);
  if (cur) rmSync(pendingPath(keyFile), { force: true });
}

const pendingOf = (p) =>
  fail("pending", { url: p.url, code: p.user_code, mode: p.mode, expires_at: p.expires_at });

const bindFor = (keyFile, p, port, run) =>
  openListener({
    keyFile,
    port,
    grant: p.grant,
    expiresAt: p.expires_at,
    onProof: (proof) => {
      withKeyFileLock(keyFile, () => {
        const cur = owned(keyFile, p);
        if (cur) writeConnect(keyFile, { ...cur, proof }, run);
      }).catch(() => {});
    },
  });

/**
 * connectStart({ keyFile, env, fetchFn, run, client, label, noBrowser, switchAccount, platform }) →
 *   { ok: false, reason: "pending", url, code, mode, expires_at } | { ok: false, reason }.
 * `url` is the page to open (loopback) or to type in with `code` (approve). The caller settles any
 * earlier record first (signInStep); this replaces it.
 */
export async function connectStart(o = {}) {
  const { keyFile, env = process.env, fetchFn = fetch, run, client = "cli" } = o;
  const label = safeLabel(o.label ?? deviceLabel(client, { platform: o.platform }));
  const sw = o.switchAccount === true;
  const grant = {};
  let p = await withKeyFileLock(keyFile, () => {
    dropConnect(keyFile);
    const install_id = ensureInstallId(keyFile, { run });
    const rec = {
      flow: "connect",
      new_key: generatePdKey(),
      install_id,
      client,
      switch: sw,
      grant,
      gen: signoutGen(readKeyFile(keyFile)),
    };
    writeConnect(keyFile, rec, run);
    return rec;
  });
  let mode = pickMode({ noBrowser: o.noBrowser, env, platform: o.platform });
  const listener = mode === "loopback" ? await bindFor(keyFile, p, 0, run) : null;
  if (mode === "loopback" && !listener) mode = "approve";
  const body = { client, install_id: p.install_id, label, mode };
  if (listener) body.loopback_port = listener.port;
  const r = await authRequest("/v1/connect/start", { method: "POST", body, env, fetchFn });
  const b = r.body;
  if (r.status !== 200 || typeof b.device_code !== "string" || typeof b.user_code !== "string") {
    await withKeyFileLock(keyFile, () => dropConnect(keyFile, p.new_key));
    return fail(
      r.status === 0 || r.status === 503 ? "unreachable" : (b.reason ?? b.error ?? "unknown"),
    );
  }
  grant.grantId = typeof b.grant_id === "string" ? b.grant_id : undefined;
  grant.userCode = b.user_code;
  const expires_at = iso(Date.now() + seconds(b.expires_in, 600) * 1000);
  p = {
    ...p,
    mode,
    device_code: b.device_code,
    user_code: b.user_code,
    // A switch asks the /connect page for the provider's account picker (switch=1 on the URL; the
    // native start route takes no such field).
    url:
      sw && b.verification_uri_complete
        ? `${b.verification_uri_complete}&switch=1`
        : mode === "loopback"
          ? (b.verification_uri_complete ?? b.verification_uri)
          : b.verification_uri,
    interval: seconds(b.interval, 5),
    expires_at,
    ...(listener ? { loopback_port: listener.port } : {}),
  };
  const kept = await withKeyFileLock(keyFile, () => {
    const cur = owned(keyFile, { new_key: p.new_key });
    if (cur) writeConnect(keyFile, { ...p, ...(cur.proof ? { proof: cur.proof } : {}) }, run);
    return Boolean(cur);
  });
  if (!kept) return fail("cancelled");
  listener?.expireAt(expires_at);
  return pendingOf(p);
}

// Installs the grant's key, only while the grant still owns the record (or the key is in already).
// A grant cancelled or replaced meanwhile gets its issued key revoked instead: nobody holds it.
async function install(keyFile, p, b, { root, env, fetchFn, run }) {
  const done = await withKeyFileLock(keyFile, () => {
    const old = readKeyFile(keyFile) ?? {};
    if (old.key === p.new_key) return { old, already: true };
    const rec = owned(keyFile, p);
    if (!rec || (rec.gen ?? 0) !== signoutGen(old)) return null;
    const k = {
      key: p.new_key,
      key_id: typeof b.key_id === "string" ? b.key_id : keyIdOf(p.new_key),
      kind: "device",
      account: b.account ?? b.display_name ?? b.login,
      provider: b.provider,
      login: b.login,
      method: "connect",
    };
    saveKey(keyFile, k, env, run);
    dropConnect(keyFile, p.new_key);
    return { old };
  });
  if (!done) {
    await revokeSelf(p.new_key, { env, fetchFn }).catch(() => false);
    return fail("cancelled");
  }
  const { old } = done;
  const notes = [];
  if (!done.already && p.switch && old.kind === "device" && isPdKey(old.key)) {
    const gone = await revokeSelf(old.key, { env, fetchFn }).catch(() => false);
    if (!gone) notes.push(OLD_KEY_NOTE);
  }
  const lines = await afterKey({ root, env, keyFile, hadKey: done.already || isPdKey(old.key) });
  const f = readKeyFile(keyFile) ?? {};
  const pick = { key_id: f.key_id, account: f.account, provider: f.provider, kind: "device" };
  return { ok: true, reason: "ok", method: "connect", ...pick, notes, lines };
}

// After the grant expired, or before a restart replaces it: a working key (lost 200) installs; a
// retired one drops ("expired"); 401 unknown asks settleByCancel (cancelled → "expired", issued →
// install). Anything else (suspended, 403, 5xx, no terminal answer) stays in recovery, never deleted.
export async function recoverConnect(keyFile, p, ctx) {
  const net = { env: ctx.env, fetchFn: ctx.fetchFn };
  const w = await authRequest("/v1/whoami", { key: p.new_key, ...net });
  if (w.status === 200) return install(keyFile, p, w.body ?? {}, ctx);
  const reason = w.status === 401 ? w.body?.reason : undefined;
  let fate = RETIRED.has(reason) ? "drop" : "keep";
  if (reason === "unknown") {
    const s = await settleByCancel(p.new_key, p.install_id, net);
    if (s.fate === "install") return install(keyFile, p, s.body, ctx);
    fate = s.fate;
  }
  const why = reason === "suspended" ? "suspended" : "unreachable";
  if (fate === "keep") return fail(why, { recovering: true });
  await withKeyFileLock(keyFile, () => dropConnect(keyFile, p.new_key));
  return fail("expired");
}

// The wait before this poll's first claim: the persisted next_poll_at (a slow_down survives across
// requests and processes), else one interval (none with a proof), persisted so others wait too.
function firstPlan(keyFile, own, run) {
  const cur = owned(keyFile, own);
  if (!cur) return { gone: true };
  if (expired(cur)) return { expired: cur };
  const now = Date.now();
  const due = Date.parse(cur.next_poll_at ?? "");
  if (Number.isFinite(due)) return { cur, wait: Math.max(0, due - now), target: due };
  const wait = cur.proof && !cur.proof_sent ? 0 : seconds(cur.interval, 5) * 1000;
  writeConnect(keyFile, { ...cur, next_poll_at: iso(now + wait) }, run);
  return { cur, wait, target: now + wait };
}

/**
 * connectPoll({ keyFile, root, env, fetchFn, run, budgetMs, sleep }) →
 *   { ok: true, key_id, account, provider, kind: "device", method: "connect", lines, notes } |
 *   { ok: false, reason: "pending", url, code, mode } (budget spent; call again) |
 *   { ok: false, reason: "denied" | "expired" | "missing" | "cancelled" | <pd-auth reason> }.
 * In a new process, a loopback grant re-binds its recorded port.
 */
export async function connectPoll(o = {}) {
  const { keyFile, root, env = process.env, fetchFn = fetch, run } = o;
  const { budgetMs = 300000, sleep = realSleep } = o;
  const ctx = { root, env, fetchFn, run };
  const p0 = readConnect(keyFile);
  if (!p0?.device_code) return fail("missing");
  const own = { new_key: p0.new_key, device_code: p0.device_code };
  let listener = heldListener(keyFile);
  if (!listener && p0.mode === "loopback" && !p0.proof && p0.loopback_port) {
    listener = await bindFor(keyFile, p0, p0.loopback_port, run);
  }
  let spent = 0;
  let proof = null; // the listener's proof, once it arrived in this process
  const never = new Promise(() => {});
  // A proof not yet dispatched (proof_sent, under the grant lock, covers every call and process).
  const fresh = (cur) => Boolean((cur.proof ?? proof) && !cur.proof_sent);
  let plan = await withKeyFileLock(keyFile, () => firstPlan(keyFile, own, run));
  for (;;) {
    if (plan.gone) return fail("cancelled");
    if (plan.expired) return recoverConnect(keyFile, plan.expired, ctx);
    if (plan.wait > 0 && !fresh(plan.cur)) {
      if (spent + plan.wait > budgetMs) return pendingOf(plan.cur);
      const got = await Promise.race([
        sleep(plan.wait).then(() => null),
        plan.cur.proof ? never : (listener?.proof ?? never),
      ]);
      if (got) proof = got;
      spent += plan.wait;
    }
    // Recheck right before dispatch: another process may have moved the deadline (or ended the grant).
    const go = await withKeyFileLock(keyFile, () => {
      const cur = owned(keyFile, own);
      if (!cur) return { gone: true };
      if (expired(cur)) return { expired: cur };
      const due = Date.parse(cur.next_poll_at ?? "");
      if (!fresh(cur) && Number.isFinite(due) && due > plan.target) {
        return { cur, wait: due - plan.target, target: due };
      }
      const next = { ...cur, next_poll_at: iso(Date.now() + seconds(cur.interval, 5) * 1000) };
      if (cur.proof ?? proof) next.proof_sent = true;
      writeConnect(keyFile, next, run);
      return { claim: next };
    });
    if (!go.claim) {
      plan = go;
      continue;
    }
    const p = go.claim;
    const cur = readKeyFile(keyFile) ?? {};
    const body = { device_code: p.device_code, install_id: p.install_id };
    body.new_key_hash = keyHash(p.new_key);
    if (p.proof ?? proof) body.proof = p.proof ?? proof;
    const key = cur.kind === "trial" && isPdKey(cur.key) ? cur.key : undefined;
    const r = await authRequest("/v1/connect/claim", { method: "POST", body, key, env, fetchFn });
    if (r.status === 200) return install(keyFile, p, r.body, ctx);
    if ([0, 202, 429, 503].includes(r.status)) {
      // The same claim again (lost answers too), at the interval; a slow_down adds 5 s.
      plan = await withKeyFileLock(keyFile, () => {
        const now = owned(keyFile, own);
        if (!now) return { gone: true };
        let interval = seconds(now.interval, 5);
        if (r.status === 429) interval = Math.max(seconds(r.body.interval, 0), interval + 5);
        const target = Date.now() + interval * 1000;
        const next = { ...now, interval, next_poll_at: iso(target) };
        writeConnect(keyFile, next, run);
        return { cur: next, wait: interval * 1000, target };
      });
      continue;
    }
    if (r.status === 410) return recoverConnect(keyFile, p, ctx);
    await withKeyFileLock(keyFile, () => dropConnect(keyFile, p.new_key));
    if (r.status === 403) return fail("denied");
    return fail(r.body.reason ?? r.body.error ?? "unknown");
  }
}
