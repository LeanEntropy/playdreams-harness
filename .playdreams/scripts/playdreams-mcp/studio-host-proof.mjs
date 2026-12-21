// How an attaching launch tells the real Studio holder from a local process squatting on a freed
// port. The lock port answers only `id` = holderId(nonce), never the nonce. The HTTP endpoint named
// by host.json must answer a fresh challenge with an HMAC keyed by the session token over the
// challenge, the nonce and the host link id: only the process that minted the token can, and the
// token itself never goes over the wire for this.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { request } from "node:http";

/** The unauthenticated route the holder answers a challenge on (studio-app.mjs). */
export const HELLO_PATH = "/api/link/hello";
const CHALLENGE_RE = /^[0-9a-f]{64}$/;
const MAX_BODY = 4096;

/** The public id of a host instance: what the lock port answers instead of the nonce. */
export const holderId = (nonce) =>
  createHash("sha256").update(`pd-studio-holder:${nonce}`).digest("hex");

/** The holder's answer to `challenge`, or null for a malformed challenge. */
export function holderProof({ token, nonce, hostLinkId }, challenge) {
  if (typeof token !== "string" || !token || !CHALLENGE_RE.test(String(challenge))) return null;
  const mac = createHmac("sha256", token)
    .update(`pd-studio-hello|${challenge}|${nonce}|${hostLinkId}`)
    .digest("hex");
  return { hostLinkId, id: holderId(nonce), mac };
}

/** Answers GET HELLO_PATH?c=<challenge> for `holder` ({ token, nonce, hostLinkId }). → handled? */
export function answerHello(req, res, holder) {
  const u = new URL(req.url, "http://x");
  if (req.method !== "GET" || u.pathname !== HELLO_PATH) return false;
  const proof = holderProof(holder, u.searchParams.get("c"));
  res.writeHead(proof ? 200 : 400, { "content-type": "application/json" });
  res.end(JSON.stringify(proof ?? { ok: false, code: "BAD_CHALLENGE" }));
  return true;
}

const same = (a, b) =>
  typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * True when `host.port` proves it holds `token` for host record `host` ({ port, nonce,
 * hostLinkId }). Sends a random challenge only, never the token.
 */
export function verifyHolder(host, token, { timeoutMs = 1000 } = {}) {
  const challenge = randomBytes(32).toString("hex");
  const want = holderProof({ token, nonce: host.nonce, hostLinkId: host.hostLinkId }, challenge);
  if (!want || !Number.isInteger(host.port)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: host.port,
        path: `${HELLO_PATH}?c=${challenge}`,
        headers: { host: `127.0.0.1:${host.port}` },
        timeout: timeoutMs,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
          if (body.length > MAX_BODY) req.destroy();
        });
        res.on("end", () => {
          try {
            const v = JSON.parse(body);
            const ok = v.hostLinkId === want.hostLinkId && v.id === want.id;
            resolve(res.statusCode === 200 && ok && same(v.mac, want.mac));
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}
