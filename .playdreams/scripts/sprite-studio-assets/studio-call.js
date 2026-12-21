// One authenticated fetch for a Studio page's own routes (the Keys page; Settings keeps its own copy
// in settings.js). Every call waits for the tab's session; `keyed: true` sends the page key, which
// lives in SS_PAGE and this tab's sessionStorage. A page key the host refused (this tab outlived the
// host that issued it) is dropped: the page then shows its controls locked. Errors carry the
// route's code, never a value.
import { session, sessionToken, TOKEN_HEADER } from "./ss-common.js";

/** The page's fetch and page-key reader: { call, pageKey }. */
export function createCall() {
  let keyRefused = false;
  const pageKey = () => (keyRefused ? null : (globalThis.SS_PAGE?.pageKey ?? null));
  async function call(path, { body, keyed } = {}) {
    await session();
    const headers = { [TOKEN_HEADER]: sessionToken() };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (keyed) headers["x-pd-page-key"] = pageKey() ?? "";
    let r;
    try {
      r = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
      });
    } catch {
      throw Object.assign(new Error("the studio did not answer"), { code: "UNREACHABLE" });
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) {
      const e = Object.assign(new Error(j.error ?? `request failed (${r.status})`), { code: j.code });
      if (e.code === "BAD_PAGE_KEY") {
        keyRefused = true;
        globalThis.sessionStorage?.removeItem("ssPageKey");
      }
      throw e;
    }
    return j;
  }
  return { call, pageKey };
}
