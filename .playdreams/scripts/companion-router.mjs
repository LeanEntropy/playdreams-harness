// .playdreams/scripts/companion-router.mjs
import "./lib/script-run.mjs";
import { createServer, request as httpRequest } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isPrivatePath, isProtectedTarget, PRIVATE_PREFIXES } from "./companion-private-path.mjs";
import { baseDomain, lookup } from "./companion-registry.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";

// The Companion host-router: one always-on local service behind the tunnel. The
// tunnel maps *-companion.<base domain> -> here; this demuxes by subdomain to the
// right project's companion-serve on 127.0.0.1. The edge Worker stamps
// X-Companion-Subdomain (authoritative); Host parsing is a local-testing fallback.
// Trusting the header is safe: only the Worker reaches this over the tunnel; direct
// 127.0.0.1 access is local-only.

export function subdomainFromRequest(headers, base = null) {
  const explicit = headers["x-companion-subdomain"];
  if (explicit) return String(explicit).toLowerCase();
  const host = String(headers["host"] ?? "")
    .toLowerCase()
    .split(":")[0];
  const cs = "-companion";
  const suffix = `.${base}`;
  if (base && host.endsWith(suffix)) {
    const label = host.slice(0, -suffix.length).split(".")[0];
    return label.endsWith(cs) && label.length > cs.length ? label.slice(0, -cs.length) : null;
  }
  if (host.endsWith(".localhost")) {
    const label = host.slice(0, -".localhost".length).split(".")[0];
    if (!label) return null;
    return label.endsWith(cs) && label.length > cs.length ? label.slice(0, -cs.length) : label;
  }
  return null;
}

// The boundary itself lives in companion-private-path.mjs — this file proxies, that file
// decides. Re-exported here because the deny list IS part of the router's contract and
// callers should not have to know which file the predicate was factored into.
export {
  hasRootDesignator,
  isPrivatePath,
  isProtectedTarget,
  normalizeTarget,
  PRIVATE_PREFIXES,
} from "./companion-private-path.mjs";

export function createRouter({
  base = baseDomain(),
  registryFile,
  privatePrefixes = PRIVATE_PREFIXES,
} = {}) {
  return createServer((cReq, cRes) => {
    // Enforced in the trusted routing table: before subdomain lookup, before proxying,
    // before a byte of the request body is read. The body is never piped upstream because
    // this returns without ever calling cReq.pipe.
    if (isPrivatePath(cReq.url, privatePrefixes) || isProtectedTarget(cReq.url)) {
      cRes.writeHead(404, {
        "Content-Type": "text/plain",
        "X-Content-Type-Options": "nosniff",
      });
      cRes.end("not available over the tunnel");
      return;
    }
    const sub = subdomainFromRequest(cReq.headers, base);
    const entry = sub ? lookup(sub, registryFile) : null;
    if (!entry) {
      cRes.writeHead(502, { "Content-Type": "text/plain" });
      cRes.end(sub ? `no companion registered for "${sub}"` : "missing companion subdomain");
      return;
    }
    const up = httpRequest(
      {
        host: "127.0.0.1",
        port: entry.port,
        method: cReq.method,
        path: cReq.url,
        headers: cReq.headers,
      },
      (uRes) => {
        cRes.writeHead(uRes.statusCode, uRes.headers);
        uRes.pipe(cRes);
      },
    );
    up.on("error", () => {
      // If the upstream dies mid-stream the response is already started — a second
      // writeHead would throw ERR_HTTP_HEADERS_SENT and crash this long-running
      // service. Only send the 502 if we haven't begun responding.
      if (cRes.headersSent) {
        cRes.destroy();
        return;
      }
      cRes.writeHead(502, { "Content-Type": "text/plain" });
      cRes.end(`companion "${sub}" is registered but unreachable`);
    });
    cReq.pipe(up);
  });
}

// CLI: node companion-router.mjs [--port N]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  // Config comes from the single harness .env, resolved relative to THIS script so it
  // works regardless of the service's CWD (the router runs as a machine-level service).
  const repoRoot = repoRootFrom(import.meta.url);
  loadEnvOrExit(resolve(repoRoot));
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--port");
  const port = Number(
    (i >= 0 ? argv[i + 1] : undefined) ?? process.env.COMPANION_CLOUDFLARE_ROUTER_PORT ?? 4100,
  );
  createRouter().listen(port, "127.0.0.1", () => {
    console.log(
      `[companion-router] 127.0.0.1:${port} — demux *-companion.${baseDomain() ?? "<COMPANION_CLOUDFLARE_BASE_DOMAIN unset>"} by X-Companion-Subdomain/Host`,
    );
  });
}
