// The project's own Gallery section (art-studio-project-assets.mjs serves the module). The module
// is project code an agent can write, so it runs SANDBOXED (project-assets-bridge.js): this page
// fetches its source with the session token, starts an opaque-origin iframe and hands the source
// over by message; the frame reaches the studio only through the bridge's read-only allowlist and
// never sees the token. Nothing configured: the section stays hidden after one status call.
import { createBridge, FRAME_SANDBOX, frameDoc } from "./project-assets-bridge.js";
import { apiFetch, esc, requestInit, session, sessionToken } from "./ss-common.js";

/** Fetch one allowlisted media URL with the token; the frame gets the Blob, never the request. */
async function fetchMedia(url) {
  await session();
  const res = await fetch(url, requestInit({ token: sessionToken() }));
  if (!res.ok) throw new Error(`an image failed to load (${res.status})`);
  return res.blob();
}

/** One allowlisted GET with the token, answered for ANY status: the frame builds its Response. */
async function apiGet(path) {
  await session();
  const res = await fetch(`/api/art-studio/${path}`, requestInit({ token: sessionToken() }));
  return {
    status: res.status,
    statusText: res.statusText,
    contentType: res.headers.get("content-type") ?? "",
    body: await res.text(),
  };
}

/** Mount the configured project module into `section`; resolves true when its frame started. */
export async function mountProjectAssets(section) {
  let status;
  try {
    status = await apiFetch("project-assets");
  } catch {
    return false;
  }
  if (!status.configured) return false;
  section.hidden = false;
  const fail = (msg) => {
    section.innerHTML = `<p class="g-project-error">Project assets: ${esc(msg)}</p>`;
    return false;
  };
  if (!status.module) return fail(status.error ?? "the configured module is unusable");
  try {
    await session();
    const res = await fetch("/api/art-studio/project-assets/module.js", requestInit({ token: sessionToken() }));
    if (!res.ok) return fail(`the module did not load (${res.status})`);
    const source = await res.text();
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", FRAME_SANDBOX);
    frame.setAttribute("title", "project assets");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.style.cssText = "width:100%;height:0;border:0;display:block";
    frame.srcdoc = frameDoc();
    const onMessage = createBridge({
      frame,
      source,
      apiFetch: apiGet,
      fetchMedia,
      onResize: (h) => {
        frame.style.height = `${h}px`;
      },
    });
    window.addEventListener("message", onMessage);
    section.replaceChildren(frame);
    return true;
  } catch (e) {
    return fail(e?.message ?? "the module failed");
  }
}
