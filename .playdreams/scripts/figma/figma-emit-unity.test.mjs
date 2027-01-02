import assert from "node:assert/strict";
import { test } from "node:test";
import { bakeBox, nineSlice } from "./figma-bake.mjs";
import { buildCanonicalTree } from "./figma-canonical.mjs";
import { emitUnityBuilder, UNITY_CAPS } from "./figma-emit-unity.mjs";
import { planTree } from "./figma-plan.mjs";
import { FRAME, layer } from "./figma-testkit.mjs";
import { resolveLocalRect } from "./prefab/rect-resolve.mjs";

function emit(frame) {
  const plan = planTree(buildCanonicalTree(frame), UNITY_CAPS);
  const files = new Map();
  for (const [key, asset] of plan.assets) {
    if (asset.kind === "slice") Object.assign(asset, nineSlice(asset.spec));
    if (asset.kind === "box") Object.assign(asset, bakeBox({ ...asset.spec, w: 4, h: 4 }));
    files.set(key, `Assets/UI/Figma/s/${asset.name}.png`);
  }
  return {
    plan,
    cs: emitUnityBuilder(plan, { slug: "main_menu", assetDir: "Assets/UI/Figma", files }),
  };
}
const { plan, cs } = emit(FRAME);
const idOf = (name) => new RegExp(`var (n\\d+) = FigmaUi\\.Node\\(\\w+, "${name}"`).exec(cs)[1];
const has = (name, call) => cs.includes(`FigmaUi.${call.replace("$", idOf(name))}`);

test("the RectTransforms resolve to Figma's parent-relative rects", () => {
  const vectors = /Node\((\w+), "([^"]+)", (.*)\);/;
  const byId = new Map(plan.nodes.map((n, i) => [`n${i}`, n]));
  let checked = 0;
  for (const line of cs
    .split("\n")
    .filter((l) => /var n\d+ = /.test(l) && !/Canvas|Text\(/.test(l))) {
    const [, parent, , rest] = vectors.exec(line);
    const node = byId.get(/var (n\d+)/.exec(line)[1]);
    if (parent === "canvas") continue;
    const [min, max, from, to, pivot] = [
      ...rest.matchAll(/Vector2\(([-\d.]+)f, ([-\d.]+)f\)/g),
    ].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    const size = { x: to.x - from.x, y: to.y - from.y };
    const spot = { x: from.x + pivot.x * size.x, y: from.y + pivot.y * size.y };
    const box = byId.get(parent).rect;
    const rt = {
      m_AnchorMin: min,
      m_AnchorMax: max,
      m_SizeDelta: size,
      m_AnchoredPosition: spot,
      m_Pivot: pivot,
    };
    const got = resolveLocalRect(rt, box.w, box.h);
    for (const k of ["x", "y", "w", "h"])
      assert.ok(Math.abs(got[k] - node.rect[k]) < 0.05, `${node.name} ${k}`);
    checked += 1;
  }
  assert.equal(checked, plan.nodes.length - 1);
});

test("canvas scaler, opacity, clipping, rotation, flips and visibility are emitted", () => {
  assert.match(cs, /FigmaUi\.Canvas\("MainMenu", 1080f, 1920f\)/);
  assert.ok(has("Inner_Panel", "Alpha($, 0.5f)"));
  assert.ok(has("Card", "Clip($, true)"));
  assert.ok(has("Sale_Badge", "Turn($, 15f, false)"));
  assert.ok(has("Flipped", "Turn($, 0f, true)"));
  assert.ok(cs.includes(`${idOf("Hidden")}.gameObject.SetActive(false)`));
});

test("auto-layout becomes layout groups, FILL shares space, floating layers opt out", () => {
  assert.ok(has("Coins", "Flow($, true, 12f, 12, 24, 10, 10, TextAnchor.MiddleLeft)"));
  assert.ok(has("Slot_A", "Item($, 0f, 0f, 0f, 0f, 1f, 1f)"));
  assert.ok(has("Dot", "Float($)"));
  assert.ok(has("Buttons", "Hug($, false, true)"));
});

test("line separators and quotes cannot break the C# source", () => {
  assert.doesNotMatch(cs, /[\u0085\u2028\u2029]/);
  assert.match(cs, /"BUBBLE\\nQUEST"/);
  const evil = '"); System.IO.File.Delete("x"); //\u2028';
  const t = layer("TEXT", evil, [0, 0, 9, 9], { characters: evil, style: { fontFamily: evil } });
  const out = emit(layer("FRAME", "R", [0, 0, 50, 50], { children: [t] })).cs;
  assert.doesNotMatch(out, /(?<!\\)"\); System/);
});
