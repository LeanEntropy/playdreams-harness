// The 3D viewer's keys (model-keys.js): T/W/F/Space become studio_set_view patches only while the
// viewer is active, never inside a text field or the chat, never with a modifier or on repeat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buttonCommand, keyCommand } from "./model-keys.js";

const ev = (key, extra = {}) => ({ key, target: { closest: () => null }, ...extra });
const on = { active: true, view: { textures: true, wireframe: false }, playing: false };

test("each key maps to its patch while active", () => {
  assert.deepEqual(keyCommand(ev("t"), on), { textures: false });
  assert.deepEqual(keyCommand(ev("T"), { ...on, view: { textures: false } }), { textures: true });
  assert.deepEqual(keyCommand(ev("w"), on), { wireframe: true });
  assert.deepEqual(keyCommand(ev("f"), on), { frame: true });
  assert.deepEqual(keyCommand(ev(" "), on), { animation: "first" });
  assert.deepEqual(keyCommand(ev(" "), { ...on, playing: true }), { animation: "" });
  assert.equal(keyCommand(ev("x"), on), null);
});

test("inactive, typing, modifiers and repeats do nothing", () => {
  assert.equal(keyCommand(ev("t"), { ...on, active: false }), null);
  assert.equal(
    keyCommand(
      ev("t", { target: { closest: (sel) => (sel.includes("textarea") ? {} : null) } }),
      on,
    ),
    null,
  );
  for (const m of ["ctrlKey", "metaKey", "altKey", "repeat"])
    assert.equal(keyCommand(ev("t", { [m]: true }), on), null, m);
});

test("toolbar buttons send the same patches", () => {
  assert.deepEqual(buttonCommand("textures", on), { textures: false });
  assert.deepEqual(buttonCommand("wireframe", on), { wireframe: true });
  assert.deepEqual(buttonCommand("frame", on), { frame: true });
  assert.deepEqual(buttonCommand("play", on), { animation: "first" });
  assert.equal(buttonCommand("nope", on), null);
});
