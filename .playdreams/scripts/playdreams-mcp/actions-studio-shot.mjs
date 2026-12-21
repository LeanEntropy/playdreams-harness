// studio_screenshot (Phase 3). viewport / stage / element: the tab composes the PNG itself (canvas,
// no spawn) as its answer to a `capture-request`, and the host writes it under
// .playdreams/var/screenshots/studio/. full: the one spawn on this path, a headless Chrome through
// sprite-studio-capture.mjs's captureUrl, its profile under .playdreams/var/tmp/studio-chrome/
// (removed when the capture ends). The link token rides only in the URL fragment handed to Chrome
// over CDP; the result carries the PNG path and numbers, never a secret.
import { captureUrl } from "../sprite-studio-capture.mjs";
import { unverifiable } from "../verdict.mjs";
import { chromeProfileRoot, writeShot } from "./capture-store.mjs";
import { untrusted } from "./channel.mjs";

export const SCOPES = ["viewport", "stage", "element", "full"];
export const CAPTURE_TIMEOUT_MS = 15000;
const ROUTE_RE = /^\/(?:art-studio|sprite-studio|art)(?:[/?][A-Za-z0-9/_\-?=&%.]{0,400})?$/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
export const TAB_ID = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,128}$",
  description: "the studio tab (from studio_state); default: the focused tab",
};

/** The tab to ask: tab_id, else the focused one. Throws NO_TAB / UNKNOWN_TAB. */
export function tabFor(hub, tab_id) {
  const tabId = tab_id ?? hub.focusedTab();
  if (!tabId) throw fail(409, "NO_TAB", "no studio tab is open: call studio_open first");
  if (!hub.hasTab(tabId)) throw fail(404, "UNKNOWN_TAB", `tab ${tabId} is not open`);
  return tabId;
}

/** Ask a tab for a capture; → the answer with its PNG, or a result object explaining why not. */
export async function askTab(hub, tabId, payload, timeoutMs = CAPTURE_TIMEOUT_MS) {
  const r = await hub.requestCapture(tabId, payload, timeoutMs);
  if (r?.noTab) throw fail(404, "UNKNOWN_TAB", `tab ${tabId} is not open`);
  if (r?.timedOut)
    return {
      refused: { verdict: unverifiable(`tab ${tabId} did not answer within ${timeoutMs} ms`) },
    };
  if (r?.closed) throw fail(503, "CLOSED", "the studio host is closing");
  if (typeof r?.error === "string")
    return {
      refused: {
        verdict: unverifiable("the page could not compose the capture"),
        ...untrusted({ pageError: r.error }),
      },
    };
  return { answer: r };
}

async function fullPage({ ctx, hub, studio, chrome }, tab_id) {
  let route = "/art-studio";
  const tabId = tab_id ?? hub.focusedTab();
  if (tabId) {
    const s = await hub.requestState(tabId);
    const r = s?.tabs?.[0]?.route;
    if (typeof r === "string" && ROUTE_RE.test(r)) route = r;
  }
  const origin = `http://127.0.0.1:${ctx.port}`;
  const url = new URL(route, origin);
  if (url.origin !== origin) throw fail(400, "BAD_ROUTE", "the page route left the studio");
  url.hash = `t=${ctx.token}`;
  const shot = await captureUrl({
    url: url.href,
    profileRoot: chromeProfileRoot(studio.repoRoot),
    wait: "#ss-root > *", // the shell renders its content after a fetch
    deps: chrome ?? {},
  });
  if (!shot.ok) return { scope: "full", verdict: unverifiable(shot.reason) };
  const out = writeShot(studio.repoRoot, "full", shot.png);
  return { scope: "full", via: "chrome", ...out, ...untrusted({ route }) };
}

export const STUDIO_SHOT_ACTIONS = [
  {
    name: "studio_screenshot",
    scope: "read",
    kind: "domain",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Screenshot the artist's studio tab: viewport (what the tab shows), stage (the picker's frame view or the main panel), element (a CSS selector). The page composes it itself. full renders the page in a headless Chrome instead (one browser launch, so seconds slower; exact DOM). domText false: the page could draw only its images and canvases. Returns the PNG path under .playdreams/var/screenshots/studio/.",
    schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: SCOPES, default: "viewport" },
        selector: { type: "string", maxLength: 200, description: "for scope element" },
        tab_id: TAB_ID,
      },
      additionalProperties: false,
    },
    handler: async ({ scope, selector, tab_id }, deps) => {
      const root = deps?.studio?.repoRoot;
      if (typeof root !== "string") throw fail(503, "NO_STUDIO", "the studio store is not mounted");
      if (scope === "full") return fullPage(deps, tab_id);
      if (scope === "element" && !selector)
        throw fail(400, "BAD_ARGS", "scope element needs a selector");
      const tabId = tabFor(deps.hub, tab_id);
      const payload = { kind: "shot", scope, ...(scope === "element" ? { selector } : {}) };
      const { answer, refused } = await askTab(deps.hub, tabId, payload, deps.captureTimeoutMs);
      if (refused) return { scope, tab_id: tabId, ...refused };
      const out = writeShot(root, scope, answer.png);
      const { viewport = null, domText } = answer;
      return { scope, tab_id: tabId, via: "page", ...out, viewport, domText };
    },
  },
];
