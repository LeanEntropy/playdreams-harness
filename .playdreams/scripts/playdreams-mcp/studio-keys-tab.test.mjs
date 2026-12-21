// The Keys tab and the studio UI tools (Keys plan 5.3, G1): studio_navigate may go there, but
// studio_select / studio_filter / studio_set_view refuse a tab showing the Keys page with
// OWNER_ONLY_ENV and send it nothing. For keys the chat path is "open the Keys page", no more.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoke } from "./action-registry.mjs";
import { openLive, serveRoutes, waitFor } from "./studio-testkit.mjs";

test("UI tools refuse a Keys tab; studio_navigate still reaches it", async () => {
  let s = null;
  s = await serveRoutes({ invoke: (n, a, m) => invoke(n, a, m, { deps: { hub: s.hub } }) });
  const keys = await openLive(s, { tab: "tab_k", page: "keys" });
  const gallery = await openLive(s, { tab: "tab_g", page: "gallery" });
  const run = (name, args) => invoke(name, args, { via: "mcp" }, { deps: { hub: s.hub } });
  try {
    await waitFor(() => s.hub.streamCount() === 2, 2000, "two streams");
    assert.equal(s.hub.tabPage("tab_k"), "keys");
    s.hub.focus("tab_k"); // studio_filter takes no tab_id: it acts on the focused tab
    for (const [name, args] of [
      ["studio_select", { ids: ["a"], tab_id: "tab_k" }],
      ["studio_filter", { text: "x" }],
      ["studio_set_view", { chat: false }],
    ])
      await assert.rejects(run(name, args), (e) => e.code === "OWNER_ONLY_ENV", name);
    assert.ok(
      !keys.events.some((e) => e.event === "ui"),
      "the Keys tab got no ui event from a refused tool",
    );
    const nav = await run("studio_navigate", { tab: "gallery", tab_id: "tab_k" });
    assert.equal(nav.action, "studio_navigate");
    const sel = await run("studio_select", { ids: ["a"], tab_id: "tab_g" });
    assert.equal(sel.tabId, "tab_g", "other pages are unaffected");
  } finally {
    keys.close();
    gallery.close();
    await s.close();
  }
});
