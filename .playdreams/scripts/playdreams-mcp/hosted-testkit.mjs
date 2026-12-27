// A fake hosted MCP upstream for the hosted-forward suites (imported by *.test.mjs only, never by
// the server): node:http on 127.0.0.1, Streamable HTTP shaped. Never a real PlayDreams service.
// The PD key goes only to canonical origins (plan §10), so a keyed test addresses the fake by its
// canonical `pdUrl` and injects `fetchImpl` (or `routeUpstreams` for several, or
// `upstreamPreload` for a spawned server), which routes that origin to the loopback `url`.
import { createServer } from "node:http";
import { PD_GDK_ORIGIN } from "../lib/pd-origins.mjs";
import { routeFetch, routePreload } from "../lib/test-route-fetch.mjs";

/**
 * fakeUpstream({ tools, pageSize, sse, sessionId, status, onCall, key }) → { url, requests, set(),
 * close() }. `requests` records one row per POST: { method, auth, accept, sessionId }. `status` maps
 * a JSON-RPC method to a forced HTTP status. `onCall(name, args)` answers tools/call (a result, or
 * `{ error: { code, message } }`). `key` is the bearer the fake accepts (else 401). `origin` is
 * the canonical origin it stands in for (`pdUrl` = origin + /mcp). `statusBody` is the body of a
 * forced status (default `{ error: "forced" }`); `headers` are added to every answer.
 */
export async function fakeUpstream({ origin = PD_GDK_ORIGIN, ...opts } = {}) {
  const o = {
    tools: [],
    pageSize: 0,
    sse: false,
    sessionId: null,
    status: {},
    statusBody: { error: "forced" },
    headers: {},
    key: null,
    onCall: (name) => ({ content: [{ type: "text", text: `called ${name}` }] }),
    ...opts,
  };
  const requests = [];
  const send = (res, code, msg, sid) => {
    const headers = { ...o.headers };
    if (sid) headers["mcp-session-id"] = sid;
    if (msg === undefined) {
      res.writeHead(code, headers).end();
      return;
    }
    if (o.sse) {
      headers["content-type"] = "text/event-stream";
      res.writeHead(code, headers).end(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
    } else {
      headers["content-type"] = "application/json";
      res.writeHead(code, headers).end(JSON.stringify(msg));
    }
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      let msg = {};
      try {
        msg = JSON.parse(body);
      } catch {}
      const row = {
        method: msg.method,
        auth: req.headers.authorization ?? null,
        accept: req.headers.accept ?? null,
        sessionId: req.headers["mcp-session-id"] ?? null,
      };
      requests.push(row);
      const forced = o.status[msg.method];
      if (forced) return send(res, forced, o.statusBody);
      if (o.key && row.auth !== `Bearer ${o.key}`) return send(res, 401, { error: "unauthorized" });
      if (msg.method === "notifications/initialized") return send(res, 202);
      const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, ...result });
      if (msg.method === "initialize")
        return send(
          res,
          200,
          reply({
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "fake", version: "0" },
            },
          }),
          o.sessionId,
        );
      if (msg.method === "tools/list") {
        const size = o.pageSize || o.tools.length || 1;
        const start = Number(msg.params?.cursor ?? 0);
        const page = o.tools.slice(start, start + size);
        const next = start + size < o.tools.length ? String(start + size) : undefined;
        return send(res, 200, reply({ result: { tools: page, nextCursor: next } }));
      }
      if (msg.method === "tools/call") {
        const r = o.onCall(msg.params?.name, msg.params?.arguments);
        return send(res, 200, reply(r?.error ? { error: r.error } : { result: r }));
      }
      send(res, 200, reply({ error: { code: -32601, message: "method not found" } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const loopback = `http://127.0.0.1:${port}`;
  return {
    url: `${loopback}/mcp`,
    origin,
    loopback,
    pdUrl: `${origin}/mcp`,
    fetchImpl: routeFetch({ [origin]: loopback }),
    requests,
    set(next) {
      Object.assign(o, next);
    },
    close: () =>
      new Promise((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

/** One fetch routing every given fake's canonical origin to it (`base` does the real I/O). */
export const routeUpstreams = (ups, base = globalThis.fetch) =>
  routeFetch(Object.fromEntries(ups.map((u) => [u.origin, u.loopback])), base);

/** A module for a spawned server's `node --import`: its global fetch routes to the fakes. */
export const upstreamPreload = (dir, ups) =>
  routePreload(dir, Object.fromEntries(ups.map((u) => [u.origin, u.loopback])), "hosted-route.mjs");

/** A PD-key-shaped fake (never a real key). */
export const FAKE_KEY = `pdk_${"A1b2C3d4E5".repeat(4)}xyz`;

export const tool = (name, extra = {}) => ({
  name,
  description: `${name} description`,
  inputSchema: { type: "object", properties: {} },
  ...extra,
});

/** Wait for a spawned server to exit, with a limit of its own and an error that says so. */
export function exitOf(child) {
  let err = "";
  child.stderr.on("data", (c) => {
    err += c;
  });
  const closed = new Promise((resolve) => child.on("close", resolve));
  return {
    stderr: () => err,
    async after(ms) {
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`the server was still running ${ms} ms after its input closed: ${err}`));
        }, ms);
      });
      return Promise.race([closed, late]).finally(() => clearTimeout(timer));
    },
  };
}
