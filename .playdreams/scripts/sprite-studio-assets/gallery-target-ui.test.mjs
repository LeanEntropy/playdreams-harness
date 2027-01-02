// studio-ui.js installs this tab's edit target on every page (plan 2026-11-18 §10): the agent's
// ?edit= is consumed into route state, stays out of the address bar, rides a same-tab navigation,
// and every write request carries it. Its own file: the target is one instance per page.
import assert from "node:assert/strict";
import { test } from "node:test";

test("a page opened with ?edit= keeps it as route state and carries it on navigation", async () => {
  const assigned = [];
  const replaced = [];
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = { name: "" };
  globalThis.history = { replaceState: (_s, _t, u) => replaced.push(u) };
  globalThis.location = {
    pathname: "/art-studio/gallery",
    search: "?kind=sprite&edit=w-0123456789ab",
    hash: "",
    assign: (u) => assigned.push(u),
  };
  globalThis.document = { addEventListener() {} };
  const ui = await import("./studio-ui.js");
  const { editTargetHeaders } = await import("./ss-common.js");
  const { getTarget } = await import("./gallery-target.js");
  assert.equal(ui.studio.get().edit, "w-0123456789ab");
  assert.equal(getTarget().checkoutId, "w-0123456789ab");
  assert.deepEqual(replaced, ["/art-studio/gallery?kind=sprite"], "consumed from the address bar");
  assert.match(globalThis.window.name, /^ss-\d+$/, "the tab got its own name");
  assert.deepEqual(editTargetHeaders(), { "X-PD-Edit-Target": "w-0123456789ab" });
  ui.studio.dispatch({ type: "ui", action: "studio_navigate", args: { tab: "images" } });
  assert.deepEqual(assigned, ["/art-studio/images?edit=w-0123456789ab"]);
});
