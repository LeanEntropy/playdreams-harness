// The Keys page: sign in to PlayDreams (sign-in plan §13). One route, one action per request:
//   POST /api/settings/pd-signin  (page key)  { action: "probe" | "start" | "poll" | "switch" | "signout" }
//   -> { ok: true, state, account?, provider?, kind?, key_id?, login?, url?, code?, mode?, silent?,
//        consent?, source?, trial?, usage?, reason?, fix?, lines?, notes?, shared?, revoked? }
// state: "signed-out" | "pending" | "recovering" | "connected" | "trial" | "error". "recovering": an
// earlier sign-in's key is not settled yet (a lost answer, an expired grant); probe and poll run the
// whoami recovery, and start / switch run it before replacing anything. `source` other than "user-file"
// means the key comes from the OS env, .env or the publisher file and outranks the key file.
// probe also resumes a grant in progress (pending file + loopback listener survive a restart).
// The method order lives in lib/pd-key-signin.mjs alone; this route only calls it. Owner-only like
// the Keys routes: loopback, the link token AND the page key; never an MCP tool. The key never
// crosses this route: every answer is rebuilt from a fixed field list, never passed through.
// gh consent: probe always returns the gh disclosure (`consent`) while gh is not switched off, and
// the page shows it under the button; `start` tries gh only with `consentGh: true` in its body.
import { authRequest } from "../lib/pd-auth-client.mjs";
import { readConnect } from "../lib/pd-key-connect.mjs";
import { probeSilent } from "../lib/pd-key-detect.mjs";
import { readPending } from "../lib/pd-key-device.mjs";
import { keyFilePath } from "../lib/pd-key-file.mjs";
import { GH_CONSENT, ghDisabled } from "../lib/pd-key-gh.mjs";
import { resolvePdKey } from "../lib/pd-key-resolve.mjs";
import { needsRecovery, recoverStep, signInStep, signOut } from "../lib/pd-key-signin.mjs";
import { PD_USERS_ORIGIN } from "../lib/pd-origins.mjs";
import { checkRequest, secretsMatch } from "../sprite-studio-auth.mjs";
import { PAGE_KEY_HEADER } from "./approvals.mjs";
import { readJson } from "./live-json.mjs";
import { sendJson } from "./live-stream.mjs";

export const PD_SIGNIN_ROUTE = "/api/settings/pd-signin";
export const MANAGE_DEVICES_URL = `${PD_USERS_ORIGIN}/account#devices`;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const ACTIONS = new Set(["probe", "start", "poll", "switch", "signout"]);
const STR = ["account", "provider", "kind", "key_id", "login", "url", "code", "mode", "reason"];
const TRIAL_NUM = ["daysLeft", "callsLeft", "callsCap", "dailyCap", "usedToday"];
const POLL_MS = 6000; // one poll request waits at most one grant interval

const strs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : undefined);

/** The only shape that leaves this route: named string/number fields, never a whole object. */
export function pickAnswer(r = {}) {
  const out = { state: typeof r.state === "string" ? r.state : "error" };
  for (const k of STR) if (typeof r[k] === "string") out[k] = r[k];
  if (typeof r.fix === "string") out.fix = r.fix;
  if (r.silent === "gh" || r.silent === "ssh" || r.silent === null) out.silent = r.silent;
  if (typeof r.consent === "string") out.consent = r.consent;
  if (typeof r.source === "string") out.source = r.source;
  for (const k of ["lines", "notes"]) if (strs(r[k])?.length) out[k] = strs(r[k]);
  for (const k of ["shared", "revoked"]) if (typeof r[k] === "boolean") out[k] = r[k];
  if (r.usage && Number.isFinite(r.usage.usedToday)) {
    out.usage = { usedToday: r.usage.usedToday, dailyLimit: Number(r.usage.dailyLimit) || null };
  }
  if (r.trial && typeof r.trial === "object") {
    const t = {};
    for (const k of TRIAL_NUM) if (Number.isFinite(r.trial[k])) t[k] = r.trial[k];
    if (typeof r.trial.expiresAt === "string") t.expiresAt = r.trial.expiresAt;
    t.ended = r.trial.ended === true;
    out.trial = t;
  }
  return out;
}

// A sign-in step's Result → an answer state.
const stepState = (r) => ({
  ...r,
  state: r?.ok
    ? "connected"
    : r?.reason === "pending"
      ? "pending"
      : r?.recovering
        ? "recovering"
        : "error",
});

/**
 * createPdSigninRoutes({ ctx, home, env, osEnv, keyFile, fetchFn, run, remote, deps }) →
 * { handle(req, res) }. deps (tests): { step, recover, signOut, probe, resolve }.
 */
export function createPdSigninRoutes(o) {
  const { ctx, home, env = process.env, osEnv = env, fetchFn, run, remote } = o;
  const keyFile = o.keyFile ?? keyFilePath({ env });
  const d = o.deps ?? {};
  const step = d.step ?? signInStep;
  const recover = d.recover ?? recoverStep;
  const out = d.signOut ?? signOut;
  const probe = d.probe ?? probeSilent;
  const resolve = d.resolve ?? resolvePdKey;
  const addr = remote ?? ((req) => req.socket?.remoteAddress);
  const net = fetchFn ? { fetchFn } : {};
  const base = { root: home, env, keyFile, client: "studio", pollMs: POLL_MS, ...net };
  if (run) base.run = run;
  if (d.stepOpts) Object.assign(base, d.stepOpts);

  async function whoami() {
    const found = resolve({ root: home, osEnv, keyFile });
    if (!found?.key) return { state: "signed-out" };
    const w = await authRequest("/v1/whoami", { key: found.key, env, ...net });
    const b = w.body ?? {};
    const source = found.source;
    if (w.status !== 200) return { state: "signed-out", source, reason: b.reason ?? "unreachable" };
    const who = {
      account: b.display_name ?? b.login ?? undefined,
      provider: b.provider ?? undefined,
      kind: b.kind ?? undefined,
      key_id: b.key_id,
      login: b.login ?? undefined,
      source,
    };
    if (b.kind === "trial") return { ...who, state: "trial", trial: b.trial ?? { ended: true } };
    const usage = { usedToday: b.usedToday, dailyLimit: b.dailyLimit };
    return { ...who, state: "connected", usage, shared: b.kind === "cli" };
  }

  async function act(action, consentGh) {
    if (action === "probe") {
      const silent = await Promise.resolve(probe({ env, ...(run ? { run } : {}) })).catch(
        () => null,
      );
      // The disclosure whenever start can try gh, not only when this probe saw it logged in.
      const extra = { silent: silent ?? null, ...(ghDisabled(env) ? {} : { consent: GH_CONSENT }) };
      if (needsRecovery(keyFile)) {
        const r = await recover({ ...base });
        if (r?.ok) return { ...(await whoami()), ...extra, lines: r.lines, notes: r.notes };
        if (r) return { ...(await whoami()), ...extra, ...stepState(r), state: "recovering" };
      }
      const p = readConnect(keyFile);
      const now = await whoami();
      if (p?.device_code && Date.parse(p.expires_at) > Date.now()) {
        const pending = { url: p.url, code: p.user_code, mode: p.mode };
        return { ...now, ...extra, ...pending, state: "pending" };
      }
      return { ...now, ...extra };
    }
    if (action === "start") return stepState(await step({ ...base, restart: true, consentGh }));
    if (action === "switch") {
      return stepState(await step({ ...base, restart: true, switchAccount: true }));
    }
    if (action === "poll") {
      // Only a grant in progress is polled; a stale poll never starts a new sign-in.
      const live = readConnect(keyFile);
      if (live?.device_code && Date.parse(live.expires_at) > Date.now()) {
        return stepState(await step({ ...base }));
      }
      if (readPending(keyFile)) return stepState(await step({ ...base }));
      if (!needsRecovery(keyFile)) return { state: "error", reason: "missing" };
      const r = await recover({ ...base });
      return r ? stepState(r) : { state: "error", reason: "expired" };
    }
    const r = await out({ keyFile, env, ...net, ...(run ? { run } : {}) });
    return { ...r, state: "signed-out", ...(await whoami()) };
  }

  let busy = false;
  return {
    async handle(req, res) {
      if ((req.url ?? "").split("?")[0] !== PD_SIGNIN_ROUTE) return false;
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, code: "BAD_METHOD", error: "POST" });
        return true;
      }
      if (!LOOPBACK.has(addr(req))) {
        sendJson(res, 403, { ok: false, code: "NOT_LOOPBACK", error: "local only" });
        return true;
      }
      const a = checkRequest(req, { port: ctx.port, token: ctx.token });
      if (!a.ok) {
        sendJson(res, a.status, { ok: false, code: a.code, error: a.error });
        return true;
      }
      if (!secretsMatch(req.headers[PAGE_KEY_HEADER], ctx.pageKey)) {
        sendJson(res, 403, {
          ok: false,
          code: "BAD_PAGE_KEY",
          error: "this route needs the page key",
        });
        return true;
      }
      const b = (await readJson(req, 4 * 1024)) ?? {};
      if (!ACTIONS.has(b.action)) {
        sendJson(res, 400, { ok: false, code: "BAD_ACTION", error: [...ACTIONS].join(" | ") });
        return true;
      }
      if (busy) {
        sendJson(res, 409, { ok: false, code: "BUSY", error: "a sign-in step is already running" });
        return true;
      }
      busy = true;
      try {
        sendJson(res, 200, { ok: true, ...pickAnswer(await act(b.action, b.consentGh === true)) });
      } catch {
        sendJson(res, 500, { ok: false, code: "ERROR", error: "sign-in failed" });
      } finally {
        busy = false;
      }
      return true;
    },
  };
}
