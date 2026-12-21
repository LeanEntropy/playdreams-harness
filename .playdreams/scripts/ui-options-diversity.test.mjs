import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { checkDiversity, layoutPaths, main } from "./ui-options-diversity.mjs";

const VP = { width: 720, height: 1280 };
const btn = (id, x, y, style = "pill") => ({
  id,
  node_type: "Button",
  text: id,
  style,
  anchor: { preset: "top_left", offset_x: x, offset_y: y },
  min_size: [300, 92],
});
// Option A: centred vertical stack of three buttons over a background.
const centred = (palette, style) => ({
  screen: "title",
  viewport: VP,
  palette,
  elements: [
    { id: "bg", node_type: "TextureRect", anchor_preset: "full_rect" },
    {
      id: "stack",
      node_type: "VBoxContainer",
      anchor_preset: "center",
      children: [
        { id: "play", node_type: "Button", text: "Play", style },
        { id: "shop", node_type: "Button", text: "Shop", style },
        { id: "settings", node_type: "Button", text: "Settings", style },
      ],
    },
  ],
});
// Option B: bottom-anchored action bar plus a split title panel — a different layout tree.
const bottomBar = () => ({
  screen: "title",
  viewport: VP,
  palette: { a: "#112233" },
  elements: [
    { id: "bg", node_type: "TextureRect", anchor_preset: "full_rect" },
    {
      id: "title_panel",
      node_type: "PanelContainer",
      anchor: { preset: "top_left", offset_x: 60, offset_y: 120 },
      min_size: [600, 200],
      children: [{ id: "title", node_type: "Label", text: "Game" }],
    },
    {
      id: "bar",
      node_type: "HBoxContainer",
      anchor_preset: "bottom_wide",
      children: [btn("play", 0, 0), btn("shop", 0, 0)],
    },
  ],
});

test("a recolour-only option set fails: same tree, different palette and styles", () => {
  const r = checkDiversity([
    { name: "A", spec: centred({ bg: "#000000", accent: "#ff0000" }, "pill_red") },
    { name: "B", spec: centred({ bg: "#ffffff", accent: "#00ff00" }, "pill_green") },
    { name: "C", spec: bottomBar() },
  ]);
  assert.equal(r.status, "fail");
  assert.equal(r.failures.length, 1);
  assert.deepEqual([r.failures[0].a, r.failures[0].b], ["A", "B"]);
  assert.equal(r.failures[0].distance, 0);
});

test("structurally different layouts pass", () => {
  const r = checkDiversity([
    { name: "A", spec: centred({ bg: "#000000" }, "s") },
    { name: "B", spec: bottomBar() },
  ]);
  assert.equal(r.status, "pass", JSON.stringify(r));
});

test("moving an absolutely placed button to another screen region IS a layout change; a nudge is not", () => {
  const at = (x, y) => ({ screen: "t", viewport: VP, elements: [btn("play", x, y)] });
  assert.notDeepEqual(layoutPaths(at(210, 1086)), layoutPaths(at(210, 100)));
  assert.deepEqual(layoutPaths(at(210, 1086)), layoutPaths(at(220, 1090)));
});

// Adversarial: small trees where ONE non-geometric change used to reach the 0.2 threshold.
const small = (kids, extra = []) => ({
  screen: "title",
  viewport: VP,
  elements: [
    { id: "bg", node_type: "TextureRect", anchor_preset: "full_rect" },
    { id: "stack", node_type: "VBoxContainer", anchor_preset: "center", children: kids },
    ...extra,
  ],
});
const b2 = () => [
  { id: "play", node_type: "Button", text: "Play" },
  { id: "shop", node_type: "Button", text: "Shop" },
];
test("same geometry FAILS: a semantic label/type swap is not a layout change", () => {
  const a = small([...b2(), { id: "hint", node_type: "Label", text: "Tap" }]);
  const b = small([...b2(), { id: "hint", node_type: "Button", sem_node: "Cta", text: "Go" }]);
  const r = checkDiversity([
    { name: "A", spec: a },
    { name: "B", spec: b },
  ]);
  assert.equal(r.status, "fail", JSON.stringify(r));
});

test("same geometry FAILS: an added invisible or zero-size cosmetic node", () => {
  const invisible = { id: "sparkle", node_type: "TextureRect", visible: false };
  const zero = {
    id: "glint",
    node_type: "TextureRect",
    anchor: { preset: "top_left", offset_x: 600, offset_y: 40 },
    min_size: [0, 0],
  };
  for (const extra of [invisible, zero]) {
    const r = checkDiversity([
      { name: "A", spec: small(b2()) },
      { name: "B", spec: small(b2(), [extra]) },
    ]);
    assert.equal(r.status, "fail", `${extra.id}: ${JSON.stringify(r)}`);
  }
});

test("a difference confined to ONE layout-bearing node is not a distinct option", () => {
  const r = checkDiversity([
    { name: "A", spec: small(b2()) },
    { name: "B", spec: small([...b2(), { id: "help", node_type: "Button", text: "?" }]) },
  ]);
  assert.equal(r.status, "fail", JSON.stringify(r));
  assert.equal(r.failures[0].changedNodes, 1);
});

test("fewer than two options, or an option with no element tree, is unverifiable", () => {
  assert.equal(checkDiversity([{ name: "A", spec: bottomBar() }]).status, "unverifiable");
  assert.equal(
    checkDiversity([
      { name: "A", spec: bottomBar() },
      { name: "B", spec: { screen: "t" } },
    ]).status,
    "unverifiable",
  );
});

test("CLI: exit 1 on a recolour-only pair, 0 on distinct layouts, 3 on a missing file", () => {
  const dir = makeTempDir("ui-div-");
  const put = (n, s) => {
    const p = join(dir, n);
    writeFileSync(p, JSON.stringify(s));
    return p;
  };
  const a = put("a.json", centred({ x: "#000000" }, "s1"));
  const b = put("b.json", centred({ x: "#ffffff" }, "s2"));
  const c = put("c.json", bottomBar());
  const out = [];
  assert.equal(
    main([a, b], (s) => out.push(s)),
    1,
  );
  assert.match(out.join("\n"), /a\.json.*b\.json/);
  assert.equal(
    main([a, c], () => {}),
    0,
  );
  assert.equal(
    main([a, join(dir, "nope.json")], () => {}),
    3,
  );
});
