// The per-install trial key (sign-in plan §8). ensureTrial() makes the key on this machine, writes it
// to the key file as `trial_pending` BEFORE any network call, and registers only its hash: POST
// /v1/trial {install_id} with the key as the bearer. A retry resends the same key and install id, so
// a lost response is recovered without a second key; on 200 the pending key becomes `key` with
// kind "trial" and expires_at. A refused mint is not an error to the user (the caller falls back to
// the offline copies). Never minted for test children, CI, PLAYDREAMS_TRIAL=off or a key file with
// no_trial (install --no-trial). No result ever carries the key.
import { authRequest } from "./pd-auth-client.mjs";
import {
  ensureInstallId,
  generatePdKey,
  isPdKey,
  keyIdOf,
  readKeyFile,
  withKeyFileLock,
  writeKeyFile,
} from "./pd-key-file.mjs";
import { resolvePdKey } from "./pd-key-resolve.mjs";

export const TRIAL_DAYS = 7;
const DAY_MS = 86400000;
const set = (v) => typeof v === "string" && v.trim() !== "";

/** True when no trial may be minted (env or the key file's no_trial flag). */
export function trialDisabled({ env = process.env, keyFile } = {}) {
  if (env.PLAYDREAMS_TEST_CHILD === "1" || set(env.CI)) return true;
  if (String(env.PLAYDREAMS_TRIAL ?? "").toLowerCase() === "off") return true;
  return Boolean(keyFile && readKeyFile(keyFile)?.no_trial === true);
}

const isoOf = (v, fallback) => {
  const t = typeof v === "number" ? v : Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
};

/**
 * ensureTrial({ keyFile, env, fetchFn, run, root, now, hooks }) →
 *   { ok: true, existing: true, kind } when a PD key is already set (any source; no request), |
 *   { ok: true, created: true, kind: "trial", key_id, expires_at } |
 *   { ok: false, reason } — "trial-off", "trial-exists" (pending key dropped), "unreachable" or
 *   pd-auth's refusal reason (pending key kept for an idempotent retry).
 * hooks.beforeReplace (tests): awaited under the lock, after the check and before the write.
 */
export async function ensureTrial({
  keyFile,
  env = process.env,
  fetchFn = fetch,
  run,
  root,
  now = Date.now,
  hooks = {},
} = {}) {
  const cur = readKeyFile(keyFile) ?? {};
  if (isPdKey(cur.key)) return { ok: true, existing: true, kind: cur.kind ?? null };
  if (root !== undefined && resolvePdKey({ root, osEnv: env, keyFile }).key) {
    return { ok: true, existing: true, kind: null };
  }
  if (trialDisabled({ env, keyFile })) return { ok: false, reason: "trial-off" };
  const { install_id, key } = await withKeyFileLock(keyFile, () => {
    const id = ensureInstallId(keyFile, { run });
    let k = readKeyFile(keyFile)?.trial_pending;
    if (!isPdKey(k)) {
      k = generatePdKey();
      writeKeyFile(keyFile, { ...readKeyFile(keyFile), trial_pending: k }, { run });
    }
    return { install_id: id, key: k };
  });
  const r = await authRequest("/v1/trial", {
    method: "POST",
    body: { install_id },
    key,
    env,
    fetchFn,
  });
  if (r.status === 0) return { ok: false, reason: "unreachable" };
  // Another process (Studio, the CLI) may have changed the file while the request was out: under
  // the key-file lock, re-read it and touch it only if it still holds THIS pending registration and
  // no key. A device key installed meanwhile always wins (its install takes the same lock).
  return withKeyFileLock(keyFile, async () => {
    const now2 = readKeyFile(keyFile) ?? {};
    const ours = now2.trial_pending === key && !isPdKey(now2.key);
    if (r.status !== 200) {
      const reason = r.body.reason ?? r.body.error ?? `http-${r.status}`;
      if (reason === "trial-exists" && now2.trial_pending === key) {
        await hooks.beforeReplace?.();
        const { trial_pending: _drop, ...rest } = now2;
        writeKeyFile(keyFile, rest, { run });
      }
      return { ok: false, reason };
    }
    if (!ours) return { ok: true, existing: true, kind: now2.kind ?? null, superseded: true };
    await hooks.beforeReplace?.();
    const expires_at = isoOf(
      r.body.expires_at,
      new Date(now() + TRIAL_DAYS * DAY_MS).toISOString(),
    );
    // A new key: the old key's `refused` record goes with the pending field.
    const { trial_pending: _done, refused: _old, ...rest } = now2;
    const key_id = keyIdOf(key);
    const issued_at = new Date(now()).toISOString();
    writeKeyFile(keyFile, { ...rest, key, key_id, kind: "trial", expires_at, issued_at }, { run });
    return { ok: true, created: true, kind: "trial", key_id, expires_at };
  });
}
