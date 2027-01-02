import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emitUnityUitoolkit } from "./emit-unity-uitoolkit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "__fixtures__", "emit-unity-uitoolkit");
const SPEC = JSON.parse(readFileSync(join(FX, "title.spec.json"), "utf8"));

test("emit-unity-uitoolkit golden: a resolved spec emits the expected uxml + uss + controller", () => {
  const { uxml, uss, controller } = emitUnityUitoolkit(SPEC);
  assert.equal(
    uxml,
    readFileSync(join(FX, "title.uxml"), "utf8"),
    "uxml drifted — re-review then regenerate the fixture",
  );
  assert.equal(
    uss,
    readFileSync(join(FX, "title.uss"), "utf8"),
    "uss drifted — re-review then regenerate the fixture",
  );
  assert.equal(
    controller,
    readFileSync(join(FX, "TitleController.cs"), "utf8"),
    "controller drifted — re-review then regenerate the fixture",
  );
});

test("emit-unity-uitoolkit is deterministic", () => {
  const a = emitUnityUitoolkit(SPEC);
  const b = emitUnityUitoolkit(SPEC);
  assert.deepEqual(a, b);
});

test("UXML element names are element ids and the tag is the engine node_type", () => {
  const { uxml } = emitUnityUitoolkit(SPEC);
  assert.match(uxml, /<ui:Button name="play" text="Play" \/>/);
  assert.match(uxml, /<ui:VisualElement name="footer">/);
  assert.match(uxml, /<ui:Toggle name="sound" text="Sound" \/>/);
});

test("sem_node recovers intent the UXML tag loses: hstack -> flex-direction row, image -> background-image", () => {
  const { uss } = emitUnityUitoolkit(SPEC);
  assert.match(uss, /#footer \{[^}]*flex-direction: row;/s);
  assert.match(
    uss,
    /#bg \{[^}]*background-image: url\("Assets\/UI\/PlayDreams\/title\/bg\.png"\);/s,
  );
});

test("on a text node color_key is the text color, not a background (no spurious background-color)", () => {
  const { uss } = emitUnityUitoolkit(SPEC);
  const versionBlock = uss.split("#version {")[1].split("}")[0];
  assert.match(versionBlock, /color: #1c1b19;/);
  assert.ok(
    !versionBlock.includes("background-color"),
    "a Label's color_key must not become a background",
  );
});

test("the controller wires Button.clicked and value-change callbacks via root.Q by id", () => {
  const { controller } = emitUnityUitoolkit(SPEC);
  assert.match(controller, /public event Action play_clicked;/);
  assert.match(controller, /public event Action sound_changed;/);
  assert.match(controller, /root\.Q<Button>\("play"\)/);
  assert.match(controller, /play\.clicked \+= \(\) => play_clicked\?\.Invoke\(\)/);
  assert.match(
    controller,
    /sound\.RegisterValueChangedCallback\(_ => sound_changed\?\.Invoke\(\)\)/,
  );
});
