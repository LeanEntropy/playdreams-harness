// The Companion server's write guard: any other web page open in the same browser can POST to
// 127.0.0.1, so a state-changing request must prove it came from a page THIS server served.
// Three checks, all required:
//   1. Host is a loopback name — a DNS-rebinding page arrives with its own hostname.
//   2. Origin equals http://<Host>; a request without Origin passes only when the browser marks
//      it Sec-Fetch-Site: same-origin. A cross-site page cannot forge either header.
//   3. X-Companion-Token equals the per-server-start token injected into every page served
//      (constant-time compare). Static copies (file://, a published snapshot) never carry it.
import { randomBytes } from "node:crypto";
import { secretsMatch } from "../sprite-studio-auth.mjs";

export const TOKEN_HEADER = "x-companion-token";
export const TOKEN_META = "pd-companion-token";

export function newSessionToken() {
  return randomBytes(32).toString("base64url");
}

// "127.0.0.1:4178" -> true; "localhost", "<sub>.localhost", "[::1]" too. Anything else -> false.
export function isLoopbackHost(hostHeader) {
  const raw = String(hostHeader ?? "")
    .trim()
    .toLowerCase();
  if (!raw) return false;
  const name = raw.startsWith("[") ? raw.slice(0, raw.indexOf("]") + 1) : raw.split(":")[0];
  return (
    name === "127.0.0.1" || name === "localhost" || name.endsWith(".localhost") || name === "[::1]"
  );
}

// null when a request may be answered at all, else a short reason. Without this a DNS-rebinding page
// (its own hostname, pointed at 127.0.0.1) reads every served file. `hosts` are this project's own
// public names, which companion-router forwards unchanged; only the Host header counts, because a
// page can set X-Companion-Subdomain and its like but never Host.
export function hostRefusal(headers, hosts = []) {
  const name = String(headers.host ?? "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  return isLoopbackHost(headers.host) || hosts.includes(name) ? null : "host is not this server";
}

const single = (v) => (typeof v === "string" ? v : undefined);

// null when the write may proceed, else a short reason (never echoes the token).
export function writeRefusal(headers, token) {
  const host = single(headers.host);
  if (!isLoopbackHost(host)) return "host is not loopback";
  const origin = single(headers.origin);
  if (origin !== undefined) {
    if (origin.toLowerCase() !== `http://${host.toLowerCase()}`) return "cross-origin request";
  } else if (single(headers["sec-fetch-site"]) !== "same-origin") {
    return "no Origin and not same-origin";
  }
  if (!secretsMatch(single(headers[TOKEN_HEADER]), token)) return "missing or invalid token";
  return null;
}

// The token as a <meta> right after <head> (or at the top when there is no head element).
export function injectToken(html, token) {
  const text = String(html);
  const meta = `<meta name="${TOKEN_META}" content="${token}">`;
  const m = text.match(/<head(\s[^>]*)?>/i);
  if (!m) return meta + text;
  const at = m.index + m[0].length;
  return text.slice(0, at) + meta + text.slice(at);
}
