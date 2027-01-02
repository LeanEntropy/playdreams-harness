import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { binProblem } from "./engine-version.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const SECRET = "never-shown-1234";
const root = makeTempDir("bin-problem-");
const ask = (GODOT_BIN, execFn) =>
  binProblem({ root, baseEnv: { GODOT_BIN, OPENAI_API_KEY: SECRET }, ...(execFn && { execFn }) });

test("a path that does not exist is named, and nothing else is", () => {
  const m = ask("C:/gone/Godot_v4.7.1-stable_win64.exe");
  assert.match(m, /^GODOT_BIN points at a program that does not exist: C:\/gone\/Godot_v4\.7\.1-/);
  assert.match(m, /set-godot-bin\.mjs/);
  assert.doesNotMatch(m, new RegExp(SECRET));
});

test("the name pasted twice is recognized", () => {
  assert.match(
    ask("GODOT_BIN=C:/g/godot.exe"),
    /^GODOT_BIN has its name twice: GODOT_BIN=GODOT_BIN=C:/,
  );
});

test("unset, not a Godot program, and a good one", () => {
  const file = join(root, "program.exe");
  writeFileSync(file, "");
  assert.match(ask(""), /^no Godot program is set \(GODOT_BIN in \.env\)/);
  assert.match(
    ask(file, () => "hello"),
    /^GODOT_BIN points at a file that is not a Godot program/,
  );
  assert.equal(
    ask(file, () => "4.7.1.stable.official.abc"),
    null,
  );
});
