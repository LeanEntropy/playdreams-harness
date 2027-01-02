import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleEntries, isDotenv, isEnvExample, mergeEnvExample } from "./env-example-merge.mjs";

const BASE = [
  "# --- Core ---",
  "# Your publisher name.",
  "PUBLISHER_NAME=",
  "",
  "# Where builds go.",
  "BUILD_DIR=./build",
  "",
].join("\n");
const THEIRS = [
  "# --- Core ---",
  "# Your publisher name.",
  "PUBLISHER_NAME=",
  "# A new switch.",
  "# NEW_SWITCH=on",
  "",
  "# Where builds go.",
  "BUILD_DIR=./build",
  "",
].join("\n");
// The project's own example: a value it set, and a key of its own.
const OURS = [
  "# --- Core ---",
  "# Your publisher name.",
  "PUBLISHER_NAME=my-own-value",
  "",
  "# Where builds go.",
  "BUILD_DIR=./out",
  "MY_OWN=1",
  "",
].join("\n");

test("a pure addition is inserted after its neighbour, verbatim from upstream", () => {
  const r = mergeEnvExample({ ours: OURS, base: BASE, theirs: THEIRS });
  assert.deepEqual(r.keys, ["NEW_SWITCH"]);
  assert.equal(
    r.text,
    [
      "# --- Core ---",
      "# Your publisher name.",
      "PUBLISHER_NAME=my-own-value",
      "",
      "# A new switch.",
      "# NEW_SWITCH=on",
      "",
      "# Where builds go.",
      "BUILD_DIR=./out",
      "MY_OWN=1",
      "",
    ].join("\n"),
  );
});

test("a new key with no preceding key goes at the end", () => {
  const r = mergeEnvExample({ ours: "A=1\n", base: "B=\n", theirs: "NEWK=\nB=\n" });
  assert.equal(r.text, "A=1\nNEWK=\n");
});

test("null: changed placeholder, changed doc, removed key, duplicate, multi-line, no base", () => {
  const cases = {
    placeholder: THEIRS.replace("BUILD_DIR=./build", "BUILD_DIR=./dist"),
    doc: THEIRS.replace("# Where builds go.", "# Where the builds go."),
    removed: THEIRS.replace("BUILD_DIR=./build\n", ""),
    duplicate: `${THEIRS}NEW_SWITCH=x\n`,
    multiline: `${THEIRS}CERT="-----BEGIN\n`,
  };
  for (const [name, theirs] of Object.entries(cases))
    assert.equal(mergeEnvExample({ ours: OURS, base: BASE, theirs }), null, name);
  assert.equal(mergeEnvExample({ ours: OURS, base: null, theirs: THEIRS }), null, "no base");
  assert.equal(exampleEntries('A="one\ntwo"\n'), null);
  assert.equal(exampleEntries("export A=1\n"), null, "not a plain assignment line");
});

test("a key the project already declares is not re-added", () => {
  const ours = `${OURS}NEW_SWITCH=off\n`;
  assert.equal(mergeEnvExample({ ours, base: BASE, theirs: THEIRS }), null);
  const commented = `${OURS}# NEW_SWITCH=\n`;
  assert.equal(mergeEnvExample({ ours: commented, base: BASE, theirs: THEIRS }), null);
});

test("isEnvExample: examples only — never .env, .env.local, .env.publisher, a sidecar", () => {
  for (const p of [".env.example", "Game/.env.publisher.example", ".env.sample", ".env.template"])
    assert.equal(isEnvExample(p), true, p);
  for (const p of [".env", ".env.local", ".env.publisher", ".env.harness-new", "x.example"])
    assert.equal(isEnvExample(p), false, p);
  assert.equal(isDotenv(".env.local"), true);
  assert.equal(isDotenv("dotenv.mjs"), false);
});

test("no output line carries a value", () => {
  const r = mergeEnvExample({ ours: OURS, base: BASE, theirs: THEIRS });
  const said = JSON.stringify(r.keys);
  for (const v of ["my-own-value", "./out", "on"]) assert.ok(!said.includes(v), v);
});
