// mcp-probe-http — the bounded HTTP (Streamable HTTP, JSON or SSE answers) MCP client behind
// mcp-probe.mjs's hosted-server mode: `initialize` -> `notifications/initialized` -> `tools/list`
// following `nextCursor`, each step under its own timeout, then the same three named checks as the
// stdio probe — except probe:schemas here is CONTRACT equality: every contract tool's inputSchema
// must deep-equal the served one (a hosted server is checked against its shipped contract file).
// Verdicts: HTTP 401/403 -> unverifiable, reason = the server's `error.data.reason` (pd-auth gate
// shape); a network failure or timeout -> unverifiable (the server could not be asked); any answer
// that is wrong -> fail. Headers are the caller's (the key is attached by mcp-headers' buildHeaders).
// Every request refuses redirects, and a keyed probe (an Authorization header: here the header IS
// the credential) goes only to a canonical PlayDreams origin, else no request (origin-refused).
import { isDeepStrictEqual } from "node:util";
import { CHECKS, DEFAULTS, judge, PROTOCOL_VERSIONS } from "./mcp-probe-client.mjs";
import { pdOriginOf } from "./pd-origins.mjs";

const keyed = (headers) =>
  Object.keys(headers ?? {}).some((h) => h.toLowerCase() === "authorization");

class Unverifiable extends Error {
  constructor(reason, detail) {
    super(detail ?? reason);
    this.reason = reason;
  }
}
class Failed extends Error {}

const rpcOf = (text, contentType, id) => {
  if (/text\/event-stream/i.test(contentType ?? "")) {
    for (const block of String(text).split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        const m = JSON.parse(data);
        if (m?.id === id) return m;
      } catch {
        /* a non-JSON event is not ours */
      }
    }
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The typed tool error a gate may put in a 200 result ({error, retryAfterSec?}), or null. */
const typedError = (result) => {
  if (!result?.isError) return null;
  try {
    const e = JSON.parse(result.content?.[0]?.text ?? "");
    return typeof e?.error === "string" ? e : null;
  } catch {
    return null;
  }
};

export function contractProblems(contractTools, served) {
  const bad = [];
  for (const c of contractTools ?? []) {
    const s = (served ?? []).find((t) => t?.name === c.name);
    if (!s) bad.push(`${c.name}: not served`);
    else if (!isDeepStrictEqual(s.inputSchema, c.inputSchema))
      bad.push(`${c.name}: inputSchema differs from the contract`);
  }
  return bad;
}

export async function probeHttp({
  url,
  headers = {},
  expectTools,
  contractTools = [],
  fetchFn = fetch,
  stepMs = DEFAULTS.stepMs,
  maxPages = DEFAULTS.maxPages,
} = {}) {
  const expect = expectTools ?? contractTools.map((t) => t.name);
  if (keyed(headers) && !pdOriginOf(url)) {
    const detail = "a PD key goes only to a canonical PlayDreams origin";
    const checks = { "probe:init": { ok: false, detail } };
    return {
      status: "unverifiable",
      ok: false,
      reason: "origin-refused",
      checks,
      failedCheck: null,
    };
  }
  let session = null;
  let protocol = null;
  let nextId = 1;
  const post = async (msg, step) => {
    const h = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(session ? { "mcp-session-id": session } : {}),
      ...(protocol ? { "mcp-protocol-version": protocol } : {}),
      ...headers,
    };
    let res;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ jsonrpc: "2.0", ...msg }),
        redirect: "error",
        signal: AbortSignal.timeout(stepMs),
      });
    } catch (e) {
      const why = e?.name === "TimeoutError" ? `timed out after ${stepMs} ms` : e?.message;
      throw new Unverifiable(`unreachable`, `${step}: ${why}`);
    }
    const text = await res.text().catch(() => "");
    session = res.headers.get("mcp-session-id") ?? session;
    if (res.status === 401 || res.status === 403) {
      const body = rpcOf(text, "application/json");
      const data = body?.error?.data ?? body ?? {};
      const reason = typeof data.reason === "string" ? data.reason : `http-${res.status}`;
      throw new Unverifiable(
        reason,
        `${step}: HTTP ${res.status} ${reason}${data.fix ? ` — ${data.fix}` : ""}`,
      );
    }
    if (msg.id === undefined) {
      if (res.status >= 400) throw new Failed(`${step}: HTTP ${res.status}`);
      return null;
    }
    if (res.status !== 200) throw new Failed(`${step}: HTTP ${res.status}`);
    const m = rpcOf(text, res.headers.get("content-type"), msg.id);
    if (!m) throw new Failed(`${step}: no JSON-RPC answer`);
    if (m.error) throw new Failed(`${step} error: ${m.error.message ?? m.error.code}`);
    const t = typedError(m.result);
    if (t) throw new Unverifiable(t.error, `${step}: ${t.error}`);
    return m.result ?? {};
  };
  const request = (method, params, step = method) => post({ id: nextId++, method, params }, step);

  const st = { init: null, tools: null };
  let error = null;
  try {
    st.init = await request("initialize", {
      protocolVersion: PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: "playdreams-mcp-probe", version: "1" },
    });
    if (PROTOCOL_VERSIONS.includes(st.init.protocolVersion)) {
      protocol = st.init.protocolVersion;
      await post({ method: "notifications/initialized" }, "initialized");
      const tools = [];
      let cursor;
      let pages = 0;
      do {
        const r = await request("tools/list", cursor ? { cursor } : {});
        tools.push(...(Array.isArray(r.tools) ? r.tools : []));
        pages++;
        cursor = r.nextCursor;
        if (pages >= maxPages && cursor) throw new Failed(`tools/list exceeded ${maxPages} pages`);
      } while (cursor);
      st.tools = tools;
    }
  } catch (e) {
    if (e instanceof Unverifiable)
      return {
        status: "unverifiable",
        ok: false,
        reason: e.reason,
        checks: { "probe:init": { ok: false, detail: e.message } },
        failedCheck: null,
      };
    if (!(e instanceof Failed)) throw e;
    error = e.message;
  }
  const v = judge({ init: st.init, tools: st.tools, expectTools: expect, error });
  if (v.checks["probe:schemas"]) {
    const bad = contractProblems(contractTools, st.tools);
    v.checks["probe:schemas"] = bad.length
      ? { ok: false, detail: bad.join(" | ") }
      : { ok: true, detail: `${contractTools.length} contract schemas match` };
  }
  const failed = CHECKS.find((c) => !v.checks[c]?.ok) ?? null;
  return {
    status: failed ? "fail" : "pass",
    ok: !failed,
    checks: v.checks,
    failedCheck: failed,
    ...(failed ? { reason: `${failed}: ${v.checks[failed]?.detail}` } : {}),
    protocolVersion: st.init?.protocolVersion ?? null,
    serverInfo: st.init?.serverInfo ?? null,
    tools: (st.tools ?? []).map((t) => t?.name),
  };
}
