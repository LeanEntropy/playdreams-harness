import assert from "node:assert/strict";
import { test } from "node:test";
import { bindProjectUnity } from "./art-scene-binding-unity.mjs";
import { bindProject, resPathToFile } from "./art-scene-binding.mjs";
import { binderFor } from "./art-scene-binding-select.mjs";
import { EngineUnknownError } from "./reference-engine-adapter.mjs";

test("the Godot binder is the real bindProject/resPathToFile pair", () => {
  assert.equal(binderFor("godot").bind, bindProject);
  assert.equal(binderFor("godot").toFile, resPathToFile);
});

test("the Unity binder is the real bindProjectUnity pair (Arc 2 Task 2.4)", () => {
  assert.equal(binderFor("unity").bind, bindProjectUnity);
  // Unity resource paths are already project-relative, so `toFile` is identity.
  assert.equal(binderFor("unity").toFile("Assets/art/x.png"), "Assets/art/x.png");
});

test("an engine with no registered binder is REFUSED, never silently skipped", () => {
  // Web (Arc 3) registers no binder yet; asking must throw so art-wired's engine half fails closed
  // rather than reporting a binding it never checked.
  assert.throws(() => binderFor("web"), EngineUnknownError);
  assert.throws(() => binderFor(undefined), EngineUnknownError);
});
