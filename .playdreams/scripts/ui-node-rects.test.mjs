// ui-node-rects — the module that makes `rendered` a READING rather than an assertion.
//
// THE FIXTURE IS A REAL DUMP. The `HOME` document below is the actual output of
// `screenshot.gd` on this project's `scenes/screens/home.tscn` at 720x1280, trimmed to the nodes
// that matter — including the two facts a synthetic fixture would never have thought to contain:
// the scene carries THREE nodes named `Icon` and THREE named `Caption`, and `LivesAddButton`
// rendered INVISIBLE. Both are refusals, and both were found by running the thing rather than by
// imagining it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { loadRects, nodeRect, resolveRendered, SCHEMA_VERSION, SPACE } from "./ui-node-rects.mjs";

const HOME = {
  schemaVersion: SCHEMA_VERSION,
  label: "s2-home",
  scene: "res://scenes/screens/home.tscn",
  space: SPACE,
  image: { w: 720, h: 1280 },
  viewport: { w: 720, h: 1280 },
  nodes: [
    {
      name: "Root",
      path: "Root",
      class: "Control",
      visible: true,
      rect: { x: 0, y: 0, w: 720, h: 1280 },
    },
    {
      name: "CoinBadge",
      path: "Root/CoinBadge",
      class: "Control",
      visible: true,
      rect: { x: 88, y: 32, w: 196, h: 100 },
    },
    {
      name: "CoinIcon",
      path: "Root/CoinBadge/CoinIcon",
      class: "TextureRect",
      visible: true,
      rect: { x: 92, y: 34, w: 75, h: 75 },
    },
    {
      name: "LivesAddButton",
      path: "Root/LivesBadge/LivesAddButton",
      class: "Button",
      visible: false,
      rect: { x: 439, y: 81, w: 33, h: 30 },
    },
    {
      name: "Icon",
      path: "Root/BottomNav/NavTabHome/Icon",
      class: "TextureRect",
      visible: true,
      rect: { x: 308.5, y: 1100, w: 100, h: 101 },
    },
    {
      name: "Icon",
      path: "Root/BottomNav/NavTabShop/Icon",
      class: "TextureRect",
      visible: true,
      rect: { x: 70.5, y: 1148, w: 100, h: 83 },
    },
    {
      name: "Icon",
      path: "Root/BottomNav/NavTabSettings/Icon",
      class: "TextureRect",
      visible: true,
      rect: { x: 548, y: 1154, w: 100, h: 76 },
    },
  ],
};

function root(files) {
  const dir = makeTempDir("ui-rects-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), typeof body === "string" ? body : JSON.stringify(body));
  }
  return dir;
}

// ── loading ─────────────────────────────────────────────────────────────────
test("a real dump loads", () => {
  const r = loadRects(join(root({ "d.json": HOME }), "d.json"));
  assert.equal(r.ok, true, r.why);
  assert.equal(r.doc.nodes.length, 7);
});

test("FAILS CLOSED: absent, unparseable, wrong schema, or no stated pixel space", () => {
  assert.match(loadRects(join(root({}), "nope.json")).why, /no node-rect dump at/);
  assert.match(loadRects(join(root({ "d.json": "{oops" }), "d.json")).why, /is not valid JSON/);
  assert.match(
    loadRects(join(root({ "d.json": { ...HOME, schemaVersion: 2 } }), "d.json")).why,
    /declares schemaVersion 2, expected 1/,
  );
  // The pixel space is the whole problem, so an unstated one is a refusal rather than a default.
  const spaceless = loadRects(join(root({ "d.json": { ...HOME, space: "viewport" } }), "d.json"));
  assert.match(spaceless.why, /must state that its rects are in "image" pixels/);
  assert.match(
    spaceless.why,
    /An unstated pixel space is the assumption this whole mechanism exists to remove/,
  );
  assert.match(
    loadRects(join(root({ "d.json": { ...HOME, image: {} } }), "d.json")).why,
    /does not record the image dimensions/,
  );
  assert.match(
    loadRects(join(root({ "d.json": { ...HOME, nodes: [{ name: "X" }] } }), "d.json")).why,
    /nodes\[0\] has no name or no finite/,
  );
});

// ── lookup ──────────────────────────────────────────────────────────────────
test("a node's rect is READ, by name or by path", () => {
  assert.deepEqual(nodeRect(HOME, "CoinBadge").rect, { x: 88, y: 32, w: 196, h: 100 });
  assert.deepEqual(nodeRect(HOME, "Root/CoinBadge/CoinIcon").rect, { x: 92, y: 34, w: 75, h: 75 });
});

test("FAILS CLOSED: a name the dump carries THREE times addresses none of them", () => {
  // Real: this scene has three `Icon`s, one per bottom-nav tab.
  const r = nodeRect(HOME, "Icon");
  assert.equal(r.ok, false);
  assert.match(r.why, /"Icon" names 3 nodes in the captured scene/);
  assert.match(r.why, /Name the node by its PATH/);
  // …and the path resolves it.
  assert.deepEqual(nodeRect(HOME, "Root/BottomNav/NavTabShop/Icon").rect, {
    x: 70.5,
    y: 1148,
    w: 100,
    h: 83,
  });
});

test("FAILS CLOSED: a node the dump does not carry, and one with no name at all", () => {
  assert.match(nodeRect(HOME, "Nonexistent").why, /carries no node "Nonexistent"/);
  assert.match(nodeRect(HOME, "").why, /must say WHICH node it is the rect of/);
});

test("FAILS CLOSED: a node that was NOT VISIBLE has a rect and rendered nothing", () => {
  const r = nodeRect(HOME, "LivesAddButton");
  assert.equal(r.ok, false);
  assert.match(r.why, /was NOT VISIBLE in the captured frame/);
  assert.match(r.why, /a false pass with coordinates attached/);
});

// ── the whole resolution ────────────────────────────────────────────────────
test("resolveRendered: from a record to a rect, with the picture checked", () => {
  const dir = root({ "shots/s2.rects.json": HOME });
  const ok = resolveRendered(
    { renderedFrom: "shots/s2.rects.json", node: "CoinBadge" },
    { root: dir, captureResolution: { w: 720, h: 1280 } },
  );
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(ok.rect, { x: 88, y: 32, w: 196, h: 100 });

  // A dump of a different picture cannot supply this one's rects.
  const wrong = resolveRendered(
    { renderedFrom: "shots/s2.rects.json", node: "CoinBadge" },
    { root: dir, captureResolution: { w: 1170, h: 2532 } },
  );
  assert.match(
    wrong.why,
    /is a dump of a 720x1280 image while the comparison declares captureResolution 1170x2532/,
  );
  assert.match(wrong.why, /two different pictures/);
});

test("FAILS CLOSED: no `renderedFrom` is a rect that came from NOWHERE", () => {
  const r = resolveRendered(
    { node: "CoinBadge", rendered: { x: 88, y: 32, w: 196, h: 100 } },
    { root: root({}) },
  );
  assert.equal(r.ok, false);
  assert.match(r.why, /no `renderedFrom`/);
  assert.match(r.why, /a delta derived from a typed rect is not a measurement/);
});

// ── the transform this exists to make explicit ──────────────────────────────
test("the reference and the viewport are not the same ASPECT, so the scale is per-axis", () => {
  // 1170x2532 is 0.462; 720x1280 is 0.5625. A single "0.615x" would be right on x and wrong on y
  // by 22%. Stated as a test because the number is load-bearing for every delta in the project.
  const sx = 1170 / 720;
  const sy = 2532 / 1280;
  assert.ok(Math.abs(sx - 1.625) < 0.001);
  assert.ok(Math.abs(sy - 1.978) < 0.001);
  assert.ok(
    Math.abs(sx - sy) > 0.35,
    "the two axes genuinely differ — a uniform scale is not available",
  );
});
