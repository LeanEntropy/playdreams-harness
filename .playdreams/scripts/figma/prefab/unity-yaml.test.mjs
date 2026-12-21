import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInline, parsePrefab } from "./unity-yaml.mjs";

test("parseInline: flat flow maps, empty seq/map, bare scalar", () => {
  assert.deepEqual(parseInline("{x: 0, y: 4}"), { x: "0", y: "4" });
  assert.deepEqual(parseInline("{fileID: 21300000, guid: a0b0, type: 3}"), {
    fileID: "21300000",
    guid: "a0b0",
    type: "3",
  });
  assert.deepEqual(parseInline("[]"), []);
  assert.deepEqual(parseInline("{}"), {});
  assert.equal(parseInline("TEXT"), "TEXT");
});

const PREFAB = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  serializedVersion: 6
  m_Component:
  - component: {fileID: 200}
  - component: {fileID: 300}
  m_Name: Root
  m_IsActive: 1
--- !u!224 &200
RectTransform:
  m_GameObject: {fileID: 100}
  m_Children:
  - {fileID: 400}
  m_Father: {fileID: 0}
  m_AnchorMin: {x: 0.5, y: 0.5}
  m_AnchorMax: {x: 0.5, y: 0.5}
  m_AnchoredPosition: {x: 0, y: 0}
  m_SizeDelta: {x: 370, y: 160}
  m_Pivot: {x: 0.5, y: 0.5}
--- !u!114 &300
MonoBehaviour:
  m_GameObject: {fileID: 100}
  m_Script: {fileID: 11500000, guid: fe87c0e1cc204ed48ad3b37840f39efc, type: 3}
  m_Color: {r: 1, g: 1, b: 1, a: 1}
  m_Sprite: {fileID: 21300000, guid: a0b0ae59f0c014ed381d6cfef6aee28d, type: 3}
  m_Type: 1
  m_OnCullStateChanged:
    m_PersistentCalls:
      m_Calls: []
`;

test("parsePrefab: documents keyed by fileID with classId + typeName", () => {
  const { byId } = parsePrefab(PREFAB);
  assert.deepEqual([...byId.keys()], ["100", "200", "300"]);
  assert.equal(byId.get("100").classId, "1");
  assert.equal(byId.get("100").typeName, "GameObject");
  assert.equal(byId.get("200").typeName, "RectTransform");
  assert.equal(byId.get("300").classId, "114");
});

test("parsePrefab: GameObject component list + scalars", () => {
  const go = parsePrefab(PREFAB).byId.get("100").props;
  assert.equal(go.m_Name, "Root");
  assert.equal(go.m_IsActive, "1");
  assert.deepEqual(go.m_Component, [
    { component: { fileID: "200" } },
    { component: { fileID: "300" } },
  ]);
});

test("parsePrefab: RectTransform vectors + children + father", () => {
  const rt = parsePrefab(PREFAB).byId.get("200").props;
  assert.deepEqual(rt.m_AnchorMin, { x: "0.5", y: "0.5" });
  assert.deepEqual(rt.m_SizeDelta, { x: "370", y: "160" });
  assert.deepEqual(rt.m_Children, [{ fileID: "400" }]);
  assert.deepEqual(rt.m_Father, { fileID: "0" });
});

test("parsePrefab: MonoBehaviour sprite/guid/type + nested empty seq", () => {
  const mb = parsePrefab(PREFAB).byId.get("300").props;
  assert.equal(mb.m_Script.guid, "fe87c0e1cc204ed48ad3b37840f39efc");
  assert.equal(mb.m_Sprite.guid, "a0b0ae59f0c014ed381d6cfef6aee28d");
  assert.equal(mb.m_Type, "1");
  assert.deepEqual(mb.m_Color, { r: "1", g: "1", b: "1", a: "1" });
  assert.deepEqual(mb.m_OnCullStateChanged.m_PersistentCalls.m_Calls, []);
});
