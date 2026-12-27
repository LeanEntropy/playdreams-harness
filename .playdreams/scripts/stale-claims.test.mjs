// @policy-test
// Sentences the code contradicted, by file: each was corrected once and must not come back. Exact old
// phrases, never topics, compared with whitespace collapsed (a re-wrap cannot hide one).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LESSONS_SHARING_ENABLED } from "./lib/share-switches.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);

const STALE = {
  ".playdreams/harness-doctrine.md": ["always **production**, **Godot only**"],
  ".playdreams/scripts/telemetry-banner.mjs": [
    "the project folder name",
    "They carry the project's name or its git remote address",
    "free-text notes are dropped",
  ],
  "TELEMETRY.md": ["no automatic expiry", "storing a keyed hash of the address"],
  ".claude/commands/new-game.md": ["(Godot only, always the production lane)"],
  "docs/how-it-works.md": ["**one gameplay video**. Godot only"],
  "docs/tools-and-abilities.md": ["Needs a gameplay video. Godot only"],
  "docs/recommended-mcps.md": ["on Godot, the GoPeak editor bridge"],
  ".playdreams/engines/unity/README.md": ["Still deferred: the `_unity-mcp-workflow.md`"],
  ".playdreams/skills/execute-plan/SKILL.md": ["a worktree branch"],
  ".claude/skills/execute-plan/SKILL.md": ["a worktree branch"],
};
// True again, and free to return, once lesson sharing is switched back on.
const STALE_WHILE_PAUSED = {
  ".playdreams/harness-doctrine.md": ["code stages, checks and sends them"],
  ".playdreams/agent-extensions/_lessons.md": [
    "queued in the knowledge outbox and sent at the next sync, unless",
    "sends it as a `sourced` finding",
  ],
  ".claude/commands/learn.md": [
    "stages, checks and sends automatically",
    "sends it after its automatic checks",
  ],
};

const flat = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\s+/g, " ");
const found = (table) =>
  Object.entries(table).flatMap(([rel, phrases]) => {
    const text = flat(rel);
    return phrases.filter((p) => text.includes(p)).map((p) => `${rel}: ${p}`);
  });

test("no corrected sentence is back in its file", () => {
  assert.deepEqual(found(STALE), []);
});

test("while lesson sharing is paused, no text says lessons are sent", (t) => {
  if (LESSONS_SHARING_ENABLED) return t.skip("lesson sharing is on");
  assert.deepEqual(found(STALE_WHILE_PAUSED), []);
});
