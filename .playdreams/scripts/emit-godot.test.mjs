import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { emitGodotScene } from "./emit-godot.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = join(HERE, "__fixtures__", "emit-godot");
const SPEC = JSON.parse(readFileSync(join(FX, "title.spec.json"), "utf8"));

test("emit-godot golden: a resolved title spec emits the expected .tscn + .gd", () => {
  const { tscn, gd } = emitGodotScene(SPEC);
  assert.equal(
    tscn,
    readFileSync(join(FX, "title.tscn"), "utf8"),
    "tscn drifted from golden — re-review then regenerate the fixture",
  );
  assert.equal(
    gd,
    readFileSync(join(FX, "title.gd"), "utf8"),
    "gd drifted from golden — re-review then regenerate the fixture",
  );
});

test("emit-godot is deterministic (same spec -> byte-identical output)", () => {
  const a = emitGodotScene(SPEC);
  const b = emitGodotScene(SPEC);
  assert.equal(a.tscn, b.tscn);
  assert.equal(a.gd, b.gd);
});

test("node names are element ids (so the .gd wires by id) and load_steps is correct", () => {
  const { tscn } = emitGodotScene(SPEC);
  assert.match(tscn, /\[node name="play" type="Button" parent="\."\]/);
  assert.match(tscn, /\[node name="title_label" type="Label" parent="panel"\]/);
  // 1 base + 3 ext (script, texture, font) + 1 sub (stylebox) = 5
  assert.match(tscn, /^\[gd_scene load_steps=5 format=3 uid="uid:\/\/pd[a-z0-9]+"\]/);
});

test("absolute placement: anchor + min_size -> anchors_preset + offsets; shadow + font_size emitted", () => {
  const { tscn } = emitGodotScene(SPEC);
  assert.match(
    tscn,
    /offset_left = 210\noffset_top = 1086\noffset_right = 510\noffset_bottom = 1178/,
  );
  assert.match(tscn, /shadow_size = 6\nshadow_offset = Vector2\(0, 4\)/);
  assert.match(
    tscn,
    /theme_override_font_sizes\/font_size = 64/,
    "per-element font_size override wins",
  );
});

test("the .gd emits a wire-by-id handler for each interactive element", () => {
  const { gd } = emitGodotScene(SPEC);
  assert.match(gd, /signal play_pressed/);
  assert.match(gd, /find_child\("play", true, false\)/);
  assert.match(gd, /play_pressed\.emit\(\)/);
});

// REGRESSION (recurring): both emitters guarded content_margin with `Array.isArray`, so a SCALAR
// margin — the shape 10 spec files use — was silently dropped. No error, no diff to review: the
// theme just lost its padding. Both emitters now read it through one shared normaliser, and the
// web half of this pair lives in emit-web.test.mjs so the two cannot drift apart again.
test("content_margin: a SCALAR is honored, not silently dropped", () => {
  const spec = {
    screen: "m",
    viewport: { width: 100, height: 100 },
    palette: {},
    typography: {},
    styles: { card: { type: "StyleBoxFlat", bg_color: "#101010", content_margin: 12 } },
    elements: [{ id: "panel", node_type: "PanelContainer", style: "card" }],
  };
  const { tscn } = emitGodotScene(spec);
  assert.match(
    tscn,
    /content_margin_left = 12\ncontent_margin_top = 12\ncontent_margin_right = 12\ncontent_margin_bottom = 12/,
  );
});

test("content_margin: the [l, t, r, b] array keeps its per-side order", () => {
  const spec = {
    screen: "m",
    viewport: { width: 100, height: 100 },
    palette: {},
    typography: {},
    styles: { card: { type: "StyleBoxFlat", bg_color: "#101010", content_margin: [1, 2, 3, 4] } },
    elements: [{ id: "panel", node_type: "PanelContainer", style: "card" }],
  };
  const { tscn } = emitGodotScene(spec);
  assert.match(
    tscn,
    /content_margin_left = 1\ncontent_margin_top = 2\ncontent_margin_right = 3\ncontent_margin_bottom = 4/,
  );
});

test("an unconfigured-font role emits no FontFile ext_resource (built-in theme font)", () => {
  const { tscn } = emitGodotScene(SPEC);
  // 'link' role has font:null -> title_label gets a size override but no theme_override_fonts/font
  const labelBlock = tscn.split('[node name="title_label"')[1] ?? "";
  assert.ok(
    !labelBlock.includes("theme_override_fonts/font"),
    "null-font role must not load a FontFile",
  );
});
