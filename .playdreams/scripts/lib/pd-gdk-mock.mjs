// A mock pd-gdk for tests (shipped test helper): an in-process node:http JSON-RPC server on
// 127.0.0.1:0 built from a tool contract (`.playdreams/mcp-contracts/pd-gdk.tools.json` shape), with
// the live Worker's response shapes (pd-gdk worker src/app.ts + pd-auth-gate.mjs):
//   - POST /mcp (or /): a notification (no id) -> 202; bad JSON -> 400 -32700.
//   - auth on EVERY method: when `key` is set and the bearer differs -> HTTP 401
//     {jsonrpc, id, error:{code:-32001, message:"Unauthorized", data:{reason, fix}}}; reason
//     "unknown" for no bearer or a wrong PD-shaped key, "missing" for a non-PD (old) token.
//     `key: null` accepts any bearer (or none) — read `requests` to see what was sent.
//   - initialize -> protocolVersion "2024-11-05"; tools/list -> the contract's tools (pages of
//     `pageSize` over nextCursor when > 0); tools/call -> `bodies[name]` or a synthetic text result.
//   - failWith (tools/call only; mutable via `state.failWith`): "rate_limited" | "quota_exhausted" |
//     "scope_forbidden" | "content_unavailable" answer a 200 result `{content:[{type:"text",
//     text: JSON {error, retryAfterSec?}}], isError:true}` exactly as the Worker's toolErrorResult;
//     "500" answers HTTP 500 {error:"internal"}. `retryAfterSec` ({error: seconds}, mutable via
//     `state.retryAfterSec`) overrides the defaults (rate_limited 60, content_unavailable 30).
//   - GET /health (open) -> {status:"ok", service:"pd-gdk", contentVersion, entries}, from `catalogue`
//     (mutable via `state.catalogue`; null -> 503 {status:"unavailable", contentVersion:null}).
//   - GET /v1/catalogue (bearer-gated like /mcp) -> `catalogue` ({contentVersion, genres, ids});
//     refusal -> HTTP 401 {error:"unauthorized", reason, fix}; no catalogue -> 503 content_unavailable.
import { createServer } from "node:http";
import { fixLine } from "./pd-key-reasons.mjs";

const PD_KEY_SHAPE = /^pdk_[0-9A-Za-z]{43}$/;
const RETRY = { rate_limited: 60, content_unavailable: 30 };
export const TYPED_ERRORS = [
  "rate_limited",
  "quota_exhausted",
  "scope_forbidden",
  "content_unavailable",
];
const SYNTHETIC = { content: [{ type: "text", text: "synthetic" }] };

const toolError = (error, retry = RETRY) => {
  const out = { error };
  if (retry[error] !== undefined) out.retryAfterSec = retry[error];
  return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], isError: true };
};

export async function startMockPdGdk({
  contract,
  bodies = {},
  key = null,
  failWith = null,
  pageSize = 0,
  catalogue = null,
  retryAfterSec = {},
} = {}) {
  const requests = [];
  const state = {
    failWith,
    key,
    bodies,
    tools: contract?.tools ?? [],
    pageSize,
    catalogue,
    retryAfterSec,
  };

  function authReason(headers) {
    if (state.key === null) return null;
    const m = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? "");
    if (!m) return "unknown";
    if (m[1] === state.key) return null;
    return PD_KEY_SHAPE.test(m[1]) ? "unknown" : "missing";
  }

  function toolsPage(params) {
    if (!(state.pageSize > 0)) return { tools: state.tools };
    const at = Number(params?.cursor ?? 0) || 0;
    const next = at + state.pageSize;
    return {
      tools: state.tools.slice(at, next),
      ...(next < state.tools.length ? { nextCursor: String(next) } : {}),
    };
  }

  function http(req, path) {
    const c = state.catalogue;
    if (path === "/health")
      return c
        ? [
            200,
            {
              status: "ok",
              service: "pd-gdk",
              contentVersion: c.contentVersion,
              entries: c.genres?.length ?? 0,
            },
          ]
        : [503, { status: "unavailable", service: "pd-gdk", contentVersion: null, entries: null }];
    const reason = authReason(req.headers);
    if (reason) return [401, { error: "unauthorized", reason, fix: fixLine(reason) }];
    if (!c)
      return [503, { error: "content_unavailable", retryAfterSec: RETRY.content_unavailable }];
    return [200, { contentVersion: c.contentVersion, genres: c.genres ?? [], ids: c.ids ?? [] }];
  }

  // [status, body | null]
  function answer(req, text) {
    const path = new URL(req.url, "http://mock").pathname;
    if (req.method === "GET" && (path === "/health" || path === "/v1/catalogue"))
      return http(req, path);
    if (path !== "/mcp" && path !== "/") return [404, { error: "not_found" }];
    if (req.method !== "POST") return [405, null];
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return [400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }];
    }
    if (!body || typeof body.method !== "string")
      return [
        400,
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      ];
    if (!("id" in body)) return [202, null];
    const { id, method } = body;
    const reason = authReason(req.headers);
    if (reason)
      return [
        401,
        {
          jsonrpc: "2.0",
          id,
          error: { code: -32001, message: "Unauthorized", data: { reason, fix: fixLine(reason) } },
        },
      ];
    const ok = (result) => [200, { jsonrpc: "2.0", id, result }];
    if (method === "initialize")
      return ok({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "pd-gdk", version: "mock" },
      });
    if (method === "tools/list") return ok(toolsPage(body.params));
    if (method === "tools/call") {
      if (state.failWith === "500") return [500, { error: "internal" }];
      if (TYPED_ERRORS.includes(state.failWith))
        return ok(toolError(state.failWith, { ...RETRY, ...state.retryAfterSec }));
      const name = body.params?.name;
      if (!state.tools.some((t) => t.name === name))
        return ok({ content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true });
      return ok(state.bodies[name] ?? SYNTHETIC);
    }
    return [
      200,
      { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } },
    ];
  }

  const server = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      text += c;
    });
    req.on("end", () => {
      const [status, out] = answer(req, text);
      let rpc = null;
      try {
        rpc = JSON.parse(text);
      } catch {
        /* logged raw */
      }
      requests.push({
        method: rpc?.method ?? null,
        path: req.url,
        headers: { ...req.headers },
        status,
        body: rpc ?? text,
      });
      if (out === null) {
        res.writeHead(status);
        return res.end();
      }
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    state,
    requests,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
