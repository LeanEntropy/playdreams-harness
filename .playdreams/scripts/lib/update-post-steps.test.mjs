import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import { POST_STEPS, runPostSteps } from "./update-post-steps.mjs";

const RUNNER_REL = join(".playdreams", "scripts", "post-update.mjs");

function withRunner() {
  const root = makeTempDir("post-steps-");
  mkdirSync(join(root, ".playdreams", "scripts"), { recursive: true });
  writeFileSync(join(root, RUNNER_REL), "");
  return root;
}

test("the INSTALLED post-update runner is spawned when the project has it", () => {
  const root = withRunner();
  const calls = [];
  const ok = runPostSteps({ root, run: (cmd, args) => calls.push([cmd, ...args]), warn: () => {} });
  assert.equal(ok, true);
  assert.deepEqual(calls, [["node", join(root, RUNNER_REL), "--root", root]]);
});

test("no installed runner: the updater runs the steps itself", () => {
  const root = makeTempDir("post-steps-");
  const calls = [];
  const ok = runPostSteps({ root, run: (cmd, args) => calls.push([cmd, ...args]), warn: () => {} });
  assert.equal(ok, true);
  assert.deepEqual(calls, [["node", ".playdreams/scripts/mcp-build.mjs"]]);
});

test("a failure prints one line naming both commands and does not throw", () => {
  for (const root of [withRunner(), makeTempDir("post-steps-")]) {
    const warned = [];
    const ok = runPostSteps({
      root,
      run: () => {
        throw new Error("boom");
      },
      warn: (l) => warned.push(l),
    });
    assert.equal(ok, false);
    assert.equal(warned.length, 1);
    for (const args of POST_STEPS)
      assert.ok(warned[0].includes(`node ${args.join(" ")}`), warned[0]);
  }
});
