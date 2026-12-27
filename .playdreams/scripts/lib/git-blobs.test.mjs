// The hash generators read history through defaultGit. Run in the wrong folder, Git matches no path
// and answers with nothing, not an error, and every newly managed file loses its older versions.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { defaultCatFile, defaultGit } from "./git-blobs.mjs";

const SELF = ".playdreams/scripts/lib/git-blobs.mjs";

test("defaultGit and defaultCatFile read this repo's history by repo-root paths", (t) => {
  // An installed project may not track these files; only the harness repo is sure to.
  for (const need of [".git", "harness-dev"])
    if (!existsSync(join(HARNESS_ROOT, need))) return t.skip("not the harness repo");
  const log = defaultGit(["log", "--format=%H", "-1", "--", SELF]).trim();
  assert.match(log, /^[0-9a-f]{40,64}$/, "a repo-root pathspec finds its commit");
  const sha = defaultGit(["ls-tree", "HEAD", "--", SELF]).split(/\s+/)[2];
  assert.match(defaultCatFile([sha]).get(sha).toString("utf8"), /export function defaultGit/);
});
