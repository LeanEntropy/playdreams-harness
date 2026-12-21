// `projection-build.mjs --prune` is the ONLY projection pass the updater and installer spawn, so it
// must leave CLAUDE.md's harness-owned model-routing block in sync — otherwise every project whose
// router text changed since install ends the update with drift, and the projection-drift Stop gate
// blocks the user's first turn. The game region outside the markers is never touched.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderRoutingTable } from "./claude-md-blocks.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { checkDrift, prune } from "./projection-build.mjs";

const OPEN =
  "<!-- GENERATED:model-routing (rendered from model-router.mjs TIERS by projection-build — edit TIERS there) -->";
const CLOSE = "<!-- /GENERATED:model-routing -->";
const GAME = "## This game\n\nMARKER-GAME-REGION: a cosy puzzle game.\n";
const STALE_TABLE = "| Task type | Model |\n|-----------|-------|\n| `review` | **sonnet** |";

const claudeMd = (table, eol = "\n") =>
  `# Game Project\n\n${GAME}\n## Model routing\n\n${OPEN}\n${table}\n${CLOSE}\n\n@.playdreams/harness-doctrine.md\n`.replaceAll(
    "\n",
    eol,
  );

for (const eol of ["\n", "\r\n"]) {
  test(`prune syncs a stale CLAUDE.md model-routing block (${JSON.stringify(eol)}), game region untouched`, () => {
    const root = makeTempDir("prune-claudemd-");
    try {
      writeFileSync(join(root, "CLAUDE.md"), claudeMd(STALE_TABLE, eol));
      assert.ok(
        checkDrift(root, null).some((d) => d.startsWith("differs: CLAUDE.md")),
        "fixture starts drifted",
      );
      prune(root, null);
      const after = readFileSync(join(root, "CLAUDE.md"), "utf8");
      assert.equal(after, claudeMd(renderRoutingTable(), eol));
      assert.ok(after.includes(GAME.replaceAll("\n", eol)));
      assert.deepEqual(
        checkDrift(root, null).filter((d) => d.includes("CLAUDE.md")),
        [],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("prune leaves a CLAUDE.md without the generated markers byte-identical", () => {
  const root = makeTempDir("prune-claudemd-nomark-");
  try {
    const own = "# My game\n\nNo harness block here.\n";
    writeFileSync(join(root, "CLAUDE.md"), own);
    prune(root, null);
    assert.equal(readFileSync(join(root, "CLAUDE.md"), "utf8"), own);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
