// The foldable chat pane is on EVERY Art Studio page. The shell owns it: every rendered route loads
// the chat module itself (one tag, before the page's own script), so no page or plugin tab can ship
// without it by forgetting an import. Routes are enumerated from the route and nav tables, never
// a hand-written list, so a new page is covered the day it is added.
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderShell, SHELL_PATHS } from "./sprite-studio-shell.mjs";
import { STUDIO_GEAR, STUDIO_KEYS, STUDIO_NAV } from "./studio-nav.mjs";

const CHAT_TAG = '<script type="module" src="/art-studio/assets/studio-chat.js"></script>';
const routeOfPath = (href) =>
  Object.entries(SHELL_PATHS).find(([, p]) => p === new URL(href, "http://x").pathname)?.[0];

test("every studio route and every nav, gear and keys destination renders the chat pane", () => {
  const routes = new Set(Object.keys(SHELL_PATHS));
  for (const entry of [...STUDIO_NAV, STUDIO_GEAR, STUDIO_KEYS]) {
    const route = routeOfPath(entry.href);
    assert.ok(route, `nav entry ${entry.id} (${entry.href}) has no shell route`);
    routes.add(route);
  }
  assert.equal(
    routes.size,
    Object.keys(SHELL_PATHS).length,
    "a nav entry points outside the route table",
  );
  for (const route of routes) {
    const html = renderShell({ route });
    const at = html.indexOf(CHAT_TAG);
    assert.ok(at > 0, `${route}: the shell does not load the chat pane`);
    assert.equal(html.indexOf(CHAT_TAG, at + 1), -1, `${route}: the chat module is loaded twice`);
    const pageScript = html.lastIndexOf('<script type="module"');
    assert.ok(at <= pageScript, `${route}: the chat loads before the page's own script`);
    assert.ok(html.indexOf("SS_READY") < at, `${route}: the session script precedes the chat`);
  }
});
