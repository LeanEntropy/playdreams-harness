// Activity step lines: the action name maps to a short label; arguments never reach the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activityLabel } from "./chat-activity.mjs";

test("known actions read as plain steps; unknown ones are built from the name alone", () => {
  assert.equal(activityLabel("art_list"), "Reading the gallery");
  assert.equal(activityLabel("studio_navigate"), "Opening a studio page");
  assert.equal(activityLabel("art_new_thing"), "Running art new thing");
});

test("anything that is not a plain action identifier gets no line", () => {
  for (const bad of [null, 42, "", "Art_List", "art list", "x".repeat(80), "a/b", "art_list?k=1"])
    assert.equal(activityLabel(bad), null, String(bad));
  assert.equal(activityLabel("constructor"), "Running constructor", "no prototype lookups");
  assert.equal(activityLabel("__proto__"), null);
});
