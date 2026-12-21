// Masked display (Keys plan 3.5): a secret or custom value of 12+ characters shows a fixed
// asterisk run plus its last 4 characters, a shorter one shows no tail, a shown non-secret key
// shows its full value, an empty value shows (empty), and no secret ever yields more than 4 of its
// characters. Fake values only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { displayOf, MASK, SHORT_MASK } from "./env-display.mjs";

const secret = (n) => `${"s".repeat(n - 4)}WXYZ`;

test("a secret at 11, 12 and 64 characters: no tail under 12, last 4 at 12+, fixed run", () => {
  assert.equal(displayOf("OPENAI_API_KEY", secret(11)), SHORT_MASK);
  assert.equal(displayOf("OPENAI_API_KEY", secret(12)), `${MASK}WXYZ`);
  assert.equal(displayOf("OPENAI_API_KEY", secret(64)), `${MASK}WXYZ`);
  assert.equal(MASK, "********");
  assert.equal(SHORT_MASK, "************");
  assert.equal(
    displayOf("OPENAI_API_KEY", secret(12)).length,
    displayOf("OPENAI_API_KEY", secret(64)).length,
    "the mask never tells the length",
  );
});

test("custom keys are masked; a shown path key shows in full; empty is (empty)", () => {
  assert.equal(displayOf("MY_OWN_PARAM", "abcdefghijklmnop"), `${MASK}mnop`);
  assert.equal(displayOf("GODOT_BIN", "C:/Godot/godot.exe"), "C:/Godot/godot.exe");
  assert.equal(displayOf("GODOT_BIN", ""), "(empty)");
  assert.equal(displayOf("OPENAI_API_KEY", ""), "(empty)");
  assert.equal(displayOf("OPENAI_API_KEY", undefined), "(empty)");
});

test("a registered key that is not shown (a token-bearing URL, a user name) is masked", () => {
  assert.equal(displayOf("UNITY_MCP_URL", "http://127.0.0.1:8188/x"), `${MASK}88/x`);
  // A plain service URL shows in full, unless it carries userinfo or a query.
  assert.equal(displayOf("JEN_COMFYUI_URL", "http://127.0.0.1:8188/x"), "http://127.0.0.1:8188/x");
  assert.equal(displayOf("JEN_COMFYUI_URL", "http://u:p@127.0.0.1:8188/x"), `${MASK}88/x`);
  assert.equal(displayOf("JEN_GEMINI_MODEL", "gemini-3-pro-image"), "gemini-3-pro-image");
  assert.equal(displayOf("APPLE_TEAM_ID", "ABCDE12345"), "ABCDE12345");
  assert.equal(displayOf("GODOT_ANDROID_KEYSTORE_DEBUG_USER", "android"), SHORT_MASK);
});

test("a multi-byte tail is cut on code points, never half a character", () => {
  const v = "abcdefghij😀é中ü";
  assert.equal(displayOf("MY_OWN_PARAM", v), `${MASK}😀é中ü`);
});

test("a secret never yields more than 4 of its characters", () => {
  for (let n = 0; n < 80; n++) {
    const v = Array.from({ length: n }, (_, i) => String.fromCharCode(65 + (i % 26))).join("");
    const shown = displayOf("FIGMA_PAT", v).replace(/^\*+/, "");
    assert.ok(n === 0 || [...shown].length <= 4, `length ${n}`);
  }
});
