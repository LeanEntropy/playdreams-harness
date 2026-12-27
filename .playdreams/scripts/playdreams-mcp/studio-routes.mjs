// The studio host's request mounting, split out of studio-app.mjs (which builds the parts): the
// exact-Host check, the attach hello, the background-scan halt, the Gallery redirect, then each
// route group in order, the fence for writes, and last the Companion's own handlers.
import { expectedOrigins } from "../sprite-studio-auth.mjs";
import { sendJson } from "./live-stream.mjs";
import { answerHello } from "./studio-host-proof.mjs";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Bind to loopback on `preferredPort`, or on any free port when it is taken → the port. */
export function listen(server, preferredPort) {
  return new Promise((resolve, reject) => {
    const attempt = (port, fallback) => {
      server.once("error", (e) => {
        if (e.code === "EADDRINUSE" && fallback) attempt(0, false);
        else reject(e);
      });
      server.listen(port, "127.0.0.1", () => {
        server.removeAllListeners("error");
        server.on("error", () => {});
        resolve(server.address().port);
      });
    };
    attempt(preferredPort || 0, Boolean(preferredPort));
  });
}

/**
 * mountStudioRoutes(server, { ctx, hostLinkId, groups, fence, onSuperseded, scan }). `groups` are
 * route handlers ({ handle(req, res) -> handled? }) asked in order; `scan()` is the running
 * background scan or null. The Companion's listeners are taken off `server` and run last.
 */
export function mountStudioRoutes(server, { ctx, hostLinkId, groups, fence, onSuperseded, scan }) {
  const companion = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", async (req, res) => {
    try {
      // No tunnel fronts this server, so every request must name it exactly: this is the
      // DNS-rebinding defence for the Companion's static handler too.
      const hosts = expectedOrigins(ctx.port).map((o) => o.slice("http://".length));
      if (!hosts.includes(req.headers.host))
        return sendJson(res, 403, { ok: false, code: "BAD_HOST", error: "wrong Host" });
      // An attaching launch's challenge: proves this is the holder without the token on the wire.
      const holder = { token: ctx.token, nonce: String(ctx.generation), hostLinkId };
      if (answerHello(req, res, holder)) return;
      scan()?.track(req, res); // a user request halts the background scan at once (art-scan-gate.mjs)
      // The studio's landing page is Gallery (its nav has no Home); the Companion keeps its index.
      if (req.method === "GET" && (req.url === "/" || req.url === "")) {
        res.writeHead(302, { Location: "/art-studio/gallery" });
        return res.end();
      }
      for (const g of groups) if (await g.handle(req, res)) return;
      if (!SAFE.has(req.method) && (await fence())) {
        res.once("finish", onSuperseded);
        return sendJson(res, 409, { ok: false, code: "SUPERSEDED", error: "host superseded" });
      }
      for (const l of companion) l.call(server, req, res);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { ok: false, code: "ERROR", error: "failed" });
      else res.end();
    }
  });
}
