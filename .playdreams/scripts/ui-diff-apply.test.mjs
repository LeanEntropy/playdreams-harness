import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDiffs } from "./ui-diff-apply.mjs";

function ctx() {
  return {
    tokens: {
      palette: { primary: "#C4623E" },
      typography: { title: { size: 32 } },
      styles: { button: { fill: "primary" } },
    },
    templates: {
      "confirm-dialog": {
        template: "confirm-dialog",
        elements: [{ id: "panel", node: "panel", min_size: [400, 300] }],
      },
    },
    instances: {
      pause_screen: {
        screen: "pause_screen",
        extends: "confirm-dialog",
        slots: { title: { text: "Paused" } },
      },
    },
  };
}

test("token-owned diff patches tokens.json by path; propagates (one place, all screens)", () => {
  const c = ctx();
  const r = applyDiffs([{ owner: "token", path: ["palette", "primary"], value: "#FF0000" }], c);
  assert.equal(r.tokens.palette.primary, "#FF0000");
  assert.equal(r.applied.length, 1);
  assert.equal(r.skipped.length, 0);
});

test("nested token path (styles.button.fill, typography.title.size) patches in place", () => {
  const c = ctx();
  const r = applyDiffs(
    [
      { owner: "token", path: ["styles", "button", "fill"], value: "ink" },
      { owner: "token", path: ["typography", "title", "size"], value: 40 },
    ],
    c,
  );
  assert.equal(r.tokens.styles.button.fill, "ink");
  assert.equal(r.tokens.typography.title.size, 40);
});

test("template-owned diff patches the template element prop", () => {
  const c = ctx();
  const r = applyDiffs(
    [
      {
        owner: "template",
        template: "confirm-dialog",
        element: "panel",
        prop: "min_size",
        value: [560, 360],
      },
    ],
    c,
  );
  assert.deepEqual(c.templates["confirm-dialog"].elements[0].min_size, [560, 360]);
  assert.equal(r.applied.length, 1);
});

test("instance-owned diff writes into that screen's overrides (one screen only)", () => {
  const c = ctx();
  const r = applyDiffs(
    [{ owner: "instance", screen: "pause_screen", element: "title", prop: "text", value: "Pause" }],
    c,
  );
  assert.equal(c.instances.pause_screen.overrides.title.text, "Pause");
  assert.equal(r.applied.length, 1);
});

test("a diff whose target is missing is skipped with a reason, not crashed", () => {
  const c = ctx();
  const r = applyDiffs(
    [
      { owner: "instance", screen: "nope", element: "x", prop: "text", value: "y" },
      { owner: "template", template: "nope", element: "x", prop: "text", value: "y" },
      { owner: "bogus", path: ["a"], value: 1 },
    ],
    c,
  );
  assert.equal(r.applied.length, 0);
  assert.equal(r.skipped.length, 3);
});

// --- structural ops (op: add | remove | reorder) ---
function treeCtx() {
  return {
    tokens: {},
    templates: {
      title: {
        template: "title",
        elements: [
          { id: "bg", node: "image" },
          { id: "play", node: "button", text: "Play" },
          { id: "settings", node: "button", text: "Settings" },
        ],
      },
    },
    instances: { title_screen: { screen: "title_screen", extends: "title" } },
  };
}
const ids = (els) => els.map((e) => e.id);

test("op:add appends a top-level element and reports an interactive add in needsHandler", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [
      {
        owner: "template",
        op: "add",
        template: "title",
        index: 3,
        element: { id: "credits", node: "button", text: "Credits" },
      },
    ],
    c,
  );
  assert.deepEqual(ids(c.templates.title.elements), ["bg", "play", "settings", "credits"]);
  assert.equal(r.applied.length, 1);
  assert.deepEqual(r.needsHandler, [
    { template: "title", element: "credits", node: "button", signals: ["pressed"] },
  ]);
});

test("op:add into a parent nests the child; a non-interactive add yields no needsHandler", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [
      {
        owner: "template",
        op: "add",
        template: "title",
        parent: "play",
        element: { id: "icon", node: "image" },
      },
    ],
    c,
  );
  const play = c.templates.title.elements.find((e) => e.id === "play");
  assert.deepEqual(ids(play.children), ["icon"]);
  assert.equal(r.needsHandler.length, 0);
});

test("op:add rejects a duplicate id or a malformed element", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [
      { owner: "template", op: "add", template: "title", element: { id: "play", node: "button" } },
      { owner: "template", op: "add", template: "title", element: { id: "x" } },
    ],
    c,
  );
  assert.equal(r.applied.length, 0);
  assert.equal(r.skipped.length, 2);
});

test("op:remove deletes by id anywhere in the tree", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [{ owner: "template", op: "remove", template: "title", element: "settings" }],
    c,
  );
  assert.deepEqual(ids(c.templates.title.elements), ["bg", "play"]);
  assert.equal(r.applied.length, 1);
});

test("op:reorder sorts siblings by the given order (unlisted ids sink to the end)", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [{ owner: "template", op: "reorder", template: "title", order: ["play", "bg"] }],
    c,
  );
  assert.deepEqual(ids(c.templates.title.elements), ["play", "bg", "settings"]);
  assert.equal(r.applied.length, 1);
});

test("an instance-scoped structural op is refused as needs-variant (don't bloat the instance)", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [
      {
        owner: "instance",
        op: "add",
        screen: "title_screen",
        element: { id: "z", node: "button" },
      },
    ],
    c,
  );
  assert.equal(r.applied.length, 0);
  assert.match(r.skipped[0].reason, /needs-variant/);
});

test("backward compatible: a diff with no op behaves as set", () => {
  const c = treeCtx();
  const r = applyDiffs(
    [{ owner: "template", template: "title", element: "play", prop: "text", value: "Start" }],
    c,
  );
  assert.equal(c.templates.title.elements.find((e) => e.id === "play").text, "Start");
  assert.equal(r.applied.length, 1);
  assert.equal(r.needsHandler.length, 0);
});
