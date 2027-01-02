import assert from "node:assert/strict";
import { test } from "node:test";
import { prefabToComponent } from "./unity-prefab-parse.mjs";

// A synthetic button: root (370x160) with a sliced Image bg + a stretched TMP
// text child; plus a sprite-less coloured rect child, plus an INACTIVE child
// (must be skipped). Mirrors the real Layer Lab button structure.
const PREFAB = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1000
GameObject:
  m_Component:
  - component: {fileID: 1001}
  - component: {fileID: 1002}
  m_Name: Button_Test
  m_IsActive: 1
--- !u!224 &1001
RectTransform:
  m_GameObject: {fileID: 1000}
  m_Children:
  - {fileID: 2001}
  - {fileID: 3001}
  - {fileID: 4001}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 370, y: 160}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &1002
MonoBehaviour:
  m_GameObject: {fileID: 1000}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 21300000, guid: SPRITEGUID, type: 3}
  m_Type: 1
--- !u!1 &2000
GameObject:
  m_Component:
  - component: {fileID: 2001}
  - component: {fileID: 2002}
  m_Name: Text (TMP)
  m_IsActive: 1
--- !u!224 &2001
RectTransform:
  m_GameObject: {fileID: 2000}
  m_Children: []
  m_Father: {fileID: 1001}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 1, y: 1}
  m_AnchoredPosition: {x: 0, y: 4}
  m_SizeDelta: {x: -58, y: -43.3}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &2002
MonoBehaviour:
  m_GameObject: {fileID: 2000}
  m_Script: {fileID: 11500000, guid: f4688fdb7df04437aeb418b961361dc5, type: 3}
  m_text: TEXT
  m_fontColor: {r: 1, g: 1, b: 1, a: 1}
  m_fontSize: 36
  m_enableAutoSizing: 1
  m_fontSizeMax: 52
  m_HorizontalAlignment: 2
  m_fontAsset: {fileID: 11400000, guid: FONTGUID, type: 2}
--- !u!1 &3000
GameObject:
  m_Component:
  - component: {fileID: 3001}
  - component: {fileID: 3002}
  m_Name: Divider
  m_IsActive: 1
--- !u!224 &3001
RectTransform:
  m_GameObject: {fileID: 3000}
  m_Children: []
  m_Father: {fileID: 1001}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 4}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &3002
MonoBehaviour:
  m_GameObject: {fileID: 3000}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 0, g: 0, b: 0, a: 0.5}
  m_Sprite: {fileID: 0}
  m_Type: 0
--- !u!1 &4000
GameObject:
  m_Component:
  - component: {fileID: 4001}
  - component: {fileID: 4002}
  m_Name: HiddenBadge
  m_IsActive: 0
--- !u!224 &4001
RectTransform:
  m_GameObject: {fileID: 4000}
  m_Children: []
  m_Father: {fileID: 1001}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 50, y: 50}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &4002
MonoBehaviour:
  m_GameObject: {fileID: 4000}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 0, b: 0, a: 1}
  m_Sprite: {fileID: 21300000, guid: SPRITEGUID, type: 3}
  m_Type: 0
`;

const resolveSprite = (guid) =>
  guid === "SPRITEGUID"
    ? { asset: "bg.png", nativePx: [80, 142], nineSlice: { l: 40, b: 58, r: 40, t: 84 }, ppu: 100 }
    : null;
const resolveFont = (guid) => (guid === "FONTGUID" ? "Sen SDF" : null);

test("prefabToComponent: sliced bg + editable text + rect, inactive skipped", () => {
  const { component, warnings } = prefabToComponent(PREFAB, {
    category: "button",
    resolveSprite,
    resolveFont,
  });
  assert.equal(warnings.length, 0);
  assert.equal(component.name, "Button_Test");
  assert.deepEqual(component.size, [370, 160]);
  assert.equal(component.category, "button");

  // Layer order: root bg first, then children in m_Children order (text, divider);
  // the inactive badge is dropped.
  assert.deepEqual(
    component.layers.map((l) => l.type),
    ["image", "text", "rect"],
  );

  const bg = component.layers[0];
  assert.equal(bg.asset, "bg.png");
  assert.equal(bg.imageType, "sliced");
  assert.deepEqual(bg.nineSlice, { l: 40, b: 58, r: 40, t: 84 });
  assert.deepEqual(bg.rect, [0, 0, 370, 160]);
  assert.equal(bg.tint, undefined); // white -> no tint
  assert.deepEqual(bg.nativePx, [80, 142]);

  const txt = component.layers[1];
  assert.equal(txt.text, "TEXT");
  assert.equal(txt.fontSize, 52); // autosize -> max
  assert.equal(txt.autoSizeMax, 52);
  assert.equal(txt.align, "center");
  assert.equal(txt.color, "#FFFFFF");
  assert.equal(txt.font, "Sen SDF");
  assert.ok(
    Math.abs(txt.rect[0] - 29) < 0.02 && Math.abs(txt.rect[2] - 312) < 0.02,
    `text rect ${txt.rect}`,
  );

  const rect = component.layers[2];
  assert.equal(rect.type, "rect");
  assert.equal(rect.fill, "#000000");
  assert.equal(rect.opacity, 0.5);
});

test("prefabToComponent: unresolved sprite -> warning, layer skipped", () => {
  const { component, warnings } = prefabToComponent(PREFAB, { resolveSprite: () => null });
  assert.ok(warnings.some((w) => w.includes("unresolved sprite")));
  assert.ok(!component.layers.some((l) => l.type === "image"));
});

test("prefabToComponent: layout-driven root uses fixed override (per-axis keep)", () => {
  const stretched = PREFAB.replace(
    "m_AnchorMax: {x: 0.5, y: 0.5}\n  m_AnchoredPosition: {x: 0, y: 0}\n  m_SizeDelta: {x: 370, y: 160}",
    "m_AnchorMax: {x: 1, y: 0.5}\n  m_AnchoredPosition: {x: 0, y: 0}\n  m_SizeDelta: {x: 0, y: 160}",
  ).replace("m_Name: Button_Test", "m_Name: Popup_FullWidth_Dark");
  const { component } = prefabToComponent(stretched, { resolveSprite, resolveFont });
  assert.deepEqual(component.size, [1080, 160]); // width from override, real height kept
  assert.ok(component.degenerate);
  assert.equal(component.degenerate.hadOverride, true);
});

test("prefabToComponent: full-screen stretched root (no override) -> design canvas", () => {
  const screen = PREFAB.replace(
    "m_AnchorMin: {x: 0.5, y: 0.5}\n  m_AnchorMax: {x: 0.5, y: 0.5}\n  m_AnchoredPosition: {x: 0, y: 0}\n  m_SizeDelta: {x: 370, y: 160}",
    "m_AnchorMin: {x: 0, y: 0}\n  m_AnchorMax: {x: 1, y: 1}\n  m_AnchoredPosition: {x: 0, y: 0}\n  m_SizeDelta: {x: 0, y: 0}",
  ).replace("m_Name: Button_Test", "m_Name: Lobby");
  const { component, warnings } = prefabToComponent(screen, { resolveSprite, resolveFont });
  assert.deepEqual(component.size, [1080, 2340]); // both axes stretched -> canvas
  assert.equal(component.degenerate.fallback, "canvas");
  assert.equal(component.degenerate.hadOverride, false);
  assert.ok(warnings.some((w) => w.includes("canvas fallback")));
});

// A content-driven root (anchorMin == anchorMax, zero sizeDelta) with one
// top-left-anchored 200x80 child at (10,-10) -> content bounds [~210, ~90].
const CONTENT_DRIVEN = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1
GameObject:
  m_Component:
  - component: {fileID: 2}
  m_Name: ContentBox
  m_IsActive: 1
--- !u!224 &2
RectTransform:
  m_GameObject: {fileID: 1}
  m_Children:
  - {fileID: 4}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0, y: 1}
  m_AnchorMax: {x: 0, y: 1}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 0, y: 0}
  m_Pivot: {x: 0, y: 1}
--- !u!1 &3
GameObject:
  m_Component:
  - component: {fileID: 4}
  - component: {fileID: 5}
  m_Name: Chip
  m_IsActive: 1
--- !u!224 &4
RectTransform:
  m_GameObject: {fileID: 3}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 1}
  m_AnchorMax: {x: 0, y: 1}
  m_AnchoredPosition: {x: 10, y: -10}
  m_SizeDelta: {x: 200, y: 80}
  m_Pivot: {x: 0, y: 1}
--- !u!114 &5
MonoBehaviour:
  m_GameObject: {fileID: 3}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 21300000, guid: SPRITEGUID, type: 3}
  m_Type: 0
`;

test("prefabToComponent: content-driven root -> measured content bounds", () => {
  const { component } = prefabToComponent(CONTENT_DRIVEN, { resolveSprite });
  assert.ok(Math.abs(component.size[0] - 210) < 0.5, `w=${component.size[0]}`);
  assert.ok(Math.abs(component.size[1] - 90) < 0.5, `h=${component.size[1]}`);
  assert.equal(component.degenerate.fallback, "content");
});
