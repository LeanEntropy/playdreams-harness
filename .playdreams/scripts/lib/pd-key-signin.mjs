// One PD sign-in step, shared by the CLI (`pd-key.mjs connect`), the agent and the Studio Keys page.
// The method ORDER lives here, in signInStep alone (sign-in plan §1.4): silent `gh` CLI token, then
// an SSH key on GitHub, then the browser connect flow (lib/pd-key-connect.mjs). `switchAccount`
// skips both silent methods and asks the provider for its account picker; the current key keeps
// working until the new one is installed. A later call polls the grant in progress briefly. Every
// path makes a new device key on this machine and sends only its hash; a trial key is presented as
// the bearer so pd-auth retires it. The key lands in the user key file. No Result carries the key.
// An unfinished GitHub device-flow sign-in from an older client is still polled to its end.
// gh runs only with `consentGh: true` (the user saw GH_CONSENT and agreed). gh and SSH save their
// candidate key as their own record (lib/pd-key-candidates.mjs) BEFORE the request; a lost or 5xx
// answer keeps it, and every later step settles left-over candidates with whoami first: 200 installs
// it; unknown, suspended or no answer keeps it and stops (a new candidate only once the old one is
// settled or cancelled with pd-auth). A restart settles a connect grant the same way before replacing
// it. An install goes ahead only while its candidate is on disk and no sign-out came since (the key
// file's signout_gen); a cancelled completion is revoked, one installed already is idempotent.

import { revokeSelf } from "./pd-auth-client.mjs";
import {
  claimCandidate,
  discardKey,
  dropCandidate,
  installGuard,
  listCandidates,
  recoverCandidates,
  removeCandidate,
  settleTombstones,
  UNSETTLED,
} from "./pd-key-candidates.mjs";
import {
  connectPoll,
  connectStart,
  deviceLabel,
  dropConnect,
  readConnect,
  recoverConnect,
  safeLabel,
} from "./pd-key-connect.mjs";
import { detectLogin } from "./pd-key-detect.mjs";
import { dropPending, readPending } from "./pd-key-device.mjs";
import {
  ensureInstallId,
  generatePdKey,
  isPdKey,
  keyFilePath,
  keyIdOf,
  readKeyFile,
  withKeyFileLock,
} from "./pd-key-file.mjs";
import { ghDisabled, ghMethod } from "./pd-key-gh.mjs";
import { afterKey, loginWait, logout, saveKey } from "./pd-key-login.mjs";
import { sshMethod } from "./pd-key-ssh.mjs";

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

// Installs a confirmed key and settles this attempt's own candidate (`cand`, record `recPath`) only.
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

// One silent method with its own candidate saved first; it goes only on a settled refusal.
async function silentTry(keyFile, method, fn, args, run) {
  if (!(await claimCandidate(keyFile, method, args.newKey, run))) {
    return { ok: false, reason: "unsettled", indeterminate: true };
  }
  const r = await fn(args);
  if (!r.ok && !r.indeterminate) await dropCandidate(keyFile, args.newKey);
  return r;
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
 *   pollMs, login, invite, detect, gh, ssh, sleep, consentGh }) →
 *   { ok: true, method: "gh" | "ssh" | "connect" | "device", account, provider, kind, key_id, lines } |
 *   { ok: false, reason: "pending", url, code, mode, expires_at } (open url / show code; call again) |
 *   { ok: false, reason, fix?, recovering?, notes }.
 * `restart` replaces a sign-in in progress, after settling its key. `login` (GitHub username for
 * SSH) is optional: the remembered identity, then detectLogin, fill it in; none → SSH is skipped.
 */
export async function signInStep(o = {}) {
  const { root, env = process.env, run, fetchFn, invite, pollMs = 6000, client = "cli" } = o;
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
  if (o.restart) {
    await withKeyFileLock(keyFile, () => {
      dropConnect(keyFile);
      if (readPending(keyFile)) dropPending(keyFile);
    });
  }
  if (readConnect(keyFile)?.device_code) {
    return safe(
      await connectPoll({ keyFile, root, env, run, ...net, budgetMs: pollMs, sleep: o.sleep }),
    );
  }
  if (readPending(keyFile)) {
    return safe(await loginWait({ root, env, keyFile, run, ...net, budgetMs: pollMs }));
  }
  const notes = [];
  if (!o.switchAccount) {
    const cur = readKeyFile(keyFile) ?? {};
    const trialKey = cur.kind === "trial" && isPdKey(cur.key) ? cur.key : undefined;
    const install_id = await withKeyFileLock(keyFile, () => ensureInstallId(keyFile, { run }));
    const label = safeLabel(o.label ?? deviceLabel(client));
    const base = { install_id, label, trialKey, env, ...(run ? { run } : {}), ...net };
    const stopOn = (r) =>
      r.indeterminate || r.terminal
        ? { ok: false, reason: r.reason, notes: r.indeterminate ? [...notes, UNSETTLED] : notes }
        : null;
    const ctx = { root, env, run, notes, net };
    if (o.consentGh === true && !ghDisabled(env)) {
      const args = { ...base, newKey: generatePdKey() };
      const gh = await silentTry(keyFile, "gh", o.gh ?? ghMethod, args, run);
      if (gh.ok) return safe(await silentSignedIn(keyFile, gh, "gh", args.newKey, ctx));
      if (gh.note) notes.push(gh.note);
      if (stopOn(gh)) return stopOn(gh);
    }
    const login = await loginFor(o, keyFile, root, run);
    if (login) {
      const args = { ...base, login, invite, newKey: generatePdKey() };
      const ssh = await silentTry(keyFile, "ssh", o.ssh ?? sshMethod, args, run);
      if (ssh.ok) return safe(await silentSignedIn(keyFile, ssh, "ssh", args.newKey, ctx));
      if (ssh.note) notes.push(ssh.note);
      if (stopOn(ssh)) return stopOn(ssh);
    }
  }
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
  return safe({ ...s, notes: [...notes, ...(s.notes ?? [])] });
}

async function loginFor(o, keyFile, root, run) {
  const given = typeof o.login === "string" && o.login.trim() ? o.login.trim() : null;
  const known = given ?? readKeyFile(keyFile)?.identity?.login ?? null;
  if (known) return known;
  const detect = o.detect ?? detectLogin;
  return (await Promise.resolve(detect({ root, run })).catch(() => null))?.login ?? null;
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
