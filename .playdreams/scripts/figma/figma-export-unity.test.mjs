import assert from "node:assert/strict";
import { test } from "node:test";
import { emitUnityBuilder } from "./figma-export-unity.mjs";

test("emitUnityBuilder emits a C# builder class + Build menu item + prefab save", () => {
  const cs = emitUnityBuilder(
    [
      {
        id: "1:1",
        parentId: null,
        name: "Root",
        kind: "frame",
        rect: { x: 0, y: 0, w: 400, h: 800 },
      },
    ],
    { screenName: "main_menu" },
  );
  assert.match(cs, /public static class FigmaBuild_MainMenu/);
  assert.match(cs, /\[MenuItem\("PlayDreams\/Figma\/Build main_menu"\)\]/);
  assert.match(cs, /public static void Build\(\)/);
  assert.match(cs, /SaveAsPrefabAsset\(canvasGo, "Assets\/UI\/Figma\/main_menu\.prefab"\)/);
});

test("emitUnityBuilder maps box / text / image nodes", () => {
  const tree = [
    {
      id: "1:1",
      parentId: null,
      name: "Root",
      kind: "frame",
      rect: { x: 0, y: 0, w: 100, h: 100 },
    },
    {
      id: "1:2",
      parentId: "1:1",
      name: "Bg",
      kind: "rect",
      rect: { x: 0, y: 0, w: 100, h: 100 },
      fill: "#ff0000",
    },
    {
      id: "1:3",
      parentId: "1:1",
      name: "Title",
      kind: "text",
      rect: { x: 10, y: 20, w: 80, h: 30 },
      text: "Play",
      fontSize: 36,
      textAlignHorizontal: "CENTER",
      textAlignVertical: "CENTER",
      fill: "#000000",
    },
    {
      id: "1:4",
      parentId: "1:1",
      name: "Logo",
      kind: "image",
      rect: { x: 5, y: 5, w: 40, h: 40 },
      imageRef: "abc123",
    },
  ];
  const cs = emitUnityBuilder(tree, { screenName: "Hud" });
  assert.match(cs, /Box\(n0\.transform, "Bg", 0, 0, 100, 100, "#ff0000"\)/);
  assert.match(
    cs,
    /Text\(n0\.transform, "Title", 10, 20, 80, 30, "Play", 36, TextAlignmentOptions\.Center, "#000000"\)/,
  );
  assert.match(
    cs,
    /Sprite\(n0\.transform, "Logo", 5, 5, 40, 40, "Assets\/UI\/Figma\/hud\/abc123\.png", ""\)/,
  );
});

test("emitUnityBuilder positions children relative to their parent", () => {
  const tree = [
    {
      id: "1:1",
      parentId: null,
      name: "Root",
      kind: "frame",
      rect: { x: 0, y: 0, w: 200, h: 200 },
    },
    {
      id: "1:2",
      parentId: "1:1",
      name: "Panel",
      kind: "control",
      rect: { x: 50, y: 60, w: 100, h: 100 },
    },
    {
      id: "1:3",
      parentId: "1:2",
      name: "Child",
      kind: "text",
      rect: { x: 70, y: 90, w: 20, h: 10 },
      text: "x",
    },
  ];
  const cs = emitUnityBuilder(tree, { screenName: "S" });
  assert.match(cs, /Panel\(n0\.transform, "Panel", 50, 60, 100, 100\)/);
  // Child parents to n1 and is positioned relative to it: 70-50=20, 90-60=30
  assert.match(cs, /Text\(n1\.transform, "Child", 20, 30, 20, 10, "x"/);
});

test("emitUnityBuilder emits fractional coords as C# float literals", () => {
  const cs = emitUnityBuilder(
    [
      {
        id: "1:1",
        parentId: null,
        name: "R",
        kind: "frame",
        rect: { x: 10.5, y: 0, w: 100.25, h: 50 },
      },
    ],
    { screenName: "F" },
  );
  assert.match(cs, /"R", 10\.5f, 0, 100\.25f, 50/);
});

test("emitUnityBuilder neutralizes node names and escapes text/colors (injection)", () => {
  const tree = [
    {
      id: "1:1",
      parentId: null,
      name: 'Root"); UnityEngine.Application.Quit(); ("',
      kind: "frame",
      rect: { x: 0, y: 0, w: 10, h: 10 },
    },
    {
      id: "1:2",
      parentId: "1:1",
      name: "T",
      kind: "text",
      rect: { x: 0, y: 0, w: 10, h: 10 },
      text: 'hi "there"',
      fill: "#fff",
    },
  ];
  const cs = emitUnityBuilder(tree, { screenName: "X" });
  assert.ok(!/Application\.Quit\(\)/.test(cs)); // a node name cannot inject a method call
  assert.match(cs, /"hi \\"there\\""/); // text quotes are escaped, not raw
});

test("emitUnityBuilder respects visible:false", () => {
  const cs = emitUnityBuilder(
    [
      { id: "1:1", parentId: null, name: "R", kind: "frame", rect: { x: 0, y: 0, w: 10, h: 10 } },
      {
        id: "1:2",
        parentId: "1:1",
        name: "Hidden",
        kind: "control",
        rect: { x: 0, y: 0, w: 5, h: 5 },
        visible: false,
      },
    ],
    { screenName: "V" },
  );
  assert.match(cs, /n1\.gameObject\.SetActive\(false\)/);
});
