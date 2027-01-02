// CivCharts transport: one authenticated GET, its error mapping, the Retry-After/busy handling and
// the auth-probe gate (lib/civcharts-client.mjs is the only caller). The API blocks an IP for 15
// minutes after 10 bad keys in a minute, so a key nobody has verified is sent by exactly ONE caller
// at a time: one in-flight probe per process, and the store's exclusive lock file across processes.
// A rejected key stays blocked until its env file changes (a new fingerprint) or 24 h pass. When
// the auth state cannot be stored, an unverified key is not sent at all (fail safe).
//
// The key lives only in the header object of the request below. Every message leaving this module
// goes through redactSecrets().
import { redactSecrets } from "./redact-secrets.mjs";

export const BASE = "https://civcharts.com";
const TIMEOUT_MS = 15_000;
const RETRY_MAX_S = 10;
const COOLDOWN_DEFAULT_S = 60;
const BAD_KEY_MS = 24 * 60 * 60_000;
const PROBE_WAIT_MS = 5_000;
const PROBE_POLL_MS = 250;
const UNAVAILABLE_CODES = new Set(["busy", "apiOff", "rateLimit", "dailyLimit"]);

export class CivchartsError extends Error {
  constructor(kind, code, message) {
    super(`civcharts unavailable: ${code}: ${redactSecrets(String(message ?? ""))}`);
    this.kind = kind; // "unavailable" | "api"
    this.code = code;
  }
}
export const unavailable = (code, message) => new CivchartsError("unavailable", code, message);
export const apiError = (code, message) => new CivchartsError("api", code, message);

// Process memory: verified / rejected fingerprints, and the in-flight probe per fingerprint.
const memAuth = new Map();
const inflight = new Map();

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

function retryAfterS(headers) {
  const v = Number.parseInt(headers.get("retry-after") ?? "", 10);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

async function request(url, ctx, retried = false) {
  let res;
  try {
    res = await ctx.fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${ctx.key}`, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw unavailable("network", e?.name === "TimeoutError" ? "request timed out" : e?.message);
  }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400))
    throw apiError("redirect", `HTTP ${res.status}; redirects are not followed`);
  let body = null;
  try {
    body = JSON.parse(await res.text());
  } catch {}
  const code = body?.error?.code;
  const message = body?.error?.message ?? `HTTP ${res.status}`;
  if (res.status === 429 || res.status === 503) {
    const after = retryAfterS(res.headers);
    if (!retried && after !== null && after <= RETRY_MAX_S) {
      await ctx.sleep(after * 1000);
      return request(url, ctx, true);
    }
    ctx.store.setCooldown((after ?? COOLDOWN_DEFAULT_S) * 1000, code ?? "busy");
    return { status: res.status, error: unavailable(code ?? "busy", message) };
  }
  if (res.status >= 400 || body?.error) {
    const c = code ?? `http${res.status}`;
    const make = UNAVAILABLE_CODES.has(c) || res.status >= 500 ? unavailable : apiError;
    return { status: res.status, error: make(c, message) };
  }
  if (!body || typeof body !== "object") throw unavailable("badJson", "the response is not JSON");
  return { status: res.status, body, headers: res.headers };
}

function recordAuth(ctx, status, code) {
  let state = null;
  if (status === 401 || status === 403) state = "bad";
  else if ((status >= 200 && status < 300) || status === 400 || status === 404) state = "ok";
  if (!state) return; // 429/5xx prove nothing about the key
  memAuth.set(ctx.fpKey, { state, at: ctx.now(), code });
  ctx.store.writeAuth(state, ctx.fingerprint, code);
}

function knownState(ctx) {
  const mem = memAuth.get(ctx.fpKey);
  const file = ctx.store.readAuth();
  const disk = file?.fingerprint === ctx.fingerprint ? file : null;
  const s = [mem, disk].filter(Boolean).sort((a, b) => b.at - a.at)[0];
  if (!s) return null;
  if (s.state === "ok") return s;
  return ctx.now() - s.at < BAD_KEY_MS ? s : null;
}

const badKey = (s) =>
  unavailable(
    s.code ?? "badKey",
    "the key was rejected; fix CIVCHARTS_API_KEY (the block lifts when its env file changes, or after 24 h)",
  );

// "go" when the key is verified; "probe" when this caller holds the probe; throws otherwise.
async function authGate(ctx) {
  const deadline = ctx.now() + PROBE_WAIT_MS;
  for (;;) {
    const s = knownState(ctx);
    if (s?.state === "ok") return "go";
    if (s?.state === "bad") throw badKey(s);
    const p = inflight.get(ctx.fpKey);
    if (p) {
      await p;
      continue;
    }
    let got;
    try {
      got = ctx.store.acquireProbe();
    } catch (e) {
      throw unavailable("authState", `cannot store auth state (${e?.code ?? "error"})`);
    }
    if (got) return "probe";
    if (ctx.now() >= deadline)
      throw unavailable("authProbe", "auth probe in progress; retry shortly");
    await ctx.sleep(PROBE_POLL_MS);
  }
}

/** One GET through the cooldown and the auth gate → { status, body, headers } or throws. */
export async function send(url, ctx) {
  const c = ctx.store.cooldown();
  if (c)
    throw unavailable(
      c.code ?? "busy",
      `cooling down for ${Math.ceil((c.until - ctx.now()) / 1000)} s`,
    );
  const finish = (r) => {
    if (r.error) throw r.error;
    return r;
  };
  if ((await authGate(ctx)) === "go") return finish(await request(url, ctx));
  // This caller holds the probe lock. The in-flight entry is set before the first await, so a
  // concurrent call in this process waits for it instead of probing too.
  let release;
  inflight.set(
    ctx.fpKey,
    new Promise((r) => {
      release = r;
    }),
  );
  try {
    const r = await request(url, ctx);
    recordAuth(ctx, r.status, r.error?.code);
    return finish(r);
  } finally {
    ctx.store.releaseProbe();
    inflight.delete(ctx.fpKey);
    release();
  }
}

/** Test seam: forget the process-memory auth state. */
export function resetAuthMemory() {
  memAuth.clear();
  inflight.clear();
}

export { sleepDefault };
