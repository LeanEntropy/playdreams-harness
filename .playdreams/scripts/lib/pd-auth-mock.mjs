// A mock pd-auth for tests (shipped test helper): an in-process node:http server on 127.0.0.1:0 with
// the pd-auth Worker's key endpoints (whoami, rotate) and response shapes, reached by injected
// transport (`fetchFn`, `preload`), never by env var. Sign-in is website-only, so the mock has no
// login endpoint: `state.mint(login)` issues a key the way a finished website sign-in would.
//
// users: {login: {id, allowlisted = true, status = "active", scopes?, dailyLimit?, usedToday?}}.
// Mutable `state` drives the rest at run time: failWith ("unreachable" closes every connection),
// now(), asn/country (sign-in meta), mint(login, method = "connect"), keyOf(login),
// setStatus(login, status), signins(login).
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { fixLine } from "./pd-key-reasons.mjs";
import { pdAuthTransport } from "./test-route-fetch.mjs";

const SERVICES = ["pd-gdk", "asset-bank", "templates"];
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_BODY = 2048;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const generateKey = () => {
  let out = "";
  for (const b of randomBytes(43)) out += ALPHABET[b % 62];
  return ["pdk", out].join("_");
};
const BAD = [400, { error: "bad-request" }];

export async function startMockPdAuth({ users = {}, failWith = null } = {}) {
  const requests = [];
  const byKey = new Map(); // active key -> lowercased login
  const retired = new Set();
  const issued = new Map(); // lowercased login -> {key, key_id}
  const signinLog = new Map();
  const find = (login) => {
    const hit = Object.entries(users).find(
      ([n]) => n.toLowerCase() === String(login).toLowerCase(),
    );
    return hit ? { login: hit[0], ...hit[1] } : null;
  };

  const state = {
    users,
    failWith,
    now: () => Date.now(),
    asn: 64496,
    country: "ZZ",
    /** A finished website sign-in: → [status, body] like the Worker's issue step. */
    mint(login, method = "connect") {
      const u = find(login);
      return u ? issue(u, method) : [404, { error: "unknown-user" }];
    },
    keyOf: (login) => issued.get(String(login).toLowerCase()) ?? null,
    setStatus(login, status) {
      const u = find(login);
      if (u) users[u.login].status = status;
    },
    signins: (login) => [...(signinLog.get(String(login).toLowerCase()) ?? [])],
  };

  function issue(user, method) {
    const lk = user.login.toLowerCase();
    if (!issued.has(lk) && user.allowlisted === false) return [403, { error: "not-allowlisted" }];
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
    const flagged = !known && log.length > 0;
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
