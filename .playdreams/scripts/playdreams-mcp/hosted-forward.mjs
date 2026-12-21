// The hosted groups (gdk, assets, templates): each upstream's live `tools/list`, forwarded as
// `<group>_<upstream tool>` (plan, Hosted forwarding). The cached last-good list is served at once
// (with neither, a canonical upstream's bundled definitions: hosted-defs.mjs); the session start
// runs in the background and a changed list reaches the server through `onTools`. A call passes the
// upstream name and arguments unchanged. With no key, the first call mints the install's trial and
// then forwards (sign-in plan §8). An auth refusal keeps its reason: `trial-ended` and the other
// contract reasons are handled like no key (offline fallbacks plus, once per session, the fixed
// sign-in sentence); success keeps the trial counters and, from 2 days left, adds the warning line
// once (hosted-access.mjs). Allowlisted read-only results are cached and served, marked stale, only
// when the upstream is unreachable. Hosted text comes back inside `{ untrusted: { source, text } }`.
// No spawn, global fetch only, and the PD key never leaves the request header.

import { createAccess } from "./hosted-access.mjs";
import { callKey, readCall, readToolsCache, writeCall, writeToolsCache } from "./hosted-cache.mjs";
import { bundledHosted, groupDefs, isCacheable } from "./hosted-defs.mjs";
import { createUpstreamClient, HostedError, PROTOCOL_VERSION } from "./hosted-http.mjs";
import {
  authResult,
  errorResult,
  hostedDrift,
  isUnavailable,
  pinnedHosted,
  readHarnessVersion,
  readUpstreams,
  staleResult,
  statusRow,
  textOf,
  upstreamKeyGetter,
  withLine,
  wrapResult,
} from "./hosted-support.mjs";

export { CACHED_TOOLS, FORCED_READ_ONLY, isCacheable } from "./hosted-defs.mjs";
export {
  HOSTED_GROUPS,
  pdKeyGetter,
  readUpstreams,
  UNTRUSTED_FIELD_MAX,
  UPSTREAMS_REL,
  wrapResult,
} from "./hosted-support.mjs";

export const REFRESH_MS = 6 * 3600 * 1000;
const MAX_PAGES = 50;
const UNKNOWN_RE = /unknown tool/i;
const CLIENT_INFO = { name: "playdreams", version: "0.1.0" };

/**
 * createHostedForwarder({ root, upstreams, getKey, fetchImpl, now, timeoutMs, onTools, pinned,
 * fallbacks, bundled, access, keyFile, mintTrial, sessionId }) → { loadCached(), ensure(group),
 * call(name, args), tools(group), status(), trial(), groups(), idle(), stop() }. `fallbacks`
 * (gdk-fallback.mjs) answer a call ONLY when the upstream cannot (no key, refused key, unreachable
 * with no cached result). `mintTrial()` (ensureTrial bound to this install; default none) runs on
 * the first call with no key. `access` overrides the hosted-access.mjs state built from these.
 */
export function createHostedForwarder({
  root,
  upstreams = readUpstreams(root),
  getKey = () => null,
  fetchImpl,
  now = Date.now,
  timeoutMs,
  onTools = () => {},
  pinned = pinnedHosted(),
  fallbacks = {},
  bundled = bundledHosted(),
  keyFile,
  mintTrial = null,
  sessionId,
  access = createAccess({ root, keyFile, mintTrial, now, ...(sessionId ? { sessionId } : {}) }),
}) {
  const fallBack = (name, args, reason, otherwise) =>
    fallbacks[name] ? fallbacks[name].run(args, reason) : otherwise;
  const stopper = new AbortController();
  const inflight = new Set();
  const track = (p) => {
    inflight.add(p);
    p.finally(() => inflight.delete(p)).catch(() => {});
    return p;
  };
  let harnessVersion = null;
  const byGroup = new Map();
  for (const u of upstreams) {
    const keyOf = upstreamKeyGetter(root, u, getKey);
    const client = createUpstreamClient({
      url: u.url,
      getKey: keyOf,
      fetchImpl,
      timeoutMs,
      signal: stopper.signal,
    });
    byGroup.set(u.group, {
      u,
      keyOf,
      client,
      state: "idle",
      source: "none",
      tools: [],
      listedAt: 0,
      served: false,
      error: null,
      start: null,
      relist: null,
    });
  }

  const defs = (st) => groupDefs(st, { fallbacks, bundled, call });

  function setTools(st, tools, source, listedAt) {
    const changed = JSON.stringify(tools) !== JSON.stringify(st.tools);
    st.tools = tools;
    st.source = source;
    st.listedAt = listedAt;
    if (source === "live") {
      harnessVersion ??= readHarnessVersion(root);
      const fetchedAt = new Date(listedAt).toISOString();
      try {
        writeToolsCache(root, st.u.group, { fetchedAt, harnessVersion, tools });
      } catch {}
    }
    if (changed || !st.served) {
      st.served = true;
      onTools(st.u.group, defs(st));
    }
  }

  async function init(st) {
    const r = await st.client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    if (typeof r?.protocolVersion !== "string") {
      st.client.resetSession();
      throw new HostedError("unreachable", "hosted service unavailable (no initialize result)");
    }
    await st.client.notify("notifications/initialized");
  }

  async function list(st) {
    const tools = [];
    let cursor;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await st.client.request("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(r?.tools))
        throw new HostedError("unreachable", "hosted service unavailable (no tool list)");
      tools.push(...r.tools);
      cursor = typeof r.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    setTools(st, tools, "live", now());
    st.state = "live";
    st.error = null;
  }

  const fail = (st, e) => {
    st.state = e?.kind === "auth" ? "auth-failed" : "unreachable";
    st.error = e?.message ?? String(e);
  };

  function relist(st) {
    if (st.relist || stopper.signal.aborted) return;
    st.relist = track(
      (async () => {
        try {
          if (!st.client.hasSession()) await init(st);
          await list(st);
        } catch (e) {
          fail(st, e);
        } finally {
          st.relist = null;
        }
      })(),
    );
  }

  // Nothing listed (no key, no cache, upstream down): the bundled or fallback tools, if any.
  const serveColdList = (st) => {
    if (st.served || st.tools.length) return;
    const cold = defs(st);
    if (!cold.length) return;
    st.served = true;
    onTools(st.u.group, cold);
  };

  async function sessionStart(st) {
    if (!st.keyOf()) {
      st.state = "no-key";
      return serveColdList(st);
    }
    st.state = "starting";
    try {
      await init(st);
      await list(st);
    } catch (e) {
      fail(st, e);
      serveColdList(st);
    }
  }

  // No usable key (none, or refused with a contract reason): the fallback or the refusal, plus the
  // sign-in offer the first time in this session.
  const signInResult = (name, args, reason, refused) =>
    withLine(
      fallBack(name, args, reason === "no-key" ? "no-key" : "auth", refused),
      access.offer(reason),
    );

  async function call(name, args) {
    const group = name.slice(0, name.indexOf("_"));
    const st = byGroup.get(group);
    if (!st) return errorResult(`Unknown tool: ${name}`);
    const tool = name.slice(group.length + 1);
    const server = st.u.server;
    if (!st.keyOf()) {
      const why = await access.mint(st.u);
      if (why || !st.keyOf()) {
        st.state = "no-key";
        return signInResult(name, args, why ?? "no-key", authResult(server));
      }
    }
    if (st.listedAt && now() - st.listedAt > REFRESH_MS) relist(st);
    const cacheable = isCacheable(name);
    const key = cacheable ? callKey(group, tool, args) : null;
    const params = { name: tool, arguments: args ?? {} };
    try {
      if (!st.client.hasSession()) {
        await init(st);
        if (st.source !== "live") relist(st);
      }
      let r;
      try {
        r = await st.client.request("tools/call", params);
      } catch (e) {
        if (e?.kind !== "session") throw e;
        st.client.resetSession();
        await init(st);
        r = await st.client.request("tools/call", params);
      }
      if (isUnavailable(r)) throw new HostedError("unreachable", "hosted service unavailable");
      if (r?.isError && UNKNOWN_RE.test(textOf(r))) relist(st);
      if (cacheable && r && !r.isError)
        try {
          writeCall(root, group, key, r, { now: now() });
        } catch {}
      return withLine(wrapResult(r, `${server}/${tool}`), access.onSuccess(st.client.trial()));
    } catch (e) {
      if (e?.kind === "auth") {
        fail(st, e);
        if (e.reason && e.reason !== "origin") {
          access.onRefused(e.reason, st.keyOf(), e.trial);
          return signInResult(name, args, e.reason, authResult(server, null, e.reason));
        }
        const refused = authResult(server, e.status ? `HTTP ${e.status}` : "no key");
        return fallBack(name, args, "auth", refused);
      }
      if (e?.kind === "rpc") {
        if (UNKNOWN_RE.test(e.message)) relist(st);
        return {
          ...wrapResult({ content: [{ type: "text", text: e.message }] }, `${server}/${tool}`),
          isError: true,
        };
      }
      fail(st, e);
      const hit = cacheable ? readCall(root, group, key, { now: now() }) : null;
      if (hit) return staleResult(hit, server, tool);
      const down = errorResult(`${name}: hosted service unreachable (${e?.message ?? e}).`);
      return fallBack(name, args, "unreachable", down);
    }
  }

  const drift = (st) => (st.source === "live" ? hostedDrift(st.u.group, defs(st), pinned) : null);

  return {
    loadCached() {
      for (const st of byGroup.values()) {
        const c = readToolsCache(root, st.u.group);
        if (c && st.source === "none") setTools(st, c.tools, "cache", Date.parse(c.fetchedAt) || 0);
      }
    },
    ensure(group) {
      const st = byGroup.get(group);
      if (!st) return Promise.resolve();
      st.start ??= track(sessionStart(st));
      return st.start;
    },
    call,
    tools: (group) => (byGroup.has(group) ? defs(byGroup.get(group)) : []),
    groups: () => [...byGroup.keys()],
    status: () => [...byGroup.values()].map((st) => statusRow(st, drift(st))),
    trial: () => access.trial(),
    idle: () => Promise.allSettled([...inflight]),
    stop() {
      stopper.abort();
      return Promise.allSettled([...inflight]);
    },
  };
}
