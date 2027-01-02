// The HTTP side of the stock plugin tabs (project-tabs.mjs), split out so the studio router and
// shell stay under the line cap:
//   serveProjectRoute(req, res, cfg, { method, rest, rawPath, url }) -> Promise<boolean>
//     answers a plugin route (`<METHOD> plugin/<id>/<leaf>` under /api/art-studio/); false when
//     the request is not one. A Buffer reply streams as a GLB, a falsy one is a 403, and an
//     `{ ok:false, status:4xx, code, error }` reply is that client error.
//   projectPageScript(meta, asset) -> the page's module tag; a tab whose META entry says
//     `mount: true` (the Characters tab) mounts through an inline module that hands it the
//     generation-aware fetch and the model fetcher.
// project-tabs.mjs is imported LAZILY: it awaits the plugin at top level, and a static import would
// put that await into every graph that imports the studio router, which breaks a synchronous
// require() of those modules (capability-scan.mjs requires art-studio-project-assets.mjs).
import { sendJson } from "./sprite-studio-api-http.mjs";
import { SECURITY_HEADERS } from "./sprite-studio-auth.mjs";

export async function serveProjectRoute(req, res, cfg, { method, rest, rawPath, url }) {
  if (!rest.startsWith("plugin/")) return false;
  const { projectRoutes } = await import("./project-tabs.mjs");
  const route = projectRoutes.get(`${method} ${rest}`);
  if (!route || rawPath !== url.pathname) return false;
  const data = await route(req, cfg, url.searchParams);
  if (!data) sendJson(res, 403, { ok: false, error: "Preview unavailable" });
  else if (
    data.ok === false &&
    Number.isInteger(data.status) &&
    data.status >= 400 &&
    data.status < 500
  )
    // A plugin's own client error (e.g. an unknown filter): its status, code and message only, with
    // the technical detail when that is a text.
    sendJson(res, data.status, {
      ok: false,
      code: String(data.code),
      error: String(data.error),
      ...(typeof data.detail === "string" && { detail: data.detail }),
    });
  else if (Buffer.isBuffer(data)) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "model/gltf-binary",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } else sendJson(res, 200, data);
  return true;
}

export function projectPageScript({ script, mount }, asset) {
  if (mount !== true) return `<script type="module" src="${asset(script)}"></script>`;
  return `<script type="module">
  import { apiFetch, requestInit, sessionToken } from "${asset("ss-common.js")}";
  import { mount } from "${asset(script)}";
  function fetchModel(path, ticket, signal) {
    const init = requestInit({ token: sessionToken() });
    return fetch("/api/art-studio/" + path, { ...init, signal,
      headers: { ...init.headers, "X-Project-Ticket": ticket } });
  }
  function projectFetch(path, options = {}) {
    const { generation, binary, ...opts } = options;
    if (!generation) return apiFetch(path, opts);
    return apiFetch(path, opts, { async fetch(url, init) {
      init.headers["X-PD-Generation"] = String(generation);
      const response = await fetch(url, init);
      if (!binary || !response.ok) return response;
      // Keep apiFetch's checkout retry and error handling for binary responses.
      const bytes = await response.arrayBuffer();
      return { ok:true, status:response.status, json:async () => bytes };
    } });
  }
  mount({ root: document.getElementById("ss-root"), apiFetch: projectFetch, fetchModel });
</script>`;
}
