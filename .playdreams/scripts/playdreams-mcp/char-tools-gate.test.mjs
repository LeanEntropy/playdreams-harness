// The char_ tools are off by default and listed from project facts: a character in art/characters
// turns on the 15 Character Studio tools; SKETCHFAB_API_KEY in the project's own .env turns on the
// 2 Sketchfab tools (never from the OS environment or the publisher file).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  charToolListed,
  hasCharacters,
  hasSketchfabKey,
  projectFacts,
  SKETCHFAB_KEY,
  withProjectFacts,
} from "./char-tools-gate.mjs";
import { listLocalTools } from "./tool-list.mjs";

const ENV_FILE = [".", "env"].join("");
const charNames = (config) =>
  listLocalTools(config, { git: false })
    .map((t) => t.name)
    .filter((n) => n.startsWith("char_"));

function project({ character = false, key = null } = {}) {
  const root = makeTempDir("char-gate-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  if (character) {
    mkdirSync(join(root, "art", "characters", "fox"), { recursive: true });
    writeFileSync(join(root, "art", "characters", "fox", "character.json"), "{}");
  }
  if (key !== null) writeFileSync(join(root, ENV_FILE), `${SKETCHFAB_KEY}=${key}\n`);
  return root;
}

test("off by default: no character data and no key list no char_ tool", () => {
  const root = project();
  assert.deepEqual(projectFacts(root, { osEnv: {} }), { characters: false, sketchfab: false });
  assert.deepEqual(charNames({ engine: "web" }), []);
  assert.deepEqual(
    charNames(withProjectFacts({ engine: "web" }, projectFacts(root, { osEnv: {} }))),
    [],
  );
});

test("an empty characters dir, or a folder without character.json, is not character data", () => {
  const root = project();
  mkdirSync(join(root, "art", "characters", "draft"), { recursive: true });
  assert.equal(hasCharacters(root), false);
  writeFileSync(join(root, "art", "characters", "draft", "character.json"), "{}");
  assert.equal(hasCharacters(root), true);
});

test("a character lists the 16 Character Studio tools; the Sketchfab two stay off", () => {
  const facts = projectFacts(project({ character: true }), { osEnv: {} });
  const names = charNames(withProjectFacts({ engine: "godot" }, facts));
  assert.equal(names.length, 16);
  assert.ok(!names.some((n) => n.startsWith("char_sketchfab_")));
  assert.deepEqual(charNames(withProjectFacts({ installProfile: "lite" }, facts)), []);
});

test("the key in the project .env lists the 2 Sketchfab tools, with or without characters", () => {
  const root = project({ key: "fake-token-for-test" });
  const facts = projectFacts(root, { osEnv: {} });
  assert.deepEqual(facts, { characters: false, sketchfab: true });
  assert.deepEqual(charNames(withProjectFacts({ engine: "web" }, facts)), [
    "char_sketchfab_import",
    "char_sketchfab_search",
  ]);
  const both = projectFacts(project({ character: true, key: "fake" }), { osEnv: {} });
  assert.equal(charNames(withProjectFacts({ engine: "web" }, both)).length, 18);
});

test("the key from the OS environment, or blank in .env, does not count", () => {
  assert.equal(hasSketchfabKey(project(), { osEnv: { [SKETCHFAB_KEY]: "os-value" } }), false);
  assert.equal(hasSketchfabKey(project({ key: "" }), { osEnv: {} }), false);
  assert.equal(charToolListed("char_sketchfab_search", {}), false);
  assert.equal(charToolListed("char_list", {}), false);
});
