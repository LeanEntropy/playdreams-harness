// Live link routes (plan contract "Live link"), mounted ahead of the Companion and Sprite Studio
// routes in the host worker. Order on every route: auth → x-pd-generation → fence (mutating only)
// → handler. Page routes use the Sprite Studio gate (token, exact Host, exact Origin, JSON); link
// routes take the link token and an exact Host (a custom header forces a CORS preflight, which this
// server never answers, so no other origin can reach them), and /api/link/<id>/* also that link's
// own secret. No response or error carries a secret other than the bootstrap exchange's own body
// and the register response's per-link secret.

import { EDIT_TARGET_HEADER } from "../art-write-root.mjs";
import { budgetCommand } from "../budget-command.mjs";
import {
  checkRequest,
  expectedOrigins,
  SECURITY_HEADERS,
  secretsMatch,
  TOKEN_HEADER,
} from "../sprite-studio-auth.mjs";
import { APPROVAL_HEADER, CAP_ROUTE, PAGE_KEY_HEADER } from "./approvals.mjs";
import { chatHistory, chatPost, linkChatOp } from "./chat-routes.mjs";
import { createLinkKeys, registerLink } from "./link-keys.mjs";
import { readJson } from "./live-json.mjs";
import { PROTOCOL } from "./studio-host.mjs";

export { PAGE_KEY_HEADER, TOKEN_HEADER };
export const GEN_HEADER = "x-pd-generation";
/** The per-link secret header: minted by /api/link/register, required on every /api/link/<id>/*. */
export const LINK_SECRET_HEADER = "x-pd-link-secret";
export const POLL_MAX_MS = 25_000;
const MAX_BODY = 64 * 1024;

export function sendJson(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
const deny = (res, status, code, error) => sendJson(res, status, { ok: false, code, error });
const header = (req, name) => (typeof req.headers[name] === "string" ? req.headers[name] : null);
const hostOk = (req, port) =>
  expectedOrigins(port).some((o) => o.slice("http://".length) === header(req, "host"));
const ok = { ok: true };
const no = (status, code, error) => ({ ok: false, status, code, error });

/**
 * `chatSink` is the chat store (chat-store.mjs): accept, read, touch, reply, ask, retarget, history.
 * createLiveRoutes({ ctx, hub, chatSink, bootstrap, invoke, approve, approvals, fence,
 * onSuperseded, pollMaxMs }) → { handle(req, res) → Promise<boolean> }. `ctx` = { port, token, pageKey,
 * generation, hostLinkId } (mutable: port is stamped at bind time). `invoke(name, args, meta)` is
 * the action seam (action-registry invoke: via "ui" from /api/action/<name>, "mcp" from a
 * link's /api/link/<id>/action/<name>); `approve(requestId, body)` the paid-approval seam, by
 * default `approvals.decide`; `approvals` (approvals.mjs) also serves the auto-approve cap. The
 * approve and cap routes need the page key, which only the worker and the browser hold.
 */
export function createLiveRoutes({
  ctx,
  hub,
  chatSink,
  bootstrap,
  invoke = async () => {
    throw Object.assign(new Error("unknown action"), { status: 404, code: "UNKNOWN_ACTION" });
  },
  approvals,
  approve = approvals
    ? (id, b, key) => approvals.decide(id, b, key)
    : async () => {
        throw Object.assign(new Error("this studio has no approvals"), {
          status: 404,
          code: "UNKNOWN_REQUEST",
        });
      },
  fence = async () => false,
  onSuperseded = () => {},
  pollMaxMs = POLL_MAX_MS,
  linkKeys = createLinkKeys(),
}) {
  const linkAuth = (req) =>
    secretsMatch(header(req, TOKEN_HEADER), ctx.token) && hostOk(req, ctx.port)
      ? ok
      : no(403, "BAD_TOKEN", "missing or incorrect link token, or wrong Host");
  // A link route: the shared link token, then that link's own secret. An unknown link passes
  // here so its handler answers 404 (after the generation check), which makes a client re-register.
  const linkAuthFor = (id) => (req) => {
    const a = linkAuth(req);
    if (!a.ok || !hub.has(id) || hub.secretOk(id, header(req, LINK_SECRET_HEADER))) return a;
    return no(403, "BAD_LINK_SECRET", "missing or incorrect per-link secret");
  };
  const pageAuth = (req) => checkRequest(req, { port: ctx.port, token: ctx.token });
  const pageKeyAuth = (req) => {
    const a = pageAuth(req);
    if (!a.ok) return a;
    return secretsMatch(header(req, PAGE_KEY_HEADER), ctx.pageKey)
      ? ok
      : no(403, "BAD_PAGE_KEY", "this route needs the page key");
  };
  // The bootstrap code is the credential: exact Host and Origin plus JSON, but no token yet.
  const bootstrapAuth = (req) => {
    if (!hostOk(req, ctx.port)) return no(403, "BAD_HOST", "wrong Host");
    if (!expectedOrigins(ctx.port).includes(header(req, "origin")))
      return no(403, "BAD_ORIGIN", "wrong Origin");
    const ct = (header(req, "content-type") ?? "").split(";")[0].trim().toLowerCase();
    return ct === "application/json"
      ? ok
      : no(415, "BAD_CONTENT_TYPE", "Content-Type must be application/json");
  };

  async function guarded(req, res, { auth, gen = true, mutating = false }, fn) {
    const a = auth(req);
    if (!a.ok) return deny(res, a.status, a.code, a.error);
    if (gen && header(req, GEN_HEADER) !== String(ctx.generation))
      return deny(res, 409, "STALE_GENERATION", "this host serves another generation");
    if (mutating && (await fence())) {
      res.once("finish", onSuperseded);
      return deny(res, 409, "SUPERSEDED", "this host was superseded: find the host again");
    }
    try {
      await fn();
    } catch (e) {
      if (res.headersSent) return res.end();
      deny(res, e?.status ?? 500, e?.code ?? "ERROR", e?.status ? e.message : "request failed");
    }
  }

  const body = async (req, res) => {
    const b = await readJson(req, MAX_BODY);
    if (!b) deny(res, 400, "BAD_JSON", "the body must be a JSON object");
    return b;
  };

  function live(req, res) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
    });
    res.write(`event: host\ndata: ${JSON.stringify({ generation: ctx.generation })}\n\n`);
    // The current link rows (with `listening`), so a tab that opens or reconnects late is current.
    const rows = chatSink.linkRows?.();
    if (rows) res.write(`event: links\ndata: ${JSON.stringify({ links: rows })}\n\n`);
    // ?tab=<tabId> names the stream, so ui events and state requests reach that tab only;
    // ?page=<tab> names the page it shows (the UI tools refuse the Keys page).
    const q = new URL(req.url, "http://x").searchParams;
    const remove = hub.addStream(res, q.get("tab"), q.get("page"));
    req.on("close", remove);
  }

  // A typed budget decision is decided here, before storing, only with the page key (never a peer note).
  async function chat(req, res) {
    const b = await body(req, res);
    const [typed, key] = [b && budgetCommand(b.text), header(req, PAGE_KEY_HEADER)];
    if (typed && !secretsMatch(key, ctx.pageKey))
      return deny(res, 403, "BAD_PAGE_KEY", "use a studio tab Claude opened");
    const budget = typed && (await approve(typed.id, { ...typed, via: "studio-chat" }, key));
    if (b) sendJson(res, 200, { ok: true, ...chatPost(b, chatSink), ...(budget && { budget }) });
  }

  // A link's chat calls: the caller's identity is the linkId in the path, proven by its secret.
  async function linkChat(req, res, linkId, op) {
    const b = await body(req, res);
    if (!b) return;
    if (!hub.has(linkId)) return deny(res, 404, "UNKNOWN_LINK", "register the link first");
    sendJson(res, 200, { ok: true, ...linkChatOp(linkId, op, b, chatSink) });
  }

  async function poll(req, res, linkId) {
    if (!hub.has(linkId)) return deny(res, 404, "UNKNOWN_LINK", "register the link first");
    const q = new URL(req.url, "http://x").searchParams.get("timeout");
    const ms = Math.min(Math.max(Number(q) || pollMaxMs, 0), pollMaxMs);
    const p = hub.poll(linkId, ms);
    req.on("close", p.cancel);
    const messages = await p.promise;
    if (!res.destroyed)
      sendJson(res, 200, {
        ok: true,
        messages: messages ?? [],
        links: hub.list().filter((l) => l.linkId === linkId), // its own entry, never the others'
        linkCount: hub.list().length,
      });
  }

  return {
    async handle(req, res) {
      const path = (req.url ?? "").split("?")[0];
      const m = req.method;
      const linkRoute =
        /^\/api\/link\/(lnk_[A-Za-z0-9_-]{1,64})\/(poll|chat\/(?:read|touch|reply|ask|send|route)|action\/[a-z][a-z0-9_]{0,63})$/.exec(
          path,
        );
      if (m === "GET" && path === "/api/link/ping")
        await guarded(req, res, { auth: linkAuth, gen: false }, () =>
          sendJson(res, 200, {
            ok: true,
            protocol: PROTOCOL,
            generation: ctx.generation,
            hostLinkId: ctx.hostLinkId,
          }),
        );
      else if (m === "POST" && path === "/api/bootstrap")
        await guarded(req, res, { auth: bootstrapAuth, gen: false, mutating: true }, async () => {
          const b = await body(req, res);
          if (!b) return;
          const r = bootstrap.redeem(b.code);
          if (r.ok) sendJson(res, 200, { ok: true, ...r.body });
          else deny(res, r.status, r.code, r.error);
        });
      else if (m === "GET" && path === "/api/live")
        await guarded(req, res, { auth: pageAuth }, () => live(req, res));
      else if (m === "POST" && path === "/api/chat")
        await guarded(req, res, { auth: pageAuth, mutating: true }, () => chat(req, res));
      else if (m === "GET" && path === "/api/chat/history")
        await guarded(req, res, { auth: pageAuth }, () =>
          sendJson(res, 200, { ok: true, ...chatHistory(req.url, chatSink) }),
        );
      // "Send to another session" is a human action: it needs the page key, which no session holds.
      else if (m === "POST" && path === "/api/chat/retarget")
        await guarded(req, res, { auth: pageKeyAuth, mutating: true }, async () => {
          const b = await body(req, res);
          if (b) sendJson(res, 200, { ok: true, ...chatSink.retarget(b.chatId, b.linkId) });
        });
      // The page reports focus; ui tools without tab_id target the most recently focused tab.
      else if (m === "POST" && path === "/api/focus")
        await guarded(req, res, { auth: pageAuth }, async () => {
          const b = await body(req, res);
          if (!b) return;
          if (!hub.focus(b.tabId)) return deny(res, 400, "BAD_TAB", "focus needs { tabId }");
          sendJson(res, 200, { ok: true });
        });
      else if (m === "POST" && path === "/api/state")
        await guarded(req, res, { auth: pageAuth }, async () => {
          const b = await body(req, res);
          if (b) sendJson(res, 200, { ok: true, matched: hub.resolveState(b) });
        });
      else if (m === "POST" && /^\/api\/action\/[a-z][a-z0-9_]{0,63}$/.test(path))
        await guarded(req, res, { auth: pageAuth, mutating: true }, async () => {
          const b = await body(req, res);
          if (!b) return;
          // The page key (the artist's own click) or x-pd-approval (an approved requestId).
          const result = await invoke(path.slice("/api/action/".length), b, {
            via: "ui",
            pageKey: header(req, PAGE_KEY_HEADER) ?? undefined,
            approvalRequest: header(req, APPROVAL_HEADER) ?? undefined,
            // The tab's edit target: invoke resolves it before a write runs (plan 2026-11-18 §10).
            editTarget: header(req, EDIT_TARGET_HEADER) ?? undefined,
          });
          sendJson(res, 200, { ok: true, result });
        });
      else if (m === "POST" && /^\/api\/approve\/[A-Za-z0-9_-]{1,64}$/.test(path))
        await guarded(req, res, { auth: pageKeyAuth, mutating: true }, async () => {
          const b = await body(req, res);
          const id = path.slice("/api/approve/".length);
          // The presented page key rides along: the durable spend record re-checks it.
          if (b) sendJson(res, 200, await approve(id, b, header(req, PAGE_KEY_HEADER)));
        });
      // The per-link auto-approve cap: a page-key route only, never an MCP tool. POST names its
      // target link ({ linkId, usd }), which must be registered here.
      else if (approvals && path === CAP_ROUTE && (m === "GET" || m === "POST"))
        await guarded(req, res, { auth: pageKeyAuth, mutating: m === "POST" }, async () => {
          if (m === "GET")
            return sendJson(res, 200, {
              ok: true,
              caps: approvals.caps(),
              links: hub.list(),
              pending: approvals.pending(),
            });
          const b = await body(req, res);
          if (!b) return;
          if (typeof b.linkId === "string" && !hub.has(b.linkId))
            return deny(res, 404, "UNKNOWN_LINK", "no such session on this studio host");
          sendJson(res, 200, { ok: true, cap: approvals.setCap(b) });
        });
      else if (m === "POST" && path === "/api/link/register")
        await guarded(req, res, { auth: linkAuth, mutating: true }, async () => {
          const b = await body(req, res);
          // A known linkId needs its process's link key; the fresh secret travels only here.
          if (!b) return;
          const r = registerLink(hub, linkKeys, b);
          sendJson(res, r.status, r.body);
        });
      else if (m === "GET" && linkRoute?.[2] === "poll")
        await guarded(req, res, { auth: linkAuthFor(linkRoute[1]) }, () =>
          poll(req, res, linkRoute[1]),
        );
      else if (m === "POST" && linkRoute?.[2].startsWith("chat/"))
        await guarded(req, res, { auth: linkAuthFor(linkRoute[1]), mutating: true }, () =>
          linkChat(req, res, linkRoute[1], linkRoute[2].slice(5)),
        );
      // A tool call forwarded by a link: the same invoke as the button route, via "mcp".
      else if (m === "POST" && linkRoute?.[2].startsWith("action/"))
        await guarded(req, res, { auth: linkAuthFor(linkRoute[1]), mutating: true }, async () => {
          const b = await body(req, res);
          if (!b) return;
          if (!hub.has(linkRoute[1]))
            return deny(res, 404, "UNKNOWN_LINK", "register the link first");
          const chatId = typeof b.chatId === "string" ? b.chatId : undefined;
          const meta = { via: "mcp", linkId: linkRoute[1], chatId };
          const result = await invoke(linkRoute[2].slice(7), b.args ?? {}, meta);
          sendJson(res, 200, { ok: true, result });
        });
      else return false;
      return true;
    },
  };
}
