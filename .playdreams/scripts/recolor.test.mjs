import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeHex, paletteSwap } from "./recolor.mjs";

test("normalizeHex lowercases and expands #rgb -> #rrggbb", () => {
  assert.equal(normalizeHex("#FFF"), "#ffffff");
  assert.equal(normalizeHex("#AaBbCc"), "#aabbcc");
  assert.equal(normalizeHex("123456"), "#123456");
});

test("paletteSwap replaces mapped hex tokens (case-insensitive), leaves others", () => {
  const svg = `<rect fill="#AABBCC"/><rect fill="#fff"/><rect fill="#123456"/>`;
  const out = paletteSwap(svg, { "#aabbcc": "#112233", "#FFFFFF": "#000" });
  assert.equal(out, `<rect fill="#112233"/><rect fill="#000000"/><rect fill="#123456"/>`);
});

test("paletteSwap leaves longer/partial hex runs untouched", () => {
  assert.equal(paletteSwap("#aabbccdd", { "#aabbcc": "#112233" }), "#aabbccdd");
});

test("paletteSwap is a no-op with an empty map", () => {
  assert.equal(paletteSwap("#aabbcc", {}), "#aabbcc");
});
