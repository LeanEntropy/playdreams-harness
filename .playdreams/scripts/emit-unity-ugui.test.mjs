import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emitUnityUgui } from "./emit-unity-ugui.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "__fixtures__", "emit-unity-ugui");
const SPEC = JSON.parse(readFileSync(join(FX, "title.spec.json"), "utf8"));

test("emit-unity-ugui golden: a resolved spec emits the expected builder + controller", () => {
  const { builder, controller } = emitUnityUgui(SPEC);
  assert.equal(
    builder,
    readFileSync(join(FX, "Build_Title.cs"), "utf8"),
    "builder drifted — re-review then regenerate the fixture",
  );
  assert.equal(
    controller,
    readFileSync(join(FX, "TitleController.cs"), "utf8"),
    "controller drifted — re-review then regenerate the fixture",
  );
});

test("emit-unity-ugui is deterministic (same spec -> byte-identical output)", () => {
  const a = emitUnityUgui(SPEC);
  const b = emitUnityUgui(SPEC);
  assert.equal(a.builder, b.builder);
  assert.equal(a.controller, b.controller);
});

test("GameObject names are element ids (so the controller wires by name)", () => {
  const { builder } = emitUnityUgui(SPEC);
  assert.match(builder, /Node\(root, "bg"\)/);
  assert.match(builder, /Node\(root, "play"\)/);
  assert.match(builder, /Node\(n\d+, "play_label"\)/, "a button gets a child TMP label");
});

test("absolute placement uses Abs(); a layout-group child uses Layout()", () => {
  const { builder } = emitUnityUgui(SPEC);
  assert.match(builder, /Abs\(n\d+, 210f, 1086f, 300f, 92f\);/, "anchor+min_size -> Abs");
  assert.match(builder, /VLayout\(n\d+, 12\);/);
  assert.match(builder, /Layout\(n\d+, 300f, 60f\);/, "child of a layout group -> LayoutElement");
});

test("the controller exposes + wires an event per interactive element, by name", () => {
  const { controller } = emitUnityUgui(SPEC);
  assert.match(controller, /public event Action play_pressed;/);
  assert.match(controller, /public event Action options_pressed;/);
  assert.match(controller, /Find\("play"\)\?\.GetComponent<Button>\(\)/);
  assert.match(controller, /play\.onClick\.AddListener\(\(\) => play_pressed\?\.Invoke\(\)\)/);
  // a non-interactive TMP label is NOT wired
  assert.ok(!/version/.test(controller), "labels are not wired as handlers");
});
