// A mock pd-auth for tests (shipped test helper): an in-process node:http server on 127.0.0.1:0 with
// the pd-auth Worker's endpoint table and response shapes (paths, status codes, error codes), plus
// GitHub's `/<login>.keys`, reached by injected transport (`fetchFn`, `preload`), never by env var.
//
// users: {login: {id, keys: string[], allowlisted = true, status = "active", scopes?, dailyLimit?,
//   usedToday?}}. A login missing here is unknown to GitHub (.keys 404, identity-mismatch).
// sshAccept({login, nonce, public_key, signature}) decides whether a signature verifies.
// Mutable `state` drives the rest at run time: failWith ("unreachable" closes every connection),
// deviceFlow, interval (device poll seconds), now(), asn/country (sign-in meta), dropOk (drop that
// many 200 answers carrying a key, after issuing it), pollQueue (GitHub poll answers consumed first:
// "authorization_pending" | "slow_down" | "access_denied" | "expired_token"), invites {code: uses},
// approve(login?, loginId?), keyOf(login), setStatus(login, status), signins(login).
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { fixLine } from "./pd-key-reasons.mjs";
import { pdAuthTransport } from "./test-route-fetch.mjs";

const SERVICES = ["pd-gdk", "asset-bank", "templates"];
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_BODY = 2048;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const generateKey = () => {
  let out = "";
  for (const b of randomBytes(43)) out += ALPHABET[b % 62];
  return ["pdk", out].join("_");
};
const blobOf = (line) =>
  String(line ?? "")
    .trim()
    .split(/\s+/, 2)
    .join(" ");
const BAD = [400, { error: "bad-request" }];
const GONE = [410, { error: "device-code-expired" }];
const notString = (v, re) => typeof v !== "string" || !re.test(v);
const isStr = (v, max = 1500) => typeof v === "string" && v.length > 0 && v.length <= max;

export async function startMockPdAuth({
  users = {},
  deviceFlow = true,
  sshAccept = () => true,
  failWith = null,
} = {}) {
  const requests = [];
  const byKey = new Map(); // active key -> lowercased login
  const retired = new Set();
  const issued = new Map(); // lowercased login -> {key, key_id}
  const signinLog = new Map();
  const challenges = new Map(); // nonce hash -> {login, used, expires}
  const logins = new Map();
  const find = (login) => {
    const hit = Object.entries(users).find(
      ([n]) => n.toLowerCase() === String(login).toLowerCase(),
    );
    return hit ? { login: hit[0], ...hit[1] } : null;
  };

  const state = {
    users,
    failWith,
    deviceFlow,
    sshAccept,
    interval: 5,
    now: () => Date.now(),
    asn: 64496,
    country: "ZZ",
    dropOk: 0,
    pollQueue: [],
    invites: {},
    lastLoginId: null,
    approve(login, loginId = state.lastLoginId) {
      const l = logins.get(loginId);
      if (l) l.approvedAs = login ?? l.identifier;
    },
    keyOf: (login) => issued.get(String(login).toLowerCase()) ?? null,
    setStatus(login, status) {
      const u = find(login);
      if (u) users[u.login].status = status;
    },
    signins: (login) => [...(signinLog.get(String(login).toLowerCase()) ?? [])],
  };

  function issue(user, method, invite) {
    const lk = user.login.toLowerCase();
    let admitted = issued.has(lk) || user.allowlisted !== false;
    if (!admitted && invite && (state.invites[invite] ?? 0) > 0) {
      state.invites[invite]--;
      admitted = true;
    }
    if (!admitted) return [403, { error: "not-allowlisted" }];
    if (user.status === "removed") return [403, { error: "revoked" }];
    if (user.status === "suspended") return [403, { error: "suspended" }];
    if (!issued.has(lk)) {
      const key = generateKey();
      issued.set(lk, { key, key_id: sha(key).slice(0, 8) });
      byKey.set(key, lk);
    }
    const log = signinLog.get(lk) ?? [];
    const known = log.some((s) => s.asn === state.asn);
    const at = new Date(state.now()).toISOString();
    const flagged = method === "device" && !known;
    log.push({ method, at, country: state.country, asn: state.asn, flagged });
    signinLog.set(lk, log);
    const { key, key_id } = issued.get(lk);
    return [200, { key, key_id, login: user.login }];
  }

  const unauthorized = (reason, login) => [
    401,
    { error: "unauthorized", reason, fix: fixLine(reason, { login }) },
  ];
  function account(headers) {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? "");
    if (!m) return { res: unauthorized("unknown") };
    const lk = byKey.get(m[1]);
    if (!lk) return { res: unauthorized(retired.has(m[1]) ? "rotated" : "unknown") };
    const user = find(lk);
    if (user?.status === "removed") return { res: unauthorized("revoked", user.login) };
    if (user?.status === "suspended") return { res: unauthorized("suspended", user.login) };
    return { user, lk };
  }

  const routes = {
    "GET /health": () => [200, { status: "ok", service: "pd-auth", version: "mock" }],
    "POST /v1/login/challenge": (b) => {
      if (notString(b.login, LOGIN_RE)) return BAD;
      const nonce = randomBytes(32).toString("base64url");
      const c = { login: b.login.toLowerCase(), used: false, expires: state.now() + 120000 };
      challenges.set(sha(nonce), c);
      return [200, { nonce, expires_in: 120 }];
    },
    "POST /v1/login/ssh": (b) => {
      const { login, nonce, public_key, signature, invite } = b;
      if (notString(login, LOGIN_RE)) return BAD;
      if (!isStr(nonce) || !isStr(public_key) || !isStr(signature)) return BAD;
      const c = challenges.get(sha(nonce));
      if (!c || c.used || c.login !== login.toLowerCase() || c.expires <= state.now()) {
        return [401, { error: "nonce-invalid" }];
      }
      c.used = true;
      const user = find(login);
      if (!user?.keys?.length) return [401, { error: "no-ssh-key-on-github" }];
      if (!user.keys.some((k) => blobOf(k) === blobOf(public_key)))
        return [401, { error: "key-not-on-github" }];
      if (!state.sshAccept({ login, nonce, public_key, signature }))
        return [401, { error: "ssh-verify-failed" }];
      return issue(user, "ssh", invite);
    },
    "POST /v1/login/start": (b) => {
      if (!state.deviceFlow) return [503, { error: "device-flow-unavailable" }];
      if (notString(b.identifier, LOGIN_RE) || notString(b.verifier_hash, HASH_RE)) return BAD;
      const loginId = randomBytes(16).toString("hex");
      const now = state.now();
      const userCode = `MOCK-${1000 + logins.size}`;
      logins.set(loginId, {
        identifier: b.identifier,
        verifierHash: b.verifier_hash,
        invite: b.invite,
        status: "open",
        interval: state.interval,
        nextPollAt: now + state.interval * 1000,
        expiresAt: now + 900000,
        approvedAs: null,
      });
      state.lastLoginId = loginId;
      return [
        200,
        {
          login_id: loginId,
          user_code: userCode,
          verification_uri: "https://github.com/login/device",
          interval: state.interval,
          expires_in: 900,
        },
      ];
    },
    "POST /v1/login/poll": (b) => {
      if (!isStr(b.login_id, 256)) return BAD;
      const l = logins.get(b.login_id);
      const now = state.now();
      if (!l) return GONE;
      if (!isStr(b.verifier, 256) || sha(b.verifier) !== l.verifierHash)
        return [403, { error: "verifier-mismatch" }];
      if (l.status !== "open") return GONE;
      if (l.expiresAt <= now) {
        l.status = "expired";
        return GONE;
      }
      if (now < l.nextPollAt) return [429, { status: "slow_down", interval: l.interval }];
      l.nextPollAt = now + l.interval * 1000;
      const forced = state.pollQueue.shift();
      if (forced === "slow_down") {
        l.interval += 5;
        l.nextPollAt = now + l.interval * 1000;
        return [429, { status: "slow_down", interval: l.interval }];
      }
      if (forced === "access_denied") {
        l.status = "expired";
        return [403, { error: "access-denied" }];
      }
      if (forced === "expired_token") {
        l.status = "expired";
        return GONE;
      }
      if (forced === "authorization_pending" || !l.approvedAs) return [202, { status: "pending" }];
      l.status = "done";
      const user = find(l.approvedAs);
      if (!user || user.login.toLowerCase() !== l.identifier.toLowerCase())
        return [403, { error: "identity-mismatch" }];
      return issue(user, "device", l.invite);
    },
    "GET /v1/whoami": (_b, headers) => {
      const a = account(headers);
      if (a.res) return a.res;
      const { user, lk } = a;
      return [
        200,
        {
          login: user.login,
          key_id: issued.get(lk).key_id,
          scopes: user.scopes ?? SERVICES,
          status: user.status ?? "active",
          dailyLimit: user.dailyLimit ?? 3000,
          usedToday: user.usedToday ?? 0,
          signins: state.signins(lk).reverse().slice(0, 3),
        },
      ];
    },
    "POST /v1/rotate": (_b, headers) => {
      const a = account(headers);
      if (a.res) return a.res;
      const old = issued.get(a.lk);
      byKey.delete(old.key);
      retired.add(old.key);
      const key = generateKey();
      issued.set(a.lk, { key, key_id: sha(key).slice(0, 8) });
      byKey.set(key, a.lk);
      return [200, { key, key_id: issued.get(a.lk).key_id, login: a.user.login }];
    },
  };

  function answer(req, text) {
    const path = new URL(req.url, "http://mock").pathname;
    const keys = req.method === "GET" && /^\/([A-Za-z0-9-]+)\.keys$/.exec(path);
    if (keys) {
      const user = find(keys[1]);
      if (!user) return [404, "Not Found", path];
      return [200, user.keys?.length ? `${user.keys.join("\n")}\n` : "", path];
    }
    const route = routes[`${req.method} ${path}`];
    if (!route) return [404, { error: "not found" }, path];
    if (Buffer.byteLength(text) > MAX_BODY) return [413, { error: "too-large" }, path];
    let body = {};
    if (req.method === "POST") {
      try {
        body = JSON.parse(text || "null") ?? {};
      } catch {
        return [...BAD, path];
      }
    }
    return [...route(body, req.headers), path, body];
  }

  const server = createServer((req, res) => {
    if (state.failWith === "unreachable") return req.socket.destroy();
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      text += c;
    });
    req.on("end", () => {
      const [status, out, path, body] = answer(req, text);
      const entry = { method: req.method, path, headers: { ...req.headers }, status };
      requests.push({ ...entry, body: body ?? text });
      if (status === 200 && out?.key && state.dropOk > 0) {
        state.dropOk--;
        return req.socket.destroy();
      }
      const isText = typeof out === "string";
      res.writeHead(status, {
        "content-type": isText ? "text/plain" : "application/json; charset=utf-8",
      });
      res.end(isText ? out : JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    ...pdAuthTransport(url),
    state,
    requests,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
