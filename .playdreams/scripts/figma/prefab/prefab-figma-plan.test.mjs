import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bgRenderList,
  compactTexts,
  fontFamilyFor,
  packGrid,
  planFigmaBuild,
} from "./prefab-figma-plan.mjs";

const BTN = {
  name: "Button01_l_BtnText_Blue",
  category: "button",
  size: [370, 160],
  layers: [
    {
      type: "image",
      node: "bg",
      asset: "Button01_l_Blue.png",
      rect: [0, 0, 370, 160],
      imageType: "sliced",
      nineSlice: { l: 40, b: 58, r: 40, t: 84 },
    },
    {
      type: "text",
      node: "Text (TMP)",
      text: "TEXT",
      fontSize: 52,
      color: "#FFFFFF",
      align: "center",
      font: "Sen SDF",
      rect: [29, 17.7, 312, 116.7],
    },
  ],
};
const POPUP = {
  name: "Popup01_Basic_White",
  category: "popup",
  size: [700, 900],
  layers: [
    {
      type: "image",
      node: "bg",
      asset: "Popup01.png",
      rect: [0, 0, 700, 900],
      imageType: "sliced",
    },
  ],
};
const TEXTONLY = {
  name: "Title_Only",
  category: "label",
  size: [200, 60],
  layers: [
    {
      type: "text",
      node: "t",
      text: "Hi",
      fontSize: 24,
      color: "#000000",
      align: "left",
      font: "Cairo SDF",
      rect: [0, 0, 200, 60],
    },
  ],
};

test("fontFamilyFor maps to Sen/Cairo", () => {
  assert.equal(fontFamilyFor("Sen_Line_s_Black SDF"), "Sen");
  assert.equal(fontFamilyFor("Cairo-Bold SDF"), "Cairo");
  assert.equal(fontFamilyFor(null), "Sen");
});

test("packGrid: row-packs left->right, wraps on maxRowW, deterministic", () => {
  const pos = packGrid(
    [
      { name: "a", w: 100, h: 50 },
      { name: "b", w: 100, h: 80 },
      { name: "c", w: 100, h: 50 },
    ],
    { maxRowW: 250, gap: 10 },
  );
  assert.deepEqual(
    pos.find((p) => p.name === "a"),
    { name: "a", x: 0, y: 0, w: 100, h: 50 },
  );
  assert.deepEqual(
    pos.find((p) => p.name === "b"),
    { name: "b", x: 110, y: 0, w: 100, h: 80 },
  );
  // c would start at x=220, 220+100>250 -> wraps to next row (y = rowH(80)+gap(10) = 90)
  assert.deepEqual(
    pos.find((p) => p.name === "c"),
    { name: "c", x: 0, y: 90, w: 100, h: 50 },
  );
});

test("compactTexts: only text layers -> {t,s,c,a,r,f}", () => {
  assert.deepEqual(compactTexts(BTN), [
    { t: "TEXT", s: 52, c: "#FFFFFF", a: "center", r: [29, 17.7, 312, 116.7], f: "Sen" },
  ]);
  assert.deepEqual(compactTexts(POPUP), []);
});

test("planFigmaBuild: sorted, bg per component, text-only has bg:null", () => {
  const plan = planFigmaBuild([POPUP, BTN, TEXTONLY]);
  assert.equal(plan.schema, "prefab-to-figma.plan.v1");
  // sorted by category then name: button, label, popup
  assert.deepEqual(
    plan.frames.map((f) => f.name),
    ["Button01_l_BtnText_Blue", "Title_Only", "Popup01_Basic_White"],
  );
  const btn = plan.frames[0];
  assert.equal(btn.bg, "Button01_l_BtnText_Blue.png");
  assert.equal(btn.texts.length, 1);
  assert.equal(plan.frames[1].bg, null); // text-only -> no bg image
  assert.deepEqual(bgRenderList([POPUP, BTN, TEXTONLY]), [
    "Button01_l_BtnText_Blue.png",
    "Popup01_Basic_White.png",
  ]);
});

test("planFigmaBuild is byte-deterministic", () => {
  assert.equal(
    JSON.stringify(planFigmaBuild([POPUP, BTN])),
    JSON.stringify(planFigmaBuild([POPUP, BTN])),
  );
});
