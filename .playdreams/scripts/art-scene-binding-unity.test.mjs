import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindProjectUnity,
  SlotInventoryError,
  UnsupportedSerializationError,
  yamlDocuments,
} from "./art-scene-binding-unity.mjs";

const G = "cccccccccccccccccccccccccccccccc",
  CAR = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  HUD = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FILES = {
  "Assets/Scripts/Car.cs":
    "using UnityEngine;\npublic class Car : MonoBehaviour {\n  // @art-slot entity=car piece=car-body\n  [SerializeField] private Sprite body;\n  // @art-slot entity=car piece=car-shadow\n  public Sprite shadow;\n}",
  "Assets/Scripts/Car.cs.meta": `guid: ${CAR}\n`,
  "Assets/Scripts/Hud.cs":
    "using UnityEngine;\npublic class Hud : MonoBehaviour { public Sprite body; }",
  "Assets/Scripts/Hud.cs.meta": `guid: ${HUD}\n`,
  "Assets/art/car_body.png.meta": `fileFormatVersion: 2\nguid: ${G}\nTextureImporter:\n`,
  "Assets/Prefabs/Car.prefab": `%YAML 1.1\n--- !u!114 &2\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${CAR}, type: 3}\n  body: {fileID: 21300000, guid: ${G}, type: 3}\n  shadow: {fileID: 0}\n`,
  "Assets/Prefabs/Hud.prefab": `%YAML 1.1\n--- !u!114 &3\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${HUD}, type: 3}\n  body: {fileID: 21300000, guid: ${G}, type: 3}\n`,
};
const io = {
  read: (p) => {
    const k = p.replaceAll("\\", "/").replace(/^\/p\//, "");
    if (!(k in FILES)) throw new Error("ENOENT");
    return FILES[k];
  },
  list: () => Object.keys(FILES).map((k) => `/p/${k}`),
};

test("a slot binds only through ITS OWN script's MonoBehaviour document (guid + fileID + field)", () => {
  const { bindings, slotCount, unsupported } = bindProjectUnity("/p", io);
  assert.equal(slotCount, 2);
  assert.equal(unsupported.length, 0);
  assert.equal(bindings["car-body"].boundBy, "scene");
  assert.equal(bindings["car-body"].from, "Assets/Prefabs/Car.prefab#2");
  assert.deepEqual(bindings["car-body"].resourcePaths, ["Assets/art/car_body.png"]);
  assert.equal(bindings["car-shadow"].boundBy, null, "fileID 0 is unassigned → orphan");
});

test("same field name on a different class does NOT satisfy the slot", () => {
  const only = { ...FILES };
  delete only["Assets/Prefabs/Car.prefab"];
  const io2 = {
    read: (p) =>
      only[p.replaceAll("\\", "/").replace(/^\/p\//, "")] ??
      (() => {
        throw new Error("ENOENT");
      })(),
    list: () => Object.keys(only).map((k) => `/p/${k}`),
  };
  assert.equal(
    bindProjectUnity("/p", io2).bindings["car-body"].boundBy,
    null,
    "Hud.prefab's `body` belongs to Hud, not Car",
  );
});

test("binary-serialised scenes are UNSUPPORTED, never silently skipped", () => {
  const bin = { ...FILES, "Assets/Scenes/Bin.unity": " not yaml" };
  const io3 = {
    read: (p) => bin[p.replaceAll("\\", "/").replace(/^\/p\//, "")],
    list: () => Object.keys(bin).map((k) => `/p/${k}`),
  };
  assert.deepEqual(bindProjectUnity("/p", io3).unsupported, ["Assets/Scenes/Bin.unity"]);
});

// ── Sub-interface locks (calibrated on the same trimmed __fixtures__/unity shapes) ─────────────────

test("an @art-slot with nothing assignable under it is a HARD error, never a silent skip", () => {
  const bad = {
    "Assets/Scripts/Bad.cs":
      "public class Bad : MonoBehaviour {\n  // @art-slot entity=x piece=y\n  private int notASprite;\n}",
    "Assets/Scripts/Bad.cs.meta": "guid: dddddddddddddddddddddddddddddddd\n",
  };
  const io4 = {
    read: (p) =>
      bad[p.replaceAll("\\", "/").replace(/^\/p\//, "")] ??
      (() => {
        throw new Error("ENOENT");
      })(),
    list: () => Object.keys(bad).map((k) => `/p/${k}`),
  };
  assert.throws(() => bindProjectUnity("/p", io4), SlotInventoryError);
});

test("yamlDocuments refuses a non-%YAML text (binary scene) and splits real docs on `--- !u!<c> &<id>`", () => {
  assert.throws(() => yamlDocuments("\0\0 binary bytes"), UnsupportedSerializationError);
  const docs = yamlDocuments("%YAML 1.1\n--- !u!114 &7\nMonoBehaviour:\n  m_Name:\n");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].fileID, "7");
});
