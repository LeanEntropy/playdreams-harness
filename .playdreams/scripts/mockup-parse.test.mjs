import assert from "node:assert/strict";
import { test } from "node:test";
import { readingsToDiffs } from "./mockup-parse.mjs";

// A "reading" is what the ui-mockup-edit SKILL extracts from one edited, provenance-tagged mockup
// element via the Playwright MCP (data-owner / data-token-ref / data-spec-id + getComputedStyle).
// mockup-parse is a PURE differ: readings -> the normalized diff shape ui-diff-apply consumes. (A
// script cannot call the MCP; the agent does the reading, the script does the routing.)

test("token reading -> token diff (dotted ref becomes a path)", () => {
  const { diffs, skipped } = readingsToDiffs([
    { owner: "token", ref: "palette.primary", value: "#FF0000" },
  ]);
  assert.deepEqual(diffs, [{ owner: "token", path: ["palette", "primary"], value: "#FF0000" }]);
  assert.equal(skipped.length, 0);
});

test("instance/template readings -> element-prop diffs", () => {
  const { diffs } = readingsToDiffs([
    { owner: "instance", screen: "pause_screen", element: "title", prop: "text", value: "Pause" },
    {
      owner: "template",
      template: "confirm-dialog",
      element: "panel",
      prop: "corner_radius",
      value: 16,
    },
  ]);
  assert.deepEqual(diffs[0], {
    owner: "instance",
    screen: "pause_screen",
    element: "title",
    prop: "text",
    value: "Pause",
  });
  assert.deepEqual(diffs[1], {
    owner: "template",
    template: "confirm-dialog",
    element: "panel",
    prop: "corner_radius",
    value: 16,
  });
});

test("v1 scope: structural change is deferred (skipped, never auto-applied)", () => {
  const { diffs, skipped } = readingsToDiffs([
    { owner: "template", template: "t", element: "buttons", prop: "children", value: [] },
    { owner: "instance", screen: "s", element: "x", structural: true, value: 1 },
  ]);
  assert.equal(diffs.length, 0);
  assert.equal(skipped.length, 2);
  assert.ok(skipped.every((s) => /structural|deferred|confirm/i.test(s.reason)));
});

test("v1 scope: an out-of-scope prop is skipped with a reason", () => {
  const { diffs, skipped } = readingsToDiffs([
    { owner: "instance", screen: "s", element: "x", prop: "rotation", value: 45 },
  ]);
  assert.equal(diffs.length, 0);
  assert.match(skipped[0].reason, /rotation|scope/);
});

test("unknown owner is skipped, not crashed", () => {
  const { skipped } = readingsToDiffs([{ owner: "ghost", value: 1 }]);
  assert.match(skipped[0].reason, /owner/);
});

// --- explicit structural ops (the round-trip add/remove/reorder) ---
test("an explicit op:add reading becomes a structural add diff (identity preserved)", () => {
  const { diffs, skipped } = readingsToDiffs([
    {
      owner: "template",
      op: "add",
      template: "title-screen",
      parent: null,
      index: 3,
      element: { id: "credits", node: "button", text: "Credits" },
    },
  ]);
  assert.equal(skipped.length, 0);
  assert.deepEqual(diffs, [
    {
      owner: "template",
      op: "add",
      template: "title-screen",
      index: 3,
      element: { id: "credits", node: "button", text: "Credits" },
    },
  ]);
});

test("explicit op:remove / op:reorder readings become structural diffs", () => {
  const { diffs } = readingsToDiffs([
    { owner: "template", op: "remove", template: "title-screen", element: "how_to_play" },
    { owner: "template", op: "reorder", template: "title-screen", order: ["bg", "play", "gear"] },
  ]);
  assert.deepEqual(diffs[0], {
    owner: "template",
    op: "remove",
    template: "title-screen",
    element: "how_to_play",
  });
  assert.deepEqual(diffs[1], {
    owner: "template",
    op: "reorder",
    template: "title-screen",
    order: ["bg", "play", "gear"],
  });
});

test("explicit op beats inferred structure: a no-op structural blob is still deferred", () => {
  const { diffs, skipped } = readingsToDiffs([
    { owner: "template", op: "add", template: "t", element: { id: "a", node: "text" } },
    { owner: "template", template: "t", structural: true, note: "ambiguous, no op" },
  ]);
  assert.equal(diffs.length, 1, "the explicit op emitted");
  assert.equal(skipped.length, 1, "the inferred-structure blob deferred");
  assert.match(skipped[0].reason, /deferred|no explicit op/i);
});

test("a malformed structural op is skipped with a reason (e.g. add without element id/node)", () => {
  const { diffs, skipped } = readingsToDiffs([
    { owner: "template", op: "add", template: "t", element: { id: "x" } },
    { owner: "token", op: "add", path: ["palette", "x"], value: "#fff" },
  ]);
  assert.equal(diffs.length, 0);
  assert.equal(skipped.length, 2);
});
