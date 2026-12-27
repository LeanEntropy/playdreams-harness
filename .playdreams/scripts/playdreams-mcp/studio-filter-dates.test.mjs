// X0 (plan 2026-11-20 §2 rule 14, owner test 25): the chat filters the gallery by dates the way the
// page does. "Show me only images I worked on yesterday" is studio_filter({ range: "yesterday",
// kind: "image", actor }) and lands the page in the state its own Yesterday button and filters give.
import assert from "node:assert/strict";
import { test } from "node:test";
import { quickRange } from "../sprite-studio-assets/gallery-view.js";
import { initialState, reduce, uiEvent } from "../sprite-studio-assets/studio-reducer.js";
import { invoke } from "./action-registry.mjs";

const NOW = new Date(2026, 10, 21, 15, 30).getTime(); // a Saturday afternoon, local

function fakeHub() {
  const sent = [];
  return {
    sent,
    focusedTab: () => "tab_1",
    hasTab: (id) => id === "tab_1",
    sendTo: (_id, _type, event) => sent.push(event),
  };
}
const filter = async (args) => {
  const hub = fakeHub();
  await invoke("studio_filter", args, { via: "mcp" }, { deps: { hub, now: () => NOW } });
  return hub.sent[0];
};
const fromButtons = (events) =>
  events.reduce(reduce, initialState({ tab: "gallery" })).filters.gallery;

test("'only images I worked on yesterday' sets the state the Yesterday button gives", async () => {
  const me = "agent:jen";
  const e = await filter({ range: "yesterday", kind: "image", actor: me });
  const viaChat = reduce(initialState({ tab: "gallery" }), e).filters.gallery;
  const viaPage = fromButtons([
    uiEvent("studio_filter", quickRange("yesterday", new Date(NOW))),
    uiEvent("studio_filter", { kind: "image" }),
    uiEvent("studio_filter", { actor: me }),
  ]);
  assert.deepEqual(viaChat, viaPage);
  assert.equal(viaChat.from, "2026-11-20");
  assert.equal(viaChat.to, "2026-11-20");
});

test("today, this week and clear match their buttons; explicit days pass through", async () => {
  for (const [range, name] of [
    ["today", "today"],
    ["this-week", "week"],
  ]) {
    const e = await filter({ range });
    assert.deepEqual({ from: e.args.from, to: e.args.to }, quickRange(name, new Date(NOW)), range);
  }
  const cleared = await filter({ clear: true });
  assert.deepEqual({ from: cleared.args.from, to: cleared.args.to }, { from: "", to: "" });
  const days = await filter({ from: "2026-11-01", to: "2026-11-02" });
  assert.deepEqual(fromButtons([days]).from, "2026-11-01");
});

test("a range with explicit days, or a bad day, is refused", async () => {
  const refused = (args) =>
    invoke("studio_filter", args, { via: "mcp" }, { deps: { hub: fakeHub() } }).then(
      () => null,
      (e) => e.code,
    );
  assert.equal(await refused({ range: "today", from: "2026-11-01" }), "BAD_ARGS");
  assert.equal(await refused({ range: "today", clear: true }), "BAD_ARGS");
  assert.equal(await refused({ from: "21/11/2026" }), "BAD_ARGS");
  // Every list page takes dates now (Images, Sprites); a facet of another tab is still refused.
  assert.equal(await refused({ tab: "images", range: "today" }), null);
  assert.equal(await refused({ tab: "sprites", range: "today" }), null);
  assert.equal(await refused({ tab: "sprites", subject: "hero" }), "BAD_ARGS");
});

test("studio_navigate reaches every studio page, Settings included", async () => {
  const { TAB_PATHS } = await import("../sprite-studio-assets/studio-reducer.js");
  const nav = (await import("./action-registry.mjs")).ACTIONS.find(
    (a) => a.name === "studio_navigate",
  );
  assert.deepEqual(nav.schema.properties.tab.enum, Object.keys(TAB_PATHS));
  assert.ok(nav.schema.properties.tab.enum.includes("settings"));
});
