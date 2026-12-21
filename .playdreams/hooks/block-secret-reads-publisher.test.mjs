// block-secret-reads finds the declared publisher file through the RESOLVER's own discovery: a file
// declared only in the MAIN checkout's .env is still protected from a read inside a worktree.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { declaredPublisherFiles } from "../scripts/lib/env-layers.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide } from "./block-secret-reads.mjs";
import { declaredPublisherPaths } from "./lib/publisher-path.mjs";

// A main checkout and a linked worktree, laid out as git writes them (.git file + commondir).
function worktreePair() {
  const main = makeTempDir("pub-main-");
  const wt = makeTempDir("pub-wt-");
  const meta = join(main, ".git", "worktrees", "wt");
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, "commondir"), "../..\n");
  writeFileSync(join(wt, ".git"), `gitdir: ${meta}\n`);
  return { main, wt };
}

test("a publisher declared only in the main checkout is blocked inside a worktree", () => {
  const { main, wt } = worktreePair();
  const dir = makeTempDir("pub-file-");
  const pub = join(dir, "studio-publisher.cfg");
  writeFileSync(pub, "OPENAI_API_KEY=x\n");
  writeFileSync(join(main, ".env"), `PUBLISHER_ENV_FILE=${pub}\n`);
  assert.deepEqual(declaredPublisherFiles({ root: wt }), [pub], "the resolver sees it");
  assert.deepEqual(declaredPublisherPaths(wt), [pub], "the guard uses the same discovery");
  const block = (tool_name, tool_input) => decide({ tool_name, tool_input, cwd: wt }).block;
  assert.equal(block("Read", { file_path: pub }), true);
  assert.equal(block("Bash", { command: `cat ${pub.replaceAll("\\", "/")}` }), true);
  assert.equal(block("Read", { file_path: join(dir, "other.cfg") }), false);
});

test("the worktree's own declaration wins the resolver's order and both stay protected", () => {
  const { main, wt } = worktreePair();
  const dir = makeTempDir("pub-file2-");
  const a = join(dir, "a.cfg");
  const b = join(dir, "b.cfg");
  writeFileSync(join(wt, ".env"), `PUBLISHER_ENV_FILE=${a}\n`);
  writeFileSync(join(main, ".env.local"), `PUBLISHER_ENV_FILE=${b}\n`);
  assert.deepEqual(declaredPublisherFiles({ root: wt }), [a, b]);
  for (const f of [a, b])
    assert.equal(decide({ tool_name: "Read", tool_input: { file_path: f }, cwd: wt }).block, true);
});
