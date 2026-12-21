// Test transport (shipped test helper): routes requests for canonical origins to a loopback fake.
// A PD key goes only to a canonical PlayDreams origin (plan §10) and no env var relaxes that, so a
// test addresses the canonical URL and injects this transport instead. Nothing here is read by
// shipped code; a spawned child gets it only through an explicit `node --import <preload>`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GITHUB_URL, PD_AUTH_URL } from "./pd-auth-client.mjs";
import { PD_USERS_ORIGIN } from "./pd-origins.mjs";

/** A fetch that sends a request for a `routes` origin ({from: to}) to `to`; others pass through. */
export function routeFetch(routes, base = globalThis.fetch) {
  return (input, init) => {
    const u = new URL(typeof input === "string" ? input : (input?.url ?? String(input)));
    const to = routes[u.origin];
    return base(to ? `${to}${u.pathname}${u.search}` : input, init);
  };
}

/** Writes `<dir>/<name>`, a module for a child's `node --import` that routes its global fetch. */
export function routePreload(dir, routes, name = "route-fetch.mjs") {
  const file = join(dir, name);
  const self = JSON.stringify(import.meta.url);
  writeFileSync(
    file,
    `import { routeFetch } from ${self};\nglobalThis.fetch = routeFetch(${JSON.stringify(routes)}, globalThis.fetch);\n`,
  );
  return pathToFileURL(file).href;
}

/** The pd-auth mock's transport: the pd-auth origins and github.com, routed to `url`. */
export function pdAuthTransport(url) {
  const routes = { [PD_AUTH_URL]: url, [PD_USERS_ORIGIN]: url, [GITHUB_URL]: url };
  return {
    fetchFn: routeFetch(routes),
    preload: (dir) => routePreload(dir, routes, "pd-auth-route.mjs"),
  };
}
