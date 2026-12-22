// One PD sign-in step, shared by the CLI (`pd-key.mjs connect`), the agent and the Studio Keys page.
// Sign-in is website-only: the browser connect flow (lib/pd-key-connect.mjs) on the PlayDreams
// connect page, where the user picks Google or GitHub. Nothing from this machine's GitHub CLI or
// SSH login is read or sent (pd-key-website-only.test.mjs guards it). `switchAccount` asks the
// provider for its account picker; the current key keeps working until the new one is installed. A
// later call polls the grant in progress briefly. The flow makes a new device key on this machine
// and sends only its hash; a trial key is presented as the bearer so pd-auth retires it. The key
// lands in the user key file. No Result carries the key. Candidate records an older client's silent
// sign-in left behind (lib/pd-key-candidates.mjs) are still settled with whoami first: 200 installs
// it; unknown, suspended or no answer keeps it and stops. A restart settles a connect grant the same
// way before replacing it. An install goes ahead only while its candidate is on disk and no sign-out
// came since (the key file's signout_gen); a cancelled completion is revoked.

import { revokeSelf } from "./pd-auth-client.mjs";
import {
  discardKey,
  installGuard,
  listCandidates,
  recoverCandidates,
  removeCandidate,
  settleTombstones,
  supersedeCandidates,
} from "./pd-key-candidates.mjs";
import {
  connectPoll,
  connectStart,
  dropConnect,
  readConnect,
  recoverConnect,
} from "./pd-key-connect.mjs";
import { isPdKey, keyFilePath, keyIdOf, readKeyFile, withKeyFileLock } from "./pd-key-file.mjs";
import { afterKey, logout, saveKey } from "./pd-key-login.mjs";

export { readSilent } from "./pd-key-candidates.mjs";

const KEEP = [
  "ok",
  "reason",
  "login",
  "account",
  "provider",
  "kind",
  "key_id",
  "method",
  "url",
  "code",
  "mode",
  "expires_at",
  "fix",
  "recovering",
  "lines",
  "notes",
];
const safe = (r) =>
  Object.fromEntries(KEEP.filter((k) => r?.[k] !== undefined).map((k) => [k, r[k]]));

// Installs a confirmed left-over candidate and settles that candidate (`cand`, record `recPath`) only.
async function silentSignedIn(keyFile, k, method, cand, { root, env, run, notes, net, recPath }) {
  const done = await withKeyFileLock(keyFile, () => {
    const g = installGuard(keyFile, cand, recPath);
    const h = g === "owned" ? saveKey(keyFile, { ...k, kind: "device", method }, env, run) : null;
    removeCandidate(keyFile, cand);
    return g === "already" ? { hadKey: true } : h;
  });
  if (!done) {
    await discardKey(cand, { env, ...net });
    return { ok: false, reason: "cancelled", notes };
  }
  const { hadKey } = done;
  const lines = await afterKey({ root, env, keyFile, hadKey });
  const f = readKeyFile(keyFile);
  return {
    ok: true,
    reason: "ok",
    method,
    login: k.login,
    account: f.account,
    provider: f.provider,
    kind: "device",
    key_id: f.key_id,
    notes,
    lines,
  };
}

/**
 * Settles what earlier steps left: silent candidates, then an expired connect grant. Never starts
 * a sign-in. → null (nothing left), the install's ok Result, or { ok: false, reason, recovering }.
 */
export async function recoverStep(o = {}) {
  const { root, env = process.env, run, fetchFn } = o;
  const keyFile = o.keyFile ?? keyFilePath({ env });
  const net = fetchFn ? { fetchFn } : {};
  const install = (c, b) => {
    const k = { key: c.new_key, login: b.login, provider: b.provider };
    k.key_id = typeof b.key_id === "string" ? b.key_id : keyIdOf(c.new_key);
    k.account = b.account ?? b.display_name ?? b.login;
    const ctx = { root, env, run, notes: [], net, recPath: c.path };
    return silentSignedIn(keyFile, k, c.method, c.new_key, ctx);
  };
  const rec = await recoverCandidates(keyFile, { env, net, install });
  if (rec) return safe(rec);
  const p = readConnect(keyFile);
  if (!p?.device_code || Date.parse(p.expires_at) > Date.now()) return null;
  const r = await recoverConnect(keyFile, p, { root, env, run, fetchFn: fetchFn ?? fetch });
  return r.reason === "expired" ? null : safe(r);
}

/** True while something is left for recoverStep (a candidate, or an expired connect grant). */
export function needsRecovery(keyFile) {
  const p = readConnect(keyFile);
  const lapsed = Boolean(p?.device_code) && Date.parse(p.expires_at) <= Date.now();
  return lapsed || listCandidates(keyFile).length > 0;
}

/**
 * signInStep({ root, env, keyFile, run, fetchFn, client, label, noBrowser, switchAccount, restart,
 *   pollMs, sleep }) →
 *   { ok: true, method: "connect", account, provider, kind, key_id, lines } |
 *   { ok: false, reason: "pending", url, code, mode, expires_at } (open url / show code; call again) |
 *   { ok: false, reason, fix?, recovering?, notes }.
 * `restart` replaces a sign-in in progress, after settling its key.
 */
export async function signInStep(o = {}) {
  const { root, env = process.env, run, fetchFn, pollMs = 6000, client = "cli" } = o;
  const keyFile = o.keyFile ?? keyFilePath({ env });
  const net = fetchFn ? { fetchFn } : {};
  const rec = await recoverStep({ ...o, keyFile });
  if (rec && (!rec.ok || !o.switchAccount)) return rec;
  const live = readConnect(keyFile);
  if (o.restart && live?.device_code) {
    const r = await recoverConnect(keyFile, live, { root, env, run, fetchFn: fetchFn ?? fetch });
    if (r.ok && !o.switchAccount) return safe(r);
    if (!r.ok && r.reason !== "expired") return safe(r);
  }
  if (o.restart) await withKeyFileLock(keyFile, () => dropConnect(keyFile));
  if (readConnect(keyFile)?.device_code) {
    return safe(
      await connectPoll({ keyFile, root, env, run, ...net, budgetMs: pollMs, sleep: o.sleep }),
    );
  }
  await supersedeCandidates(keyFile, run);
  const s = await connectStart({
    keyFile,
    env,
    run,
    ...net,
    client,
    label: o.label,
    noBrowser: o.noBrowser,
    switchAccount: o.switchAccount,
  });
  return safe({ ...s, notes: s.notes ?? [] });
}

/**
 * Sign out of this device: a trial or device key is revoked with pd-auth (best effort), then the
 * key file keeps only install_id. A shared GitHub key (no kind) is only removed locally, because
 * other machines use it too. → { ok: true, reason: "ok", revoked, shared, notes, lines }.
 */
export async function signOut({ keyFile, env = process.env, fetchFn, run } = {}) {
  const cur = readKeyFile(keyFile) ?? {};
  const own = isPdKey(cur.key) && (cur.kind === "device" || cur.kind === "trial");
  const net = { env, ...(fetchFn ? { fetchFn } : {}) };
  const revoked = own ? await revokeSelf(cur.key, net).catch(() => false) : false;
  // Unsettled candidates become tombstones (logout): revoked or cancelled, never installed, and they
  // never block a new sign-in. One that neither answers now is kept for a later step to settle.
  const r = await withKeyFileLock(keyFile, () => {
    dropConnect(keyFile);
    return logout({ keyFile, run });
  });
  await settleTombstones(keyFile, net);
  const notes =
    own && !revoked
      ? [
          "[pd-key] note: pd-auth did not confirm the revoke; revoke this device on the account page",
        ]
      : [];
  return { ...r, revoked, shared: isPdKey(cur.key) && !own, notes };
}
