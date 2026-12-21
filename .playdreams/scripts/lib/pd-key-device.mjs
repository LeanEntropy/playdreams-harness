// The device-approval sign-in (spec §7.3, method 2), split out of lib/pd-key-login.mjs for the line
// cap. `deviceStart` asks pd-auth for a code and leaves a pending file beside the key file (0600:
// it holds the verifier that alone can redeem the approval); `devicePoll` redeems it, honouring
// pd-auth's interval and slow_down, within a time budget. Neither returns or prints the key except
// `devicePoll`'s success value, which the caller writes to the key file and drops.
import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { authRequest } from "./pd-auth-client.mjs";
import { pendingPath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";

const POLL_ERRORS = new Set([
  "verifier-mismatch",
  "access-denied",
  "identity-mismatch",
  "not-allowlisted",
  "revoked",
  "suspended",
  "device-code-expired",
]);
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
const seconds = (v, dflt) => (Number.isFinite(v) && v >= 0 ? v : dflt);

export async function deviceStart({ login, invite, env, fetchFn, keyFile, run }) {
  const verifier = randomBytes(32).toString("base64url");
  const body = { identifier: login, verifier_hash: sha(verifier) };
  if (invite) body.invite = invite;
  const r = await authRequest("/v1/login/start", { method: "POST", body, env, fetchFn });
  if (r.status === 0) return fail("unreachable");
  if (r.status === 503) return fail("device-flow-unavailable");
  if (r.status !== 200 || typeof r.body.login_id !== "string") {
    return fail(POLL_ERRORS.has(r.body.error) ? r.body.error : "unknown");
  }
  const interval = seconds(r.body.interval, 5);
  const expiresIn = seconds(r.body.expires_in, 900);
  writeKeyFile(
    pendingPath(keyFile),
    {
      login_id: r.body.login_id,
      verifier,
      login,
      expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
      interval,
      url: r.body.verification_uri,
      code: r.body.user_code,
    },
    { run },
  );
  return { ok: false, reason: "pending", url: r.body.verification_uri, code: r.body.user_code };
}

export function readPending(keyFile) {
  const p = readKeyFile(pendingPath(keyFile));
  return p && typeof p.login_id === "string" && typeof p.verifier === "string" ? p : null;
}
export const dropPending = (keyFile) => rmSync(pendingPath(keyFile), { force: true });

// → {ok:true, key, key_id, login} | {ok:false, reason, login?, url?, code?}
export async function devicePoll({ env, fetchFn, keyFile, budgetMs = 100000, sleep = realSleep }) {
  const p = readPending(keyFile);
  if (!p) return fail("missing");
  const where = { login: p.login, url: p.url, code: p.code };
  if (Date.parse(p.expires_at) <= Date.now()) {
    dropPending(keyFile);
    return fail("device-code-expired", where);
  }
  let interval = seconds(p.interval, 5);
  let spent = 0;
  for (;;) {
    const wait = interval * 1000;
    if (spent + wait > budgetMs) return fail("pending", where);
    await sleep(wait);
    spent += wait;
    const body = { login_id: p.login_id, verifier: p.verifier };
    const r = await authRequest("/v1/login/poll", { method: "POST", body, env, fetchFn });
    if (r.status === 200 && r.body.key) {
      dropPending(keyFile);
      return { ok: true, key: r.body.key, key_id: r.body.key_id, login: r.body.login ?? p.login };
    }
    if (r.status === 202) continue;
    if (r.status === 429) {
      interval = Math.max(seconds(r.body.interval, interval + 5), interval);
      continue;
    }
    if (r.status === 0 || r.status === 503) return fail("unreachable", where);
    dropPending(keyFile);
    if (r.status === 410) return fail("device-code-expired", where);
    return fail(POLL_ERRORS.has(r.body.error) ? r.body.error : "unknown", where);
  }
}
