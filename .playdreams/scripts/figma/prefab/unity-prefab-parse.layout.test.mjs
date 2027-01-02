import assert from "node:assert/strict";
import { test } from "node:test";
import { prefabToComponent } from "./unity-prefab-parse.mjs";

const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;
const nearRect = (r, [x, y, w, h], eps = 0.05) =>
  near(r[0], x, eps) && near(r[1], y, eps) && near(r[2], w, eps) && near(r[3], h, eps);

// Build a root RectTransform (anchor-equal, fixed size) with a layout-group
// MonoBehaviour, plus N children. Children are placed with anchoredPosition 0,0
// and anchor 0,0 (pivot .5) — exactly the "stale runtime layout" case where the
// naive resolver pushes them off-canvas to negative X. Layout must fix them.
const LAYOUT_VERTICAL = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1
GameObject:
  m_Component:
  - component: {fileID: 2}
  - component: {fileID: 3}
  m_Name: List
  m_IsActive: 1
--- !u!224 &2
RectTransform:
  m_GameObject: {fileID: 1}
  m_Children:
  - {fileID: 20}
  - {fileID: 30}
  - {fileID: 40}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 200}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &3
MonoBehaviour:
  m_GameObject: {fileID: 1}
  m_Script: {fileID: 11500000, guid: 59f8146938fff824cb5fd77236b75775, type: 3}
  m_Padding:
    m_Left: 0
    m_Right: 0
    m_Top: 0
    m_Bottom: 0
  m_ChildAlignment: 0
  m_Spacing: 10
  m_ChildForceExpandWidth: 0
  m_ChildForceExpandHeight: 0
  m_ChildControlWidth: 0
  m_ChildControlHeight: 0
  m_ReverseArrangement: 0
--- !u!1 &21
GameObject:
  m_Component:
  - component: {fileID: 20}
  - component: {fileID: 22}
  m_Name: Row0
  m_IsActive: 1
--- !u!224 &20
RectTransform:
  m_GameObject: {fileID: 21}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 50}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 21}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 0}
  m_Type: 0
--- !u!1 &31
GameObject:
  m_Component:
  - component: {fileID: 30}
  - component: {fileID: 32}
  m_Name: Row1
  m_IsActive: 1
--- !u!224 &30
RectTransform:
  m_GameObject: {fileID: 31}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 50}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &32
MonoBehaviour:
  m_GameObject: {fileID: 31}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 0}
  m_Type: 0
--- !u!1 &41
GameObject:
  m_Component:
  - component: {fileID: 40}
  - component: {fileID: 42}
  m_Name: Row2
  m_IsActive: 1
--- !u!224 &40
RectTransform:
  m_GameObject: {fileID: 41}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 50}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &42
MonoBehaviour:
  m_GameObject: {fileID: 41}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 0}
  m_Type: 0
`;

test("layout: vertical group stacks children top-down (not off-canvas)", () => {
  const { component } = prefabToComponent(LAYOUT_VERTICAL, {});
  assert.deepEqual(
    component.layers.map((l) => l.type),
    ["rect", "rect", "rect"],
  );
  assert.ok(
    nearRect(component.layers[0].rect, [0, 0, 300, 50]),
    `row0 ${component.layers[0].rect}`,
  );
  assert.ok(
    nearRect(component.layers[1].rect, [0, 60, 300, 50]),
    `row1 ${component.layers[1].rect}`,
  );
  assert.ok(
    nearRect(component.layers[2].rect, [0, 120, 300, 50]),
    `row2 ${component.layers[2].rect}`,
  );
});

test("layout: an INACTIVE middle child is excluded from the layout flow", () => {
  // Deactivate Row1 -> only Row0 and Row2 participate; they should be contiguous
  // (y = 0 and y = 60), proving the inactive child consumed no slot.
  const yaml = LAYOUT_VERTICAL.replace(
    "  m_Name: Row1\n  m_IsActive: 1",
    "  m_Name: Row1\n  m_IsActive: 0",
  );
  const { component } = prefabToComponent(yaml, {});
  assert.equal(component.layers.length, 2);
  assert.ok(nearRect(component.layers[0].rect, [0, 0, 300, 50]), `${component.layers[0].rect}`);
  assert.ok(nearRect(component.layers[1].rect, [0, 60, 300, 50]), `${component.layers[1].rect}`);
});

// Horizontal group with childControlWidth: an Image sized to its native sprite
// width + a TMP text sized to an estimate. Mirrors the Settings "SETTINGS" header.
const LAYOUT_HEADER = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1
GameObject:
  m_Component:
  - component: {fileID: 2}
  - component: {fileID: 3}
  m_Name: Header
  m_IsActive: 1
--- !u!224 &2
RectTransform:
  m_GameObject: {fileID: 1}
  m_Children:
  - {fileID: 20}
  - {fileID: 30}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 100}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &3
MonoBehaviour:
  m_GameObject: {fileID: 1}
  m_Script: {fileID: 11500000, guid: 30649d3a9faa99c48a7b1166b86bf2a0, type: 3}
  m_Padding:
    m_Left: 0
    m_Right: 0
    m_Top: 0
    m_Bottom: 0
  m_ChildAlignment: 4
  m_Spacing: 20
  m_ChildForceExpandWidth: 0
  m_ChildForceExpandHeight: 0
  m_ChildControlWidth: 1
  m_ChildControlHeight: 0
  m_ReverseArrangement: 0
--- !u!1 &21
GameObject:
  m_Component:
  - component: {fileID: 20}
  - component: {fileID: 22}
  m_Name: Icon
  m_IsActive: 1
--- !u!224 &20
RectTransform:
  m_GameObject: {fileID: 21}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 0, y: 80}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 21}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 21300000, guid: ICONGUID, type: 3}
  m_Type: 0
--- !u!1 &31
GameObject:
  m_Component:
  - component: {fileID: 30}
  - component: {fileID: 32}
  m_Name: Text_Title
  m_IsActive: 1
--- !u!224 &30
RectTransform:
  m_GameObject: {fileID: 31}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 0, y: 94}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &32
MonoBehaviour:
  m_GameObject: {fileID: 31}
  m_Script: {fileID: 11500000, guid: f4688fdb7df04437aeb418b961361dc5, type: 3}
  m_text: HI
  m_fontColor: {r: 1, g: 1, b: 1, a: 1}
  m_fontSize: 40
  m_HorizontalAlignment: 2
  m_fontAsset: {fileID: 11400000, guid: FONTGUID, type: 2}
`;

test("layout: horizontal controlWidth sizes Image to native px + TMP to estimate", () => {
  const resolveSprite = (guid) =>
    guid === "ICONGUID"
      ? { asset: "icon.png", nativePx: [60, 60], nineSlice: { l: 0, b: 0, r: 0, t: 0 }, ppu: 100 }
      : null;
  const { component } = prefabToComponent(LAYOUT_HEADER, { resolveSprite });
  const icon = component.layers.find((l) => l.type === "image");
  const txt = component.layers.find((l) => l.type === "text");
  // block = icon(60) + spacing(20) + text(2*40*0.55=44) = 124; centered in 300 -> x0 = 88
  assert.ok(nearRect(icon.rect, [88, 10, 60, 80]), `icon ${icon.rect}`);
  assert.equal(txt.text, "HI");
  assert.ok(near(txt.rect[0], 168), `text x ${txt.rect[0]}`);
  assert.ok(near(txt.rect[2], 44), `text w ${txt.rect[2]}`); // real, non-zero width
});

// LayoutElement with m_IgnoreLayout: 1 -> the child opts OUT of the group and
// keeps its own absolute RectTransform rect.
const LAYOUT_IGNORE = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &1
GameObject:
  m_Component:
  - component: {fileID: 2}
  - component: {fileID: 3}
  m_Name: List
  m_IsActive: 1
--- !u!224 &2
RectTransform:
  m_GameObject: {fileID: 1}
  m_Children:
  - {fileID: 20}
  - {fileID: 50}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 200}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &3
MonoBehaviour:
  m_GameObject: {fileID: 1}
  m_Script: {fileID: 11500000, guid: 59f8146938fff824cb5fd77236b75775, type: 3}
  m_Padding:
    m_Left: 0
    m_Right: 0
    m_Top: 0
    m_Bottom: 0
  m_ChildAlignment: 0
  m_Spacing: 10
  m_ChildForceExpandWidth: 0
  m_ChildForceExpandHeight: 0
  m_ChildControlWidth: 0
  m_ChildControlHeight: 0
  m_ReverseArrangement: 0
--- !u!1 &21
GameObject:
  m_Component:
  - component: {fileID: 20}
  - component: {fileID: 22}
  m_Name: Row0
  m_IsActive: 1
--- !u!224 &20
RectTransform:
  m_GameObject: {fileID: 21}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 0}
  m_AnchorMax: {x: 0, y: 0}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 300, y: 50}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &22
MonoBehaviour:
  m_GameObject: {fileID: 21}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 0}
  m_Type: 0
--- !u!1 &51
GameObject:
  m_Component:
  - component: {fileID: 50}
  - component: {fileID: 52}
  - component: {fileID: 53}
  m_Name: Floating
  m_IsActive: 1
--- !u!224 &50
RectTransform:
  m_GameObject: {fileID: 51}
  m_Children: []
  m_Father: {fileID: 2}
  m_AnchorMin: {x: 0, y: 1}
  m_AnchorMax: {x: 0, y: 1}
  m_AnchoredPosition: {x: 10, y: -10}
  m_SizeDelta: {x: 80, y: 80}
  m_Pivot: {x: 0, y: 1}
--- !u!114 &52
MonoBehaviour:
  m_GameObject: {fileID: 51}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 0}
  m_Type: 0
--- !u!114 &53
MonoBehaviour:
  m_GameObject: {fileID: 51}
  m_Script: {fileID: 11500000, guid: 306cc8c2b49d7114eaa3623786fc2126, type: 3}
  m_IgnoreLayout: 1
  m_MinWidth: -1
  m_MinHeight: -1
  m_PreferredWidth: -1
  m_PreferredHeight: -1
  m_FlexibleWidth: -1
  m_FlexibleHeight: -1
`;

test("layout: a LayoutElement ignoreLayout child keeps its own absolute rect", () => {
  const { component } = prefabToComponent(LAYOUT_IGNORE, {});
  // Row0 lays out alone at the top; Floating opts out and keeps [10,10,80,80].
  assert.equal(component.layers.length, 2);
  const row = component.layers[0];
  const floating = component.layers[1];
  assert.ok(nearRect(row.rect, [0, 0, 300, 50]), `row ${row.rect}`);
  assert.ok(nearRect(floating.rect, [10, 10, 80, 80]), `floating ${floating.rect}`);
});
