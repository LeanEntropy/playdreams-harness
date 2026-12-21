import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANCHOR_PRESETS,
  figmaColorToHex,
  hexToGodotColor,
  sanitizeClassName,
  sanitizeGdscriptIdentifier,
  sanitizeNodeName,
  sanitizeTscnString,
} from "./figma-sanitize.mjs";

test("sanitizeNodeName neutralizes injection and digits", () => {
  assert.equal(sanitizeNodeName('"; OS.execute("cmd")'), "OS_execute_cmd");
  assert.equal(sanitizeNodeName("123abc"), "_123abc");
  assert.equal(sanitizeNodeName(""), "unnamed_node");
});

test("sanitizeNodeName carries over python self-tests", () => {
  assert.equal(sanitizeNodeName("btn_play"), "btn_play");
  assert.equal(sanitizeNodeName("hello world!@#$"), "hello_world");
});

test("sanitizeGdscriptIdentifier strips hyphens too", () => {
  assert.equal(sanitizeGdscriptIdentifier("foo-bar"), "foo_bar");
  assert.equal(sanitizeGdscriptIdentifier(""), "unnamed");
  assert.equal(sanitizeGdscriptIdentifier("9lives"), "_9lives");
});

test("sanitizeTscnString escapes quotes and backslashes", () => {
  assert.equal(sanitizeTscnString('Say "hello"'), 'Say \\"hello\\"');
  assert.equal(sanitizeTscnString("path\\to\\file"), "path\\\\to\\\\file");
  assert.equal(sanitizeTscnString(""), "");
});

test("sanitizeClassName to PascalCase + hexToGodotColor", () => {
  assert.equal(sanitizeClassName("main_menu"), "MainMenu");
  assert.equal(sanitizeClassName("game_over_screen"), "GameOverScreen");
  assert.equal(hexToGodotColor("#e94560"), "Color(0.914, 0.271, 0.376, 1.000)");
});

test("hexToGodotColor handles 8-digit and bad input", () => {
  assert.equal(hexToGodotColor("#1a1a2ecc"), "Color(0.102, 0.102, 0.180, 0.800)");
  assert.equal(hexToGodotColor("#xyz"), "Color(1, 1, 1, 1)");
});

test("figmaColorToHex converts 0-1 floats to hex", () => {
  assert.equal(figmaColorToHex({ r: 0.914, g: 0.271, b: 0.376, a: 1.0 }), "#e9455f");
  assert.equal(figmaColorToHex({ r: 0, g: 0, b: 0, a: 0.5 }), "#0000007f");
});

test("ANCHOR_PRESETS map matches godot internal values", () => {
  assert.equal(ANCHOR_PRESETS.top_left, 0);
  assert.equal(ANCHOR_PRESETS.center, 8);
  assert.equal(ANCHOR_PRESETS.full_rect, 15);
});
