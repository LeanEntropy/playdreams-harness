import assert from "node:assert/strict";
import nodePath from "node:path";
import { test } from "node:test";
import { ceilings, isCeiling } from "./git-ceiling.mjs";

const a = nodePath.resolve("ceil-a");
const b = nodePath.resolve("ceil-b");

test("no GIT_CEILING_DIRECTORIES means no ceiling", () => {
  assert.deepEqual(ceilings({}), []);
  assert.equal(isCeiling(a, {}), false);
});

test("every listed directory is a ceiling; others are not", () => {
  const env = { GIT_CEILING_DIRECTORIES: `${a}${nodePath.delimiter}${b}` };
  assert.equal(isCeiling(a, env), true);
  assert.equal(isCeiling(b, env), true);
  assert.equal(isCeiling(nodePath.join(a, "x"), env), false);
});

test("on Windows the match ignores case", () => {
  const env = { GIT_CEILING_DIRECTORIES: a.toUpperCase() };
  assert.equal(isCeiling(a.toLowerCase(), env, "win32"), true);
});

test("the env-worktree walker stops at a ceiling instead of finding the checkout above it", async () => {
  const { mkdirSync } = await import("node:fs");
  const { makeTempDir } = await import("./test-tmp.mjs");
  const { mainCheckoutRootFs } = await import("./env-worktree.mjs");
  const outer = makeTempDir("ceiling-");
  mkdirSync(nodePath.join(outer, ".git"));
  const inner = nodePath.join(outer, ".tmp", "run", "project");
  mkdirSync(inner, { recursive: true });
  assert.equal(mainCheckoutRootFs(inner), outer);
  const prev = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = nodePath.join(outer, ".tmp");
  try {
    assert.equal(mainCheckoutRootFs(inner), null);
  } finally {
    if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = prev;
  }
});
