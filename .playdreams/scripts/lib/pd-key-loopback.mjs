// The connect flow's loopback listener (sign-in plan §7, step 5). It binds 127.0.0.1 only (never
// 0.0.0.0, so no firewall prompt), on port 0 for a new grant or the recorded port when resuming.
// It accepts exactly one `GET /done?grant=<id>&proof=<proof>` whose grant matches, answers with a
// local "Connected" page, hands the proof to the caller and closes. Anything else gets a 404 and the
// listener keeps waiting, until the grant expires. One listener per key file per process, so the
// Studio server can hold it across sign-in steps. The proof is useless without the device code the
// client holds; no key ever passes through here.
import { createServer } from "node:http";

const HOST = "127.0.0.1";
const PROOF_RE = /^[A-Za-z0-9_-]{16,256}$/;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>PlayDreams</title>
<style>body{font:16px system-ui,sans-serif;margin:15vh auto;max-width:28em;text-align:center}</style>
</head><body><h1>Connected.</h1><p>You can close this tab.</p></body></html>`;
const listeners = new Map();
const norm = (s) =>
  String(s ?? "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();

/** True when `grant` names this grant: its grant_id, or its user code with or without the dash. */
export const grantMatches = (grant, { grantId, userCode }) =>
  Boolean(grant) &&
  ((grantId && grant === grantId) || (userCode && norm(grant) === norm(userCode)));

/**
 * openListener({ keyFile, port = 0, grant, expiresAt, onProof }) →
 *   Promise<{ port, proof: Promise<string|null>, expireAt(iso), close() } | null> (null: the bind
 *   failed). `grant` ({ grantId, userCode }) is read per request, so it may be filled in after the
 *   bind (the port goes into the grant start). A listener already open for keyFile is returned as is.
 */
export function openListener({ keyFile, port = 0, grant = {}, expiresAt, onProof }) {
  const held = listeners.get(keyFile);
  if (held) return Promise.resolve(held);
  let settle;
  const proof = new Promise((r) => {
    settle = r;
  });
  let used = false;
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", `http://${HOST}`);
    const host = String(req.headers.host ?? "");
    const ok =
      !used &&
      req.method === "GET" &&
      u.pathname === "/done" &&
      host === `${HOST}:${server.address()?.port}` &&
      grantMatches(u.searchParams.get("grant"), grant) &&
      PROOF_RE.test(u.searchParams.get("proof") ?? "");
    if (!ok) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    const value = u.searchParams.get("proof");
    if (listeners.get(keyFile) === handle) listeners.delete(keyFile); // exactly one: no second /done
    res.on("finish", () => handle.close());
    res
      .writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      })
      .end(PAGE);
    used = true;
    try {
      onProof?.(value);
    } finally {
      settle(value);
    }
  });
  let timer = null;
  const handle = {
    port: 0,
    proof,
    expireAt(iso) {
      if (timer) clearTimeout(timer);
      const ms = Date.parse(iso ?? "") - Date.now();
      if (!Number.isFinite(ms)) return;
      timer = setTimeout(() => handle.close(), Math.max(0, ms));
      timer.unref();
    },
    close() {
      if (listeners.get(keyFile) === handle) listeners.delete(keyFile);
      if (timer) clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
      settle(null);
    },
  };
  return new Promise((resolve) => {
    server.once("error", () => resolve(null));
    server.listen({ host: HOST, port, exclusive: true }, () => {
      handle.port = server.address().port;
      server.unref();
      handle.expireAt(expiresAt);
      listeners.set(keyFile, handle);
      resolve(handle);
    });
  });
}

/** The listener this process holds for keyFile, or null. */
export const heldListener = (keyFile) => listeners.get(keyFile) ?? null;
export const closeListener = (keyFile) => listeners.get(keyFile)?.close();
