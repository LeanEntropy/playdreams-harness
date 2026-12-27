import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTargetDoc,
  parseAnnotationArgs,
  SlotInventoryError,
  scanSource,
} from "./art-slot-inventory.mjs";

const IMAGE_SLOT = [
  "## @art-slot entity=action-button piece=button-disc layer=0 pivot=0.5,0.5 variants=1",
  "@export var disc_texture: Texture2D = null",
].join("\n");

test("parses key=value, quoted values and bare flags", () => {
  const a = parseAnnotationArgs(' entity=tile piece=x name="blocked / covered" nineslice');
  assert.equal(a.entity, "tile");
  assert.equal(a.name, "blocked / covered");
  assert.equal(a.nineslice, true);
  assert.equal(a.optional, undefined);
});

test("an image slot is read off a real exported Texture2D", () => {
  const { slots } = scanSource(IMAGE_SLOT);
  assert.equal(slots.length, 1);
  assert.deepEqual(
    {
      id: slots[0].id,
      accepts: slots[0].accepts,
      property: slots[0].property,
      pivot: slots[0].pivot,
    },
    { id: "button-disc", accepts: "image", property: "disc_texture", pivot: { x: 0.5, y: 0.5 } },
  );
});

test("Array[Texture2D] counts as an image slot and is flagged as an array", () => {
  const { slots } = scanSource(
    "## @art-slot entity=tile piece=tile-face-symbol variants=42\n@export var face_symbol_textures: Array[Texture2D] = []",
  );
  assert.equal(slots[0].isArray, true);
  assert.equal(slots[0].variantCount, 42);
});

// The rule the whole inventory rests on: you cannot talk a slot into existing.
test("an annotation with no declaration under it is an error", () => {
  assert.throws(
    () => scanSource("## @art-slot entity=tile piece=ghost\n"),
    (e) => e instanceof SlotInventoryError && /has no declaration/.test(e.message),
  );
});

test("an image slot over a Label or a plain var is rejected", () => {
  assert.throws(
    () =>
      scanSource("## @art-slot entity=hud-readout piece=readout-value\nvar _label: Label = null"),
    (e) => e instanceof SlotInventoryError && /not\s+an `@export var/.test(e.message),
  );
});

test("accepts=placement anchors on a func, for a piece with no art of its own", () => {
  const { slots } = scanSource(
    "## @art-slot entity=tray-slot piece=tray-slot-tile accepts=placement\nfunc slot_position(i: int) -> Vector2:",
  );
  assert.equal(slots[0].accepts, "placement");
  assert.equal(slots[0].property, null);
});

test("a state must be backed by the mechanism it claims", () => {
  const ok = scanSource(
    '## @art-state entity=tile name="blocked / covered" mechanism=tint\nfunc set_free(f: bool) -> void:\n\tmodulate = Color.WHITE',
  );
  assert.deepEqual(ok.states, [{ entity: "tile", name: "blocked / covered", mechanism: "tint" }]);
  assert.throws(
    () =>
      scanSource("## @art-state entity=tile name=hidden mechanism=tint\nfunc f() -> void:\n\tpass"),
    (e) => e instanceof SlotInventoryError && /never touches `modulate`/.test(e.message),
  );
});

test("layering is the declared layer order, not a separate claim", () => {
  const doc = buildTargetDoc([
    {
      slots: [
        { id: "b", entity: "e", accepts: "image", layer: 2, source: "f:2" },
        { id: "a", entity: "e", accepts: "image", layer: 0, source: "f:1" },
      ],
      states: [],
    },
  ]);
  assert.deepEqual(doc.entities[0].layering, ["a", "b"]);
});

test("one piece may only have one slot", () => {
  assert.throws(
    () =>
      buildTargetDoc([
        {
          slots: [{ id: "dup", entity: "e", accepts: "image", layer: 0, source: "f:1" }],
          states: [],
        },
        {
          slots: [{ id: "dup", entity: "e", accepts: "image", layer: 0, source: "g:1" }],
          states: [],
        },
      ]),
    (e) => e instanceof SlotInventoryError && /declared twice/.test(e.message),
  );
});

test("assetIds attach by the map, and a map entry pointing nowhere is reported", () => {
  const doc = buildTargetDoc(
    [
      {
        slots: [{ id: "button-disc", entity: "e", accepts: "image", layer: 0, source: "f:1" }],
        states: [],
      },
    ],
    {
      realAssets: [{ id: "button-disc" }, { id: "orphan" }],
      assetMap: { "button-disc": "button-disc", orphan: "no-such-piece" },
    },
  );
  assert.deepEqual(doc.entities[0].slots[0].assetIds, ["button-disc"]);
  assert.deepEqual(doc.danglingMap, ["orphan -> no-such-piece"]);
  assert.deepEqual(doc.unmapped, []);
});
