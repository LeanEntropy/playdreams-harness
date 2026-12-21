import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pruneObsoleteTemplates } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function scaffold() {
  const root = makeTempDir("prune-");
  const src = join(root, "src");
  const tgt = join(root, "tgt");
  // Source ships only the boilerplate file now (template trees moved to harness-dev).
  mkdirSync(join(src, ".playdreams/code-templates"), { recursive: true });
  writeFileSync(join(src, ".playdreams/code-templates/ScreenManager.gd"), "x");
  // Target is an OLD install carrying full template trees + the boilerplate.
  mkdirSync(join(tgt, ".playdreams/code-templates/mahjong-solitaire/scripts"), { recursive: true });
  writeFileSync(join(tgt, ".playdreams/code-templates/mahjong-solitaire/scripts/main.gd"), "old");
  mkdirSync(join(tgt, ".playdreams/code-templates/bubble-shooter"), { recursive: true });
  writeFileSync(join(tgt, ".playdreams/code-templates/ScreenManager.gd"), "keep");
  return { root, src, tgt };
}

test("pruneObsoleteTemplates removes stale local template trees but keeps shipped files", () => {
  const { root, src, tgt } = scaffold();
  try {
    const { pruned } = pruneObsoleteTemplates({ sourceRoot: src, targetRoot: tgt });
    assert.deepEqual(pruned.sort(), [
      ".playdreams/code-templates/bubble-shooter",
      ".playdreams/code-templates/mahjong-solitaire",
    ]);
    assert.equal(existsSync(join(tgt, ".playdreams/code-templates/mahjong-solitaire")), false);
    assert.equal(
      existsSync(join(tgt, ".playdreams/code-templates/ScreenManager.gd")),
      true,
      "boilerplate file preserved",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pruneObsoleteTemplates dry-run reports without deleting", () => {
  const { root, src, tgt } = scaffold();
  try {
    const { pruned } = pruneObsoleteTemplates({ sourceRoot: src, targetRoot: tgt, dryRun: true });
    assert.ok(pruned.length >= 2);
    assert.equal(
      existsSync(join(tgt, ".playdreams/code-templates/mahjong-solitaire")),
      true,
      "nothing deleted in dry-run",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
