// The save before a long chat is shortened: the handoff note and today's log, written under the root
// it is given, without a model and without reading a conversation.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTyped } from "../scripts/handoff-note.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { datedMemory, HANDOFF_NOTE } from "../scripts/paths.mjs";
import { main } from "./precompact-save.mjs";

const TODAY = new Date().toISOString().slice(0, 10);
const daily = (root) => readFileSync(join(root, datedMemory(TODAY)), "utf8");

test("a nested cwd does not become the write root", async () => {
  const root = makeTempDir("ph-precompact-root-");
  const elsewhere = makeTempDir("ph-precompact-cwd-");
  const original = process.cwd();
  try {
    process.chdir(elsewhere);
    await main({ root });
    assert.match(daily(root), /Session Log[\s\S]*## Handoff\n\n- \(nothing recorded yet\)/);
    assert.ok(!existsSync(join(elsewhere, ".playdreams")));
  } finally {
    process.chdir(original);
  }
});

test("the branch and the session's own words are in the note and in the log", async () => {
  const root = makeTempDir("ph-precompact-words-");
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/feat/jump\n");
  setTyped(root, { goal: "a jump that feels right" });
  setTyped(root, { next: "tune the gravity" }); // a second note keeps the first
  await main({ root });
  for (const text of [daily(root), readFileSync(join(root, HANDOFF_NOTE), "utf8")])
    assert.match(
      text,
      /goal: a jump that feels right[\s\S]*next: tune the gravity[\s\S]*where: branch feat\/jump/,
    );
});

test("a second save replaces its own part and keeps what was written above it", async () => {
  const root = makeTempDir("ph-precompact-twice-");
  await main({ root });
  const file = join(root, datedMemory(TODAY));
  writeFileSync(file, `Decided: no double jump.\n\n${daily(root)}`);
  await main({ root });
  const text = daily(root);
  assert.match(text, /^Decided: no double jump\./);
  assert.equal(text.match(/precompact:auto/g).length, 1);
  assert.equal(text.match(/## Handoff/g).length, 1);
});
